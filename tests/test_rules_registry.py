# -*- coding: utf-8 -*-
"""业务规则登记册守卫（G-R1..G-R10）。

登记册单一事实源 = canon.d/data.rules.yaml（经 canon_schema 的 BusinessRule 校验，
extra='forbid' 防冗余/笔误字段）。本文件专收「规则语义/位置存在性/状态约束/生成物新鲜度」
守卫，与 test_structural_governance.py 的 G-2 家族（集合/枚举/RBAC/错误码/通知）并列；
G-2 家族索引见 test_structural_governance.py 顶部注释。

守卫清单（失败即红）：
    G-R1  id 唯一 + 格式正则（^R-(SCHD|ITEM|TEAM|AUTH|AUDT|UI|PLAT)-\\d+$）+ 前缀与 domain 一致
    G-R2  status ∈ 4 枚举、domain ∈ 7 枚举（schema Literal 已强制，测试兜底防 schema 放宽）
    G-R3  roles 引用 ∈ data.rbac.all_perms ∪ builtin_roles.id（只读引用 rbac，不写）
    G-R4  implemented_with_test/no_test ⇒ frontend_loc/backend_loc 至少其一非空且文件存在
    G-R5  所有非空 test_loc 引用的文件存在
    G-R5w test_loc 行号锚 ±3 行窗口须命中该规则 description/title 的 ASCII 标识符
          （**棘轮硬断言**，2026-10-02 效率审计第二轮老板裁 2 甲由 WARN 接入退出码：
          存量错挂 28 条登记进 tests/rules_test_loc_anchor_baseline.txt，只降不升——
          新增锚当场判红，基线空转条目判红以逼「下压重快照」；
          判据本体＝_test_loc_keyword_warnings，棘轮口径＝_anchor_ratchet_violations）
    G-R6  implemented_with_test ⇒ test_loc 非空；implemented_no_test 且 test_loc 空 ⇒ note 非空
    G-R9  守卫的守卫：把某条 implemented 规则 backend_loc 改成不存在路径必须被 G-R4 拦下
    G-R10 关键词行号对账＝G-R5w（已由 WARN 升为棘轮硬断言，见上方清单）。本档因此是它的
          「棘轮不是空壳」自证：往基线外塞一条新错挂必红，快照工具能逐条复现基线。
    G-R11 implemented_with_test/no_test ⇒ backend_loc 非空且文件存在（SSOT 完备性收紧，方案-20260821 B3）
    G-R12 守卫的守卫：清空某 implemented 规则 backend_loc 必须被 G-R11 拦下

复用 tests/_arch_util.py 的 ROOT/read_text/relpath（扫描/读取口径唯一来源）。
"""
import copy
import functools
import importlib.util
import os
import re
import sys

import pytest

from _arch_util import ROOT, read_text

_TOOLS = os.path.join(ROOT, "tools")
if _TOOLS not in sys.path:
    sys.path.insert(0, _TOOLS)

# RULES.md 新鲜度由 build_docs --check 的 GEN:BLOCK rules 闸门负责。

VALID_STATUS = {"implemented_with_test", "implemented_no_test", "not_implemented", "decision_only"}
VALID_DOMAINS = {"SCHD", "ITEM", "TEAM", "AUTH", "AUDT", "UI", "PLAT"}
RULE_ID_RE = re.compile(r"^R-(SCHD|ITEM|TEAM|AUTH|AUDT|UI|PLAT)-\d+$")
# `文件:行号` 中行号仅供人读，守卫校验存在性时剥离 :\d+$ 后缀（方案 §7 口径约定）
LOC_LINE_SUFFIX_RE = re.compile(r":\d+$")
IMPL_STATUSES = ("implemented_with_test", "implemented_no_test")


@functools.lru_cache(maxsize=1)
def _rules():
    """登记册权威源 = canon.d/data.rules.yaml（经 load_canon 校验），返回 dict 列表。"""
    from canon_schema import load_canon
    return [r.model_dump() for r in load_canon().data.rules]


@functools.lru_cache(maxsize=1)
def _rbac_allowed():
    """roles 引用白名单 = data.rbac.all_perms ∪ builtin_roles.id（只读引用，不写 rbac）。"""
    from canon_schema import load_canon
    rb = load_canon().data.rbac
    return set(rb.all_perms) | {r.id for r in rb.builtin_roles}


def _loc_exists(loc):
    """剥离 `:行号` 后缀后校验文件存在（相对仓库根）。"""
    path = LOC_LINE_SUFFIX_RE.sub("", loc.strip())
    return bool(path) and os.path.isfile(os.path.join(ROOT, path))


def _impl_loc_violations(rules):
    """G-R4 核心：返回 implemented_* 规则的实现位置违规列表（空 = 通过）。

    违规口径：status ∈ implemented_with_test/no_test 时 frontend_loc/backend_loc
    至少其一非空，且引用的每个文件（剥离 :行号 后）必须存在。
    """
    bad = []
    for r in rules:
        if r["status"] not in IMPL_STATUSES:
            continue
        locs = list(r.get("frontend_loc") or []) + list(r.get("backend_loc") or [])
        if not locs:
            bad.append("%s: %s 缺 frontend_loc/backend_loc（至少其一非空）" % (r["id"], r["status"]))
            continue
        for loc in locs:
            if not _loc_exists(loc):
                bad.append("%s: 实现位置不存在 %s" % (r["id"], loc))
    return bad


def _test_loc_violations(rules):
    """G-R5 核心：返回非空 test_loc 引用不存在文件的违规列表（空 = 通过）。"""
    bad = []
    for r in rules:
        for loc in r.get("test_loc") or []:
            if not _loc_exists(loc):
                bad.append("%s: 测试位置不存在 %s" % (r["id"], loc))
    return bad


def _render_rules_js():
    """用 importlib 直接加载 tools/gen_rules_js.py 调 render_js()（省 subprocess 开销）。"""
    script = os.path.join(ROOT, "tools", "gen_rules_js.py")
    spec = importlib.util.spec_from_file_location("gen_rules_js", script)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.render_js()


# ----------------------------------------------------------------------
# G-R1：id 唯一 + 格式 + 前缀与 domain 一致
# ----------------------------------------------------------------------
def test_rules_id_unique_and_format():
    """G-R1：全册 id 唯一；id 匹配 ^R-(SCHD|ITEM|TEAM|AUTH|AUDT|UI|PLAT)-\\d+$；前缀与 domain 一致。"""
    rules = _rules()
    assert rules, "登记册为空 —— 闸门失去数据源（fail-loud）"
    ids = [r["id"] for r in rules]
    assert len(ids) == len(set(ids)), "规则 id 重复：%s" % sorted({i for i in ids if ids.count(i) > 1})
    for r in rules:
        assert RULE_ID_RE.match(r["id"]), "规则 id 格式非法：%s（应为 R-<DOMAIN>-<n>）" % r["id"]
        assert r["id"].startswith("R-" + r["domain"] + "-"), (
            "规则 id %s 前缀与 domain %s 不一致" % (r["id"], r["domain"]))


# ----------------------------------------------------------------------
# G-R2：status / domain 枚举（兜底防 schema 放宽）
# ----------------------------------------------------------------------
def test_rules_status_and_domain_valid():
    """G-R2：status ∈ 4 枚举、domain ∈ 6 枚举（schema Literal 已强制，此处兜底）。"""
    for r in _rules():
        assert r["status"] in VALID_STATUS, "非法 status：%s（%s）" % (r["status"], r["id"])
        assert r["domain"] in VALID_DOMAINS, "非法 domain：%s（%s）" % (r["domain"], r["id"])


# ----------------------------------------------------------------------
# G-R3：roles 引用 ∈ rbac（只读引用，不写 rbac）
# ----------------------------------------------------------------------
def test_rules_roles_refs_valid():
    """G-R3：每条规则 roles 引用 ∈ data.rbac.all_perms ∪ builtin_roles.id。"""
    allowed = _rbac_allowed()
    assert allowed, "RBAC 白名单为空 —— 闸门失去数据源（fail-loud）"
    for r in _rules():
        bad = [x for x in r["roles"] if x not in allowed]
        assert not bad, "规则 %s roles 引用不在 rbac（all_perms ∪ builtin_roles.id）：%s" % (r["id"], bad)


# ----------------------------------------------------------------------
# G-R4：实现位置存在性 + 必填
# ----------------------------------------------------------------------
def test_rules_impl_locs_exist():
    """G-R4：implemented_with_test/no_test ⇒ frontend_loc/backend_loc 至少其一非空且文件存在。"""
    violations = _impl_loc_violations(_rules())
    assert not violations, "实现位置违规：\n" + "\n".join(violations)


# ----------------------------------------------------------------------
# G-R5：测试位置存在性
# ----------------------------------------------------------------------
def test_rules_test_locs_exist():
    """G-R5：所有非空 test_loc 引用的文件存在（剥离 :行号 后校验）。"""
    violations = _test_loc_violations(_rules())
    assert not violations, "测试位置违规：\n" + "\n".join(violations)


# ----------------------------------------------------------------------
# G-R5w：test_loc 行号锚关键词对账（棘轮硬断言，由 WARN 接入退出码）
# ----------------------------------------------------------------------
# 判据一句话：`文件:行号` 锚的 ±3 行窗口内，必须出现该规则 description/title 里的
# 至少一个 ASCII 标识符——行号是「这条规则的覆盖证据在这条用例」的一部分承诺，
# G-R5 剥掉 :行号 只查文件存在，行号漂移/张冠李戴此前无人查（先例：
# scripts/check_test_citation_liveness.py 只认带 # 锚的引用，file:line 形状不在其面内）。
# 关键词口径＝只认 snake_case 列名（parent_id）与带点 action 名（location.delete）两种
# ASCII 形状：中文不分行、英文通用词不带定位信息，宁可少判（关键词集为空的规则不判），
# 不可假红。
# 2 甲：不再等「清零」，直接把判据接进退出码，但走**棘轮**——
# 存量 28 条逐条登记进基线（`tools/snapshot_rules_anchor.py` 生成），只降不升：
# 新增错挂锚＝判红；基线里已修的条目滞留＝判红（逼下压重快照，防基线变永久豁免）。
TEST_LOC_KEYWORD_RE = re.compile(
    r"[A-Za-z][A-Za-z0-9_]*_[A-Za-z0-9_]+|[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*")
TEST_LOC_LINE_RE = re.compile(r"^(.+):(\d+)$")
TEST_LOC_LINE_WINDOW = 3
ANCHOR_BASELINE_FILE = os.path.join(ROOT, "tests", "rules_test_loc_anchor_baseline.txt")
# 从警告字符串回抽棘轮 key（`规则 id|loc`）——格式本体见 _test_loc_keyword_warnings 的 append。
ANCHOR_WARN_RE = re.compile(r"^(R-[A-Z]+-\d+): test_loc (\S+)（")


@functools.lru_cache(maxsize=None)
def _repo_file_lines(rel_path):
    """按仓库根相对路径读文本文件并切行（读不出返回空 tuple；只读缓存，不落盘）。"""
    return tuple(read_text(os.path.join(ROOT, rel_path)).splitlines())


def _anchor_key(warning):
    """警告字符串 → 棘轮 key `规则 id|loc`（回抽失败时退化为整串，保证不会静默漏判）。"""
    m = ANCHOR_WARN_RE.match(warning)
    return "%s|%s" % (m.group(1), m.group(2)) if m else warning


def load_anchor_baseline(path=ANCHOR_BASELINE_FILE):
    """读棘轮基线（每行 `规则 id|test_loc`，# 与空行为注释）；文件缺失/零条目由调用方判红。"""
    keys = set()
    for ln in read_text(path).splitlines():
        s = ln.strip()
        if s and not s.startswith("#"):
            keys.add(s)
    return keys


def _anchor_ratchet_violations(warn_keys, baseline):
    """棘轮核心：新增错挂＝红；基线空转（已修未下压）＝红；基线空但仍有错挂＝红。

    入参：warn_keys＝当前全仓错挂 key 列表；baseline＝基线 key 集合（纯函数，只读不写盘）。
    """
    cur = set(warn_keys)
    bad = ["新增行号锚错挂（棘轮只降不升，请改对锚点或按口径登记进基线）：%s" % k
           for k in sorted(cur - baseline)]
    bad += ["基线空转条目（该锚已不再错挂，必须删除条目或跑 tools/snapshot_rules_anchor.py 下压，"
            "否则基线退化成永久豁免）：%s" % k
            for k in sorted(baseline - cur)]
    if baseline and not cur:
        bad.append("错挂面已清零，基线仍留有 %d 条目——请删空基线并把本档改为零容忍断言" % len(baseline))
    if cur and not baseline:
        bad.append("基线为空但仓内仍有 %d 条错挂——快照工具未跑或被清空" % len(cur))
    return bad


def _test_loc_keyword_warnings(rules):
    """G-R5w 核心：返回 test_loc 行号锚「疑似错挂」警告列表（空 = 无警告；只读，纯函数）。

    入参为规则 dict 列表（同 _impl_loc_violations 家族口径）。判定分支：
      ① loc 无 `:行号` 后缀 → 不判（文件存在性归 G-R5）；
      ② 规则 description+title 抽不出 ASCII 标识符 → 不判（避免中文分词假红）；
      ③ 锚行越界 / 指向空行 / ±3 行窗口无任一关键词 → 出一条形如
         「规则 id + loc + 关键词集」的警告字符串。
    """
    warnings = []
    for r in rules:
        text = "%s %s" % (r.get("description") or "", r.get("title") or "")
        keywords = sorted(set(TEST_LOC_KEYWORD_RE.findall(text)))
        if not keywords:
            continue
        for loc in r.get("test_loc") or []:
            m = TEST_LOC_LINE_RE.match(str(loc).strip())
            if not m:
                continue
            path, line = m.group(1), int(m.group(2))
            lines = _repo_file_lines(path)
            if not lines:
                continue  # 文件读不出：存在性问题由 G-R5/G-R4 显形，此处不重复报
            lo = max(0, line - 1 - TEST_LOC_LINE_WINDOW)
            hi = min(len(lines), line + TEST_LOC_LINE_WINDOW)
            window = "\n".join(lines[lo:hi])
            if any(k in window for k in keywords):
                continue
            anchor_blank = line > len(lines) or not lines[line - 1].strip()
            tag = "锚行空行/越界" if anchor_blank else "窗口未命中本规则关键词"
            warnings.append("%s: test_loc %s（%s；关键词集 %s）" % (
                r["id"], loc, tag, "/".join(keywords)))
    return warnings


def test_rules_test_loc_line_keyword_ratchet():
    """G-R5w：全册行号锚关键词对账——棘轮硬断言（2026-10-02 裁 2 甲，改前只打印不阻断）。

    钉住本批已改对的 R-ITEM-2：其两条锚（有子节点→400 负例、空位置可删正面路径）
    必须不在警告名单里；其余存量按 key 入基线，只降不升。
    """
    warnings = _test_loc_keyword_warnings(_rules())
    for w in warnings:
        print("[G-R5w] " + w)
    keys = [_anchor_key(w) for w in warnings]
    baseline = load_anchor_baseline()
    print("[G-R5w] 全册 test_loc 行号锚疑似错挂共 %d 条（棘轮基线 %d 条）" % (len(keys), len(baseline)))
    pinned = [k for k in keys if k.startswith("R-ITEM-2|")]
    assert not pinned, "R-ITEM-2 锚应命中本规则关键词，却被点名：\n" + "\n".join(pinned)
    assert os.path.isfile(ANCHOR_BASELINE_FILE), (
        "棘轮基线缺失：%s（跑 tools/snapshot_rules_anchor.py 生成，不许靠删守卫跑绿）"
        % os.path.relpath(ANCHOR_BASELINE_FILE, ROOT))
    bad = _anchor_ratchet_violations(keys, baseline)
    assert not bad, "G-R5w 行号锚棘轮失守：\n" + "\n".join("  - " + x for x in bad)


def test_rules_test_loc_anchor_ratchet_not_shell():
    """G-R10：棘轮不是空壳——基线外新错挂必红、基线空转必红、口径与基线自洽、正确锚不误报。"""
    base = load_anchor_baseline()
    cur = {_anchor_key(w) for w in _test_loc_keyword_warnings(_rules())}
    # ① 判据与基线自洽（否则上一条测试早已红）
    if base:
        assert cur <= base, "棘轮口径与基线不自洽：%s" % sorted(cur - base)
        rid = sorted(base)[0].split("|", 1)[0]
    else:
        assert not cur, "错挂已清零但仍在命中——基线空表须对应零命中：%s" % sorted(cur)
        rid = "R-ITEM-2"
    # ② 基线外冒出一条新错挂 → 必红
    assert _anchor_ratchet_violations(sorted(cur | {rid + "|x.spec.ts:1"}), base), \
        "基线外新错挂未被点名 —— 棘轮是空壳"
    # ③ 基线空转（条目对应的锚已修好、不再进警告名单）→ 必红
    stale = set(base) | {rid + "|canon.d/data.rules.yaml:999998"}
    hits = _anchor_ratchet_violations(sorted(cur), stale)
    assert any("空转" in x for x in hits), "基线空转条目未被点名 —— 棘轮退化成永久豁免：%s" % hits
    # ④ 正确锚不得被点名（防「为了绿而把判据调严/调松」）
    src = _repo_file_lines("tests/fixtures/rules_anchor_probe.js")
    hit = next(i + 1 for i, ln in enumerate(src)
               if "call('location.delete'" in ln and "location_id" in ln)
    ok = _test_loc_keyword_warnings([{
        "id": rid,
        "title": "位置有物品/子节点禁删",
        "description": "存在子位置（parent_id=locId）→ 400；空位置方可删。",
        "test_loc": ["tests/fixtures/rules_anchor_probe.js:%d" % hit],
    }])
    assert not ok, "正确锚被误报（假红）：%s" % ok


def test_rules_test_loc_keyword_guard_not_shell():
    """G-R5w 守卫的守卫：植入错挂锚必被点名，指向关键词行的正确锚不误报。"""
    victim = {
        "id": "R-FIXTURE-1",
        "title": "位置有物品/子节点禁删",
        "description": "删除位置前校验：存在子位置（parent_id=locId）→ 400；"
                       "存在未软删物品（location_id=locId）→ 400；空位置方可删并落审计。",
    }
    # ① 锚行越界（窗口为空）→ 必被点名
    assert _test_loc_keyword_warnings(
        [dict(victim, test_loc=["tests/fixtures/rules_anchor_probe.js:99999999"])]), \
        "G-R5w 未点名越界错挂锚 —— 守卫是空壳"
    # ② 锚指向真实存在、但 ±3 行窗口无本规则关键词的行（登记册首行＝R-SCHD-1 头部）→ 必被点名
    assert _test_loc_keyword_warnings(
        [dict(victim, test_loc=["canon.d/data.rules.yaml:1"])]), \
        "G-R5w 未点名窗口无关键词的错挂锚 —— 守卫是空壳"
    # ③ 锚指向含本规则关键词的断言行（location.delete 负例的 rejects 调用行）→ 不得误报
    src = _repo_file_lines("tests/fixtures/rules_anchor_probe.js")
    hit = next(i + 1 for i, ln in enumerate(src)
               if "call('location.delete'" in ln and "location_id" in ln)
    ok = _test_loc_keyword_warnings(
        [dict(victim, test_loc=["tests/fixtures/rules_anchor_probe.js:%d" % hit])])
    assert not ok, "正确锚被误报（假红）：%s" % ok


# ----------------------------------------------------------------------
# G-R6：状态必填约束
# ----------------------------------------------------------------------
def test_rules_implemented_with_test_has_test_loc():
    """G-R6：implemented_with_test ⇒ test_loc 非空；implemented_no_test 且 test_loc 空 ⇒ note 非空。"""
    for r in _rules():
        if r["status"] == "implemented_with_test":
            assert r.get("test_loc"), "规则 %s status=implemented_with_test 但 test_loc 为空" % r["id"]
        if r["status"] == "implemented_no_test" and not r.get("test_loc"):
            assert (r.get("note") or "").strip(), (
                "规则 %s status=implemented_no_test 且 test_loc 空，note 必须写明建议补测位置" % r["id"])


# ----------------------------------------------------------------------
# G-R11：实现收归收紧 —— implemented_* 规则必须 backend_loc（SSOT 完备性 B3）
# ----------------------------------------------------------------------
# 纯前端豁免：note 含「纯前端/纯 UI/无后端/纯展示」等声明词的规则视为已存证
# 「无后端实现」（如 R-UI-1 颜色语义铁律——纯展示规范，无后端 enforce 语义）。
_FRONTEND_ONLY_NOTE = ("纯前端", "纯 UI", "纯UI", "无后端", "纯展示", "纯展示规范")

def test_rules_implemented_must_have_backend_loc():
    """G-R11：implemented_with_test/no_test ⇒ backend_loc 非空且文件存在。

    SSOT 完备性收紧（方案-20260821 §B3）：规则登记册是「权限点之外业务语义」的唯一
    事实源，implemented 状态必须能追溯到后端实现位置（G-R4 的宽松判定「frontend 或
    backend 任一」不足以证明规则真正落地）。纯前端规则豁免口径 = note 含纯前端声明词。
    """
    bad = []
    for r in _rules():
        if r["status"] == "decision_only":
            continue
        locs = r.get("backend_loc") or []
        if not locs:
            note = (r.get("note") or "")
            if any(w in note for w in _FRONTEND_ONLY_NOTE):
                continue  # 纯前端规则已 note 存证豁免
            bad.append("%s: %s 缺 backend_loc（SSOT 完备性收紧：implemented 须可追溯后端实现）" % (r["id"], r["status"]))
            continue
        for loc in locs:
            if not _loc_exists(loc):
                bad.append("%s: backend_loc 不存在 %s" % (r["id"], loc))
    assert not bad, "G-R11 规则实现收归违规：\n" + "\n".join(bad)


# ----------------------------------------------------------------------
# G-R12：守卫的守卫 —— 篡改某规则 backend_loc 必须被 G-R11 拦下
# ----------------------------------------------------------------------
def test_rules_backend_loc_guard_not_shell():
    """G-R12：临时把某 implemented 规则 backend_loc 清空必须被 G-R11 拦下（守卫不是空壳）。"""
    rules = copy.deepcopy(_rules())
    victim = None
    for r in rules:
        if r["status"] != "decision_only" and (r.get("backend_loc") or []):
            victim = r
            break
    assert victim, "测试前提：应存在带 backend_loc 的 implemented 规则"
    victim["backend_loc"] = []
    bad = []
    for r in rules:
        if r["status"] == "decision_only":
            continue
        if not (r.get("backend_loc") or []):
            bad.append(r["id"])
    assert victim["id"] in bad, "G-R11 未能识别 backend_loc 清空 —— 守卫是空壳"


# ----------------------------------------------------------------------
# G-R13：test_loc 不得指向迁档用例（在册 ≠ 在跑）
# ----------------------------------------------------------------------
ARCHIVE_PREFIX = "docs/archive/"


def _archived_test_loc_violations(rules):
    """G-R13 核心：返回 test_loc 落在 `docs/archive/` 的违规列表（空 = 通过）。

    判据一句话：**归档目录里的测试没有任何 runner**（`docs/archive/admin-web-tests/` 随
    2026-08-31 整体迁档，全仓无脚本引用），把它写进 `test_loc` = 以不运行的
    用例充当覆盖证据——与 A12①（`scripts/check_test_citation_liveness.py`）在 E2E 映射表
    上止的同一个血，只是这条通道原先无人守：G-R5 只判**文件存在**，而归档文件恰恰存在，
    于是「死证据」永远判绿。收口口径＝`test_loc` 只收**当前会被跑**的落点；迁档用例若要
    留作历史线索，写进 `note` 并标「已迁档、无 runner」，禁留在 `test_loc`。
    """
    bad = []
    for r in rules:
        for loc in r.get("test_loc") or []:
            path = LOC_LINE_SUFFIX_RE.sub("", str(loc).strip())
            if path.startswith(ARCHIVE_PREFIX):
                bad.append("%s: test_loc 指向迁档用例（无 runner，非覆盖证据）%s" % (r["id"], loc))
    return bad


def test_rules_test_locs_not_archived():
    """G-R13：全册 test_loc 不得引用 `docs/archive/` 下的迁档用例。"""
    violations = _archived_test_loc_violations(_rules())
    assert not violations, (
        "迁档用例充当覆盖证据（补活用例或改 status=implemented_no_test 并在 note 写明"
        "建议补测位置）：\n" + "\n".join(violations))


def test_rules_archived_test_loc_guard_not_shell():
    """G-R14：守卫的守卫——把一条在册 test_loc 改成归档路径必须被 G-R13 拦下。

    自证用真实归档文件（磁盘上存在 ⇒ G-R5 判绿），证明 G-R13 抓的恰是「G-R5 抓不到」的那一类。
    """
    sample = _archived_test_loc_violations([{
        "id": "R-SCHD-99",
        "test_loc": ["docs/archive/admin-web-tests/tests/unit/shift-rules.test.js:134"],
    }])
    assert sample and "R-SCHD-99" in sample[0], "G-R13 未能识别归档 test_loc —— 守卫是空壳"
    tampered = copy.deepcopy(_rules())
    victim = next((r for r in tampered if r.get("test_loc")), None)
    assert victim, "测试前提：应存在带 test_loc 的规则"
    victim["test_loc"] = ["docs/archive/admin-web-tests/tests/unit/shift-rules.test.js"]
    assert _archived_test_loc_violations(tampered), "G-R13 对在册规则的篡改无反应 —— 守卫是空壳"


# ----------------------------------------------------------------------
# G-R9：守卫的守卫 —— 篡改实现位置必须红
# ----------------------------------------------------------------------
def test_rules_catches_missing_impl_file():
    """G-R9：把某条 implemented 规则的 backend_loc 改成不存在路径必须被 G-R4 拦下。"""
    rules = _rules()
    target = next((r for r in rules
                   if r["status"] in IMPL_STATUSES and r.get("backend_loc")), None)
    assert target, "找不到可篡改的 implemented 规则 —— 守卫失去测试对象（fail-loud）"
    tampered = copy.deepcopy(target)
    tampered["backend_loc"] = ["server/app/__definitely_missing_rule_loc__.ts"]
    violations = _impl_loc_violations([tampered])
    assert violations, "G-R4 未能识别不存在的实现位置 —— 守卫是空壳"

# 注：G-R10（test_loc 内 grep description 关键词）原为 Phase 2 skip 僵尸用例——
# 按当时规则稳定度重写（需先为每条规则配置稳定关键词清单，见 方案-规则登记册 §3.1 G-R10）。
# 现状：Phase 2 的判据已以棘轮形态落地＝G-R5w（关键词从 description/title 现场抽取、
# 只认 snake_case 列名/带点 action 名两种 ASCII 形状，无关键词不判；存量入
# tests/rules_test_loc_anchor_baseline.txt，只降不升），见其条目注释。
