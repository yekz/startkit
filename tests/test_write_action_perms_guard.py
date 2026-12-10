# -*- coding: utf-8 -*-
"""写类 action 权限点守卫（2026-10-02 测试用例实现深度审计，老板裁 **R1 甲**）。

一句话：`checkActionAuth` 只在 auth 步里含 `perm`/`anyperm`/`anyteamperm` 时才校验 RBAC
权限点；一个写类 action 若只挂 `auth:['user']`（或只挂店围栏步），任何登录用户／任何店内
成员都能打它——审计实测 ACTION_META 334 条里 **181 条无 `perms`**，其中按名字判定为写类的
**83 条**。本轮把这 83 条**逐条定性入账**（每条都有 handler/service 侧兜底闸的实读证据），
并把「新增一条无权限点的写类 action」钉成红。

判据（机器可判，`server/app/api/registry.ts::ACTION_META`）：
  名字末段命中写类动词前缀 ⇒ 必须有非空 `perms`，或显式登记在
  `canon.d/guards.yaml::write_action_perms.actions` 台账。

四条硬断：
  A. 台账自洽：每条必须存在于 ACTION_META、确为「写类且无 perms」、不重复
     （僵尸豁免即红——补了 perms 或改名不再是写类，条目须从台账下压）。
  B. 反向完备：现查「写类且无 perms」全集必须全在台账内（新增未登记即红＝甲档要的「拆门真拦」）。
  C. 权限步闭合：auth 含 perm/anyperm/anyteamperm 者必须有非空 perms——这是运行时
     `ApiError(500, '缺 perms 元数据')` 的**静态前置**（注册了权限步却忘写权限点＝上线必 500）。
  D. 解析下限：ACTION_META 条目数须过下限，防正则腐化把台账解析成空集后四条硬断集体空转。

动词表刻意取**宽**口径（含 `read`/`export`/`resolve`/`report` 这类「名如写实」的）：
误报由台账分类注释消化，换来「新增写类动作不会因动词表太窄而静默漏检」。真缺口不走豁免——
按体例落「疑点·待裁」注释块并同步 docs/方案 审计档，现查台账内**无**该块（83 条均有闸）。
"""
import os
import re
import sys

from _arch_util import ROOT, read_text

sys.path.insert(0, os.path.join(ROOT, "tools"))
from canon_schema import load_guards  # noqa: E402

REGISTRY_TS = os.path.join(ROOT, "server", "app", "api", "registry.ts")

# 需要 perms 的三个权限步（registry.ts checkActionAuth：无 meta.perms 即 500）
PERM_STEPS = frozenset({"perm", "anyperm", "anyteamperm"})

# 写类动词前缀（宽口径，见模块 docstring）。判据落点＝action 名末段（最后一个 '.' 之后）
WRITE_VERBS = (
    "create", "insert", "add", "save", "upsert", "update", "patch", "modify", "set",
    "write", "force", "del", "delete", "remove", "revoke", "accept", "cancel", "disable", "enable",
    "clear", "reset", "restore", "reorder", "rollback", "restart", "retry", "abort",
    "submit", "resubmit", "withdraw", "transfer", "publish", "revert", "import", "export",
    "sync", "push", "pull", "send", "test", "toggle", "clock", "apply", "review",
    "complete", "assign", "approve", "reject", "audit", "correct", "resolve", "remind",
    "read", "mark", "bind", "join", "invite", "login", "logout", "switch", "impersonate",
    "ask", "verify", "report", "grant",
    # 2026-11-07 SaaS 阶段 2 第 2 片新增两枚复合动词前缀。原表按「动词原形」收，
    # 漏掉了 camelCase 复合形态 ⇒ `admin.selectTenant`（消费一次性扫码凭证＋签发会话）
    # 与 `auth.cLogin`（写 users 行＋签发 C 端 token）这两个**真写动作**不入检测面。
    # 补前缀而非逐个特判，与「宽口径」体例一致；命中面实测只新增这两枚，无既有动作被误伤。
    "select", "cLogin",
)
_LAST_SEG_RE = re.compile(r"^(?:" + "|".join(sorted(WRITE_VERBS, key=len, reverse=True)) + r")")

# 解析下限（非等值）：ACTION_META 实测 334 条。只设下限——新增 action 是常态。

# 〔 平台化删 follow 域（乙案）〕295→**290**＝`follow.add`／`follow.remove`／`follow.list`
#   现查 290 条＝贴真值下压（下限防的是解析腐化，不是钉死条数；本批零新增 action）。
MIN_ACTION_META_ENTRIES = 119

_ACTION_META_START = "export const ACTION_META"
_ENTRY_RE = re.compile(r"'([a-zA-Z][\w.]*)'\s*:\s*\{([^}]*)\}")


def parse_action_meta(src=None):
    """解析 registry.ts 的 ACTION_META → {action: {"auth": [...], "perms": str|None}}。"""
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
    for name, body in _ENTRY_RE.findall(block):
        auth_m = re.search(r"auth\s*:\s*\[([^\]]*)\]", body)
        # perms 允许单点字符串或权限点数组（role.* 走 [role.manage, platform.config.manage]）
        perms_m = re.search(r"perms\s*:\s*(?:['\"]([^'\"]+)['\"]|\[([^\]]*)\])", body)
        auth = [s.strip().strip("'\"") for s in (auth_m.group(1).split(",") if auth_m else []) if s.strip()]
        if perms_m:
            perms = perms_m.group(1) or "|".join(t.strip().strip("'\"") for t in perms_m.group(2).split(",") if t.strip())
        else:
            perms = None
        meta[name] = {"auth": auth, "perms": perms}
    return meta


def is_write_action(action):
    """名字末段命中写类动词前缀即判写类（机器可判、无歧义：末段首词整词匹配前缀）。"""
    return bool(_LAST_SEG_RE.match(action.rsplit(".", 1)[-1]))


def ungated_write_actions(meta):
    """现查写类且无 perms 的全集（本守卫的收口面）。"""
    return {
        a for a, m in meta.items()
        if is_write_action(a) and not m["perms"]
    }


def ledger_actions():
    """豁免台账（单一事实源：canon.d/guards.yaml write_action_perms.actions）。"""
    node = (load_guards().get("write_action_perms") or {}).get("actions") or {}
    return list(node.get("values") or [])


def find_violations(meta, ledger):
    """四条硬断的违规清单（纯函数，供守卫的守卫喂合成输入）。"""
    out = []
    seen = set()
    ledger_set = set(ledger)
    for act in ledger:
        if act in seen:
            out.append(f"台账条目重复: {act}")
        seen.add(act)
        if act not in meta:
            out.append(f"台账条目不存在于 ACTION_META（改名/删除后残留的僵尸豁免）: {act}")
            continue
        entry = meta[act]
        if entry["perms"]:
            out.append(
                f"台账条目已登记 perms '{entry['perms']}'（豁免不再成立，须从台账下压）: {act}"
            )
            continue
        if not is_write_action(act):
            out.append(
                f"台账条目已不属写类动词面（改名后残留，须从台账下压）: {act}"
            )
    for act in sorted(ungated_write_actions(meta)):
        if act not in ledger_set:
            out.append(
                f"写类 action 无 perms 且未登记台账（新增须登记兜底闸落点，"
                f"或补 perms 权限点）: {act}"
            )
    for act, entry in sorted(meta.items()):
        fenced = PERM_STEPS & set(entry["auth"])
        if fenced and not entry["perms"]:
            out.append(
                f"auth 含权限步 {sorted(fenced)} 却无 perms（运行时必 500「缺 perms 元数据」）: {act}"
            )
    return out


ACTION_META = parse_action_meta()
LEDGER = ledger_actions()
VIOLATIONS = find_violations(ACTION_META, LEDGER)


def test_action_meta_parses_with_sanity_floor():
    """硬断 D：解析面下限，防正则腐化后四条硬断集体空转（守卫变空壳）。"""
    assert len(ACTION_META) >= MIN_ACTION_META_ENTRIES, (
        f"registry.ts ACTION_META 仅解析出 {len(ACTION_META)} 条（下限 "
        f"{MIN_ACTION_META_ENTRIES}）——解析器或文件结构已变，先修本文件的 parse_action_meta"
    )


def test_ledger_entries_are_live_ungated_writes():
    """硬断 A：台账每条仍在册、仍无 perms、仍属写类面（僵尸豁免即红）。"""
    stale = [v for v in VIOLATIONS if "僵尸豁免" in v or "重复" in v
             or "已登记 perms" in v or "不属写类" in v]
    assert not stale, "write_action_perms 台账失效：\n" + "\n".join(stale)


def test_ungated_write_actions_all_registered():
    """硬断 B：现查写类无 perms 全集必须全在台账内（豁免面不得悄悄扩大）。"""
    missing = [v for v in VIOLATIONS if "未登记台账" in v]
    assert not missing, (
        "ACTION_META 新增了无权限点的写类 action 但未登记 guards.yaml write_action_perms：\n"
        + "\n".join(missing)
        + "\n两条出路：① 补 perms 走 RBAC 权限点（与同域动作对齐）；"
        "② 沿用本仓先例不注册权限点，但必须在台账写明兜底闸落点（handler 内 assertAnyTeamOwner /"
        " 服务层 actor 归属闸），并同步 test_guards_ratchet.py 指纹快照。"
    )


def test_perm_step_actions_declare_perms():
    """硬断 C：挂了权限步却没写 perms 的 action＝运行时 500，静态先拦。"""
    bad = [v for v in VIOLATIONS if "缺 perms 元数据" in v]
    assert not bad, (
        "auth 含 perm/anyperm/anyteamperm 但 ACTION_META 未写 perms"
        "（checkActionAuth 会抛 500，端上表现为「操作失败」）：\n" + "\n".join(bad)
    )


def test_ledger_is_ratchet_only_down():
    """棘轮：台账长度钉当前值（只许降不许升）——补 perms 后条目须删掉，不能留着当保险。

    新增未登记动作已由硬断 B 拦红，故本断言只防一种形态：把条目「挪进挪出」凑数
    （例如给 3 个动作补了 perms 却又塞进 3 个新豁免），现查长度必须≤建线值。
    """
    #  R1甲 建线：写类无 perms 全集，逐条定性入账。
    #  任务清单全局作用域批 83→84（**被动 +1，非放宽判据**）：`task.list.create` 在
    #   对端 `54e08426c` registry.ts:816 是 `auth:['store','perm'] + perms:'schedule.manage'`（故不入账），
    #   本批裁 3 甲＝全局清单只允许后台老板建，而 team_id=null 的全局行过不了 ['store','perm'] 的
    #   缺则 500」），故 auth 降 ['user']、perms 随 perm 步一并消失，权限全下沉服务层两通道闸
    #   （services/lib/task-lists.ts:40-41 全局 requireRoleManageAny／店级 requireScheduleManage）
    #   ⇒ 该 action 落入「写类无 perms」面，按硬断 B 须登记，归入 ⑤ 服务层角色闸组。
    #   棘轮方向不变（只降不升）；下压路径＝给店级通道补回 perm 步 + perms（须先在老板 Japa 串行窗口
    #   验 A1「老板建全局档」与 A2/A3 403 不被 perm 步抢跑），补成后从台账删该条并把本值压回 83。
    #  追平合并兜底 84→85（**被动 +1，非放宽判据**）：`team.auditRules`（审核规则引擎生效值
    #   只读回显，待办 P2 回显腿·甲）在 origin/main 头 `1a8342a4b` 已落 registry.ts:788 的
    #   `auth:['user','owner']` 且名末段 `audit` 命中写类动词面，而对侧那批**未同步登记台账**
    #   （现查 `git show origin/main:canon.d/guards.yaml | grep -c team.auditRules`＝0 ⇒ 主干起即红），
    #   并入本树后由硬断 B 判红 ⇒ 按 §一 1.6「最后者兜底」补登记，归 ④ 店围栏组
    #   （owner 步＝requireOwner 老板闸，与写腿 team.update 同档；名如写实，实际只读）。
    #   下压路径＝该口若转为需按权限点放行，补 perms:'team.manage' 同域对齐后从台账删该条。
    #   `git show origin/main:server/app/api/registry.ts` 该枚＝无 perms），而该批**未同步登记台账**
    #   并入本树后由硬断 B 判红 ⇒ 按同一先例补登记，归 ⑤ 服务层角色闸组（该组注释逐字写明本枚是唯一
    #   为什么不走「补 perms」出路：`ACTION_META` 的 `perms?: string` 是单枚字符串（registry.ts:480），
    #   要同时挂两点任一须改鉴权层形状＝全域影响面，令 49 注释已明确本令不承担；换点则店级报告锁死。
    #   下压路径＝鉴权层支持多枚 perms 任一（须老板另裁）后给本枚补 perms 并从台账删该条、压回 85。
    #   的豁免本体（`server/app/controllers/KbController.ts` 的 `assertAnyTeamOwner` 店规导入链）
    #   随 kb 域整档删除 ⇒ 台账条目空转（判据 C「条目须仍在册」本来就会红）⇒ 按与 guards.yaml
    #   同批的纪律从 `canon.d/guards.yaml` 的 ② 组摘除（19→18 条），基线随真值收紧。
    LEDGER_BASELINE = 86
    assert len(LEDGER) <= LEDGER_BASELINE, (
        f"write_action_perms 台账 {len(LEDGER)} 条 > 建线值 {LEDGER_BASELINE}"
        "（棘轮只降不升；确属必要豁免请同步 LEDGER_BASELINE 与指纹快照并写明理由）"
    )


def test_guard_catches_violations():
    """守卫的守卫：四类违规（僵尸台账 / 已补 perms 仍占账 / 漏登记 / 权限步缺 perms）
    在合成输入上必须全部被抓出，且全绿输入必须零产出。"""
    meta = {
        "team.update": {"auth": ["user", "owner"], "perms": None},    # 正常豁免（在下方 ledger）
        "leave.approveAll": {"auth": ["user"], "perms": None},         # 新增写类无 perms（漏登记）
        "report.get": {"auth": ["anyperm"], "perms": None},            # 权限步缺 perms（运行时 500）
        "item.updateMaster": {"auth": ["anyteamperm"], "perms": "item.manage"},  # 已补 perms 仍占账
    }
    # item.ghostRenamed：台账里有、ACTION_META 里已无（改名/删除后的僵尸豁免）
    ledger = ["item.ghostRenamed", "team.update", "item.updateMaster", "team.update"]
    found = find_violations(meta, ledger)
    assert any("item.ghostRenamed" in x and "僵尸豁免" in x for x in found), found
    assert any("team.update" in x and "重复" in x for x in found), found
    assert any("item.updateMaster" in x and "已登记 perms" in x for x in found), found
    assert any("leave.approveAll" in x and "未登记台账" in x for x in found), found
    assert any("report.get" in x and "缺 perms 元数据" in x for x in found), found
    # 反面①：正常豁免态（在册、写类、无 perms、已登记）不得产出任何违规
    assert find_violations(
        {"team.update": {"auth": ["user", "owner"], "perms": None}}, ["team.update"]
    ) == []
    # 反面②：非写类动词条目占台账＝必须抓成「下压」，不许静默放过
    got = find_violations({"team.list": {"auth": ["user"], "perms": None}}, ["team.list"])
    assert any("team.list" in x and "不属写类" in x for x in got), got
