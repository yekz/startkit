# -*- coding: utf-8 -*-
"""老板（owner）判据单源守卫（2026-10-01 老板裁定批 · 第四期审计 CP-01）。

背景（真实缺陷，非假想）：
  「谁是老板」此前有两套互斥的单路径实现并存——
    · 成员表路径：`team_members.role='owner' AND status='active'`（member-resolution / requireTeamAccess）
    · 建档人路径：`teams.owner_id === userId`（assertOwner / requireOwnedTeam / isAnyTeamOwner 等 13 站点）
  生产实证：同一账号在 team 1/2/3/4 持 active owner 成员行，而这四店 owner_id 全记着另一个人
  ⇒ 成员表路径认她作 4 店老板、owner_id 门禁把她拒之门外，两套门禁给出相反答案且无人报错。

裁定口径（老板 2026-10-01 逐字）：
  「teams.owner_id 怎么定位——降级成『建档人/主老板』标签」；
  老板权威唯一来源＝成员表 active owner 行，一家店可以有多个老板。

判据（全部 fail-closed）：
  G-OW-1  承载位在册：`services/lib/owner-guard.ts` 导出 9 个判据 API，谓词只有 role+status 两条、不含 owner_id。
  G-OW-2  owner_id 不得再当「人」比对（权限判据）：命中处只允许三类点名用途
          （排班桶归属 / 连锁分组键 / 易主接管防护），逐文件计数棘轮只进不退。
  G-OW-3  老板判据禁第二份实现：同一行同时写 role=owner 与 status=active 的只有承载位
          （白名单唯一例外＝cron 的 preload 关系投影，它不是门禁）。
  G-OW-4  消费面锁：判据站点必须 import owner-guard（回退成本地副本即红）。
  G-OW-5  建店播种在位：team.create 给全系统现任老板各播一行 active owner。
  G-OW-6  自带算式自证：旧双路径 / 旧 owner_id 门禁 / 旧判据副本喂给同一套正则必须报红，合法形态不误伤。
  G-OW-7  身份域单源：审批流判据按 openid 锚取成员行，禁把 auth_user.id（users.id 空间）当 members.id 用。

运行：pytest tests/test_owner_single_source.py -v
"""
import re
from pathlib import Path

from _arch_util import ROOT, read_text

ROOT = Path(ROOT)

GUARD = "server/app/services/lib/owner-guard.ts"
SCAN_SKIP_PARTS = {"node_modules", "tmp", "__pycache__", "canon-generated"}

GUARD_API = [
    "isActiveOwnerMember", "isAnyTeamOwner", "assertAnyTeamOwner",
    "ownerTeamIdsFromMembership", "activeOwnerTeamIds",
    "isTeamOwner", "listTeamOwnerIds", "allOwnerUserIds",
]

# ── G-OW-2：owner_id 当「人」比对的合法残留（点名用途 + 基线计数，只进不退）──
#     不是店铺权限（第四期审计另列 P 行，不在 CP-01 范围内）。
#   连锁分组键：getTenantTeamIds 用 owner_id 找「同一建档人的连锁」，命中者是店不是人。
#   易主接管防护：备份恢复比对建档人列是否被改（按裁定，该列仍随 team.create 写入）。
# teams.owner_id 列已从库里删除（租户归属改由 members 承载），故名册当前为空：
# 任何 owner_id 人比对都会直接落进 G-OW-2 的计数，不再需要白名单兜底。
OWNER_ID_LEGIT = {}

# owner_id 与「人」做相等比对／按人取值的形态（左值／右值／where 三种写法都盖住）
OWNER_ID_AS_PERSON = re.compile(
    r"owner_id\)?\s*(?:===|!==|==|!=)"
    r"|(?:===|!==|==|!=)\s*(?:Number\()?[\w?.]*owner_id"
    r"|\.where(?:In)?\(\s*['\"]owner_id['\"]"
)

# ── G-OW-3：同一行同时写 role=owner 与 status=active（判据第二份实现的指纹）──
ROLE_OWNER = re.compile(r"(?:where\(\s*['\"]role['\"]\s*,\s*['\"]owner['\"]|role\s*===\s*['\"]owner['\"])")
STATUS_ACTIVE = re.compile(r"(?:where\(\s*['\"]status['\"]\s*,\s*['\"]active['\"]|status\s*===\s*['\"]active['\"])")
# 白名单：cron 用 preload 一次性拉「本店老板行」做投影（不是门禁，门禁在 owner-guard）
PREDICATE_ALLOWLIST = {
    "server/app/tasks/task_escalate.task.ts": "Lucid preload 关系投影（非门禁）",
}

# ── G-OW-4：判据消费面必须 import owner-guard（站点 → 期望符号）──
CONSUMERS = {
    # team-access 走「已预取行 → owner 店 id 集合」这条腿（`ownerTeamIdsFromRows(rows)` 后再
    # `activeTeamIdsAmong` 过滤），不再单独发一次 `activeOwnerTeamIds()` 查询——两者同属
    # owner-guard 单源，强度不变、少一趟往返。原登记名 `activeOwnerTeamIds` 与真身已分叉（僵尸名）。
    "server/app/auth/team-access.ts": ["isActiveOwnerMember", "ownerTeamIdsFromRows"],
    "server/app/auth/rbac.ts": ["isActiveOwnerMember"],
    # admin-console 的准入判据先经 `actorMemberRows(actor)` 取「这一位人」的全部身份行，
    # 再用 `ownerTeamIdsFromRows(rows)` 判有没有 active 老板席位——行已经在手，不必再发一次
    # `ownerTeamIdsFromMembership(memberId)` 的查询。两者同属 owner-guard 单源，强度不变。
    "server/app/auth/admin-console.ts": ["ownerTeamIdsFromRows"],
    "server/app/services/member-resolution.ts": ["isTeamOwner", "listTeamOwnerIds"],
    # 批次 WB60：离职级联 4 下沉到 `services/lib/pending-node-guard.ts`，controller 侧只留
    #   isTeamOwner，listTeamOwnerIds 的消费面随真身移到该 lib（名册跟站点走，判据强度不变）。
    #   remove／leave／rejoin／revoke／update）整批删除，现只剩读侧投影 ⇒ 不再消费 isTeamOwner。
    "server/app/services/lib/pending-node-guard.ts": ["listTeamOwnerIds"],
    "server/app/controllers/TeamsController.ts": ["isAnyTeamOwner", "allOwnerUserIds"],
    "server/app/controllers/UserController.ts": ["activeOwnerTeamIds"],
    "server/app/services/ApprovalFlowService.ts": ["isTeamOwner", "isAnyTeamOwner"],
    "server/app/services/lib/FlowEngine.ts": ["isTeamOwner"],
}
# handler 内老板护栏（assertAnyTeamOwner）的注册面——逐个点名，防「悄悄改回 is_admin」
GUARDED_CONTROLLERS = [
    "FormMountsController", "FormSchemasController", "FormSubmissionsController",
    "NotifyChannelsController", "NotifyPointController", "NotifyRecordController",
    "admin-auth", "admin-backup", "admin-config", "UserRoleController",
]

_COMMENT = re.compile(r"^\s*(?://|/\*|\*|#)")


def _code_lines(text):
    """去掉整行注释——裁定文本里必然提到 owner_id，不能把它当成判据代码。"""
    return [ln for ln in text.split("\n") if not _COMMENT.match(ln)]


def _ts_files():
    for p in sorted((ROOT / "server/app").rglob("*.ts")):
        rel = p.relative_to(ROOT)
        # 剪枝按「仓库根以下」的段判，禁按绝对段判：本仓纪律＝任务 worktree 落
        # scripts/tmp/<name>，按绝对段判会让那种树里每个文件都被 SKIP_DIRS 的 "tmp"
        # 吃掉 ⇒ 现查恒空、名册反而全量判红（本机实测）。rel 用 POSIX 形，
        # 与 GUARD/白名单/基线条目的斜杠写法同源。
        if SCAN_SKIP_PARTS & set(rel.parts):
            continue
        yield rel.as_posix(), p


def _segment(src, start_marker):
    """取某个 export 函数体（到下一个顶层 export 为止）。"""
    i = src.index(start_marker)
    rest = src[i + len(start_marker):]
    j = rest.find("\nexport ")
    return src[i:] if j < 0 else src[i:i + len(start_marker) + j]


def test_ow1_guard_is_the_carrier():
    """G-OW-1：判据只在承载位定义，谓词就是「老板档 role_id ＋ status=active」（不含 owner_id）。"""
    src = read_text(ROOT / GUARD)
    for name in GUARD_API:
        assert re.search(rf"export (?:async )?(?:function|const) {name}\b", src), f"owner-guard 缺 API：{name}"
    assert "member.role_id === OWNER_ROLE_ID && member.status === 'active'" in src, (
        "同步谓词口径漂移（须 role_id=内置老板档 ∧ status=active）"
    )
    assert "from './member-identity.js'" in src, "老板档 id 未从 member-identity 单源取（禁本地字面量）"
    for fn in ("ownerTeamIdsFromMembership", "isTeamOwner", "listTeamOwnerIds"):
        seg = _segment(src, f"export async function {fn}")
        # 两条合法单源路径：走 SQL 就带齐 role_id+status 两条件；走内存就把判定交给单源谓词。
        if ".where('role_id', OWNER_ROLE_ID)" in seg:
            assert ".where('status', 'active')" in seg, f"{fn} 丢了 status=active 条件（撤权即失权）"
        else:
            assert "isActiveOwnerMember(" in seg or "ownerTeamIdsFromRows(" in seg, (
                f"{fn} 既无 SQL 单源条件，也未委托单源谓词——判据副本出现"
            )
    code = "\n".join(_code_lines(src))
    assert "owner_id" not in code, "owner_id 重新进入判据承载位的代码行（裁定：它只是建档人标签）"


def test_ow2_owner_id_not_used_as_person_test():
    """G-OW-2：owner_id 当「人」比对只允许点名三类用途，逐文件计数棘轮只进不退。"""
    live = {}
    for rel, p in _ts_files():
        hits = [ln.strip()[:120] for ln in _code_lines(read_text(p)) if OWNER_ID_AS_PERSON.search(ln)]
        if rel != GUARD and hits:
            live[rel] = hits

    unexpected = {rel: hits for rel, hits in live.items() if rel not in OWNER_ID_LEGIT}
    assert not unexpected, (
        "teams.owner_id 重新被当老板/权限判据使用（老板 2026-10-01 裁定＝降级为建档人标签）：\n"
        + "\n".join(f"  {rel}: {h}" for rel, hits in unexpected.items() for h in hits)
        + "\n确属排班桶／连锁分组键／易主防护三类合法用途时，须先在 OWNER_ID_LEGIT 点名并写明理由。"
    )
    for rel, (reason, baseline) in OWNER_ID_LEGIT.items():
        n = len(live.get(rel, []))
        assert n <= baseline, (
            f"{rel} 的 owner_id 人比对接点由 {baseline}（{reason}）增至 {n}——棘轮只进不退，"
            "新站点须先过老板裁定再调基线"
        )


def test_ow3_no_second_owner_predicate():
    """G-OW-3：同一行同时写 role=owner 与 status=active 的文件只有承载位。"""
    dupes = []
    for rel, p in _ts_files():
        if rel == GUARD or rel in PREDICATE_ALLOWLIST:
            continue
        for ln in _code_lines(read_text(p)):
            if ROLE_OWNER.search(ln) and STATUS_ACTIVE.search(ln):
                dupes.append(f"{rel}: {ln.strip()[:110]}")
    assert not dupes, (
        "老板判据长出第二份实现（须改调 owner-guard；白名单理由见 PREDICATE_ALLOWLIST）：\n" + "\n".join(dupes)
    )
    # 白名单自我约束：条目指向的文件必须还在，且理由须说明它为何不是门禁
    existing = {rel for rel, _ in _ts_files()}
    for rel, reason in PREDICATE_ALLOWLIST.items():
        assert rel in existing, f"白名单指向的文件不存在：{rel}（该摘掉）"
        assert "非门禁" in reason or "不是门禁" in reason, f"{rel} 的白名单理由须说明它为何不是门禁"


def test_ow4_consumers_go_through_the_guard():
    """G-OW-4：判据消费面 import owner-guard（改回本地副本即红）。"""
    for rel, names in CONSUMERS.items():
        src = read_text(ROOT / rel)
        assert "owner-guard.js" in src, f"{rel} 不再 import owner-guard（老板判据回退成本地实现）"
        for n in names:
            assert re.search(rf"import \{{[^}}]*\b{n}\b[^}}]*\}} from '[^']*owner-guard\.js'", src), (
                f"{rel} 缺 owner-guard 的 {n}（判据未接单源）"
            )
    for ctrl in GUARDED_CONTROLLERS:
        src = read_text(ROOT / "server/app/controllers" / f"{ctrl}.ts")
        # 三枚判据同源，按消费形态各安其位：布尔门禁用 `assertAnyTeamOwner`／`isAnyTeamOwner`；
        # 「身份行已在手、按 owner 店 id 集合判」的场合用 `ownerTeamIdsFromRows`（少一趟查询，
        # 强度不变——它内部就是 `isActiveOwnerMember` 那枚谓词的集合版）。三者都不许在 controller
        # 里重新实现，故本闸只钉「必须来自 owner-guard」。
        assert re.search(
            r"import \{[^}]*\b(?:assertAnyTeamOwner|isAnyTeamOwner|ownerTeamIdsFromRows)\b[^}]*\}"
            r" from '[^']*owner-guard\.js'",
            src,
        ), f"{ctrl} 的老板护栏不是 owner-guard 导出的那份"


def test_ow5_team_create_seeds_all_current_owners():
    """G-OW-5：建店给全系统现任老板各播一行 active owner（「自然而然还是那几个人」的机制）。"""
    src = read_text(ROOT / "server/app/controllers/TeamsController.ts")
    seg = _segment(src, "export async function create")
    assert "allOwnerUserIds()" in seg, "team.create 不再给现任老板播种（新店对现任老板不可见）"
    assert "role_id: OWNER_ROLE_ID" in seg, "team.create 播种的成员行不是老板档角色"
    assert "Members.create(" in seg, "team.create 不再建成员身份行（改回散落写入即失单源）"
    assert "status: 'active'" in seg, "team.create 播种的成员行不是 active"
    # 身份域归一后判据收 **actor**（`{ id, openid }`）而非裸 `auth_user.id`：只传 id 时
    # owner-guard 无从按 openid 回查 `members`（业务人员列／席位是 members.id 域），
    # 会退化成「把 users.id 当 members.id 用」的旧错位形态。两种写法都算接单源，但只认当前形态。
    assert re.search(r"isAnyTeamOwner\(\s*auth_user\s*\)", seg), (
        "team.create 的封闭系统门禁不再走单源（须 `isAnyTeamOwner(auth_user)`，传裸 id 会丢身份域）"
    )


def test_ow7_flow_judgement_anchors_on_openid():
    """G-OW-7：审批流权限判据按 openid 锚取成员行，禁把 auth_user.id 当 members.id 用。

    背景（真实缺陷，2026-11-09 修）：`ApprovalFlowService.canManageFlow` 原先把
    `auth_user.id` 裸传给 `isTeamOwner` / `isAnyTeamOwner`，并在角色权限腿上直接
    `SELECT role_id FROM members WHERE id = ?`。`auth_user.id` 按会话来源分属
    users.id / platform_admins.id 空间，与任一 active 老板的 `members.id` 撞号时，
    非老板即获得审批流的读写权（老板自查清单 P1）。
    本闸钉住修法形态：会话 actor 原样进判据，判据按 openid 取行。
    """
    ctrl = read_text(ROOT / "server/app/controllers/ApprovalFlowsController.ts")
    assert not re.search(r"ApprovalFlowSvc\.\w+\(\s*auth_user\.id\b", ctrl), (
        "ApprovalFlowsController 把裸 auth_user.id 传给了审批流判据——"
        "users.id 空间被当 members.id 用，撞号即越权（P1）"
    )
    assert re.search(r"ApprovalFlowSvc\.\w+\(\s*auth_user\b", ctrl), (
        "控制器不再把会话 actor（带 openid）传给审批流判据"
    )

    svc = read_text(ROOT / "server/app/services/ApprovalFlowService.ts")
    assert "sessionActorMemberRows" in svc, "审批流判据不再经 openid 锚取成员行（退回按 id 猜身份）"
    assert not re.search(r"FROM\s+members\s+WHERE\s+id\s*=\s*\?", svc, re.I), (
        "审批流判据重新出现「按 members.id 取角色」的 SQL 腿——那正是越权入口"
    )
    i = svc.index("async function canManageFlow")
    body = svc[i:i + 1600]
    assert "flowSeatOf(" in body, "canManageFlow 不再先把入参归一成 openid 锚的会话身份"
    assert "sessionActorMemberRows(" in body, "canManageFlow 的角色权限腿不再走 openid 锚"
    assert "isTeamOwner(teamId, seat)" in body, "租户 owner 腿不再传会话身份（seat），而是传裸 id"
    assert "isAnyTeamOwner(seat)" in body, "全局 owner 腿不再传会话身份（seat），而是传裸 id"

    ident = read_text(ROOT / "server/app/services/lib/member-identity.ts")
    assert "export type SessionActor" in ident, "member-identity 缺会话 actor 形（openid 锚的单一入口）"
    j = ident.index("export async function sessionActorMemberRows")
    seat_body = ident[j:j + 1200]
    assert "personMemberRowsByOpenid(" in seat_body, "sessionActorMemberRows 未按 openid 取行"
    assert "personMemberRows(" not in seat_body, (
        "sessionActorMemberRows 退回「按 members.id 取行」——越权入口复现（openid 为空时不得猜 id）"
    )

def test_ow6_guard_catches_legacy_duplicate():
    """G-OW-6：自证——改造前的真实旧行必须被 G-OW-2/3 抓到，当前合法形态不误伤。"""
    # 摘自改造前 member-resolution.getMemberRole（双路径：owner_id 命中即 owner）
    legacy_role = "if (teamId && Number(team.owner_id) === userId) return 'owner'"
    assert OWNER_ID_AS_PERSON.search(legacy_role), "自证失效：G-OW-2 抓不到旧双路径"
    # 摘自改造前 team-access.assertOwner / requireOwnedTeam
    legacy_assert = "if (Number(team?.owner_id) !== userId) throw err.forbidden('仅老板可操作')"
    assert OWNER_ID_AS_PERSON.search(legacy_assert), "自证失效：G-OW-2 抓不到旧 owner_id 门禁"
    # 摘自改造前 member-resolution（判据第二份实现）
    legacy_dup = "const hit = rows.find((r) => r.role === 'owner' && r.status === 'active')"
    assert ROLE_OWNER.search(legacy_dup) and STATUS_ACTIVE.search(legacy_dup), "自证失效：G-OW-3 抓不到判据副本"
    # 基线里的合法文件必须仍有命中（否则该摘掉条目，别留空档）
    for rel in OWNER_ID_LEGIT:
        hits = [ln for ln in _code_lines(read_text(ROOT / rel)) if OWNER_ID_AS_PERSON.search(ln)]
        assert hits, f"{rel} 已无 owner_id 人比对接点——请把 OWNER_ID_LEGIT 的基线摘掉"
    # 误伤反向自证：现网合法形态放行
    legal = "const owned = new Set(members.filter((m) => m.role === 'owner').map((m) => m.team_id))"
    assert not STATUS_ACTIVE.search(legal), "误伤：只含 role 条件的列表投影不该被判据副本抓"
    assert not OWNER_ID_AS_PERSON.search("owner_id: auth_user.id"), "误伤：team.create 写建档人列不是判据"
