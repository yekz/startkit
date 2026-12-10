# -*- coding: utf-8 -*-
"""种子 fixture 契约守卫（A+B 任务 · 2026-08-22）。

为什么存在：
    此前 tests/miniprogram/*.test.js 里 324 处 db.seed('test_X', [{手写字面量}]) 全是写死的
    模拟数据——canon 改了字段/加集合，这些字面量不会红，只会静默测旧世界。
    现 fixture 经 tests/miniprogram/fixtures/canon-fixture.js 的 makeRecord/seedCanon 工厂
    从 canon 动态生成；本测试是这个「强制走工厂」机制的**持续守卫**：

守卫项：
  S1（硬断言）：扫描 tests/miniprogram/*.test.js 所有裸 db.seed('test_X', <字面量>) 调用，
      ① 集合名（去 test_ 前缀）必须在 canon.collections 里有定义，否则红（拼写/僵尸集合）；
      ② 字面量对象的顶层键名必须在 canon 该集合字段里有定义（或 == '_id' SDK 系统字段），
         否则红（手填了 canon 外字段 → 写死过时风险）。
      注：seedCanon(db, 'X', [...]) / db.seed('test_roles', BUILTIN_ROLES.map(...)) 这类
          非裸字面量调用不在 S1 范围（工厂已保证结构；roles 走 RBAC 内置表）。
  S2（硬断言·防空壳）：临时注入一处裸字面量 seed（含 canon 不存在的字段键）→ 必须红；
      还原后必须绿。

依赖：canon-schema.generated.json（由 tools/gen_schema_js.py 从 canon 生成，进 git 跟踪）。
"""
import json
import os
import re
import shutil
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCHEMA_PATH = os.path.join(ROOT, "server", "app", "services", "lib", "canon-schema.generated.json")
MINI = os.path.join(ROOT, "tests", "miniprogram")

# 导致本模块**每一条用例静默空转两周**而全量只报 2 skipped。加载失败必须响亮报错。
with open(SCHEMA_PATH, encoding="utf-8", newline="") as _f:
    SCHEMA = json.load(_f)
COLLECTIONS = SCHEMA["collections"]
ENUMS = SCHEMA["enums"]


# 匹配裸字面量 db.seed：db.seed('test_X', 其后紧跟 { 或 [
SEED_RE = re.compile(r"db\.seed\(\s*['\"]([^'\"]+)['\"]\s*,\s*([\[{])")


def _extract_top_keys(text, start):
    """从 start（指向 [ 或 {）起，括号匹配到闭括号，返回顶层键名列表。

    仅取顶层键（不递归嵌套对象）。支持 { 与 [ 两种起始。
    """
    assert text[start] in "[{", "起始字符应为 [ 或 {（括号匹配起点）"
    open_ch = text[start]
    close_ch = "}" if open_ch == "{" else "]"
    depth = 0
    i = start
    n = len(text)
    keys = []
    # 提取 "key": 或 'key': 模式（顶层，depth==1）
    key_re = re.compile(r"""([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s""")
    while i < n:
        c = text[i]
        if c in "[{":
            depth += 1
        elif c in "]}":
            depth -= 1
            if depth == 0:
                break
        elif c == '"' or c == "'":
            # 跳过字符串内容（避免键名内括号干扰）
            quote = c
            j = i + 1
            while j < n and text[j] != quote:
                if text[j] == "\\":
                    j += 1
                j += 1
            i = j + 1
            continue
        i += 1
    # 在 [start..i] 区间提取顶层键（depth 在解析时已维护，这里重扫一次）
    seg = text[start:i + 1]
    depth = 0
    pos = 0
    while pos < len(seg):
        c = seg[pos]
        if c in "[{":
            depth += 1
        elif c in "]}":
            depth -= 1
        elif c == '"' or c == "'":
            quote = c
            qend = seg.find(quote, pos + 1)
            if qend == -1:
                break
            # 若紧跟 : 且 depth==1 → 是键
            after = seg[qend + 1:].lstrip()
            if depth == 1 and after.startswith(":"):
                keys.append(seg[pos + 1:qend])
            pos = qend + 1
            continue
        pos += 1
    return keys


def _scan_violations():
    """返回 [(file, line, reason)] 列表。"""
    violations = []
    for fn in sorted(os.listdir(MINI)):
        if not (fn.endswith(".test.js") or fn.endswith(".js")):
            continue
        if fn == "canon-fixture.js":
            continue
        fp = os.path.join(MINI, fn)
        with open(fp, encoding="utf-8", newline="") as f:
            src = f.read()
        for m in SEED_RE.finditer(src):
            coll_literal = m.group(1)          # e.g. test_expenses
            open_ch = m.group(2)
            if not coll_literal.startswith("test_"):
                continue
            real = coll_literal[len("test_"):]
            # 集合必须存在
            if real not in COLLECTIONS:
                line = src[:m.start()].count("\n") + 1
                violations.append((fn, line, "集合 '{}' 不在 canon 定义（拼写/僵尸集合？）".format(real)))
                continue
            # 提取顶层键
            keys = _extract_top_keys(src, m.start() + len(m.group(0)) - 1)
            canon_fields = {f["name"] for f in COLLECTIONS[real]["fields"]}
            for k in keys:
                if k == "_id":
                    continue
                if k not in canon_fields:
                    line = src[:m.start()].count("\n") + 1
                    violations.append((fn, line,
                                       "集合 '{}' 的字段 '{}' 不在 canon 定义（手填了 canon 外字段？）".format(real, k)))
    return violations


def test_seed_must_reference_canon_fields():
    """S1：所有裸 db.seed 的集合名 + 字段键名必须在 canon 里有定义。"""
    v = _scan_violations()
    if v:
        msg = "; ".join(["%s:%d %s" % (fn, ln, r) for fn, ln, r in v])
        pytest.fail("发现 %d 处裸 db.seed 引用 canon 外结构：%s" % (len(v), msg))


def test_seed_catches_stale_literal(tmp_path, monkeypatch):
    """S2 守卫的守卫：注入裸字面量 seed（含 canon 外字段）必须被拦下。

    篡改落点＝tmp_path 副本（复制 MINI 顶层 .js 全量，与 _scan_violations 的 listdir 面一致）：
    本用例对仓库跟踪文件只读。
    """
    mini = tmp_path / "miniprogram"
    mini.mkdir()
    for fn in os.listdir(MINI):
        if fn.endswith(".test.js") or fn.endswith(".js"):
            shutil.copy2(os.path.join(MINI, fn), str(mini / fn))
    monkeypatch.setattr(sys.modules[__name__], "MINI", str(mini))
    target = str(mini / "page-driven-task.test.js")
    with open(target, encoding="utf-8", newline="") as f:
        src = f.read()
    # 注入一处 canon 不存在的集合 + 字段
    injected = (
        "\nfunction __seed_guard_probe(db){ db.seed('test_zombie_coll', "
        "[{ _id:'z1', not_a_canon_field: 1, another_ghost: 2 }]); }\n"
    )
    with open(target, "w", encoding="utf-8", newline="") as f:
        f.write(src + injected)
    v = _scan_violations()
    assert v, "S2 守卫未识别注入的 canon 外裸字面量 seed —— 守卫是空壳"
    with open(target, "w", encoding="utf-8", newline="") as f:
        f.write(src)
    # 还原后必须无违规（确认 S2 没误伤正常文件）
    assert not _scan_violations(), "S2 还原后仍有误报 —— 守卫不可用"
