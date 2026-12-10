# -*- coding: utf-8 -*-
"""ARCH-08 禁 fixture 裸字面量守卫（tests/miniprogram/ 必须从 fixtures/ids.js 引用）。

背景（审计 §2.3）：tests/miniprogram/ 全 83 文件硬编码 fixture id（st_1/st_2 2073 次、
u_* 344 次、店铺名「店铺A/B」31 文件）。ARCH-08 落地后：共享常量模块
`tests/miniprogram/fixtures/ids.js` 成为世界 id 唯一事实源，本守卫**禁止裸字面量回潮**。

判定口径（与 SSOT/L2 扫描器同族，注释剥离复用 gen_coverage_matrix._strip_comments）：
  1. 被禁字面量 = fixtures/ids.js 导出的全部值（正则提取，单一来源——新增世界常量
     即自动禁其裸字面量）。主键 INTEGER 化后分两类：
       a) **字符串回潮名单** = module.exports.LEGACY_STRING_IDS 的旧字符串主键
          （'st_1'/'u_owner'/'m1' …）——INTEGER 化后这些串若在 .test.js 里回潮必须拦；
       b) **整数新主键** = module.exports 里的 id 常量（1、2、3…），按下文第 3' 条的
          「id 字段赋值」口径拦截裸数字（普通数字如数量/页码不误伤）。
  2. 扫描面 = tests/miniprogram/**/*.js（排除 fixtures/ids.js 定义本身、.build 编译产物、
     _shims、node_modules）。
  3. 匹配 = **精确 quoted token**（`'st_1'` / `"st_1"`，引号紧邻 value），**不做子串匹配**：
       · `'it_m1'`（item id）不是 `'m1'` → 不误报；
       · `'店铺A改名'`（业务串）不是 `'店铺A'` → 视为业务字符串、不强行替换
         （与 ARCH-08 方案「业务字符串保留字面量」口径一致）。
  3'. 整数主键匹配 = **id 字段赋裸数字**（`<id 字段>: <数字>`，字段白名单见 _ID_FIELD_RE）。
      数字须命中 ids.js 的整数常量值，且只在 id 字段位置判定——
      `qty: 3` / `page: 1` / `version: 2` 等非 id 字段与未登记的裸数字均不误报。
      （口径实测：2026-08-29 全量扫描 0 命中，见 docs/方案/2026-08-29-M5旧测试适配方案.md §7。）
  4. 注释先剥离（_strip_comments 保留行号），防 `// 预置 u_owner / st_1` 注释冒充代码。
  5. 豁免机制：
     a) 行内 `// fixture-allow: <值>`（可逗号分隔多个）——该行该值放行；
     b) guards.yaml fixture_literal_allow.values 文件级白名单（整文件放行，须附理由）。
  6. 守卫的守卫：喂裸 'u_owner' 样本必拦；带 fixture-allow 注释的同行必放行；
     喂 `team_id: <整数常量值>` 必拦（INTEGER 化后不得漏报）；
     `qty/page/version` 等非 id 字段的同值数字不得误报。

范围说明：ids.js 只登记「seed 世界身份」（店铺/四角色/成员记录/店铺名）；特殊局部测试
身份（u_ghost/u_xiaoli/u_noauth/u_newbie/u_nostore/u_nogrant/u_guest 等）不在 ids.js，
不受本守卫拦截（后续如需可提升登记）。
"""
import json
import os
import re
import sys

import pytest

from _arch_util import ROOT, read_text

sys.path.insert(0, os.path.join(ROOT, "tools"))
import gen_coverage_matrix as g  # noqa: E402  （复用 _strip_comments，与 L2 覆盖扫描同一口径）
from canon_schema import load_guards  # noqa: E402

IDS_JS = os.path.join(ROOT, "tests", "miniprogram", "fixtures", "ids.js")
SCAN_ROOT = os.path.join(ROOT, "tests", "miniprogram")

# 跳过目录/文件（.build 编译产物、wx-server-sdk shim、ids.js 定义本身）
SKIP_DIRS = {".build", "_shims", "node_modules", "__pycache__"}
SKIP_RELPATHS = {"fixtures/ids.js"}

# 行内豁免标记：`// fixture-allow: st_1, u_owner`
_ALLOW_RE = re.compile(r"fixture-allow:\s*([^\n]+)")

# id 字段白名单（整数主键的裸数字只在这些字段位置判定，防 qty/page/version 等误报）
_ID_FIELDS = (
    "_id", "team_id", "user_id", "member_id", "owner_id", "item_id", "location_id",
    "purpose_id", "category_id",
    "box_id", "supplier_id", "created_by", "assigned_to", "target_user_id",
    "related_id", "parent_id", "task_id", "schedule_id", "leave_id", "expense_id",
    "request_id", "approval_id", "lending_id", "master_id",
)
_ID_FIELD_ALT = "|".join(_ID_FIELDS)


def _forbidden_values():
    """fixtures/ids.js 导出的全部字符串字面量值（单一来源，正则提取）。

    主键 INTEGER 化后主导出为整数，字符串值只剩两类：
      · 业务字符串（TEAM_1_NAME/'店铺A'）
      · LEGACY_STRING_IDS 的旧字符串主键（回潮黑名单数据源）

    样本：`  TEAM_1: 'st_1',          // 主店...`
    """
    src = read_text(IDS_JS)
    vals = set(re.findall(r"^\s{2}[A-Z][A-Z0-9_]*:\s*'([^']+)'", src, re.M))
    assert vals, "fixtures/ids.js 未解析出任何字符串常量值 —— 守卫失去数据源"
    return vals


def _forbidden_int_values():
    """fixtures/ids.js 导出的整数 id 值（主键 INTEGER 化后的主键形态）。

    样本：`  TEAM_1: 1,               // 主店...`
    """
    src = read_text(IDS_JS)
    return set(re.findall(r"^\s{2}[A-Z][A-Z0-9_]*:\s*(\d+)\s*,", src, re.M))


def _file_level_allowlist():
    """guards.yaml fixture_literal_allow.files.values 文件级白名单（相对 tests/miniprogram 的 posix 路径）。"""
    gcfg = load_guards()
    node = gcfg.get("fixture_literal_allow", {}) or {}
    files_node = node.get("files") or {}
    return set(files_node.get("values") or [])


def _iter_scan_files(root=None):
    base = root or SCAN_ROOT
    for dp, dirs, fns in os.walk(base):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for fn in fns:
            if not fn.endswith(".js"):
                continue
            p = os.path.join(dp, fn)
            rel = os.path.relpath(p, base).replace(os.sep, "/")
            if rel in SKIP_RELPATHS:
                continue
            yield p, rel


def _line_allowed_values(line):
    """该行 fixture-allow 标记声明的放行值集合（`#` 后的理由忽略）。"""
    m = _ALLOW_RE.search(line)
    if not m:
        return set()
    raw = m.group(1).split("#")[0]  # 去掉 `# 理由` 尾注（值本身不含 #）
    return {tok.strip() for tok in raw.split(",") if tok.strip()}


def _scan_violations(root=None):
    """返回违规清单：[(relpath, lineno, value, snippet)]（空 = 通过）。

    匹配口径 = 精确 quoted token（`'st_1'` / `"st_1"`），见模块头注释。
    """
    forbidden = _forbidden_values()
    int_forbidden = _forbidden_int_values()
    file_allow = _file_level_allowlist()
    out = []
    for p, rel in _iter_scan_files(root):
        if rel in file_allow:
            continue
        text = read_text(p)
        raw_lines = text.splitlines()
        allows = [_line_allowed_values(ln) for ln in raw_lines]
        clean_lines = g._strip_comments(text).splitlines()
        for i, line in enumerate(clean_lines, start=1):
            allowed = allows[i - 1] if i - 1 < len(allows) else set()
            if not line.strip():
                continue
            for val in sorted(forbidden):
                # 精确 quoted token（单/双引号紧邻 value）：`'st_1'` / `"st_1"`
                if val not in allowed and re.search(r"['\"]" + re.escape(val) + r"['\"]", line):
                    snippet = raw_lines[i - 1].strip() if i - 1 < len(raw_lines) else line.strip()
                    out.append((rel, i, val, snippet))
            for val in sorted(int_forbidden):
                # 整数主键：`<id 字段>: <数字>`（数字须是 ids.js 的整数常量值）
                if val in allowed:
                    continue
                m = re.search(r"\b(?:" + _ID_FIELD_ALT + r")\s*:\s*" + re.escape(val) + r"\b", line)
                if m:
                    snippet = raw_lines[i - 1].strip() if i - 1 < len(raw_lines) else line.strip()
                    out.append((rel, i, val, snippet))
    return out


def test_fixture_literal_guard_no_bare_literals():
    """tests/miniprogram/ 禁止裸 fixture 字面量（一律引用 fixtures/ids.js）。"""
    violations = _scan_violations()
    assert not violations, (
        "ARCH-08 失守：tests/miniprogram/ 出现裸 fixture 字面量（应引用 fixtures/ids.js 常量）：\n%s\n"
        "处理：改引常量；确属业务字符串/文案（非 fixture id）时，在该行加 `// fixture-allow: <值>` "
        "（附理由）或登记 guards.yaml fixture_literal_allow 文件级白名单。"
        % "\n".join("  %s:%d [%s] %s" % v for v in violations)
    )


# ======================================================================
# 守卫的守卫（防空壳，铁律）
# ======================================================================

def test_guard_catches_bare_literal(tmp_path):
    """守卫的守卫①：喂一个含裸 'u_owner' quoted token 的样本文件必须被拦下。"""
    d = tmp_path / "tests" / "miniprogram"
    d.mkdir(parents=True)
    (d / "probe.test.js").write_text(
        "const r = await call('team.list', { team_id: 'u_owner' });\n",
        encoding="utf-8",
    )
    violations = _scan_violations(root=str(tmp_path))
    assert any(v[2] == "u_owner" for v in violations), "守卫未能识别裸 'u_owner' —— 守卫是空壳"


def test_guard_allows_fixture_allow_comment(tmp_path):
    """守卫的守卫②：带 `// fixture-allow: u_owner` 的同行不得被拦（豁免机制生效）。"""
    d = tmp_path / "tests" / "miniprogram"
    d.mkdir(parents=True)
    # 代码含精确 'u_owner' quoted token（无豁免会拦），同行声明 fixture-allow → 必须放行
    (d / "probe.test.js").write_text(
        "assert.strictEqual(r.team_id, 'u_owner'); // fixture-allow: u_owner  # 业务断言需裸值\n",
        encoding="utf-8",
    )
    violations = _scan_violations(root=str(tmp_path))
    assert not violations, "fixture-allow 豁免未生效：%s" % (violations,)


def test_guard_does_not_flag_embedded_business_string(tmp_path):
    """守卫的守卫③：业务串内嵌（'it_m1'/'店铺A改名'）不得误报（精确 quoted token 口径）。"""
    d = tmp_path / "tests" / "miniprogram"
    d.mkdir(parents=True)
    (d / "probe.test.js").write_text(
        "const it = { _id: 'it_m1', name: '店铺A改名', team_id: 'st_1' };\n",
        encoding="utf-8",
    )
    violations = _scan_violations(root=str(tmp_path))
    values = {v[2] for v in violations}
    assert "m1" not in values, "'it_m1' 不应误报为裸 'm1'"
    assert "店铺A" not in values, "'店铺A改名' 不应误报为裸 '店铺A'（业务字符串口径）"
    assert "st_1" in values, "'st_1' 应被拦（它是裸 fixture 字面量）"


def test_guard_skips_ids_definition():
    """守卫的守卫④：ids.js 自身定义字面量不得被拦（定义即豁免）。"""
    assert os.path.isfile(IDS_JS), "fixtures/ids.js 不存在 —— 守卫失去数据源"
    for val in _forbidden_values():
        assert re.search(r":\s*'%s'" % re.escape(val), read_text(IDS_JS)), \
            "ids.js 应定义值 %s（守卫数据源与定义漂移）"


def test_guard_catches_bare_integer_id(tmp_path):
    """守卫的守卫⑤：喂 `team_id: <ids.js 整数常量值>` 必须被拦（INTEGER 化后不得漏报）。"""
    ints = sorted(_forbidden_int_values())
    assert ints, "ids.js 未解析出整数 id 常量 —— INTEGER 化未完成或守卫数据源漂移"
    d = tmp_path / "tests" / "miniprogram"
    d.mkdir(parents=True)
    (d / "probe.test.js").write_text(
        "const r = await call('team.list', { team_id: %s });\n" % ints[0],
        encoding="utf-8",
    )
    violations = _scan_violations(root=str(tmp_path))
    assert any(v[2] == ints[0] for v in violations), \
        "守卫未能识别裸整数主键 %s —— INTEGER 化后该规则形同虚设" % ints[0]


def test_guard_does_not_flag_non_id_number(tmp_path):
    """守卫的守卫⑥：非 id 字段的同值数字（qty/page/version）不得误报（id 字段白名单口径）。"""
    ints = sorted(_forbidden_int_values())
    assert ints, "ids.js 未解析出整数 id 常量 —— 守卫数据源漂移"
    d = tmp_path / "tests" / "miniprogram"
    d.mkdir(parents=True)
    (d / "probe.test.js").write_text(
        "const r = await call('item.list', { qty: %s, page: %s, version: %s });\n"
        % (ints[0], ints[0], ints[0]),
        encoding="utf-8",
    )
    violations = _scan_violations(root=str(tmp_path))
    assert not violations, "非 id 字段的数字被误报为裸 fixture 字面量：%s" % (violations,)


# ── 字符串 id 形态 ratchet（补） ───────────────────────────────
#
# 起因：原守卫只拦 fixtures/ids.js 里已登记的旧字符串主键（'st_1'/'u_owner'/'m1'），
# 对**任意形态的新字符串 id 字面量**（'st_a'、'm_rvk'、'urs1'、'n1' …）完全放行。
# 结果这类字面量悄悄积累到 288 处 / 30+ 文件，直到 M5 把主键 INTEGER 化后才集中爆发：
# seedCanon 播种字符串进 INTEGER 列 → datatype mismatch → 整文件 0 条跑到，
# 表现为「box/schedule/wifi 三域 100% 阻塞」，被长期误判为业务层缺陷。
#
# 口径：两条形状正则（下划线形 + 短数字形），命中即要求该 token 已在基线里登记。
# 基线 = 当前存量快照（tests/fixture_string_id_baseline.json，绝大多数是表名/枚举/配置键）。
# 新增 token 必须**显式登记并写理由**，否则守卫红 —— 这就是 ratchet：存量冻结，增量受审。

BASELINE_JSON = os.path.join(ROOT, "tests", "fixture_string_id_baseline.json")

_SHAPE_PATS = (
    re.compile(r"'([a-z][a-z0-9]*_[A-Za-z0-9_]+)'"),   # 'st_a' / 'box_no_such'
    re.compile(r"'([a-z]{1,5}[0-9]{1,4})'"),           # 'urs1' / 'n1' / 'tl1'
    re.compile(r'"([a-z][a-z0-9]*_[A-Za-z0-9_]+)"'),
    re.compile(r'"([a-z]{1,5}[0-9]{1,4})"'),
)


def _load_baseline():
    with open(BASELINE_JSON, encoding="utf-8") as fh:
        return json.load(fh)


def _scan_string_id_tokens(root=None):
    """扫出所有「字符串 id 形态」token，返回 {token: [(相对路径, 行号), ...]}。"""
    root = root or ROOT
    scan = os.path.join(root, "tests", "miniprogram")
    if not os.path.isdir(scan):
        return {}
    hits = {}
    for dp, dn, fn in os.walk(scan):
        dn[:] = [d for d in dn if d not in SKIP_DIRS]
        for f in fn:
            if not f.endswith(".js"):
                continue
            rel = os.path.relpath(os.path.join(dp, f), scan).replace("\\", "/")
            if rel in SKIP_RELPATHS:
                continue
            raw = read_text(os.path.join(dp, f))
            src = g._strip_comments(raw)
            # 行内豁免标记必须看**未剥注释**的原文：_strip_comments 会把
            # `// fixture-allow: xxx` 一并剥掉，拿剥离后的文本判豁免必然失效。
            raw_lines = raw.splitlines()
            src_lines = src.splitlines()
            for i, line in enumerate(src_lines, 1):
                raw_line = raw_lines[i - 1] if i - 1 < len(raw_lines) else line
                allowed = {v.strip() for v in _line_allowed_values(raw_line)}
                for pat in _SHAPE_PATS:
                    for m in pat.finditer(line):
                        t = m.group(1)
                        if t in allowed:
                            continue
                        hits.setdefault(t, []).append((rel, i))
    return hits


def test_string_id_shape_ratchet():
    """存量冻结：任何未登记的「字符串 id 形态」字面量即为违规。"""
    baseline = _load_baseline()
    assert baseline, "基线为空 —— tests/fixture_string_id_baseline.json 丢失或被清空"
    new = {t: loc for t, loc in _scan_string_id_tokens().items() if t not in baseline}
    assert not new, (
        "出现未登记的「字符串 id 形态」字面量（主键已 INTEGER 化，新 id 必须是整数）。\n"
        "若确属字符串列（openid / 枚举 / 配置键 / 表名），须显式登记进 "
        "tests/fixture_string_id_baseline.json 并注明理由，或用行内 `// fixture-allow: <值>` 豁免。\n"
        + "\n".join("  %s  →  %s" % (t, ", ".join("%s:%d" % x for x in loc[:3])) for t, loc in sorted(new.items()))
    )


def test_string_id_baseline_has_no_id_shaped_stowaway():
    """基线自检：基线里不应还留着「本该已整数化」的短 id 形态 token。

    2026-08-29 已把 288 处字符串 id 全部转为整数（实体 8001-8999、节点 9101+、
    「不存在的 id」占位符 9001-9010）。基线若再出现短 id 形态，说明有人把整数改回了字符串。
    2026-09-04 修订：n1/n2/n3 从点名清单移除 —— 审批流模型收口后（2026-08-23），
    approval_tasks.node_key 定义为 `type: string`（canon data.collections.yaml），
    n1/n2/n3 是其合法字符串枚举值（n1 店长 / n2 换班对象 / n3 区域主管），与
    canon 生成器在 approval_tasks（2026-08-23）落地节点键时一致，属字符串列须登记基线。
    """
    # 只点名「本轮确证为 id、且已整数化」的 token。不做形态泛查——
    # 'e1'/'s1'/'c1'（报错文案）、'utf8'/'sha256'（编码名）形似短 id 但确是字符串，泛查必误报。
    baseline = _load_baseline()
    converted = (
        "st_a", "st_b", "st_tg", "st_rst", "st_del", "st_wh", "st_st", "st_c",
        "m_a", "m_screw", "m_x", "m_od", "m_od2", "m_cp", "m_del", "m_rst",
        "m_tg", "m_rvk", "m_rmv", "m_chg", "m_imp", "m_orphan",
        "it_a", "it_b", "it_w", "it_qa", "it_wb", "it_wrd", "it_wrl", "it_k3",
        "u_nostore", "u_newbie", "u_nogrant", "u_guest", "u_ghost", "ghost_user",
        "loc_x", "loc_a", "loc_y", "loc_z", "loc_1",
        "rg_x", "rg_y", "rg_a", "rg_b", "cr_a", "bch_ld",
        "sh_full", "sh_early", "ti_wb", "ti_qa", "exp_gd", "exp_qa", "exp_wb",
        "lv_qa", "lv_wb", "conv_q1", "role_readonly", "urs_ro", "urs1", "urs2", "tl1",
        "box_no_such", "st_no_such", "st_no", "lv_not_exist",
        "wifi_no_such", "wifi_no_such2", "shp_no_such", "itm_no_such", "req_no_such",
    )
    stowaway = [t for t in converted if t in baseline]
    assert not stowaway, (
        "这些 token 本轮已确证为 id 并转成整数，却又出现在字符串基线里 —— 说明有人把整数改回了字符串：%s"
        % stowaway
    )


def _find_duplicate_keys(text):
    """JSON 文本 → 同一对象内重复出现的键（按出现次序）。"""
    dup = []

    def hook(pairs):
        seen = set()
        for k, _v in pairs:
            if k in seen and k not in dup:
                dup.append(k)
            seen.add(k)
        return dict(pairs)

    json.loads(text, object_pairs_hook=hook)
    return dup


def test_string_id_baseline_has_no_duplicate_keys():
    """基线自身须无重复键：`json.load` 静默取末值，重复键在读取后即「凭空少一行」。

    登记新 token 走的是文本级插入（PITFALLS §7.7），插入点若撞上同名键不会报错，只会
    在下次 `load+dump` 时被删掉一条 —— 造出与登记人无关的假 diff（批三实证）。
    """
    with open(BASELINE_JSON, encoding="utf-8") as fh:
        dup = _find_duplicate_keys(fh.read())
    assert not dup, (
        "基线有重复键（值可能不同，读取时只保留最后一份）：%s —— 文本级 Edit 插入前先确认键不存在"
        % dup
    )


def test_duplicate_key_detector_catches_stowaway():
    """守卫的守卫：检测器本身不能写成永真。"""
    assert _find_duplicate_keys('{"a": 1, "b": 2, "a": 3}') == ["a"]
    assert _find_duplicate_keys('{"a": {"x": 1}, "b": {"x": 2}}') == []


def test_guard_catches_new_string_id(tmp_path):
    """守卫的守卫⑦：喂一个全新的字符串 id 形态字面量，必须拦下。"""
    d = tmp_path / "tests" / "miniprogram"
    d.mkdir(parents=True)
    (d / "probe.test.js").write_text(
        "seedCanon(db, 'teams', [{ _id: 'st_zz_new', name: 'X' }]);\n",
        encoding="utf-8",
    )
    hits = _scan_string_id_tokens(root=str(tmp_path))
    assert "st_zz_new" in hits, "新增的字符串 id 形态字面量未被拦下 —— ratchet 失效"


def test_guard_string_id_allows_fixture_allow(tmp_path):
    """守卫的守卫⑧：行内 `// fixture-allow:` 对字符串 id 形态同样生效。"""
    d = tmp_path / "tests" / "miniprogram"
    d.mkdir(parents=True)
    (d / "probe.test.js").write_text(
        "const x = 'st_zz_ok';  // fixture-allow: st_zz_ok\n",
        encoding="utf-8",
    )
    hits = _scan_string_id_tokens(root=str(tmp_path))
    assert "st_zz_ok" not in hits, "行内 fixture-allow 豁免对字符串 id 形态未生效"


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
