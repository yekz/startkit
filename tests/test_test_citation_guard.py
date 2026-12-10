# tests/test_test_citation_guard.py
# 「以不运行的用例充当覆盖证据」硬守卫（A12①，「逐条改指现役用例 + 上『引用路径
#   须存在且在运行集』校验」）。
#
#   迁进 docs/archive/，再没有任何 runner 跑它，但当时的 E2E 用户故事映射表 §2 的「流程验证」两条
#   仍写 `e2e-relay#1/#2` 当覆盖证据，RBAC 矩阵又从其派生 ⇒ 声称的覆盖不存在。
#
# 判定口径、运行集四条 glob 的来源、为何只认「带 # 锚点」的引用，单源在
#   scripts/check_test_citation_liveness.py 头注；本文件只喂用例，不放第二份实现。
#
# 反「假守卫」口径：规则逻辑全部由构造 mini-doc 文本 + 虚拟文件系统自证，不依赖工作区当下有没有
#   失效引用。（原钉真树的 test_baseline_not_degenerate / test_real_doc_is_green 随 E2E 映射表退役摘除）
import os
import sys

from _arch_util import ROOT

sys.path.insert(0, os.path.join(ROOT, "scripts"))
import check_test_citation_liveness as m  # noqa: E402


def check(text, present, manual=()):
    """跑规则：present = 磁盘上存在的文件集合；manual = 人工冒烟台账（可注入以便构造正反例）。"""
    return m.check(text, lambda p: p in present, manual=manual)


# ── C1：引用的用例文件必须存在 ─────────────────────────────────────────
def test_citation_to_a_missing_test_file_is_red():
    text = "- **流程验证**：请假接力（e2e-relay#1）。\n"
    v = check(text, set())
    assert len(v) == 1, v
    assert "e2e-relay" in v[0] and "不存在" in v[0]


def test_the_two_real_relay_citations_are_the_regression_this_guard_exists_for():
    """钉住本批起点：改前映射表真的被这两条判红（清完后由 test_real_doc_is_green 反向钉）。"""
    before = ("- **流程验证**：接力 E2E：店员→店长→区域主管（e2e-relay#1）。\n"
              "- **流程验证**：接力 E2E：调拨接力 店员发起→接收方审批（e2e-relay#2）。\n")
    v = check(before, set())
    assert len(v) == 1, v  # 按套件去重：一条违规报齐全处行号
    assert "L1" in v[0] and "L2" in v[0], v


def test_live_coverage_citation_stays_green():
    text = "- **流程验证**：审批（coverage-leave#leave.approve）。\n"
    assert check(text, {"tests/miniprogram/coverage-leave.test.js"}) == []


def test_unregistered_token_is_red():
    """未登记形状 = 换个名字继续吹，同一条链路的规避通道，必须当场挡。"""
    text = "- **流程验证**：某新套件（mystery-suite#1）。\n"
    v = check(text, set())
    assert any("未登记" in x for x in v), v


# ── C1 例外：人工冒烟须显式登记，且登记会腐化 ─────────────────────────
def test_existing_but_never_run_suite_is_red():
    """tests/unit/ 那族：文件在、无 runner（CI 已整体删除）——「在册但永不运行」同样判红。"""
    path = "tests/e2e/admin.spec.ts"
    text = "- **流程验证**：后台审计页筛选（admin.spec#4）。\n"
    v = check(text, {path}, manual=())
    assert any("运行集" in x for x in v), v
    assert check(text, {path}, manual=(m.ManualSuite("admin.spec", path, "Playwright 人工冒烟"),)) == []


def test_manual_registry_entry_that_becomes_auto_must_be_retired():
    """反登记表腐化棘轮：一旦该套件被自动 glob 命中，台账项不摘即红。"""
    entry = m.ManualSuite("coverage-leave", "tests/miniprogram/coverage-leave.test.js", "已接入")
    text = "- **流程验证**：审批（coverage-leave#leave.approve）。\n"
    v = check(text, {"tests/miniprogram/coverage-leave.test.js"}, manual=(entry,))
    assert any("收紧" in x or "摘除" in x for x in v), v


# ── 识别口径：不许把「承认作废」的叙述文字判成违规 ─────────────────────
def test_bare_words_without_anchor_are_not_citations():
    """coverage-full-* 退役说明、pages.test.js 路径叙述——无锚点即不是「拿某条用例当证据」。"""
    text = ("| ⑤ 契约 | `tests/miniprogram/coverage-<domain>.test.js`（coverage-full-* 编号家族已退役） | 17 |\n"
            "| ④ 生命周期 | `tests/miniprogram/pages.test.js` | 动态 |\n")
    assert check(text, set()) == []


# ── C2：分层表在册套件必须标级 ────────────────────────────────────────
TABLE = "## 1. E2E 体系三层视角（用例面盘点）\n"


def test_table_row_without_automatic_runner_must_declare_it():
    row = TABLE + "| ⑥ Web 后台五页 | `tests/e2e/admin.spec.ts` | 5 | 五页冒烟 |\n"
    v = check(row, {"tests/e2e/admin.spec.ts"})
    assert len(v) == 1 and "非自动" in v[0], v
    marked = row.replace("| 5 |", "| 5 | 【非自动：人工冒烟】")
    assert check(marked, {"tests/e2e/admin.spec.ts"}) == []


def test_table_row_with_automatic_runner_needs_no_marker():
    row = TABLE + "| ① 小程序用户旅程 | `tests/miniprogram/closed-loop.test.js` | 4 | 闭环 |\n"
    assert check(row, {"tests/miniprogram/closed-loop.test.js"}) == []


def test_table_rows_outside_the_inventory_table_are_ignored():
    """§2 域正文里的行首竖线（表格叙述）不进 C2，否则性质列里明写「已删除」的历史路径会误伤。"""
    assert check("- 说明：`real-cloud.smoke.test.js` 已于 2026-09-01 删除\n", set()) == []


# ── C3（批L·T11③）：反引号裸路径的分级判据 ────────────────────────────
# 本面补的是 C1 的结构性盲区：C1 只认带 `#` 锚点的形状 ⇒ 裸路径死引用扫不到
#   （批E 的两处映射表死引用当年靠人工读码）。分级口径见守卫头注。
def check_bare(text, present=(), archived=None, live=()):
    """跑 C3：archived=None 表示该路径既不在磁盘也不在归档；给列表表示归档里有。"""
    warns = []
    v = m.check(text, lambda p: p in present, manual=(),
                archived=(lambda p: []) if archived is None else (lambda p: archived),
                warns=warns, live=live)
    return v, warns


def test_bare_dead_path_is_red():
    """裸路径磁盘与归档都查无 ⇒ 不许充当覆盖证据（C1 时代这类全漏）。"""
    v, warns = check_bare("- **流程验证**：借用转移（`admin-web/tests/unit/lending.test.js`）。\n")
    assert len(v) == 1 and "查无此文件" in v[0], v
    assert warns == []


def test_bare_archived_path_warns_without_blocking():
    """落在归档 = 行文须标『已迁档』的叙述问题，不是「假证据」，故 WARN 不红。"""
    v, warns = check_bare(
        "- **流程验证**：接力（`admin-web/tests/e2e-relay.test.js`）。\n",
        archived=["docs/archive/admin-web-tests/tests/e2e-relay.test.js"])
    assert v == []
    assert len(warns) == 1 and "已迁档" in warns[0], warns


def test_bare_face_skipped_when_no_archive_predicate_given():
    """谓词不注入即整面跳过——A12① 的既有自证与 `test_real_doc_is_green` 逐字不受影响。"""
    text = "- 证据（`nowhere/at/all.test.js`）。\n"
    assert m.check(text, lambda p: False) == []


def test_retirement_narrative_is_exempt():
    """「随其测试文件一并移除」这类承认作废的叙述不得判红（一刀切会逼着人删史）。"""
    text = ("> **归档记录**：原 ⑭（`tests/unit/query.test.js`，数据访问抽象单测）、"
            "⑮（`tests/unit/memoize.test.js`）三行随其测试文件一并移除。\n")
    v, warns = check_bare(text)
    assert (v, warns) == ([], []), (v, warns)


def test_retirement_marker_in_another_table_cell_does_not_exempt():
    """豁免单元是「句/格」而非整行：邻格写「已删除」不得把本格的死引用免检。"""
    row = "| ⑨ 层 | `tests/unit/gone.test.js` | 3 | 另有文件已于 2026-09-01 删除 |\n"
    v, _ = check_bare(row)
    assert len(v) == 1 and "gone.test.js" in v[0], v


def test_bare_path_found_by_basename_when_doc_omits_directory():
    """basename 兜底：文档写裸文件名而文件真在运行集里 ⇒ 不得误红（首版整串比对误报 187 处）。"""
    live = {"page-driven-schedule.test.js": ["tests/miniprogram/page-driven-schedule.test.js"]}
    v, warns = check_bare("- 见 `page-driven-schedule.test.js`。\n", live=live)
    assert (v, warns) == ([], []), (v, warns)


# 真树用例（读 docs/testing/E2E-用户故事映射.md 的 test_bare_path_face_is_not_silently_dead_on_real_doc /
# test_baseline_not_degenerate / test_real_doc_is_green）随该映射表于  退役一并摘除；
# 上面的引擎自证用例全部用构造文本 + 虚拟文件系统判据，不依赖任何真树文档，故仍逐字保留。
