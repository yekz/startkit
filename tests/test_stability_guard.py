# -*- coding: utf-8 -*-
"""稳定性分层守卫测试（2026-08-26 建，2026-08-27 优化）。

设计：docs/architecture/稳定性分层治理.md（已拍板 2026-08-26）。
守卫的守卫：必失败探针证明守卫不是空壳——
  ① 冻结文件 staged → precommit **放行** + 自动落盘 QA 审查报告（commit-msg hook 缺失时仍 fail-closed，defense-in-depth）
  ② 冻结文件无 [FROZEN-APPROVED] → commitmsg fail（必失败探针）
  ③ 受控文件缺 [STABLE-CORE] → commitmsg fail（必失败探针）
  ④ 冻结文件带 [FROZEN-APPROVED:<理由>] → commitmsg pass
  ⑤ 受控文件带 [STABLE-CORE] → commitmsg pass
  ⑥ 自由层（volatile）目录 → 跳过
  ⑦ 防空壳：伪造违规输入必须产生违规（precommit 冻结层改由 commitmsg 探针兜底）
  ⑧ review-diff：冻结层命中输出结构化 JSON（清单 + diff 统计），纯信息不拦截

风格仿 tests/test_action_routes_guard.py：直接调用纯函数（check/classify/review_diff），
不依赖真实 git staged 状态；真实 staged 拦截由探针演示（T05）覆盖。
"""
import glob
import json
import os
import subprocess
import sys

import pytest  # noqa: F401  （pytest 运行器；断言风格显式不用 pytest.raises 也行，保留导入便于扩展）

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
sys.path.insert(0, os.path.join(ROOT, "tools"))

from lib import stability_common as sc  # noqa: E402

# 真实配置（读 canon.d/stability.yaml，守卫数据源）
CFG = sc.load_stability()

# 产物移出 git 后的窄放行登记：分层定义仍只在 stability.yaml，这里只记「谁负责再生」。
# 缺件放过须同时满足 ① 该条目真被 gitignore 登记 ② 生成源脚本在册且在盘；两者缺一照旧红。
# 键必须是 stability.yaml 里冻结/受控层的原文条目，防止白名单独自膨胀成第二份分层清单。
GENERATED_ARTIFACT_SOURCES = {
    "server/database/schema.ts": (
        "scripts/schema-gen-clean.sh",
        ("server/database/schema.ts",),
    ),
    "server/app/**/canon-*.generated.*": (
        "tools/canon_orchestrator.py",
        ("server/app/canon-enums.generated.ts",
         "server/app/services/lib/canon-error-codes.generated.ts"),
    ),
    "server/app/utils/canon-rbac.ts": (
        "tools/gen_rbac_js.py",
        ("server/app/utils/canon-rbac.ts",),
    ),
}


def _git_ignored(rel: str) -> bool:
    """相对路径是否真被 gitignore 登记（不看磁盘存在与否，免得「恰好缺件」蒙混过关）。"""
    return subprocess.run(["git", "check-ignore", "-q", rel], cwd=ROOT).returncode == 0


def _frozen_path() -> str:
    """取冻结层第一个条目（current: concurrent-write-guard.ts）。"""
    return CFG["frozen"]["values"][0]


def _controlled_path() -> str:
    """取受控层第一个「具体文件」条目（跳过目录/glob，探针用真实文件）。"""
    for entry in CFG["controlled"]["values"]:
        norm = entry.replace("\\", "/")
        if not norm.endswith("/") and not any(ch in norm for ch in "*?["):
            return entry
    raise AssertionError("受控层清单无具体文件条目（守卫失去数据源）")


# ======================================================================
# 结构强制 + 数据源完整性
# ======================================================================

def test_config_loads_with_notes():
    """结构强制：stability.yaml 可加载且每层带 note（同 guards.yaml node_ratchet 先例）。"""
    for sec in ("frozen", "controlled", "volatile_skip_dirs"):
        assert CFG[sec].get("note"), "stability.yaml %s 缺 note（分层须说明理由）" % sec
        assert isinstance(CFG[sec]["values"], list), "%s.values 必须是 list"


def test_controlled_paths_exist():
    """清单文件存在性：冻结/受控层登记的具体路径必须真实存在（守卫失去数据源=空壳）。

    目录条目（以 / 结尾）→ 目录存在；glob 条目（含 *）→ 至少匹配 1 个文件；
    精确文件 → 文件存在。产物出 git 后的唯一例外：已登记 gitignore 且有生成源在册的生成物
    允许未重编的 clone 缺件；判层仍走 stability_common.classify，分层定义不在本文件里动。
    """
    registered = {e.replace("\\", "/")
                  for layer in ("frozen", "controlled") for e in CFG[layer]["values"]}
    stale = sorted(set(GENERATED_ARTIFACT_SOURCES) - registered)
    assert not stale, "生成源登记里有 stability.yaml 已不登记的条目（白名单腐化）：%s" % stale
    missing = []
    for layer in ("frozen", "controlled"):
        for entry in CFG[layer]["values"]:
            norm = entry.replace("\\", "/")
            if norm.endswith("/"):
                if not os.path.isdir(os.path.join(ROOT, norm)):
                    missing.append("%s 目录不存在" % entry)
            elif any(ch in norm for ch in "*?["):
                if not glob.glob(os.path.join(ROOT, norm)):
                    if not _generated_artifact_is_excusable(norm):
                        missing.append("%s glob 无匹配" % entry)
            else:
                if not os.path.isfile(os.path.join(ROOT, norm)):
                    if not _generated_artifact_is_excusable(norm):
                        missing.append("%s 文件不存在" % entry)
    assert not missing, "stability.yaml 登记了不存在的路径（守卫失去数据源）：\n  %s" % "\n  ".join(missing)


def _generated_artifact_is_excusable(entry: str) -> bool:
    """缺件条目是否可放行：生成源在册且在盘 ＋ 代表路径真被 gitignore 登记（两道都要过）。

    返回 False 时由调用方按原来的「路径不存在/glob 无匹配」报错，判据强度不降；
    返回 True 也只表示「尚未重编」，产物一落盘就照旧参与其他新鲜度守卫。
    """
    source = GENERATED_ARTIFACT_SOURCES.get(entry)
    if source is None:
        return False
    generator, representatives = source
    if not os.path.isfile(os.path.join(ROOT, generator)):
        return False
    return all(_git_ignored(p) for p in representatives)


# ======================================================================
# classify 分层判定
# ======================================================================

def test_classify_frozen():
    """冻结层文件 → classify=frozen。"""
    assert sc.classify(_frozen_path(), CFG) == sc.LAYER_FROZEN


def test_classify_controlled():
    """受控层文件 → classify=controlled。"""
    assert sc.classify(_controlled_path(), CFG) == sc.LAYER_CONTROLLED


def test_classify_controlled_glob_generated():
    """受控层 glob 条目：server canon-*.generated.* 生成物 → controlled（2026-09-03 重指 server）。"""
    assert sc.classify("server/app/utils/canon-collections.generated.cjs", CFG) == sc.LAYER_CONTROLLED
    assert sc.classify("server/app/services/lib/canon-notify.generated.js", CFG) == sc.LAYER_CONTROLLED


def test_classify_active():
    """活跃层文件（未登记）→ classify=active。"""
    assert sc.classify("server/app/controllers/AuthController.ts", CFG) == sc.LAYER_ACTIVE
    assert sc.classify("miniprogram/pages/index/index.ts", CFG) == sc.LAYER_ACTIVE
    assert sc.classify("scripts/deploy.sh", CFG) == sc.LAYER_ACTIVE


def test_classify_volatile():
    """自由层豁免目录 → classify=volatile（不拦截）。"""
    for p in (
        "scripts/tmp/x.log",
        "outputs/report.md",
        "tests/tmp-probe/x.py",
        ".pytest_cache/README.md",
        "docs_dist/index.html",
    ):
        assert sc.classify(p, CFG) == sc.LAYER_VOLATILE, p


# ======================================================================
# 必失败探针（守卫的守卫）
# ======================================================================

def test_precommit_frozen_passes_with_review():
    """precommit 放行冻结层：冻结文件 staged → ok + 警告 + 审查报告落盘。

    2026-08-27 起：放行 + 自动 QA 审查，实际拦截职责转移到 commit-msg（强制标记）。
    2026-11-04 老板裁定**门禁停用**（钩子整组搬进 .git/hooks-disabled/）⇒ 该仓处于
    「无机器拦截、marker 降为人工纪律」态；此时 precommit 打的是 `[FROZEN-DISABLED]`
    而非 `[FROZEN-PREPASS]`。两条分支都断言「放行 + 落盘报告」，标签按仓态择一。
    """
    ok, problems, warnings, frozen_prepass = sc.check([("M", _frozen_path())], CFG, message=None)
    assert ok, "precommit 冻结层应放行（门禁停用态下更应放行：拦截方已不存在）"
    assert not problems, "precommit 冻结层放行时不应产生 problem"
    disabled = sc._hooks_disabled()
    expected_tag = "[FROZEN-DISABLED]" if disabled else "[FROZEN-PREPASS]"
    assert any(expected_tag in w for w in warnings), (
        "冻结层放行应打印 %s 警告（本仓门禁停用态=%s）" % (expected_tag, disabled)
    )
    assert frozen_prepass, "precommit 放行冻结层应自动落盘审查报告"
    # 审查报告文件确实落盘（防空壳：落盘路径存在且非空）
    for rp in frozen_prepass:
        assert os.path.isfile(rp), "审查报告路径不存在: %s" % rp
        assert os.path.getsize(rp) > 0, "审查报告为空: %s" % rp


def test_commitmsg_controlled_without_marker_fails():
    """必失败探针②：受控文件缺 [STABLE-CORE]（commitmsg 模式）→ FAIL（标记强制）。"""
    ok, problems, _, _ = sc.check([("M", _controlled_path())], CFG, message="feat: 调整守卫逻辑")
    assert not ok
    assert any("[CONTROLLED]" in p for p in problems), "受控层缺标记未被拦截 —— 守卫是空壳"


def test_commitmsg_frozen_without_marker_fails():
    """冻结文件缺 [FROZEN-APPROVED:<理由>]（commitmsg 模式）→ FAIL（标记强制）。"""
    ok, problems, _, _ = sc.check([("M", _frozen_path())], CFG, message="fix: 调整冻结层文件 [STABLE-CORE]")
    assert not ok
    assert any("[FROZEN]" in p for p in problems), "冻结层缺 FROZEN 标记未被拦截 —— 守卫是空壳"


def test_commitmsg_frozen_with_marker_passes():
    """冻结文件带 [FROZEN-APPROVED:<理由>]（commitmsg 模式）→ PASS。"""
    ok, problems, _, _ = sc.check(
        [("M", _frozen_path())], CFG,
        message="fix: 修复乐观锁并发写 [FROZEN-APPROVED:老板批准修复并发写]",
    )
    assert ok and not problems


def test_commitmsg_controlled_with_marker_passes():
    """受控文件带 [STABLE-CORE]（commitmsg 模式）→ PASS。"""
    ok, problems, _, _ = sc.check(
        [("M", _controlled_path())], CFG,
        message="refactor: 调整工具链 [STABLE-CORE]",
    )
    assert ok and not problems


def test_commitmsg_both_markers_pass():
    """冻结+受控同时命中且两标记齐全 → PASS。"""
    ok, problems, _, _ = sc.check(
        [("M", _frozen_path()), ("M", _controlled_path())], CFG,
        message="fix: 双文件改动 [FROZEN-APPROVED:老板批准] [STABLE-CORE]",
    )
    assert ok and not problems


# ======================================================================
# precommit 模式：受控 warn 不阻断 + 自由层跳过 + 防空壳
# ======================================================================

def test_precommit_controlled_warns_not_fails():
    """受控文件 precommit 模式 → warn（不阻断正常受控修改），标记在 commit-msg 阶段强制。"""
    ok, problems, warnings, _ = sc.check([("M", _controlled_path())], CFG, message=None)
    assert ok and not problems
    assert any("[CONTROLLED]" in w for w in warnings), "受控层 precommit 未打印 owner 指引"


def test_volatile_skipped():
    """自由层文件 → 不产生任何违规/警告。"""
    ok, problems, warnings, _ = sc.check([("M", "scripts/tmp/probe.log")], CFG, message=None)
    assert ok and not problems and not warnings


def test_empty_input_passes():
    """空 staged → 通过（无违规）。"""
    ok, problems, warnings, _ = sc.check([], CFG, message=None)
    assert ok and not problems and not warnings


def test_guard_catches_violation_in_commitmsg():
    """防空壳：伪造「冻结文件无 [FROZEN-APPROVED]」commit message 必须产生违规——守卫不是空壳。

    注意：precommit 模式已放行冻结层（由 commit-msg 承担标记强制），
    所以本探针必须用 commitmsg 模式（message 非空）才能触发拦截。
    """
    ok, problems, _, _ = sc.check(
        [("A", _frozen_path())], CFG,
        message="fix: 冻结层改动但未带 FROZEN-APPROVED 标记",
    )
    assert not ok and problems, "commit-msg 阶段未能拦截冻结层缺标记 —— 守卫是空壳"


def test_guard_catches_missing_marker():
    """防空壳②：伪造「受控文件无 [STABLE-CORE]」commit message 必须产生违规。"""
    ok, problems, _, _ = sc.check(
        [("M", _controlled_path())], CFG,
        message="feat: 无标记的受控层改动",
    )
    assert not ok and problems, "稳定性守卫未能拦截受控层缺标记 —— 守卫是空壳"


# ======================================================================
# review-diff 模式：冻结层命中 → 结构化 JSON（纯信息，不拦截）
# ======================================================================

def test_review_diff_frozen_hit_lists_files():
    """review-diff：冻结层命中 → frozen_files 非空（防空壳：伪造冻结文件输入必须命中）。"""
    result = sc.review_diff([("M", _frozen_path()), ("A", "scripts/deploy.sh")], CFG)
    assert result["frozen_files"], "冻结层命中 review-diff 未列出文件 —— 守卫是空壳"
    paths = [f["path"] for f in result["frozen_files"]]
    assert _frozen_path() in paths
    assert "scripts/deploy.sh" not in paths, "活跃层文件不应进入 frozen_files"
    assert all(f["status"] in ("M", "A", "D") for f in result["frozen_files"])


def test_review_diff_no_hit_empty():
    """review-diff：无冻结命中 → frozen_files 为空 list（exit 0 语义由 CLI 保证）。"""
    result = sc.review_diff([], CFG)
    assert result["frozen_files"] == []
    assert result["diff_summary"] == {}


def test_review_diff_structure_and_hint():
    """review-diff：输出结构完整（diff_summary/review_hint/ts 字段齐全）。"""
    result = sc.review_diff([("M", _frozen_path())], CFG)
    assert isinstance(result["diff_summary"], dict)
    assert _frozen_path() in result["diff_summary"], "冻结命中文件必须在 diff_summary 中有统计键"
    for v in result["diff_summary"].values():
        assert isinstance(v, dict) and "additions" in v and "deletions" in v
    assert "已自动启动 QA 审查" in result["review_hint"]
    assert result["ts"]


def test_review_diff_diff_numstat_shape():
    """diff 统计解析：git numstat 输出 → {path: {additions, deletions}}（无 staged 时为空 dict 不崩）。"""
    stats = sc.diff_numstat()
    assert isinstance(stats, dict)
    for v in stats.values():
        assert isinstance(v, dict) and "additions" in v and "deletions" in v


def test_review_diff_cli_json_output():
    """CLI --mode=review-diff：stdout 为合法 JSON（四字段齐全），exit 0（纯信息不拦截）。"""
    r = subprocess.run(
        [sys.executable, "scripts/check_stability_change.py", "--mode=review-diff"],
        capture_output=True, text=True, cwd=ROOT)
    assert r.returncode == 0, "review-diff 不应拦截（exit 0）"
    data = json.loads(r.stdout)
    assert isinstance(data["frozen_files"], list)
    assert isinstance(data["diff_summary"], dict)
    assert "已自动启动 QA 审查" in data["review_hint"]
    assert data["ts"]


def test_precommit_frozen_generates_review_report():
    """precommit 放行冻结层时自动生成审查报告（防空壳：报告落盘路径非空且文件存在）。"""
    ok, problems, warnings, frozen_prepass = sc.check([("M", _frozen_path())], CFG, message=None)
    assert ok and not problems, "precommit 冻结层应放行"
    expected_tag = "[FROZEN-DISABLED]" if sc._hooks_disabled() else "[FROZEN-PREPASS]"
    assert any(expected_tag in w for w in warnings)
    assert frozen_prepass, "precommit 冻结层放行应返回审查报告路径"
    for rp in frozen_prepass:
        assert rp.endswith(".json"), "审查报告应为 .json 文件"
        assert os.path.isfile(rp), "审查报告路径不存在: %s" % rp
        # 内容合法 JSON 且含 review_hint
        with open(rp, "r", encoding="utf-8") as f:
            data = json.load(f)
        assert "已自动启动 QA 审查" in data.get("review_hint", "")


def test_commitmsg_frozen_no_review_hint():
    """commitmsg 阶段（标记强制）不触发自动 QA 审查提示（审查仅在 precommit 拦截时启动）。"""
    ok, problems, _, _ = sc.check([("M", _frozen_path())], CFG, message="fix: 无标记")
    assert not ok
    assert not any("自动 QA 审查" in p for p in problems), \
        "commit-msg 阶段不应重复触发自动 QA 审查提示"
