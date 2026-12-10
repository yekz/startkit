# -*- coding: utf-8 -*-
"""服务端指标出口守卫（第四期债务 OD-01 症状③「全仓零指标出口」，老板 2026-10-02 裁「甲」）。

缺陷本体（报告 §7 OD-01 / §1 指标行）：`server/app` + `server/config` 内
`prom-client` / `/metrics` / `Counter(` / `Histogram(` 命中 **0** ⇒ 异常只有 error_log 表这一条腿，
「出错率多少、哪个动作在恶化」没有任何可算数的数据源。

裁定与落点（逐字「甲 用已在树的 OTel」）：
  · 树内已装并已接线 `@adonisjs/otel`（`bin/server.ts` → `bin/otel.ts` → `config/otel.ts`），
    框架的 collector destination 由 `signals` 决定导出哪些信号，只写 `['traces']` 时
    SDK 不注册 metric reader ⇒ 自定义计数器与自动仪表全部落空。故判据 ① 钉 signals 含 metrics。
  · 不新增 prom-client、不开 `/metrics` 路由（新路由命中 `routes` 冻结层）。
  · 指标名只允许出现在单源模块 `app/services/lib/server-metrics.ts`，业务代码调它的具名函数。

判据（全静态、零基线）：
  ① config/otel.ts 的 collector destination signals 必含 'metrics'；
  ② 单源：`server/app` 内除 server-metrics.ts 外不得出现 `getMeter(` / `@opentelemetry/api`，
     且该模块内每个指标名只定义一次（名字重名或两处定义＝两个同名不同义的计数器）；
  ③ 消费方存在：error-log-record.ts 必须 import 并在「落库成功」「写库失败」两条腿各调一次
     （建了函数没人调＝比没有守卫更危险的空壳）；
  ④ 出口目标由 env 驱动：未配 OTEL_EXPORTER_OTLP_ENDPOINT 时不创建 destination（生产零影响），
     配了则 traces + metrics 同批导出。
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _arch_util import ROOT, prod_py, read_text, relpath  # noqa: E402

_APP = os.path.join(ROOT, "server", "app")
_CONFIG = os.path.join(ROOT, "server", "config")
_SINGLE = os.path.join(ROOT, "server", "app", "services", "lib", "server-metrics.ts")
_RECORD = os.path.join(ROOT, "server", "app", "services", "lib", "error-log-record.ts")
_OTEL_CFG = os.path.join(ROOT, "server", "config", "otel.ts")

# 单源模块内允许直接触 OTel API 的两处：import 行 + getMeter 调用
_DIRECT_METRICS_RE = re.compile(r"getMeter\s*\(|@opentelemetry/api")
_NAME_DEF_RE = re.compile(
    r"^\s*const\s+[A-Z_][A-Z0-9_]*\s*=\s*['\"]((?:app|server)\.[a-z_.]+)['\"]", re.M)


def _signals(src):
    """取 collector destination 声明的 signals 列表（找不到即 fail-loud）。"""
    assert re.search(r"destinations\.otlp\(", src), \
        "config/otel.ts 未找到 destinations.otlp()——出口整根被移除，守卫失数据源"
    s = re.search(r"signals:\s*\[([^\]]*)\]", src)
    assert s, "config/otel.ts 的 otlp destination 未显式声明 signals——signals 缺省为 'all'，" \
              "隐式放开 logs 会让留痕出现第三个出口，本仓口径要求显式列举"
    return set(re.findall(r"'([^']+)'", s.group(1)))


def _offside_direct_uses(src, self_path):
    """返回非单源文件里直接触指标 API 的命中（业务代码只准调单源导出的具名函数）。"""
    if relpath(self_path).endswith("server-metrics.ts"):
        return []
    return [m.group(0) for m in _DIRECT_METRICS_RE.finditer(src)]


def _duplicate_names(src):
    """单源模块内重复定义或被改名的指标名：同一 const 值出现两次＝两份计数器。"""
    names = _NAME_DEF_RE.findall(src)
    dup = sorted({n for n in names if names.count(n) > 1})
    return dup, names


def test_metrics_signal_is_exported():
    """判据 ①④：destination 显式带 metrics，且出口由 env 驱动、未配即不建 destination。"""
    src = read_text(_OTEL_CFG)
    signals = _signals(src)
    assert "metrics" in signals, \
        "config/otel.ts 的 signals 不含 'metrics' ⇒ SDK 不注册 metric reader，" \
        "自定义计数器与自动仪表全部落空＝症状③ 复发（现值 %s）" % sorted(signals)
    assert "logs" not in signals, \
        "signals 放开 logs 会让留痕出现第二个出口（本仓留痕单源＝error_log 表 + pino）"
    assert "OTEL_EXPORTER_OTLP_ENDPOINT" in src, \
        "出口目标不再由 env 驱动 ⇒ 未起 collector 时启动即报错，属生产写风险"


def test_metric_names_are_single_source():
    """判据 ②：指标名与 OTel API 只在单源模块出现一次。"""
    single = read_text(_SINGLE)
    dup, names = _duplicate_names(single)
    assert names, "单源模块未解析到任何 app.*/server.* 指标名——改名/移除即失数据源，fail-loud"
    assert not dup, "同一指标名被定义两次（两个同名计数器在 collector 侧无法区分）：%s" % dup

    offenders = {}
    for p in prod_py(_APP, (".ts",)):
        hits = _offside_direct_uses(read_text(p), p)
        if hits:
            offenders[relpath(p)] = hits
    assert not offenders, \
        "server/app 内出现第二处直接取 meter 的代码（指标名散到业务代码＝无法建看板与告警，" \
        "必须改为调用 server-metrics.ts 的具名函数）：\n%s" % offenders


def test_exception_legs_are_counted():
    """判据 ③：异常落库的两条腿（成功/写失败）都打了点——防空壳。"""
    src = read_text(_RECORD)
    assert "server-metrics.js" in src, "error-log-record.ts 不再 import 指标单源 ⇒ 异常链路又只剩表一条腿"
    for fn in ("incExceptionRecorded", "incExceptionWriteFailed"):
        assert re.search(r"\b%s\(" % fn, src), \
            "error-log-record.ts 未调用 %s ⇒ 该计数恒零，「写库失败＝表里没行」这条腿又不可见了" % fn
    single = read_text(_SINGLE)
    for fn in ("incExceptionRecorded", "incExceptionWriteFailed", "metricDomainOf"):
        assert re.search(r"export function %s\b" % fn, single), "单源模块导出面缺 %s" % fn


# ======================================================================
# 守卫的守卫（防空壳：喂已知违规样本，必须判红；合规样本不得误判）
# ======================================================================
def test_metrics_guard_catches_violation():
    bad = _offside_direct_uses(
        "import { metrics } from '@opentelemetry/api'\n"
        "const c = metrics.getMeter('x').counter('server.adhoc')\n",
        "/tmp/somewhere/SomeService.ts",
    )
    assert len(bad) == 2, "非单源文件直接取 meter 未被识别——守卫是空壳：%s" % bad
    assert not _offside_direct_uses(
        "import { incExceptionRecorded } from './lib/server-metrics.js'\n",
        "/tmp/somewhere/SomeService.ts",
    ), "走单源具名函数的合规调用被误判——守卫失真"

    dup, _ = _duplicate_names(
        "const A = 'server.exception.recorded'\n"
        "const B = 'server.exception.recorded'\n"
    )
    assert dup == ["server.exception.recorded"], "同名的两份指标定义未被识别：%s" % dup
    assert not _duplicate_names(
        "const A = 'server.exception.recorded'\n"
        "const B = 'server.exception.write_failed'\n"
    )[0], "两份不同名的指标被误判"


def test_signals_parser_catches_violation():
    """守卫的守卫：signals 退回只含 traces 时必须判缺 metrics。"""
    src = "destinations: {\n  collector: destinations.otlp({\n    endpoint: e,\n" \
          "    signals: ['traces'],\n  }),\n}\n"
    assert _signals(src) == {"traces"}, "signals 解析失真"
    assert "metrics" not in _signals(src), "解析器没能识别出「缺 metrics」这种形态"
