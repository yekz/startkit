# -*- coding: utf-8 -*-
"""任务域可见性谓词单源守卫（2026-10-18 批 WB52 · 第四期审计 DP-01-A）。

存在理由（真实代价，非假想）：
  「谁能在任务列表里看到这条任务」的权威表达原本是 `TaskService.listInstances()` 函数体内的
  四枚闭包 `const`（`hasJsonId` / `FOLLOWER_EXISTS` / `matchAssignee` / `COMPLETED_EXPR`）。
  闭包常量不可 import、不可单测 ⇒ 第二条读 `task_instances` 的路径（`ask-context` 的 App 层
  可见性、`PunchListener` 的收件人判定）拿不到同一份口径，只能各写各的。DP-01 判据①点名的
  正是这件事；同族先例＝`lib/handover-submitter.ts::HANDOVER_SUBMITTER_EXISTS`（谓词进 lib、
  调用方 import）。
  〔2026-10-25 平台化·follow 域删除〕原五枚里的 `FOLLOWER_EXISTS`（关注人反查子句）随
  `entity_follows` 整域下线移除（乙案＝删关注产品面、留主题偏好），现为四枚 API ／三枚指纹。
  守卫口径同步收窄，但**新增一条反向钉**：承载位不许再出现 `FOLLOWER_EXISTS`／`entity_follows`
  字样——删域后残留该子句＝谓词指向已 drop 的表，绑参当场炸。

判据（全部静态读源码，不连库、不跑测试）：
  G-TV-1  承载位在册：`services/lib/task-visibility.ts` 导出四枚 API ＋ 一枚最小方法面接口，
          且只出 SQL 片段／子句构造器（不 import 模型、不查库）。
  G-TV-2  消费面锁：`TaskService.ts` 必须 import 承载位，且不得再内联定义这四枚符号
          （内联＝谓词回到函数体，单源失效）。
  G-TV-3  禁第二份实现：`server/app/**` 里除承载位外，不得再出现三枚谓词的 SQL 指纹片段。
  G-TV-4  SQL 文本逐字节钉：三枚模板的占位符枚数与关键子句锁定，防「搬家时顺手改语义」。
  G-TV-5  名册同锚：`tests/test_grant_json_predicate.py` 的 `BARE_LEG_ROSTER` 文件键必须指向
          承载位（裸腿搬家而名册没跟着改＝登记项指向空文件，双射执法当场失去对象）。
  G-TV-6  自带算式自证：内联形态／第二份指纹／改占位符三种反例喂给同一套判据必须报红，
          合法形态不误伤（纯字符串入参，禁落盘——沙箱内 `os.remove` 会被静默吞掉留残留件连坐门禁）。

运行：python3 -m pytest tests/test_task_visibility_single_source.py -q
"""
from __future__ import annotations

import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP_DIR = os.path.join(ROOT, "server", "app")

LIB_REL = "server/app/services/lib/task-visibility.ts"
CONSUMER_REL = "server/app/services/TaskService.ts"
ROSTER_GUARD_REL = "tests/test_grant_json_predicate.py"

# 见上：四枚 API（interface 单列，它不是 export const）
LIB_API = ("hasJsonId", "matchLegacyAssignee", "matchAssignee", "COMPLETED_EXPR")

# 承载位里不许出现的形态：查库／引模型（谓词条只做文本拼装）
LIB_FORBIDDEN = (
    re.compile(r"\bawait\b"),
    re.compile(r"^import\s+\w+\s+from\s+['\"]\.\./\.\./models/", re.M),
    re.compile(r"@adonisjs/lucid/services/db"),
)

# 函数体内内联定义（G-TV-2 的判据面）——承载位之外出现即「单源失效」
INLINE_DEF = re.compile(
    r"^\s*(?:const|let|var)\s+(%s)\s*[:=]" % "|".join(LIB_API)
    + r"|^\s*interface\s+TaskFilterClause\b",
    re.M,
)

# 三枚谓词的 SQL 指纹（G-TV-3）＝第二份实现的取证锚点
FINGERPRINTS = {
#   其 entity_follows 反查形态本批后全仓应无第二份实现，故不再需要指纹盯。
    "会签完成态判定": "COALESCE(JSON_CONTAINS(COALESCE(completed_by, '[]')",
    "JSON 成员判定": "COALESCE(JSON_CONTAINS(COALESCE(${col}, '[]')",
    "旧列单负责人回退腿": "JSON_LENGTH(COALESCE(assignee_ids, '[]')) = 0",
}


def _read(rel: str) -> str:
    with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
        return fh.read()


def _app_ts_files():
    for dirpath, dirnames, filenames in os.walk(APP_DIR):
        dirnames[:] = [d for d in dirnames if d != "node_modules"]
        for name in filenames:
            if name.endswith(".ts"):
                yield os.path.relpath(os.path.join(dirpath, name), ROOT).replace(os.sep, "/")


def inline_defs(text: str):
    """返回文本里的内联定义符号名（承载位之外的命中＝判红）。"""
    return [m.group(1) or "TaskFilterClause" for m in INLINE_DEF.finditer(text) if not m.group(0).startswith("export")]


def fingerprint_hits(text: str, skip_comment: bool = True):
    """返回命中的指纹名（注释行不算——注释是说明，不是第二份实现）。"""
    out = []
    for line in text.splitlines():
        stripped = line.strip()
        if skip_comment and stripped.startswith(("//", "*", "/*")):
            continue
        for label, needle in FINGERPRINTS.items():
            if needle in line and label not in out:
                out.append(label)
    return out


def template_body(text: str, name: str) -> str:
    """取 `export const <name> = `...`` 的模板内容（不含反引号）。"""
    m = re.search(r"export const %s = `(.*?)`" % name, text, re.S)
    assert m, "承载位里没有 %s 模板＝单源件缺件" % name
    return m.group(1)


def code_only(text: str) -> str:
    """剥掉注释行（沿用 `fingerprint_hits` 的口径：注释是说明，不是实现／不是残留子句）。"""
    return "\n".join(
        ln for ln in text.splitlines() if not ln.strip().startswith(("//", "*", "/*"))
    )


def hasjsonid_body(text: str) -> str:
    """取 `hasJsonId` 箭头函数体的模板内容（G-TV-4 与 G-TV-6③共用同一把尺，禁各写一份取文）。

    〔2026-10-25〕原 G-TV-6③ 拿已退役的 `FOLLOWER_EXISTS` 当反证样本；FOLLOWER_EXISTS 随
    关注面下线后承载位已无此模板，`template_body(src, 'FOLLOWER_EXISTS')` 会直接 assert 失败
    ⇒ 反证样本换成仍在册的 `hasJsonId`，且取文函数与 G-TV-4 收敛为同一枚（防两处各改一套）。
    """
    m = re.search(r"export const hasJsonId = \(col: string\) =>\s*\n?\s*`(.*?)`", text)
    assert m, "hasJsonId 的模板失去导出形态"
    return m.group(1)


def test_lib_carries_the_predicates():
    """G-TV-1 承载位在册且形状合规（只出片段，不查库）。"""
    src = _read(LIB_REL)
    for api in LIB_API:
        assert re.search(r"^export (?:const|function) %s\b" % api, src, re.M), \
            "%s 未从 %s 导出＝可见性谓词失去单源承载位" % (api, LIB_REL)
    assert re.search(r"^export interface TaskFilterClause\b", src, re.M), \
        "TaskFilterClause 未导出＝消费方只能各写一份最小方法面垫片"
    for rx in LIB_FORBIDDEN:
        assert not rx.search(src), "承载位出现查库／引模型形态（%s）＝谓词条不该有运行时依赖" % rx.pattern


def test_consumer_imports_the_lib():
    """G-TV-2 TaskService 必须 import 承载位、且不再内联这四枚。"""
    src = _read(CONSUMER_REL)
    assert "from './lib/task-visibility.js'" in src, \
        "TaskService 未引用单源件＝判据副本已回滚到消费方本地"
    for api in LIB_API:
        assert re.search(r"\b%s\b" % api, src), "TaskService 不再消费 %s＝谓词调用点被摘，名册与守卫需重算" % api
    offenders = inline_defs(src)
    assert not offenders, "TaskService 内联定义了可见性谓词 %s＝DP-01-A 被回退" % offenders


def test_no_second_implementation_in_app():
    """G-TV-3 全仓 server/app 除承载位外不许出现第二份 SQL 指纹。"""
    offenders = []
    for rel in _app_ts_files():
        if rel == LIB_REL:
            continue
        hits = fingerprint_hits(_read(rel))
        if hits:
            offenders.append("%s: %s" % (rel, hits))
    assert not offenders, "出现第二份任务可见性 SQL 实现（各写各的＝口径漂移的来源）：%s" % offenders


def test_sql_text_is_pinned():
    """G-TV-4 模板文本逐字节钉：占位符枚数与关键子句不许随搬家变动。"""
    src = _read(LIB_REL)
    #   （留下＝谓词指向 283 号迁移已 drop 的表，绑参当场炸）。沿注释豁免口径只看代码行：
    code = code_only(src)
    assert "FOLLOWER_EXISTS" not in code and "entity_follows" not in code, \
        "承载位残留关注人反查子句＝entity_follows 已随 283 号迁移下线，谓词会指向不存在的表"
    # 完成态腿：两枚分支（全签／旧列单负责人）＋ completed_at
    comp = template_body(src, "COMPLETED_EXPR")
    assert comp.count("?") == 0, "COMPLETED_EXPR 不该有占位符（值全来自列本身）"
    assert "completed_at IS NOT NULL" in comp and "mode = 1" in comp, \
        "完成态判据本体动了（completed_at 已置 OR 会签全员签署）"
    assert comp.count("JSON_CONTAINS") == 2 and comp.count("JSON_LENGTH") == 2, \
        "完成态的两分支结构变了（会签全员／旧列单负责人各一枚 JSON_LENGTH 空判 + 一枚 JSON_CONTAINS 签署判）"
    # JSON 成员判定：模板入参列名 + 一枚 ?
    body = hasjsonid_body(src)
    assert "${col}" in body and body.count("?") == 1 and body.startswith("COALESCE(JSON_CONTAINS("), \
        "hasJsonId 形态变了（COALESCE 兜 NULL + CAST(? AS JSON) + 等值 1）"
    # 旧列回退腿：空数组判长 + 旧列相等（两枚绑在同一条腿上，缺一即漏掉存量单负责人任务）
    legacy_leg = 'b.whereRaw("JSON_LENGTH(COALESCE(assignee_ids, \'[]\')) = 0").where(\'assignee_id\', id)'
    assert legacy_leg in src, "旧列单负责人回退腿文本变了（assignee_ids 为空数组时回退 assignee_id 相等）"


def test_roster_points_at_the_carrier():
    """G-TV-5 裸腿名册的文件键必须跟着搬到承载位。"""
    guard = _read(ROSTER_GUARD_REL)
    m = re.search(r"BARE_LEG_ROSTER = \{(.*?)\n\}", guard, re.S)
    assert m, "裸 JSON 判据名册（test_grant_json_predicate ③）读不到＝对账对象消失"
    block = m.group(1)
    assert '"%s"' % LIB_REL in block, \
        "名册仍指向旧承载位：裸腿已搬到 %s，登记不跟着改＝双射执法失去对象" % LIB_REL
    assert "server/app/services/TaskService.ts" not in block, \
        "名册里仍留 TaskService 条目＝该文件已无裸腿，禁留死锚点"


def test_guard_itself_catches_the_three_regressions():
    """G-TV-6 反证：三种回退形态喂给同一套判据必须报红，合法形态不误伤。"""
    legit = _read(LIB_REL)
    assert inline_defs("\n".join("export const %s = 1" % a for a in LIB_API)) == [], \
        "反证失效：export 形态被误判为内联定义"
    assert set(fingerprint_hits(legit)) == set(FINGERPRINTS), \
        "自证前提失真：承载位自身应命中全部三枚指纹（实得 %s）" % fingerprint_hits(legit)
    # ① 内联回退
    inlined = inline_defs("  const COMPLETED_EXPR = `(...)`\n  interface TaskFilterClause {\n  }\n")
    assert "COMPLETED_EXPR" in inlined and "TaskFilterClause" in inlined, \
        "反证失效：函数体内内联定义没被判红"
    # ② 第二份实现
    #   换样本不改判据：`fingerprint_hits` 仍是同一把尺，只是喂进去的回退形态换一种。
    dup = fingerprint_hits(
        "  const q = `WHERE COALESCE(JSON_CONTAINS(COALESCE(completed_by, '[]'), assignee_ids), 0) = 1`"
    )
    assert dup == ["会签完成态判定"], "反证失效：手抄的完成态指纹没被判红（实得 %s）" % dup
    # 注释行不误伤（说明性引用不是第二份实现）
    assert fingerprint_hits(
        "  // 完成态走 COALESCE(JSON_CONTAINS(COALESCE(completed_by, '[]'), assignee_ids), 0) = 1"
    ) == [], "反证失效：注释里的说明被判成第二份实现"
    one_leg = (
        "export const hasJsonId = (col: string) =>\n"
        "    `COALESCE(JSON_CONTAINS(COALESCE(${col}, '[]'), CAST(? AS JSON)), 0) = 1 AND ? = 1`"
    )
    body = hasjsonid_body(one_leg)
    assert body.count("?") == 2, "反证前提失真：模板取文应如实反映占位符枚数（实得 %d）" % body.count("?")
    # 反证的落点：多出来那枚 ? ＝调用方绑参错位，G-TV-4 的钉子必须把它挡住
    assert body.count("?") != 1, "反证失效：占位符枚数被顺手改动却没被 G-TV-4 的钉子判红"
