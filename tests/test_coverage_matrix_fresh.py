"""docs/testing/覆盖矩阵报告.md 新鲜度守卫（机器生成物，防漂移）。

2026-08-23 彻底方案：覆盖矩阵报告已移出 git 跟踪（纯可再生物，不入库，
见 .gitignore 注释）。守卫同步升级为「渲染确定性自检」（仿 test_ssot_completeness
C-A6/C-A7 tmp 隔离模式），不再依赖仓库真实文件——clone 后无该文件也能跑通：
  - C1 渲染非空 + 落盘读回一致（生成物契约：确定、可落盘、无随机/时间戳）
  - C2 守卫的守卫：连续两次渲染字节一致（防随机漂移 → 空壳守卫）
  - C3 守卫的守卫：篡改「前端 handler 驱动率」数字必被拦下（防判据修正被悄悄回退）
  - C4 L2 后端证据判据精度：只认 api(...) 调用位，注释/用例名里的动作名不计入（防空壳/假绿）
  - C5 该判据在真仓库上确有产出（防 glob 路径写错 → 静默空集假红）
"""
import functools
import importlib.util
import os
import re as _re
import sys

from _arch_util import ROOT

_GEN = os.path.join(ROOT, "tools", "gen_coverage_matrix.py")


@functools.lru_cache(maxsize=None)
def _render():
    """importlib 加载生成器并渲染（无副作用：gen_coverage_matrix 顶层无执行）。

    2026-10-11 效率批：加进程内缓存——本文件 5 个用例里 4 个要渲染结果，渲染是真全仓扫描
    （去注释优化后仍 0.58s/次），重复跑等于把同一份确定性结果算 4 遍。
    **缓存不削弱判据**：唯一依赖「两次独立渲染」的 C2（`test_coverage_matrix_guard_not_shell`）
    显式走 `_render.__wrapped__()` 绕过缓存，仍是两次真渲染对拍（见该用例注释）。
    """
    spec = importlib.util.spec_from_file_location("gen_coverage_matrix", _GEN)
    mod = importlib.util.module_from_spec(spec)
    sys.path.insert(0, os.path.join(ROOT, "tools"))  # render 内部 _handler_scan 依赖
    spec.loader.exec_module(mod)
    return mod.render()


def test_coverage_matrix_fresh(tmp_path):
    """C1：报告是确定性生成物 —— 渲染可稳定落盘且与读回一致（隔离版，不依赖仓库真实文件）。"""
    content = _render()
    assert content.strip(), "覆盖矩阵渲染为空 —— 生成物契约失效（fail-loud）"
    out = tmp_path / "覆盖矩阵报告.md"
    out.write_text(content, encoding="utf-8")
    assert out.read_text(encoding="utf-8") == content, "报告落盘读回与渲染不一致（写入链路异常）"


def test_coverage_matrix_guard_not_shell(tmp_path):
    """C2：渲染确定性可复现（同输入两次字节一致）—— 证明 fresh 比对非空壳。

    2026-10-11：`_render()` 加了 lru_cache，本用例若照常调它，两次会拿到**同一个缓存值**，
    判据退化成「缓存自比较」的恒绿假守卫——正是本档 §2.3 那类风险。故这里显式走
    `_render.__wrapped__()`（绕过缓存），保持「两次**独立**渲染」的反证强度不变。
    """
    first = _render.__wrapped__()
    second = _render.__wrapped__()
    assert first == second, (
        "覆盖矩阵渲染非确定性（两次输出不一致）—— 渲染依赖外部状态/随机/时间戳，"
        "fresh 守卫失去意义"
    )


def test_coverage_matrix_frontend_rate_not_shell():
    """C3：渲染出的驱动率必须与现查扫描逐值相等（防数字被写死或回退）。

    欠账清零后真实驱动率可以合法等于 100%。旧「恒 <100%」假设已失效；
    本用例改为报告 ↔ 现查扫描对账，写死任何数字都会被抓。
    """
    content = _render()
    assert "**前端 handler 驱动率：" in content, "渲染缺少「前端 handler 驱动率」文本，探针失效（报告格式漂移）"
    m = _re.search(r"\*\*前端 handler 驱动率：(\d+)/(\d+) = ([\d.]+)%\*\*", content)
    assert m, "「前端 handler 驱动率」格式漂移，探针失效"
    driven, total, pct = int(m.group(1)), int(m.group(2)), float(m.group(3))
    spec = importlib.util.spec_from_file_location("gen_coverage_matrix_fresh", _GEN)
    mod = importlib.util.module_from_spec(spec)
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    spec.loader.exec_module(mod)
    fresh = mod.compute_coverage()["hscan"]["summary"]
    assert total > 0, "扫描面为空，报告数字无意义"
    assert (driven, total) == (fresh["driven"], fresh["handlers"]), (
        f"报告 {driven}/{total} 与现查 {fresh['driven']}/{fresh['handlers']} 分叉——数字被写死"
    )
    assert abs(pct - fresh["driven"] / fresh["handlers"] * 100) < 0.05, "报告百分比与现查分叉"


def _server_actions_from(source):
    """走真实管线（先剥注释再匹配）跑一遍 server 侧 action 判据。"""
    spec = importlib.util.spec_from_file_location("gen_coverage_matrix", _GEN)
    mod = importlib.util.module_from_spec(spec)
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    spec.loader.exec_module(mod)
    return set(mod._SERVER_ACTION_RE.findall(mod._strip_comments(source)))


def test_server_action_evidence_is_call_position_only():
    """C4：L2 后端「server Japa api() 直调」判据的精度 —— 只认调用位，宁漏勿错。

    判据把 server/tests/**/*.spec.ts 里的 `api(...)` 第二（或第一）实参当成 L2 后端覆盖证据，
    等于把「后端链路真跑过」的举证权交给了整棵 server 测试树。所以两件事必须可证伪：
      正向 —— 两种参数顺序（`api(tok,'action',body)` / `api('action',body,tok)`）、带前后缀的
        封装名（apiCall）、camelCase 动作名（admin.getFeatureFlags）都要认，漏认 = 假红；
      反向 —— 注释、test() 用例名里出现的动作名一律不认，误认 = 假绿（曾经的老判据就死在这）。
    """
    ok = {
        "api(token, 'item.create', {})": {"item.create"},
        "api('item.create', body, token)": {"item.create"},
        "await apiCall(tok, 'box.unpack', {})": {"box.unpack"},
        "api(t, 'admin.getFeatureFlags')": {"admin.getFeatureFlags"},
    }
    for src, want in ok.items():
        got = _server_actions_from(src)
        assert got == want, f"调用位未被识别：{src!r} → {sorted(got)}，期望 {sorted(want)}"

    # 反向：动作名只出现在注释或用例名里，不构成覆盖证据。
    fake_green = [
        "// api(token, 'punch.submit', {}) 主链路",
        "/* api(token, 'punch.submit', {}) */",
        "test('punch.submit 主链路', async () => {})",
        "api(token, body, { action: 'punch.submit' })",  # 动作名不在调用位
    ]
    for src in fake_green:
        got = _server_actions_from(src)
        assert got == set(), f"「提到」被当成「覆盖」（假绿）：{src!r} → {sorted(got)}"


def test_server_action_scan_is_not_empty_on_real_repo():
    """C5：真仓库扫描非空且含稳定动作 —— 防 glob 路径/扩展名写错造成「静默空集」。

    空集在下游不报错，只会让 L2 后端欠账凭空涨（假红），或在上一次判据回退时恰好被
    别的证据源掩盖。故这里对活仓库断言「确实扫到了东西」，把链路本身钉住。
    """
    spec = importlib.util.spec_from_file_location("gen_coverage_matrix", _GEN)
    mod = importlib.util.module_from_spec(spec)
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    spec.loader.exec_module(mod)
    found = mod._scan_server_actions()
    assert found, "server/tests 扫出的 action 集合为空 —— 判据链路（路径/glob/剥注释）失效"
    #   `task.list` 由多条活 spec 真 dispatch，作「整类证据没被静默丢掉」的锚最稳）。
    assert "task.list" in found, "稳定动作 task.list 未被识别 —— 判据回归（整类证据在静默丢失）"


if __name__ == "__main__":
    import pytest
    pytest.main([__file__, "-v"])
