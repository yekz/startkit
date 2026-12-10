#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TEXT 列上的 JSON 判据必须脏值免疫（第二十批·疑点① P0 的固化守卫）。

存在理由＝一条真实污染链被当成环境噪声归档了三轮：
  · `roles.permissions` 是 TEXT 列（不是 JSON 列），库里躺一行非法 JSON 时，
    `JSON_CONTAINS(COALESCE(permissions, '[]'), JSON_QUOTE(?))` 直接抛
    ER_INVALID_JSON_TEXT_IN_PARAM（3141）。COALESCE 只兜 NULL，兜不住「有值但不是 JSON」，
    于是**同一连接上的每一笔权限查询**都 500，而报错文本不指向 permissions 列。
  · 第十九批把造脏行的通路（Japa 夹具往 TEXT 列写非 JSON）修净后，只剩「不再造新脏」，
    读侧仍会被库里任何来源的脏值炸——后台录入、历史迁移、手工修数据都还在写侧之外。

本守卫钉三面（全是静态读源码，不连库、不跑测试）：
  ① 权限点包含判定只有一枚实现＝`services/lib/grant-rows.ts::permContainsPredicate`，
     形态必须先过 `JSON_VALID`；两条消费腿（member-resolution／ApprovalFlowService）
     必须走它，禁再各抄一份裸 SQL。
  ② 全仓 `server/app/**` 不许出现「JSON 函数直接吃 COALESCE(<TEXT 列>)」的裸形态落在
     permissions 列上（零容忍）。
  ③ 其余 TEXT 列上的同类裸腿（任务可见性/完成态一族）按名册逐枚登记，双射执法：
     新增裸腿即红，收口一条必须删登记（否则报「名册项已不存在」）。名册只许缩不许涨。
"""
from __future__ import annotations

import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP_DIR = os.path.join(ROOT, "server", "app")
GRANT_ROWS = os.path.join("server", "app", "services", "lib", "grant-rows.ts")

# 裸形态＝JSON 函数的第一个实参直接是 COALESCE(<列>, '[]')，没有 JSON_VALID 前置。
BARE_RE = re.compile(r"JSON_(?:CONTAINS|LENGTH|EXTRACT)\(\s*COALESCE\(")
# 免疫形态的标志：同一行（或拼接的相邻行片段）里有 JSON_VALID 兜底。
GUARDED_RE = re.compile(r"JSON_VALID\s*\(")


def _ts_files():
    for dirpath, dirnames, filenames in os.walk(APP_DIR):
        dirnames[:] = [d for d in dirnames if d not in ("node_modules",)]
        for name in filenames:
            if name.endswith(".ts"):
                yield os.path.relpath(os.path.join(dirpath, name), ROOT).replace(os.sep, "/")


def bare_json_legs(text: str):
    """返回源码文本里的裸 JSON 判据行（已注释行不算，免疫形态不算）。

    纯函数——反证用例直接喂字符串，禁落盘（沙箱内 `os.remove` 会被静默吞掉留残留件连坐门禁）。
    """
    hits = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith(("//", "*", "/*")):
            continue
        if not BARE_RE.search(line):
            continue
        if GUARDED_RE.search(line):
            continue
        hits.append(line)
    return hits


def _scan():
    """file → 该文件里的裸腿行列表（排除谓词单源件本身）。"""
    out = {}
    for rel in _ts_files():
        if rel == GRANT_ROWS:
            continue
        with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
            hits = bare_json_legs(fh.read())
        if hits:
            out[rel] = hits
    return out


# ── ③ 名册：仍未收口的 TEXT 列裸腿（任务域 assignee_ids／completed_by）────────────────
# 每枚 = (文件, 行内锚点片段, 应命中枚数)。锚点写**行内文本**不写行号——行号会随上方增删漂移。
# 登记原因＝这六枚与 roles.permissions 同缺陷类（text 列 + JSON 函数吃 COALESCE），
#   但不在本次授权面（老板点名的五枚疑点）内，按在册纪律只登记不擅动；收口一条删一条。
# 承载位＝`services/lib/task-visibility.ts`（第四期审计 DP-01-A：四枚谓词从列表函数体内
#   提为单源件）。七枚并成六枚＝「旧列单负责人腿」的 id 形与 uid 形同归 matchLegacyAssignee，
#   SQL 文本一字未动，只是两处调用点共用一条腿——脏值免疫面仍未收口，故仍逐枚在册。
BARE_LEG_ROSTER = {
    "server/app/services/lib/task-visibility.ts": [
        ("COALESCE(JSON_CONTAINS(COALESCE(${col}, '[]')", 1),
        ('= 0").where(\'assignee_id\', id)', 1),
        ("assignee_ids, '[]')) > 0", 1),
        ("OR (JSON_LENGTH(COALESCE(assignee_ids", 1),
        ("completed_by, '[]'), assignee_ids)", 1),
        ("completed_by, '[]'), CAST(assignee_id AS JSON)", 1),
    ],
}


def test_predicate_single_source_is_dirty_immune():
    """权限点包含判定的单源必须存在，且形态必须是 JSON_VALID 兜底那一版。"""
    src = open(os.path.join(ROOT, GRANT_ROWS), encoding="utf-8").read()
    m = re.search(r"export function permContainsPredicate\([^\)]*\)[^\{]*\{(.*?)\n\}", src, re.S)
    assert m, "grant-rows.ts 里没有 permContainsPredicate＝权限包含判定失去单源"
    body = m.group(1)
    assert "JSON_VALID" in body, "谓词必须先过 JSON_VALID，否则库里一枚脏行炸全库权限查询"
    assert "JSON_CONTAINS" in body, "谓词必须做包含判定（只留 JSON_VALID 等于没判）"
    assert not BARE_RE.search(body.replace("\n", " ")), (
        "谓词内部不许出现「JSON 函数直接吃 COALESCE(<列>)」的裸形态")
    # 非法 JSON 必须落到「不含」而不是抛：ELSE 分支给一枚空数组字面量
    assert re.search(r"ELSE\s*'(\[\])'\s*END", body), (
        "CASE 的 ELSE 分支必须是 '[]'——脏行按「不含该权限点」处理，禁让它参与包含判定")


def test_permission_legs_consume_the_predicate():
    """两条鉴权腿必须走单源谓词，禁再手抄 SQL（手抄＝下一轮语义演进漏改的那一处）。"""
    consumers = (
        "server/app/services/member-resolution.ts",
        "server/app/services/ApprovalFlowService.ts",
    )
    for rel in consumers:
        src = open(os.path.join(ROOT, rel), encoding="utf-8").read()
        assert "from './lib/grant-rows.js'" in src or 'from "./lib/grant-rows.js"' in src or \
               "grant-rows.js" in src, "%s 未引用单源谓词件" % rel
        assert re.search(r"permContainsPredicate\s*\(", src), \
            "%s 未调用 permContainsPredicate＝权限腿回到手抄裸 SQL" % rel
        assert not BARE_RE.search(src), "%s 仍手抄裸 JSON_CONTAINS/LENGTH 腿" % rel


def test_permissions_column_has_no_bare_leg():
    """② permissions 列零容忍：全仓不许有直接吃 COALESCE(permissions) 的 JSON 函数。"""
    offenders = []
    for rel in _ts_files():
        with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
            for line in bare_json_legs(fh.read()):
                if "permissions" in line:
                    offenders.append("%s: %s" % (rel, line.strip()))
    assert not offenders, (
        "发现 permissions 列上的裸 JSON 判据（一枚非法 JSON 即全库权限查询 500）：%s" % offenders)


def test_bare_leg_roster_is_bijective():
    """③ 其余 TEXT 列裸腿必须与名册逐枚对齐：新增即红，收口必删登记。"""
    scanned = _scan()
    total_expected = sum(n for entries in BARE_LEG_ROSTER.values() for _, n in entries)
    total_actual = sum(len(h) for h in scanned.values())
    extra = []
    missing = []
    for rel, entries in BARE_LEG_ROSTER.items():
        lines = scanned.get(rel, [])
        for anchor, count in entries:
            got = sum(1 for line in lines if anchor in line)
            if got != count:
                missing.append("%s 锚点 %r 应命中 %d 枚，实得 %d 枚" % (rel, anchor, count, got))
    for rel, lines in scanned.items():
        anchors = [a for a, _ in BARE_LEG_ROSTER.get(rel, [])]
        for line in lines:
            if not any(a in line for a in anchors):
                extra.append("%s: %s" % (rel, line.strip()))
    assert not extra, "出现名册外的裸 JSON 判据腿（新增即红，要么收口成免疫形态，要么按③登记并说明）：%s" % extra
    assert not missing, "名册项与现册对不上（已收口的直接删登记，禁留死锚点）：%s" % missing
    assert total_actual == total_expected, (
        "裸腿总数变了：现册 %d ≠ 名册 %d" % (total_actual, total_expected))
    assert total_expected > 0, "名册空转——TaskService 那三枚若已收口，删本条目标并同步删名册"


def test_write_side_gate_uses_the_canon_perm_list():
    """写侧：值域闸的参照面必须是 canon 生成物，控制器 create／update 两腿都必过闸。"""
    v = open(os.path.join(ROOT, "server", "app", "validators", "roles.ts"), encoding="utf-8").read()
    assert re.search(r"import\s*\{[^}]*ALL_PERMS[^}]*\}\s*from\s*['\"][^'\"]*canon-rbac", v), (
        "权限点值域没引用 canon-rbac 生成物＝手抄清单，canon 加权限点时闸会漏收新值")
    assert "export function assertPermValues" in v, "assertPermValues 失去导出＝写侧闸被摘"
    c = open(os.path.join(ROOT, "server", "app", "controllers", "RolesController.ts"), encoding="utf-8").read()
    assert c.count("assertPermValues(") >= 2, (
        "角色写面只有 create 或 update 单腿过闸（另一腿仍可落非法 JSON）")


def test_guard_itself_catches_a_bare_leg():
    """反证：扫描函数必须真能判红裸形态，且不误判免疫形态与注释行。"""
    sample = "\n".join([
        "  const a = `COALESCE(JSON_CONTAINS(COALESCE(permissions, '[]'), JSON_QUOTE(?)), 0)`",
        "  // 注释里提到 JSON_CONTAINS(COALESCE(x, '[]')) 不算命中",
        "  const b = \"CASE WHEN JSON_VALID(COALESCE(permissions, '[]')) THEN 1 ELSE 0 END\"",
    ])
    hits = bare_json_legs(sample)
    assert len(hits) == 1, "反证失效：裸形态应命中 1 枚，实得 %d 枚" % len(hits)
    assert "permissions" in hits[0]
