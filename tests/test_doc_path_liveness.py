# -*- coding: utf-8 -*-
"""活文档失活路径棘轮守卫（2026-10-02 门禁与测试体系效率审计 §5，老板裁 **2 甲**）。

一句话：活文档里写死的 `scripts/**` / `tools/**` 路径必须真实存在；存量死路径登记进基线
**只减不增**，新写进去的当场判红。

为什么不做零容忍（2 甲原话依据）：朴素口径实测跑不绿——全仓 438 个 md 命中 374 个失活路径／
585 处引用，只取活文档仍有 116 个／152 处，且绝大多数合法（历史批删掉的
测试、示例占位、一次性探针叙述、**server 相对写法**）。要跑绿得先人工清 116 条，那就不是「低成本
守卫」了。⇒ 走本仓既有棘轮先例（coverage ratchet / tsc baseline），把「先清干净」变成「从此不再长」。

实现落在 `tools/check_doc_paths.py`（扫描＋判定＋快照一个文件收口，本 pytest 档只做闸口与
守卫的守卫），基线 = `tests/doc_path_liveness_baseline.txt`。

守卫原则（见 tests/test_architecture.py 顶部）：扫描型守卫必须配真实触发用例证明它抓得到违规，
否则是空壳。本档因此同时验「抓得住」（新增/空转/无理由三形态）与「不误伤」（相对路径/
通配占位/探针目录/模块.成员四形态）。
"""
import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))

import check_doc_paths as dp  # noqa: E402

BASELINE_FILE = os.path.join(ROOT, "tests", "doc_path_liveness_baseline.txt")


# ======================================================================
# 闸口：当前仓库状态必须绿
# ======================================================================

def test_doc_paths_ratchet_current_state_passes():
    """棘轮当前态：活文档内无基线外失活 scripts/tools 路径、基线无空转条目、条目均带理由。"""
    hits, docs = dp.scan()
    assert docs >= 40, "活文档扫描面异常收窄（只扫到 %d 篇）——口径漂移会让守卫静默空转" % docs
    v = dp.violations(hits, dp.load_baseline(), dp.load_baseline_reasons())
    assert not v, "活文档失活路径棘轮失守：\n%s" % "\n".join("  - " + x for x in v)


def test_baseline_file_shape():
    """基线文件自身格式：条目必须落在被扫根前缀下、不含通配、无重复。

    防的是「条目写成 `docs/xxx`／写成 glob／写成注释掉的样子」——那类条目永远不会与命中
    相交，棘轮退化成装饰。
    """
    assert os.path.isfile(BASELINE_FILE), "基线文件缺失：%s" % os.path.relpath(BASELINE_FILE, ROOT)
    raw = [ln for ln in open(BASELINE_FILE, encoding="utf-8")]
    entries = []
    for ln in raw:
        p, _reason = dp._parse_baseline_line(ln)
        if p:
            entries.append(p)
    # 零条目只在「活扫描确实零命中」时合法——防止把册子清空来偷渡欠账（原判据是无条件要求非空，
    # 于是欠账真清到零时反而必须留一条假条目，与本闸「只减不增、清零即达标」的口径自相矛盾）。
    hits, _docs_now = dp.scan()
    assert entries or not hits, (
        "基线除注释外零条目，但活扫描仍有 %d 处命中（%s）——要么逐条附理由登记，"
        "要么把文档里的死路径改写为真实路径" % (len(hits), sorted(hits)[:4])
    )
    assert len(entries) == len(set(entries)), "基线条目重复：%s" % entries
    for p in entries:
        assert p.startswith(dp.SCAN_ROOTS), "基线条目 %r 不在被扫根前缀 %s 之下（写了永不命中）" % (p, dp.SCAN_ROOTS)
        assert not dp.NON_LITERAL_RE.search(p), "基线条目 %r 含通配/占位，无法与命中串相等比对" % p


def test_living_doc_scope_excludes_archives_and_proposals():
    """口径自证：扫描面＝活文档目录 + 两份根文件，`archive/` 子树与 `docs/方案/**` 不入闸。

    2 甲的范围是硬约束：归档区冻结、历史方案档属叙述体，把它们算进闸口等于要求改写历史。
    """
    paths = dp.living_doc_paths()
    assert any(p == "AGENTS.md" for p in paths), "AGENTS.md 不在活文档面（口径漂移）"
    for p in paths:
        assert "/archive/" not in "/" + p, "归档子树被扫进来了：%s" % p
        assert not p.startswith("docs/方案/"), "历史方案档被扫进来了：%s" % p


# ======================================================================
# 守卫的守卫 · 抓得住（证明非空壳）
# ======================================================================

def _fake_tree(tmp_path, doc_text, real_files=()):
    """造一棵最小假仓库：活文档目录 + 给定真实文件，返回 root 供 classify/scan 注入。"""
    for rel in real_files:
        fp = tmp_path / rel
        fp.parent.mkdir(parents=True, exist_ok=True)
        fp.write_text("# placeholder\n", encoding="utf-8")
    d = tmp_path / "docs" / "testing"
    d.mkdir(parents=True, exist_ok=True)
    (d / "x.md").write_text(doc_text, encoding="utf-8")
    return str(tmp_path)


def test_guard_catches_new_ghost_path(tmp_path):
    """抓得住①：活文档新增一条不存在的 `scripts/foo.sh` 引用 ⇒ 判红（棘轮的「增」面）。"""
    root = _fake_tree(tmp_path, "跑 `scripts/no-such-tool.sh` 即可。\n")
    hits, docs = dp.scan(root)
    assert hits == {"scripts/no-such-tool.sh": 1}, "未把新增死路径计入命中：%s（docs=%d）" % (hits, docs)
    v = dp.violations(hits, set(), {})
    assert any("新增失活路径" in x for x in v), "基线外新增死路径未被判红：%s" % v


def test_guard_catches_idle_baseline_entry(tmp_path):
    """抓得住②：基线条目对应的引用被改写／路径复活 ⇒ 空转判红（否则基线成单向保险箱）。"""
    root = _fake_tree(tmp_path, "跑 `scripts/real-tool.sh` 即可。\n", real_files=("scripts/real-tool.sh",))
    hits, docs = dp.scan(root)
    assert hits == {}, "真实存在的引用不应进命中：%s" % hits
    v = dp.violations(hits, {"scripts/old-ref.sh"}, {"scripts/old-ref.sh": "理由"})
    assert any("空转" in x for x in v), "基线空转未被判红：%s" % v


def test_guard_catches_baseline_entry_without_reason(tmp_path):
    """抓得住③：基线条目缺行内理由 ⇒ 判红（豁免必须可审计，先例＝guards.yaml 每清单带 note）。"""
    root = _fake_tree(tmp_path, "见 `scripts/gone.sh`。\n")
    hits, _docs = dp.scan(root)
    ghost = "scripts/gone.sh"
    assert ghost in hits
    assert any("缺行内理由" in x for x in dp.violations(hits, {ghost}, {ghost: ""})), "无理由豁免未被判红"
    assert dp.violations(hits, {ghost}, {ghost: "待办拟名，尚未落地"}) == [], "带理由的在册存量不该红"


# ======================================================================
# 守卫的守卫 · 不误伤（口径收窄的四类合法形态）
# ======================================================================

def test_guard_does_not_flag_legit_forms(tmp_path):
    """不误伤：server 相对写法／仓库外前缀／通配与占位／一次性探针目录一律不抓。

    这四类正是「零容忍跑不绿」的来源（审计 §5 实测），逐条钉住防止日后有人放宽正则。
    """
    doc = "\n".join([
        "真文件在 `scripts/real.sh`。",                                     # 合法（存在）
        "server 相对写法 `tests/run_japa.ts` 实为 `server/tests/…`。",       # 非 scripts/tools 根
        "`server/scripts/gen_action_types.ts` 是带前缀的完整路径。",          # 前缀不得截出 scripts/…
        "通配族 `scripts/migrate-*-live.js`、`scripts/git-hooks/*-tsc-baseline.txt`。",
        "占位 `scripts/{reseed,backup}-live.js`、`tools/gen_*.py`、`tests/xxx.spec.ts`。",
        "一次性探针 `scripts/tmp/probe-20260920.js` 当时跑过即删。",
        "模块.成员写法 `scripts/lib/stability_common.classify`。",
    ])
    root = _fake_tree(tmp_path, doc + "\n", real_files=(
        "scripts/real.sh", "server/scripts/gen_action_types.ts", "scripts/lib/stability_common.py"))
    hits, _docs = dp.scan(root)
    assert hits == {}, "出现误伤：%s" % sorted(hits)


def test_prefix_is_not_truncated_from_longer_path(tmp_path):
    """不误伤②：`admin-web/scripts/x.js` / `docs/scripts/x.js` 不得被截成 `scripts/x.js` 判死。

    正则的后视 `(?<![\\w./@-])` 是本口径的承重件——丢了它，凡带父目录前缀的合法写法都会假红。
    """
    doc = "前端侧 `admin-web/scripts/build-docs.js` 与 `./scripts/deploy-ecs.sh`（相对当前目录写法）。\n"
    root = _fake_tree(tmp_path, doc)
    assert dp.extract_path_refs(doc) == [], "从前缀更长的串里截出了子路径：%s" % dp.extract_path_refs(doc)


def test_reference_counting_survives_multi_doc_and_multi_hit(tmp_path):
    """命中口径：同一死路径跨多篇/多处引用聚合成 1 个基线条目、计数为引用总数。

    基线按「不同路径」登记（与 2 甲「条数只减不增」一致）；若改成按引用处数登记，一次纯改文案
    就会让棘轮数字乱跳。
    """
    d1 = tmp_path / "docs" / "testing"
    d2 = tmp_path / "docs" / "system"
    d1.mkdir(parents=True)
    d2.mkdir(parents=True)
    (d1 / "a.md").write_text("`scripts/gone.js` 与 `scripts/gone.js`\n", encoding="utf-8")
    (d2 / "b.md").write_text("`scripts/gone.js`\n", encoding="utf-8")
    hits, docs = dp.scan(str(tmp_path))
    assert hits == {"scripts/gone.js": 3} and docs == 2, "聚合口径不符：%s / docs=%d" % (hits, docs)


def test_snapshot_roundtrip_preserves_reasons(tmp_path):
    """快照姿势：`--snapshot` 重写基线时**保留既有条目的行内理由**（登记口径不丢）。

    没有这条，日常下压会把当初「为什么挂账」的解释冲成空白，等于自毁审计线索。
    """
    bl = tmp_path / "baseline.txt"
    bl.write_text(
        "# 注释头\nscripts/gone.js # 待办拟名，尚未落地\n",
        encoding="utf-8",
    )
    hits = {"scripts/gone.js": 1, "scripts/new-ghost.js": 2}
    dp.write_baseline(hits, str(bl))
    assert dp.load_baseline(str(bl)) == {"scripts/gone.js", "scripts/new-ghost.js"}
    reasons = dp.load_baseline_reasons(str(bl))
    assert reasons["scripts/gone.js"] == "待办拟名，尚未落地", "既有条目理由被重写丢失：%s" % reasons
    assert reasons["scripts/new-ghost.js"] == "", "新条目不该凭空有理由"
    # 新条目无理由 → 必须红（逼人来补，而不是 --snapshot 一键放行）
    assert any("缺行内理由" in x for x in dp.violations(hits, dp.load_baseline(str(bl)), reasons))


def test_real_baseline_entry_reason_is_specific():
    """在册存量条目的理由必须具体到可核对（≥12 字且点名落点），防写成「历史原因」式空话。"""
    reasons = dp.load_baseline_reasons()
    hits, _docs = dp.scan()
    for p in sorted(hits):
        r = reasons.get(p, "")
        assert len(r) >= 12, "基线条目 %s 的理由过短（%r），无法审计" % (p, r)
        assert "…" not in r and r.strip() != p, "基线条目 %s 的理由是同义反复" % p
