# -*- coding: utf-8 -*-
"""店围栏豁免动作守卫（2026-09-27 候选甲建，铁律 5.5③ 测试体系反思补盲区）。

背景：2026-09-27 老板真机报障「缺少店铺 id」——有 action 以 auth:['user','store','perm']
注册（店围栏步），而目标是全局池（canon team_scoped:false、无 team_id 列）；「全店模式」
（未选店，端上 team_id 传空串）调这类 action 必被 checkActionAuth 挡成 400。既有测试基线
（Japa / MP 桥）全在选店态下调用，该口子零覆盖 → 本守卫补此盲区（修复口径 = 候选甲：
anyteamperm + 服务层归属闸，判据单源）。

三条硬断（台账 = canon.d/guards.yaml no_team_fence_actions.actions，单一事实源）：
  A. 台账自洽：每条必须存在于 registry ACTION_META（防 action 改名/删除后台账残留成僵尸豁免）。
  B. 禁店围栏步：台账动作 auth 不得含 team/owner/owned/perm——四者在 checkActionAuth 里
     硬要 data.team_id，缺即 400「缺少店铺 ID」（全店模式回归即红）。
  C. 反向完备：ACTION_META 中 auth 含 anyteamperm 的动作必须全在台账内（新增走该通道
     须显式登记 + 同步 guards.yaml 指纹快照，防豁免面悄悄扩大）。

守卫的守卫：三条硬断共用 find_violations 纯函数，另配必失败探针（合成输入喂三类违规，
断言全部抓出）——守卫是空壳比没有守卫更危险。
"""
import os
import re
import sys

from _arch_util import ROOT, read_text

sys.path.insert(0, os.path.join(ROOT, "tools"))
from canon_schema import load_guards  # noqa: E402

REGISTRY_TS = os.path.join(ROOT, "server", "app", "api", "registry.ts")

# checkActionAuth 的四个店围栏步：team/owner/owned/perm 均硬要 data.team_id
# （registry.ts L885-905），缺则 400「缺少店铺 ID」。
TEAM_FENCE_STEPS = frozenset({"store", "owner", "owned", "perm"})

# 店围栏豁免的机器判据：auth 含 anyteamperm（requireAnyTeamPerm 逐可见店校验权限点，
# 不读 data.team_id）。anyperm 族（wifi.* 等）语义是「任意一店持权」，非本台账收口面。
ANYTEAM_STEP = "anyteamperm"

# 解析下限（非等值）：ACTION_META 实测 328 条。只设下限——新增 action 是常态，
# 等值会制造无谓摩擦；下限防的是正则腐化把 meta 解析成空集后三条硬断集体空转（守卫变空壳）。

# 〔 平台化删 follow 域（乙案）〕295→**290**＝`follow.add`／`follow.remove`／`follow.list`
#   现查 290 条＝贴真值下压（下限防的是解析腐化，不是钉死条数；本批零新增 action）。
MIN_ACTION_META_ENTRIES = 110  # 〔2026-11-04 平台化删团队组＋排班组〕现查 119（218 − 99 随域退役），地板贴真值下压

_ACTION_META_START = "export const ACTION_META"
_ENTRY_RE = re.compile(r"'([a-zA-Z][\w.]*)':\s*\{\s*auth:\s*\[([^\]]*)\]")


def parse_action_meta(src=None):
    """解析 registry.ts 的 ACTION_META 段 → {action: [auth 步...]}（已剥注释）。"""
    src = read_text(REGISTRY_TS) if src is None else src
    if _ACTION_META_START not in src:
        return {}
    block = src[src.index(_ACTION_META_START):]
    end = re.search(r"\n\}\n", block)
    if end:
        block = block[: end.start()]
    block = re.sub(r"/\*.*?\*/", "", block, flags=re.S)
    block = re.sub(r"//[^\n]*", "", block)
    meta = {}
    for name, auths in _ENTRY_RE.findall(block):
        meta[name] = [s.strip().strip("'\"") for s in auths.split(",") if s.strip()]
    return meta


def ledger_actions():
    """台账动作清单（单一事实源：canon.d/guards.yaml no_team_fence_actions.actions）。"""
    node = (load_guards().get("no_team_fence_actions") or {}).get("actions") or {}
    return list(node.get("values") or [])


def find_violations(meta, ledger):
    """三条硬断的违规清单（纯函数，供探针注入合成输入）。"""
    out = []
    seen = set()
    for act in ledger:
        if act in seen:
            out.append(f"台账条目重复: {act}")
        seen.add(act)
        if act not in meta:
            out.append(f"台账条目不存在于 ACTION_META（改名/删除后残留？）: {act}")
            continue
        fenced = sorted(TEAM_FENCE_STEPS & set(meta[act]))
        if fenced:
            out.append(
                f"台账动作挂了店围栏步 {fenced}（全店模式未选店时必 400「缺少店铺 ID」）: {act}"
            )
    for act, auth in meta.items():
        if ANYTEAM_STEP in auth and act not in seen:
            out.append(f"ACTION_META 里 auth 含 {ANYTEAM_STEP} 但未登记台账: {act}")
    return out


ACTION_META = parse_action_meta()
LEDGER = ledger_actions()
VIOLATIONS = find_violations(ACTION_META, LEDGER)


def test_action_meta_parses_with_sanity_floor():
    """解析面下限：ACTION_META 条目数须高于下限，防正则腐化后三条硬断集体空转。"""
    assert len(ACTION_META) >= MIN_ACTION_META_ENTRIES, (
        f"registry.ts ACTION_META 仅解析出 {len(ACTION_META)} 条（下限 "
        f"{MIN_ACTION_META_ENTRIES}）——解析器或文件结构已变，先修本文件的 parse_action_meta"
    )


def test_ledger_entries_exist_and_are_unique():
    """硬断 A：台账每条必须存在于 ACTION_META 且无重复（防僵尸豁免）。"""
    stale = [a for a in VIOLATIONS if "不存在于 ACTION_META" in a or "重复" in a]
    assert not stale, "no_team_fence_actions 台账失效：\n" + "\n".join(stale)


def test_ledger_actions_have_no_team_fence_steps():
    """硬断 B：台账动作禁挂 team/owner/owned/perm 店围栏步（回归 = 全店模式 400 复发）。"""
    fenced = [a for a in VIOLATIONS if "店围栏步" in a]
    assert not fenced, (
        "店围栏豁免动作被挂回店围栏步（全店模式未选店时端上传空 team_id → 400「缺少店铺 ID」）：\n"
        + "\n".join(fenced)
        + "\n若确需店围栏（动作真属某店资源），应从台账移除并走 requireTeamAccess 口径；"
        "若属全局资源，应改 anyteamperm + 服务层租户归属闸。"
    )


def test_anyteamperm_actions_all_registered_in_ledger():
    """硬断 C：auth 含 anyteamperm 的动作必须全在台账内（豁免面不得悄悄扩大）。"""
    missing = [a for a in VIOLATIONS if "未登记台账" in a]
    assert not missing, (
        "ACTION_META 新增了 anyteamperm 动作但未登记 guards.yaml no_team_fence_actions：\n"
        + "\n".join(missing)
        + "\n登记时须写明租户隔离兜底落点（服务层闸）并同步 test_guards_ratchet.py 指纹快照。"
    )


def test_guard_catches_violations():
    """守卫的守卫：三类违规（僵尸台账 / 店围栏回归 / 漏登记）在合成输入上必须全部被抓出。"""
    meta = {
        "item.archiveMaster": ["user", "store", "perm"],   # 店围栏回归（候选甲前形态）
        "item.updateMaster": ["user", "anyteamperm"],
        "purpose.create": ["anyteamperm"],                 # 漏登记（不在台账）
    }
    ledger = ["item.archiveMaster", "item.updateMaster", "item.ghostRenamed", "item.updateMaster"]
    found = find_violations(meta, ledger)
    assert any("item.ghostRenamed" in x and "不存在于 ACTION_META" in x for x in found), found
    assert any("item.updateMaster" in x and "重复" in x for x in found), found
    assert any(
        "item.archiveMaster" in x and "店围栏步" in x and "perm" in x for x in found
    ), found
    assert any("purpose.create" in x and "未登记台账" in x for x in found), found
    # 反面：全绿输入不得产出任何违规（防探针把正常态也判红）
    assert find_violations(
        {"item.updateMaster": ["user", "anyteamperm"]}, ["item.updateMaster"]
    ) == []
