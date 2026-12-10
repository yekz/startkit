# -*- coding: utf-8 -*-
r"""wxml 守卫测试库「先登记、后建库」不变量守卫（2026-09-20 建）。

它守的是什么：`tools/check_wxml_handlers.py::_prepare_test_db` 建的是随机名库
`test_wxml_<hex>`，而并发侧两套孤儿清理（`server/tests/bootstrap.ts` ③.2 /
`scripts/run-miniprogram-tests.sh` `_mp_reg`）按 `SHOW DATABASES LIKE 'test\_%'` 扫描——
**该模式同样命中 `test_wxml_*`**，且对「查不到登记行」的库一律 DROP。原实现先
`CREATE DATABASE` 再起子进程登记，两步之间有 ~1s 窗口，刚建的库被判成无主孤儿清掉，
随后 `migration:run` 报 `Unknown database 'test_wxml_*'`——表现为**随机假红、单独重跑必绿**
（2026-09-14 首次实证、2026-09-16 同根因复现）。

2026-09-16 的顺序修正（先登记后建库 + 登记失败即抛不建库）已消除该窗口，但**只活在代码注释里**：
谁把两步顺序改回去、或把登记失败退回「静默不阻塞」，全套守卫不会有任何反应，直到下一次
门禁随机假红才发现。本守卫把这条不变量钉死。

闸门（解析函数源码文本，不跑真库——真竞态不可复现测试，能测的是「不变量不被改回去」）：
  G1 顺序：登记语句必须出现在建 `test_wxml_*` 库的语句之前。
  G2 登记失败必阻断：登记脚本的 catch 必须非零退出，且 Python 侧登记失败必须抛错、不继续建库。
  G3 重建白名单护栏：建库脚本必须仍拒绝对非 `test_wxml_` 库动手（防「顺手放宽」把护栏改成裸重建）。
  G4 反向对照（防空壳恒真）：喂回旧顺序 / 去掉抛错 / catch 改 exit(0) 三种破损源码，逐条必须指名红。
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "tools", "check_wxml_handlers.py")

MARK_REGISTER = "INSERT INTO test_run_registry.test_runs"
MARK_CREATE = "CREATE DATABASE `' + DB_DATABASE"
MARK_RAISE = "wxml 守卫登记测试库失败"
MARK_WHITELIST = "拒绝重建非白名单库"


def _func_src(text, name="_prepare_test_db"):
    m = re.search(r"def " + re.escape(name) + r"\(.*?(?=\ndef )", text, re.S)
    return m.group(0) if m else ""


def _block(fn, var):
    """取出 var 指向的三引号脚本常量正文（取不到返回空串）。"""
    m = re.search(re.escape(var) + r"\s*=\s*r?\"\"\"(.*?)\"\"\"", fn, re.S)
    return m.group(1) if m else ""


def _violations(fn):
    """返回该函数违反不变量的说明列表（空 = 合规）。"""
    v = []
    if not fn:
        return ["解析不到 _prepare_test_db 函数体（守卫将恒真）"]

    p_reg, p_create = fn.find(MARK_REGISTER), fn.find(MARK_CREATE)
    if p_reg < 0:
        v.append("找不到测试库登记语句（" + MARK_REGISTER + "）——登记步骤被删则孤儿清理必误删本库")
    if p_create < 0:
        v.append("找不到测试库建库语句（" + MARK_CREATE + "）——扫描面失效")
    if p_reg >= 0 and p_create >= 0 and p_create < p_reg:
        v.append("建库语句排在登记语句之前：CREATE DATABASE 与登记之间存在窗口，"
                 "并发孤儿清理（SHOW DATABASES LIKE 'test\\_%'）会把刚建的库判为无主孤儿 DROP")

    reg_script = _block(fn, "register_script")
    if not reg_script:
        v.append("解析不到 register_script 脚本正文（G2 将恒真）")
    else:
        if "process.exit(1)" not in reg_script:
            v.append("登记脚本失败路径不再非零退出：登记失败必须让调用方知道")
        if re.search(r"process\.exit\(0\)", reg_script):
            v.append("登记脚本里出现 process.exit(0)：辅助步骤静默吞错 = 无登记行的库照样被建出来")
    if fn.find(MARK_RAISE) < p_reg:
        v.append("Python 侧未在登记返回码非零时抛错阻断（登记失败仍继续建库即回到原竞态）")

    if MARK_WHITELIST not in _block(fn, "create_script"):
        v.append("建库脚本丢了「拒绝重建非白名单库」护栏（随机名库一旦放宽即可能重建开发库）")
    return v


def _mutate(fn, *pairs):
    out = fn
    for old, new in pairs:
        assert old in out, "变异锚点不存在，变异自证在空转：" + old[:40]
        out = out.replace(old, new, 1)
    return out


# --------------------------------------------------------------------------
# 真实源码：必须零违规

def test_g1_g3_real_source_is_compliant():
    text = open(SRC, encoding="utf-8").read()
    fn = _func_src(text)
    assert fn, "解析不到 tools/check_wxml_handlers.py::_prepare_test_db"
    assert not _violations(fn), "wxml 测试库不变量被改坏：\n" + "\n".join("  - " + x for x in _violations(fn))


# --------------------------------------------------------------------------
# G4 反向对照（三种破损逐条指名，防恒真）

def test_g4_old_order_catches_violation():
    """旧实现顺序（先建库、后登记）必须判红——本守卫存在的唯一理由。"""
    fn = _func_src(open(SRC, encoding="utf-8").read())
    p_reg, p_create = fn.find(MARK_REGISTER), fn.find(MARK_CREATE)
    reg_head = fn.rindex("register_script", 0, p_reg)
    create_head = fn.rindex("create_script", 0, p_create)
    # 把登记块整体挪到建库块之后 = 还原  之前的顺序
    swapped = (fn[:reg_head] + fn[create_head:].split("\n\n", 1)[0] + "\n\n"
               + fn[reg_head:create_head] + "\n\n" + fn[create_head:].split("\n\n", 1)[1])
    hits = _violations(_mutate(swapped, (MARK_RAISE, MARK_RAISE)))
    assert any("建库语句排在登记语句之前" in h or "登记语句" in h for h in hits), \
        "把顺序改回旧实现，守卫却无反应（恒真空壳）"


def test_g4_silent_register_failure_catches_violation():
    fn = _func_src(open(SRC, encoding="utf-8").read())
    hits = _violations(_mutate(fn, ("' + e.message); process.exit(1) })", "' + e.message) })")))
    assert any("非零退出" in h for h in hits), "登记脚本 catch 被换成不退出，守卫无反应"
    hits = _violations(_mutate(fn, ('process.exit(1) })\n"""', 'process.exit(0) })\n"""')))
    assert any("process.exit(0)" in h for h in hits), "登记失败改回静默 exit(0)，守卫无反应"


def test_g4_missing_raise_and_lost_whitelist_guard_catch_violation():
    fn = _func_src(open(SRC, encoding="utf-8").read())
    assert any("抛错阻断" in h for h in _violations(_mutate(fn, (MARK_RAISE, "MARK_RAISE_ABSENT")))), \
        "删掉登记失败的抛错文案，守卫无反应"
    assert any("白名单" in h for h in _violations(_mutate(fn, (MARK_WHITELIST, "已放宽")))), \
        "建库脚本的白名单护栏被摘，守卫无反应"


# --------------------------------------------------------------------------
# 触发面登记（新守卫必须进裁剪映射，否则改守卫时它被跳过 = 白加）

def test_registered_in_pytest_scope():
    import sys
    sys.path.insert(0, os.path.join(ROOT, "scripts", "git-hooks"))
    import pytest_scope as ps
    mapped = ps.TOOLS_TESTS.get("tools/check_wxml_handlers.py", "")
    assert "test_wxml_testdb_guard.py" in mapped.split(), (
        "本守卫未登记进 pytest_scope.TOOLS_TESTS['tools/check_wxml_handlers.py']"
        " → 改守卫时裁剪集不含它，等于形同虚设")
