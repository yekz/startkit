# -*- coding: utf-8 -*-
"""Japa 用例超时「按负载自适应」的守卫（效率审计 §3.4 B4／§4 P3 甲）。

守两层：
  1) **运行时**：真跑 `server/tests/load_timeout.ts`（Node 24 原生吃 erasable TS，不需 tsx），
     对合成负载点断言公式——空载必须等价于原 10s（干净窗口零行为变化）、放宽必须有上界、
     拿不到负载信号（Windows 的 os.loadavg() 恒 [0,0,0]／非有限值）必须**回落基值而不是静默放宽**。
  2) **静态接线**：`server/tests/run_japa.ts` 的 `timeout` 必须仍是 **configure 顶层标量**且
     取值来自该解析器。依据是该文件自己的注释（2026-09 实证）：Japa v3 并无 `runner` 配置键，
     写错位置会被**完全忽略**并回落 DEFAULTS.timeout=2000ms ⇒ 慢用例随机假红。
     自适应改造若把值挪进 `runner:{}` 或写成非顶层，恰会踩回这个已知的坑。

不篡改仓库跟踪文件（只读＋子进程）⇒ 不入 scripts/git-hooks/pytest_serial_files.txt 串行清单。
"""

import json
import os
import re

from _node_util import require_node
import subprocess
from pathlib import Path

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RUNNER = os.path.join(ROOT, "server", "tests", "run_japa.ts")
MODULE = os.path.join(ROOT, "server", "tests", "load_timeout.ts")
BOOTSTRAP = os.path.join(ROOT, "server", "tests", "bootstrap.ts")


def _read(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def _node():
    return require_node("load_timeout 运行时验证")


# 一次 node 调用算完所有合成点（避免每例都起一个解释器）。
_PROBE = """
import(%(mod)r).then((m) => {
  const pts = [
    { l: 'idle', la: 0, c: 8 },
    { l: 'half', la: 4, c: 8 },
    { l: 'sat', la: 8, c: 8 },
    { l: 'x2', la: 16, c: 8 },
    { l: 'x3', la: 24, c: 8 },
    { l: 'extreme', la: 80, c: 8 },
    { l: 'zerocores', la: 10, c: 0 },
    { l: 'nanload', la: Number('x'), c: 8 },
    { l: 'quad', la: 0.5, c: 4 },
  ];
  const out = {
    base: m.JAPA_TIMEOUT_BASE_MS,
    maxMult: m.JAPA_TIMEOUT_MAX_MULT,
    sweep: pts.map((p) => ({ label: p.l, la: Number.isFinite(p.la) ? p.la : null, c: p.c,
                             ms: m.resolveJapaTimeout({ loadavg1m: p.la, cores: p.c }) })),
    pinned: m.resolveJapaTimeout({ loadavg1m: 80, cores: 8, env: { JAPA_TIMEOUT_MS: '12345' } }),
    fixed: m.resolveJapaTimeout({ loadavg1m: 80, cores: 8, env: { JAPA_TIMEOUT_FIXED: '1' } }),
    bogusPin: m.resolveJapaTimeout({ loadavg1m: 8, cores: 8, env: { JAPA_TIMEOUT_MS: 'abc' } }),
    diag: m.japaTimeoutDiagnostics(m.resolveJapaTimeout({ loadavg1m: 8, cores: 8 }), { loadavg1m: 8, cores: 8 }),
  };
  process.stdout.write(JSON.stringify(out));
}).catch((e) => { process.stderr.write(String(e && e.message)); process.exit(1); });
"""


@pytest.fixture(scope="module")
def probe():
    node = _node()
    if not os.path.isfile(MODULE):
        pytest.fail(f"缺模块 {MODULE}：P3 甲 的负载自适应实现被删了？")
    res = subprocess.run(
        # 动态 import 必须喂 file:// URL：Windows 上裸绝对路径 `E:\\...` 会被 ESM loader
        # 当成协议 `e:`，直接报「Only URLs with a scheme in: file, data, and node are
        # supported」而整档 ERROR（POSIX 上 `/…` 恰好像 URL 所以从不露馅，本机实测）。
        [node, "-e", _PROBE % {"mod": Path(MODULE).as_uri()}],
        capture_output=True, text=True, timeout=60,
    )
    assert res.returncode == 0, f"load_timeout.ts 探针跑失败：{res.stderr.strip()}"
    return json.loads(res.stdout)


def _ms(probe, label):
    for row in probe["sweep"]:
        if row["label"] == label:
            return row["ms"]
    raise AssertionError(f"探针未返回合成点 {label}")


def test_idle_machine_is_unchanged(probe):
    """空载必须等价于原固定值 10s ⇒ 干净窗口零行为变化（本批改法的合法性前提）。"""
    assert probe["base"] == 10_000
    assert _ms(probe, "idle") == 10_000, "空载时阈值被改动了（应严格等于原 10s）"


def test_relaxation_is_bounded(probe):
    """放宽必须有上界：极端负载也只到 base×MAX_MULT（单纯抬高固定值会拖长真挂死，审计 §六 不采纳）。"""
    cap = probe["base"] * probe["maxMult"]
    assert _ms(probe, "sat") == probe["base"] * 2, "刚好占满（ratio=1）应放宽 2×"
    for heavy in ("x3", "extreme"):
        assert _ms(probe, heavy) == cap, f"{heavy} 应夹在上界 {cap}ms，不得无限放宽"
    assert probe["maxMult"] <= 4, "上界倍数不得超过约束（4×）"


def test_monotonic_non_decreasing(probe):
    """单调性：负载升高只会让阈值变大或持平，不会反向收紧（否则高负载更易假红）。"""
    order = ["idle", "half", "sat", "x2", "x3", "extreme"]
    seq = [_ms(probe, l) for l in order]
    assert seq == sorted(seq), f"阈值随负载非单调：{dict(zip(order, seq))}"


def test_no_load_signal_falls_back_to_base(probe):
    """拿不到负载信号（核数非法／loadavg 非有限值＝Windows 形态）⇒ 回落基值，禁静默放宽。"""
    assert _ms(probe, "zerocores") == probe["base"], "cores=0（非法）时应回落基值"
    assert _ms(probe, "nanload") == probe["base"], "loadavg 非有限值时应回落基值"
    assert _ms(probe, "quad") == round(probe["base"] * 1.125), "0.5/4 核应按压力比 0.125 放宽"


def test_escape_hatches(probe):
    """两条逃生口：显式钉死绝对值（取证可复现）、显式禁用自适应（对照实验）。"""
    assert probe["pinned"] == 12345, "JAPA_TIMEOUT_MS 未生效"
    assert probe["fixed"] == probe["base"], "JAPA_TIMEOUT_FIXED=1 未回落到基值"
    assert probe["bogusPin"] == probe["base"] * 2, "非法 JAPA_TIMEOUT_MS 应被忽略并按负载解析（8/8→2×）"


def test_diagnostics_line_is_self_explanatory(probe):
    """日志头必须能当场解释「本轮为什么是这个阈值」（P3 的目的＝保护门禁信用）。"""
    diag = probe["diag"]
    for token in ("timeout=", "基值", "压力比", "load1m"):
        assert token in diag, f"诊断串缺关键字段 {token}：{diag}"


# ----------------------------------------------------------------------
# 静态接线（不依赖 node，始终跑）
# ----------------------------------------------------------------------

def test_runner_wires_top_level_scalar():
    """`timeout` 必须是 configure 顶层标量且来自解析器——写进 `runner:{}` 会被 Japa 静默忽略。"""
    src = _read(RUNNER)
    assert re.search(r"from ['\"]\./load_timeout\.js['\"]", src), "run_japa.ts 未 import load_timeout"
    assert "resolveJapaTimeout()" in src, "run_japa.ts 的超时不再由解析器给出"
    m = re.search(r"^\s{2}timeout:\s*([A-Za-z0-9_]+),\s*$", src, re.M)
    assert m, "run_japa.ts 缺**顶层两空格缩进**的 `timeout:` 标量项（回归到 2000ms 默认值的风险）"
    assert m.group(1) == "JAPA_TIMEOUT_MS", f"顶层 timeout 应取解析结果，实为 {m.group(1)}"
    assert "runner: {" not in src, "出现 `runner:{}` 配置键——Japa v3 无此键，写在里面的 timeout 会被完全忽略"
    assert "japaTimeoutDiagnostics" in src, "超时诊断未打进日志（超时红将无法当场解释）"


def test_health_window_consumes_same_single_source():
    """health 窗口（bootstrap）与用例超时（runner）必须吃同一枚负载读数，禁各算一份。

    成因：分片档 K 片各自建库，门禁内 4 片 × 4 条克隆连接同窗争一台 MySQL ⇒ 建库总初始化
    153 s，固定 60 s 窗口必然误判「启动超时」（2026-10-13 实测）。修法＝窗口按负载自适应，
    倍率取自 `load_timeout.timeoutMultiplier`（上界 4×），空载仍是 60 s。
    """
    src = _read(BOOTSTRAP)
    m = re.search(r"import\s*\{([^}]*)\}\s*from\s*['\"]\./load_timeout\.js['\"]", src)
    assert m, "bootstrap.ts 未从 load_timeout.js 具名 import（窗口会各算一份负载倍率）"
    names = {n.strip() for n in m.group(1).split(",") if n.strip()}
    for need in ("loadPressureRatio", "timeoutMultiplier"):
        assert need in names, f"bootstrap.ts 的 import 缺 {need}（health 窗口须走单源倍率）"
    assert "async function waitForHealth(timeoutMs = resolveHealthTimeout())" in src, \
        "waitForHealth 的默认窗口不再由解析器给出（回归到写死 60 s 的风险）"
    assert "Number(process.env.JAPA_HEALTH_TIMEOUT ?? 60_000)" not in src, \
        "旧的写死窗口还在：该写法遇非法 env 值得 NaN，`elapsed >= NaN` 恒 false ⇒ 无限轮询"
    body = src[src.index("function resolveHealthTimeout"):]
    body = body[:body.index("\n}\n") + 3]
    assert "HEALTH_TIMEOUT_BASE_MS" in body and "timeoutMultiplier(" in body, \
        "解析器体内既没取基值也没乘倍率＝自适应被摘空"


def test_module_exists_and_exports_pure_functions():
    src = _read(MODULE)
    for name in ("loadPressureRatio", "timeoutMultiplier", "resolveJapaTimeout", "japaTimeoutDiagnostics"):
        assert re.search(r"export (?:function|const) %s\b" % name, src), f"load_timeout.ts 缺导出 {name}"
