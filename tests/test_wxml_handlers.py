# -*- coding: utf-8 -*-
"""WXML 事件绑定 ↔ 页面方法存在性守卫（A=0 固化）+ L4 渲染边界守卫（2026-08-21）。

判据失真治理的第三层补闸：
  - A 类硬 bug = WXML bind*/catch* handler 无对应页面方法（用户点下去直接报错）。
    用 harness 运行时判定（天然穿透 Behavior），A=0 固化。
  - L4 渲染边界 = 35 页 simulate 渲染失败页必须登记 guards.yaml（带 expires）。

测试库生命周期：检查器每次调用都要一个已迁移的独占白名单库（桥的 resetDb 会全表 DELETE，
绝不可指向开发库）。迁移单次约 5.6 s，故本模块用 `_wxml_test_db` 夹具建库一次、全模块复用、
退出拆库，把 5 次调用的库成本压成 1 次。
"""
import os
import subprocess
import sys

import pytest

from _arch_util import ROOT

_GEN = os.path.join(ROOT, "tools", "check_wxml_handlers.py")


# 模块级测试库句柄：由 _wxml_test_db 夹具填入，_run 每次带 --reuse-db 指向它。
_DB = {"name": None}


@pytest.fixture(scope="module", autouse=True)
def _wxml_test_db():
    """一次建库、全模块复用、退出时拆库。

    动机：检查器的 migration:run 单次约 5.6 s，是每次调用成本的大头；本模块 5 次调用若各建
    一次库，等于白付 4 次迁移。建/拆仍走工具自身的 --prepare-db / --drop-db，
    不在测试侧重实现库逻辑（防两处口径漂移）。
    """
    r = subprocess.run(
        [sys.executable, _GEN, "--prepare-db"],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
        cwd=ROOT, timeout=300,
    )
    dbname = ""
    for line in (r.stdout + r.stderr).splitlines():
        if line.startswith("WXML_DB="):
            dbname = line.split("=", 1)[1].strip()
    assert dbname.startswith("test_wxml_"), (
        "准备 wxml 守卫测试库失败（--prepare-db 未打印 WXML_DB=<名>）：\n" + r.stdout + r.stderr)
    _DB["name"] = dbname
    try:
        yield dbname
    finally:
        _DB["name"] = None
        subprocess.run(
            [sys.executable, _GEN, "--drop-db", dbname],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            cwd=ROOT, timeout=180,
        )


def _run(*args):
    """跑检查器；恒带 --reuse-db 指向模块级已就绪的测试库（见 _wxml_test_db）。"""
    assert _DB["name"], "wxml 测试库未就绪（_wxml_test_db 夹具未运行）"
    r = subprocess.run(
        [sys.executable, _GEN, "--reuse-db", _DB["name"], *args],
        capture_output=True, text=True,
        encoding="utf-8", errors="replace",
        cwd=ROOT, timeout=240,
    )
    return r.returncode, r.stdout + r.stderr


def _ghost(relkey, handler):
    """反证用的「幽灵 handler」注入参数（"--ghost=<relkey>|<handler>"）。

    2026-10-11 改内存注入：此前是真给页面/组件 wxml **写盘**追加一行再跑守卫，
    那使本文件必须留在串行组（跨进程并行会让别的 worker 在篡改窗口期读到脏源码，
    2026-10-02 审计 §四 P2）。现在仓库全程只读 ⇒ 本文件可出串行组（§9.13 候选 A）。

    判据等价性论证（不是「看起来一样」）：
      · 守卫仍真读该 wxml、真走同一条 collectUnder 扫描与 A 类比对，注入只发生在
        `fs.readFileSync` 之后，追加的那一行与原先写进磁盘的字节完全一致；
      · 不再覆盖的那点是「磁盘写入→再读出」这一截链路，而该链路在
        `test_wxml_handlers_exist`（真读真判）与守卫自身的日常运行里始终被覆盖；
      · 副作用面：默认不传 --ghost ⇒ 检查器与改动前逐字节同行为（守卫
        `test_mp_shard_mode` 类的接线闸另钉）。
    """
    return "--ghost=%s|%s" % (relkey, handler)


# ：--a-only 结果模块级缓存（node 启动 + simulate 是 wxml 守卫主要成本，
# 2 个 A 类用例复用同一结果，避免多跑一次 check-wxml-handlers.js）。
# 注意：guard_not_shell 篡改 victim WXML 后需 force 重跑——篡改前后物理文件变了，
# 不传 force 会误命中「未篡改」缓存，故探针显式 force=True。
#  加固：force 结果（篡改态 FAIL）**不写缓存**——若 pytest 收集/执行顺序异常
# 使 guard_not_shell 先于 exist 运行，篡改态结果写缓存会让 exist 命中缓存直接失败
# （pre-commit 偶发「splash __ghost_handler__ 缺失」根因，实证）。
_A_ONLY_CACHE = {}


def _run_a_only(force=False, ghost=None):
    """ghost＝幽灵注入参数（见 _ghost）；带 ghost 的运行恒不写缓存（同 force 的纪律）。"""
    if not force and ghost is None and "res" in _A_ONLY_CACHE:
        return _A_ONLY_CACHE["res"]
    res = _run("--a-only", *([ghost] if ghost else []))
    if not force and ghost is None:
        _A_ONLY_CACHE["res"] = res
    return res


def test_wxml_handlers_exist():
    """A 类守卫：页面 WXML 绑定的所有 handler 都有对应方法（A=0，防「点一下就崩」）。"""
    code, out = _run_a_only()
    assert code == 0, "WXML handler 存在性守卫 FAIL（存在 A 类缺失 handler）：\n" + out


def test_wxml_handlers_guard_not_shell():
    """守卫的守卫：给某页 WXML 注入一个不存在的 handler，--a-only 必 FAIL（防空壳）。

    2026-08-23：复用 test_wxml_handlers_exist 的 a-only 缓存，注入后 force 重跑。
    2026-10-11：注入不再写盘（改 `--ghost=` 内存注入，见 `_ghost`），故本文件对仓库
    只读、可进并行组；「红了但没点名」这条断言是新增的——原用例只看 rc，
    红在别处也会绿（空壳的一种）。
    """
    victim_rel = "pages/splash/splash"
    if not os.path.exists(os.path.join(ROOT, "miniprogram", victim_rel + ".wxml")):
        victim_rel = "pages/team/join"
    code, out = _run_a_only(force=True, ghost=_ghost(victim_rel, "__ghost_handler__"))
    assert code != 0, "注入缺失 handler 未被 A 类守卫拦下，守卫是空壳"
    assert "__ghost_handler__" in out, "红了但没点名注入的 handler（可能红在别处）：\n" + out


def test_node_probe_supports_require_esm():
    """防回潮（T3 根因锁）：wxml 守卫探测到的 node 必须支持 require(ESM)。

    2026-08-29 实证：tools/check_wxml_handlers.py::_node() 硬编码版本号白名单
    （"22.22.2"/"20.18.0"）与托管目录实名 `22.22.2-2` 不匹配 → 探测 miss 后静默回退
    系统 node 20.18.0 → 该版本不支持 require(ESM)，jsdom 依赖链
    html-encoding-sniffer → @exodus/bytes 抛 ERR_REQUIRE_ESM → L4 渲染守卫崩溃，
    pre-commit 恒定 1 红。修复改为扫描 versions/ 取最高版本；本用例锁住「探测结果
    具备 require ESM 能力」，防止日后再次静默降级到不支持的旧版 node。
    """
    if ROOT not in sys.path:
        sys.path.insert(0, ROOT)
    from tools.check_wxml_handlers import _node

    node = _node()
    assert os.path.exists(node), f"守卫探测到的 node 路径不存在：{node}"
    r = subprocess.run(
        [node, "-p", "process.features.require_module === true"],
        capture_output=True, text=True, timeout=60,
    )
    assert r.returncode == 0 and r.stdout.strip() == "true", (
        "守卫探测到的 node 不支持 require(ESM)（process.features.require_module != true），"
        "L4 渲染守卫会因 ERR_REQUIRE_ESM 崩溃：\n"
        f"node = {node}\n{r.stdout}{r.stderr}"
    )


def test_wxml_render_boundary():
    """L4 渲染边界守卫：simulate 渲染失败页必须登记 guards.yaml（带 expires）。"""
    code, out = _run()
    assert code == 0, "L4 渲染边界守卫 FAIL（有未登记豁免的渲染失败页）：\n" + out


def test_wxml_extra_scope_ratchet_not_shell():
    """R6 乙 的扩面自证：给**原先扫描范围外**的组件 WXML 塞一个缺失 handler ⇒ 必红。

    2026-10-02 实测：范围外面（components/**＋custom-tab-bar）共 109 处绑定、判定缺失 **0** 处，
    所以棘轮基线 `tests/wxml_extra_handlers_baseline.txt` 现为空表——效果即「A=0 直接扩到组件面」。
    本例钉的是「扩面真在执法」：不注入这一刀，谁也不知道脚本改的那半截有没有生效。

    2026-10-11：注入改 `--ghost=` 内存注入（见 `_ghost`），不再写盘。反向确认保留——
    不带注入再跑一次必须回绿，证明那一刀确实是红的因（而不是基线/缓存被污染）。
    """
    code, out = _run_a_only(force=True,
                            ghost=_ghost("components/s-action-sheet/index", "__ghost_extra__"))
    assert code != 0, "范围外组件塞入缺失 handler 未被拦下——R6 乙 的扩面是空壳"
    assert "__ghost_extra__" in out, "红了但没点名注入的 handler（可能红在别处）：\n" + out

    code2, out2 = _run_a_only(force=True)
    assert code2 == 0, "不带注入仍红 ⇒ 红在别处（扩面判定或基线被污染）：\n" + out2


if __name__ == "__main__":
    import pytest
    pytest.main([__file__, "-v"])