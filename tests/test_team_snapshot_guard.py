# -*- coding: utf-8 -*-
"""`teams` 进程内 TTL 快照的执法守卫（2026-10-16 第二十二批 · 老板 2026-10-13 裁候选丁「乙·进程内 TTL」）。

背景（读数，非假想）：
  效率审计 §二十八 的按表榜里，`teams` 是 ctx 袋收成单源之后剩下的**按表最大面**——
  1,206 枚请求 2,767 枚查询＝2.3 枚/请求，三趟恒定且与 actor 无关（同一批店被逐请求反复取）。
  乙档落点＝`server/app/services/lib/team-snapshot.ts` 一次装载、八处派生，
  换掉 `server/app/auth/visible-teams.ts` 的八枚 `teams` 读腿。

判据（全部 fail-closed，零库零网络）：
  G-SS-1  承载位在册：新件导出五枚出口＋TTL 常量＋三枚旗标，且只 import `models/Teams.js`
          （依赖方向锁＝禁 import auth/，从根上挡住「把逐人判定结果缓存进袋」这条越权面，§28.5b 否一）。
  G-SS-2  单源执法：`auth/visible-teams.ts` 内不得再出现 `Teams.query(`／teams Model import，
          且八处读腿全部指向本件出口（防漂移回逐点现查）。
  G-SS-3  失效点名册：八枚写点（TeamsController 六枚 ＋ admin-region 两枚）逐枚必须调 `invalidateTeamSnapshot()`，
          缺一枚即红——禁「靠 TTL 兜」。
  G-SS-4  TTL 上界钉死：常量必须等于 30_000 ms，且落在 5 s～30 s 开区间内；抬档即红（新鲜度是老板裁的，不由代码侧私放）。
  G-SS-5  事务边界形状：`snapshotRows()` 里绕袋分支必须早于 TTL 命中分支（事务内既不读也不写袋）。
  G-SS-6  测试专用出口禁入业务码：`resetTeamSnapshotForTests`／`teamSnapshotStatsForTests` 只许出现在承载位与 `server/tests/`。
  G-SS-7  应急退路在位：关停旗标 `TEAM_SNAPSHOT` 必须仍被承载位读取。
  G-SS-8  装载列白名单：只取消费面四列（2026-11-04 团队组退役后 region_id／settings_inventory_public 摘除），禁整行常驻。
  G-SS-9  自带算式自证：把旧形状塞回鉴权文件／删掉一枚失效点／抬 TTL／让事务腿读写袋，四形态各红一条。
  G-SS-10 Japa 基座默认关停袋（`server/tests/bootstrap.ts` 的旗标行在位）＋删行自证必红。
  G-SS-11 小程序桥三枚直写点（rawSeed／rawUpdate／truncateAll）各补店袋失效＋摘钩子自证必红。
  G-SS-12 冻结件 `auth/team-access.ts` 双面闸（第二十三批）＝「挑活店 id」那枚读腿必须走袋，
          而 `getTeamDoc` 的 seeing-trashed 单读必须保持现查（误接袋＝软删店鉴权语义漂移）；两形态各红一条。
  G-SS-13 失效上收 Lucid 模型钩子（第二十四批·甲乙并的乙腿）＝承载位必须挂 `Teams.after('save'/'delete')`，
          兜住名册之外的实例写（`Teams.create()`／`instance.save()`／`instance.delete()`）；
          同时钉「钩子禁落 `models/Teams.ts`」——那件是 `tools/gen_db_schema.py` 的生成物，手改下次生成必丢；
          摘任一枚钩子／把失效调用塞进生成物，各红一条。
  G-SS-14 执法面自藏在门禁里：`pytest_scope.GUARD_SUITE` 必须含本件（枚数现查随套件变，判据只认本件在不在），
          缺即红＝防「已登记的盲区被后来者顺手删回去」。这条是 G-SS-11 失守账第②根因的永久绊线。
  G-SS-15 第二十七批·裁甲＋裁丙(name) 的 16 枚接袋点位逐枚点名（袋出口锚点在位 ∩ 旧现查形状已摘），
          摘任一枚锚点即红——防止后续批次把这批读腿悄悄改回逐点现查。

本守卫自己的失守账（2026-10-16 第二十四批归因，禁再犯）：
  G-SS-11 落地过（`2532c65c1` 里桥的 18 行），随后在 `1a5e1fc39`／`2b56e9459` 两笔合并中被**整档回退**成
  22 批之前的旧 blob（`5a6fad9b2`，逐字节相同），主干因此恒红一片 E2E 权限族用例。没被拦下系双因：
  ① 那两笔合并头逐字带 `no-verify`，门禁整体未跑（属在册授权，不追改）；② 本件不在
  `pytest_scope.GUARD_SUITE`（当时现查 16 枚）里，改 `server/tests/bridge/**` 的 scope 选不到本守卫，跳门与否都不响。
  ② 已于 2026-10-16 第二十六批闭＝本件登记进 `GUARD_SUITE`，并由上面的 G-SS-14 反向钉住在册面。
  教训＝跨合并的存活只能靠「内容锚点＋恒红守卫」；判回归前先做 blob 对账（`git cat-file` 逐笔数命中），
  再分清「跳门」与「选测盲区」两根因，别先怀疑被测代码。

运行：pytest tests/test_team_snapshot_guard.py -q
"""
import re
from pathlib import Path

from _arch_util import ROOT, read_text

ROOT = Path(ROOT)

LIB = "server/app/services/lib/team-snapshot.ts"
AUTH_FILE = "server/app/auth/visible-teams.ts"
BOOTSTRAP = "server/tests/bootstrap.ts"
BRIDGE = "server/tests/bridge/adonis-bridge.mts"
TEAM_ACCESS = "server/app/auth/team-access.ts"
TEAMS_MODEL = "server/app/models/Teams.ts"
SCOPE_FILE = "scripts/git-hooks/pytest_scope.py"
SELF_NAME = "test_team_snapshot_guard.py"

# G-SS-13 两枚模型钩子的字面锚（改形态即判红，禁「看着像」）
MODEL_HOOK_ANCHORS = [
    "Teams.after('save', () => invalidateTeamSnapshot())",
    "Teams.after('delete', () => invalidateTeamSnapshot())",
]

EXPORTS_REQUIRED = [
    "activeTeamRows",
    "allTeamRows",
    "activeTeamIdsAmong",
    "teamRowsByIds",
    "teamRowById",
    "invalidateTeamSnapshot",
    "resetTeamSnapshotForTests",
    "teamSnapshotStatsForTests",
    "SNAPSHOT_TTL_MS",
]

# 鉴权文件（AUTH_FILE=visible-teams.ts）的单源读腿：现查只走 teamRowsByIds 一枚。
# ai-scope.ts 的 activeTeamIdsAmong 不在本闸判定面内（另一支）；owner_id 退役后
# 按老板取店那条腿随列删除消失。
AUTH_LEGS = [
    "teamRowsByIds",
]

# ── G-SS-3 失效点名册（文件 → 必须自调失效的 handler）──
INVALIDATION_ROSTER = {
    #  随团队组删除：店铺写面（create/update/disable/enable/del/restore）与
    # admin-region 两个 handler 随产品面下线，失效名册只剩成员读侧无写口，故本表为空。
    # 机制保留：新增店写腿须在此登记自调失效。
}

TTL_EXPECTED_MS = 30_000
TTL_FLOOR_MS = 5_000
TTL_CEILING_MS = 30_000

SNAPSHOT_COLUMNS_EXPECTED = {
    "id", "name", "status",
}

WIRED_LEGS = [
    ("server/app/services/lib/owner-guard.ts",
     "return await activeTeamIdsAmong(ids)",
     "whereIn('id', ids).where('status', 'active')"),
    ("server/app/services/lib/owner-guard.ts",
     "const ids = (await activeTeamRows()).map((s) => Number(s.id))",
     "Teams.query().select('id').where('status', 'active')"),
    # 摘除不降低判据强度：其余点位仍逐枚点名，且自证（逐枚摘锚点必红）照旧逐枚跑。
    # 〔 平台化删积分域〕原此处一枚点位在 `server/app/auth/admin-console.ts`
    # admin-console.ts 现存读腿全部走 `Teams.withTrashed(...whereIn('id', ids))`（collectTeams），
    # 摘除不降低判据强度：其余点位仍逐枚点名，且自证（逐枚摘锚点必红）照旧逐枚跑。
    ("server/app/auth/ai-scope.ts",
     "const activeIds = new Set(await activeTeamIdsAmong(out))",
     "whereIn('id', out).where('status', 'active')"),
    ("server/app/controllers/TeamsController.ts",
     "const anyActive = (await activeTeamRows()).length",
     "countRows(Teams.query().where('status', 'active'))"),
    ("server/app/controllers/TeamsController.ts",
     "const allActive = await activeTeamRows()",
     "Teams.query().where('status', 'active').exec()"),
    ("server/app/controllers/TeamMembersController.ts",
     "const teams = await teamRowsByIds(visibleIds)",
     "Teams.query().whereIn('id', visibleIds).exec()"),
    # （`report.get` 的建店读腿 `(await teamRowsByIds(visibleIds)).filter((s) => s.status === 'active')`）
    # /`report.attendance_monthly`），其取店腿在 `AttendanceReportService` 内走
    # `Teams.query().whereIn(...).where('status','active').preload(…)`（带 preload 的聚合读，
    # 摘除不降低判据强度：其余点位仍逐枚点名，且自证（逐枚摘锚点必红）照旧逐枚跑。
    ("server/app/services/FormSubmissionService.ts",
     "teamIds.length ? teamRowsByIds(teamIds) : Promise.resolve([])",
     "Teams.query().whereIn('id', teamIds).select('id', 'name')"),
    # 〔 平台化删积分域〕原此处一枚点位在 `server/app/services/PointsService.ts`
    # （reason/category 词表的可命名店读腿）——该 service 随积分域整档删除，点位无处可立。
]

# 承载位里两枚形状的字面锚（改形态即判红，禁「看着像」）
BYPASS_GUARD = "if (trx != null || snapshotDisabled()) {"
TRX_FETCH_LEG = "fetchRows(trx ?? undefined)"

TEST_ONLY_API = ["resetTeamSnapshotForTests", "teamSnapshotStatsForTests"]

FN_SPLIT_RE = re.compile(r"^export async function (\w+)\(", re.M)


def _handler_body(text: str, name: str) -> str:
    """取 `export async function <name>(` 到下一枚同名顶层导出之间的正文。"""
    hits = list(FN_SPLIT_RE.finditer(text))
    start = None
    for i, m in enumerate(hits):
        if m.group(1) == name:
            start = i
            break
    if start is None:
        return ""
    body_start = hits[start].start()
    body_end = hits[start + 1].start() if start + 1 < len(hits) else len(text)
    return text[body_start:body_end]


def check_lib_shape(lib_src: str) -> list:
    """G-SS-1 / 4 / 5 / 7 / 8 / 9：承载位自身的形状判据。"""
    bad = []
    for name in EXPORTS_REQUIRED:
        if not re.search(r"export (?:async )?(?:function|const) %s\b" % name, lib_src):
            bad.append("G-SS-1 承载位缺出口：%s" % name)

    imported = set(re.findall(r"from '\.\./\.\./([^']+)'", lib_src)) | set(
        re.findall(r"from '\.\./([^']+)'", lib_src)
    )
    auth_imports = [p for p in imported if p.startswith("auth/")]
    if auth_imports:
        bad.append("G-SS-1 承载位 import 了 auth 层（禁把逐人判定结果缓存）：%s" % auth_imports)
    if "models/Teams.js" not in imported:
        bad.append("G-SS-1 承载位未 import teams Model（快照读源丢失）")

    m = re.search(r"(?:export )?const SNAPSHOT_TTL_MS\s*=\s*([\d_]+)", lib_src)
    if not m:
        bad.append("G-SS-4 未找到 SNAPSHOT_TTL_MS 常量")
    else:
        ttl = int(m.group(1).replace("_", ""))
        if ttl != TTL_EXPECTED_MS:
            bad.append("G-SS-4 TTL 现值 %s ≠ 在册裁定值 %s ms（改档须同步 §三十二-32.5 与 Japa ⑦）" % (ttl, TTL_EXPECTED_MS))
        if not (TTL_FLOOR_MS <= ttl <= TTL_CEILING_MS):
            bad.append("G-SS-4 TTL %s ms 越出 [%s, %s] 区间" % (ttl, TTL_FLOOR_MS, TTL_CEILING_MS))

    # G-SS-5 绕袋分支必须早于 TTL 命中分支
    bypass = lib_src.find(BYPASS_GUARD)
    ttl_hit = lib_src.find("Date.now() - snapshot.loadedAt")
    if bypass < 0:
        bad.append("G-SS-5 承载位无事务绕袋判定（事务内不得读写袋）")
    elif ttl_hit < 0:
        bad.append("G-SS-5 承载位无 TTL 命中判定")
    elif bypass > ttl_hit:
        bad.append("G-SS-5 事务绕袋判定排在 TTL 命中之后 ⇒ 事务腿会先读袋")
    if TRX_FETCH_LEG not in lib_src:
        bad.append("G-SS-5 事务腿未把 trx 传给现查（绕袋却查了默认连接＝读已提交态，未提交行看不见）")
    if re.search(r"snapshot = \{[^}]*\}", lib_src) is None:
        bad.append("G-SS-5 承载位无写袋语句")

    if "TEAM_SNAPSHOT" not in lib_src:
        bad.append("G-SS-7 关停旗标 TEAM_SNAPSHOT 不在位（应急退路被删）")

    cols = re.search(r"const SNAPSHOT_COLUMNS = \[([^\]]*)\]", lib_src)
    if not cols:
        bad.append("G-SS-8 未找到装载列白名单")
    else:
        got = {c.strip().strip("'\"") for c in cols.group(1).split(",") if c.strip()}
        if got != SNAPSHOT_COLUMNS_EXPECTED:
            bad.append("G-SS-8 装载列与消费面不符：多/缺 %s" % sorted(got ^ SNAPSHOT_COLUMNS_EXPECTED))
    if "select([...SNAPSHOT_COLUMNS])" not in lib_src.replace("\n", ""):
        bad.append("G-SS-8 装载未走列白名单（整行常驻）")

    if "Object.freeze" not in lib_src:
        bad.append("G-SS-9 快照行未冻结 ⇒ 消费方可把状态带回下一次判定")
    return bad


# Japa 基座里把这枚袋默认关停的那一行（判据全文见该文件注释）
BOOTSTRAP_PIN = "process.env.TEAM_SNAPSHOT ??= '0'"


def check_test_harness_pin(bootstrap_src: str) -> list:
    """G-SS-10：Japa 基座必须默认关停袋。

    为什么这条需要执法：spec 进程与 spawn 出的 server 子进程各持一枚袋，用例播种走
    `TeamFactory` 直写库、不经写侧失效名册 ⇒ 起服在先、建店在后，袋内没有本用例新建的店。
    这一行被删后，权限族定向 Japa 成片返回「暂无可见店铺」（2026-10-16 实测 212 passed / 35 failed），
    报错文本不指向缓存，排查必绕远路。
    """
    bad = []
    if BOOTSTRAP_PIN not in bootstrap_src:
        bad.append("G-SS-10 Japa 基座缺 `%s` ⇒ 跨进程直写库下袋内陈旧" % BOOTSTRAP_PIN)
    if "team_snapshot_ttl.spec.ts" not in bootstrap_src:
        bad.append("G-SS-10 基座注释未点名开袋覆盖腿（删旗标前须先确认该件仍在）")
    return bad


def check_auth_single_source(auth_src: str) -> list:

    """G-SS-2：鉴权文件的 `teams` 读腿必须全部出自单源件。"""
    bad = []
    if "Teams.query(" in auth_src:
        bad.append("G-SS-2 鉴权文件内再现 `Teams.query(` ⇒ 单源被绕过，读腿漂移回逐点现查")
    if re.search(r"from '\.\./models/Teams\.js'", auth_src):
        bad.append("G-SS-2 鉴权文件仍 import teams Model（本批读腿已全部换到 team-snapshot）")
    for name in AUTH_LEGS:
        if not re.search(r"\b%s\(" % name, auth_src):
            bad.append("G-SS-2 鉴权文件缺出口调用：%s（该点读腿未接单源）" % name)
    if "team-snapshot.js" not in auth_src:
        bad.append("G-SS-2 鉴权文件未 import team-snapshot 单源件")
    return bad


def check_invalidation_roster(bodies: dict) -> list:
    """G-SS-3：写侧名册逐枚点名。`bodies`＝{(文件, handler) → 正文}。"""
    bad = []
    for (path, fn), body in bodies.items():
        if not body:
            bad.append("G-SS-3 失效点名册落空：%s::%s 函数体取不到" % (path, fn))
            continue
        if "invalidateTeamSnapshot()" not in body:
            bad.append("G-SS-3 写点缺失效调用：%s::%s（`teams` 行变了必须让本进程袋作废）" % (path, fn))
    return bad


def check_test_only_leak(scans: list) -> list:
    """G-SS-6：测试专用出口禁入业务码。`scans`＝[(相对路径, 文本)]（调用方已按范围取件）。"""
    bad = []
    for path, text in scans:
        if path == LIB or path.startswith("server/tests/") or path.startswith("tests/"):
            continue
        for api in TEST_ONLY_API:
            if re.search(r"\b%s\(" % api, text):
                bad.append("G-SS-6 业务码调了测试专用出口：%s ← %s" % (api, path))
    return bad


def _collect_roster_bodies():
    bodies = {}
    for path, fns in INVALIDATION_ROSTER.items():
        text = read_text(ROOT / path)
        for fn in fns:
            bodies[(path, fn)] = _handler_body(text, fn)
    return bodies


def _business_files():
    """扫 server/app 全部 .ts（承载位与鉴权件之外）找测试专用出口误用。"""
    out = []
    for p in (ROOT / "server" / "app").rglob("*.ts"):
        rel = str(p.relative_to(ROOT)).replace("\\", "/")
        if "node_modules" in rel or ".generated." in rel:
            continue
        out.append((rel, p.read_text(encoding="utf-8")))
    return out


def test_g_ss_1_lib_shape_in册():
    bad = check_lib_shape(read_text(ROOT / LIB))
    assert not bad, "\n".join(bad)


def test_g_ss_2_auth_single_source():
    bad = check_auth_single_source(read_text(ROOT / AUTH_FILE))
    assert not bad, "\n".join(bad)


def test_g_ss_3_invalidation_roster():
    bad = check_invalidation_roster(_collect_roster_bodies())
    assert not bad, "\n".join(bad)


def test_g_ss_6_test_only_api_不入业务码():
    bad = check_test_only_leak(_business_files())
    assert not bad, "\n".join(bad)


def test_g_ss_10_japa_基座默认关停袋():
    src = read_text(ROOT / BOOTSTRAP)
    bad = check_test_harness_pin(src)
    assert not bad, "\n".join(bad)
    # 自证：删掉那一行必红
    assert check_test_harness_pin(src.replace(BOOTSTRAP_PIN, "// 删", 1)), \
        "基座旗标行被删仍判绿 ⇒ G-SS-10 是死闸"


def _bridge_fn_body(bridge_src: str, fn: str):
    """取桥里 `export async function fn(...)` 的函数体（到首个顶格 `}` 为止）。"""
    m = re.search(r"^export async function %s\(" % fn, bridge_src, re.M)
    if not m:
        return None
    rest = bridge_src[m.end():]
    end = rest.find("\n}")
    return rest if end < 0 else rest[:end]


def check_bridge_seed_hooks(bridge_src: str) -> list:
    """G-SS-11：小程序桥的三枚直写点必须补店袋失效。

    桥与 app 同进程，`rawSeed`（整集合 DELETE+INSERT）／`rawUpdate`／`truncateAll`（每用例清库）
    都不走生产写侧名册 ⇒ 不补失效就是把上一批店留给下一条请求。
    实测代价（2026-10-16）＝开袋跑五档 7 枚红，逐枚都是跨店可见性断言。
    """
    bad = []
    if "async function invalidateTeamSnapshotIf(" not in bridge_src:
        bad.append("G-SS-11 桥缺失效闸函数 invalidateTeamSnapshotIf")
    for fn, anchor in (
        ("rawSeed", "await invalidateTeamSnapshotIf(t)"),
        ("rawUpdate", "await invalidateTeamSnapshotIf(t)"),
        ("truncateAll", "await invalidateTeamSnapshotIf('teams')"),
    ):
        body = _bridge_fn_body(bridge_src, fn)
        if body is None:
            bad.append("G-SS-11 桥缺 %s 函数体（判据无法定位直写点）" % fn)
        elif anchor not in body:
            bad.append("G-SS-11 桥的 %s 未补店袋失效 ⇒ 开袋跑 MP 会收获陈旧店" % fn)
    return bad


def test_g_ss_11_桥直写点补失效():
    src = read_text(ROOT / BRIDGE)
    bad = check_bridge_seed_hooks(src)
    assert not bad, "\n".join(bad)
    # 自证：摘掉 rawSeed 那枚钩子必红
    hook = "  await invalidateTeamSnapshotIf(t)\n"
    assert check_bridge_seed_hooks(src.replace(hook, "", 1)), \
        "摘掉桥的一枚直写钩子仍判绿 ⇒ G-SS-11 是死闸"


def check_frozen_leg(src: str) -> list:
    """G-SS-12：冻结件 `auth/team-access.ts` 的接袋面与禁接面各钉一枚闸（第二十三批）。

    钉两件事，缺一即红：
      ① 该接的接了＝`requirePrimaryShopTeam` 的「挑活店 id」读腿走 `teamRowsByIds`，
         不再对 `teams` 现查（这枚腿的消费面只有 `.map(s => s.id)`，换数据源不改判定）。
      ② 不该接的没接＝`getTeamDoc` 必须仍是 `Teams.withTrashed(Teams.query())`。
         它是 del/restore 前置校验与 `rbac.ts` 软删店失败闭合的唯一 seeing-trashed 读源，
         且下游消费快照未装载的 `settings_audit_rules` 列；把它误接进袋＝把「已删店」看成不存在
         ＝403「店铺已删除」退化成 404、软删店的 owner 校验被击穿。
    """
    bad = []
    # 具名 import 的**成员集合**会随消费面增减（现查 `teamRowsByIds, activeTeamIdsAmong`），
    # 故按「team-snapshot 的具名导入里含 teamRowsByIds」判，不钉整行字面量——
    # 钉死整行会让「多接一枚同源出口」也被判红（那不是接袋面丢失）。
    if not re.search(
        r"import \{[^}]*\bteamRowsByIds\b[^}]*\} from '\.\./services/lib/team-snapshot\.js'", src
    ):
        bad.append("G-SS-12 冻结件未 import 快照出口 teamRowsByIds")
    m = re.search(r"^export async function requirePrimaryShopTeam\(", src, re.M)
    if not m:
        bad.append("G-SS-12 定位不到 requirePrimaryShopTeam（判据函数名漂移）")
    else:
        body = src[m.end():]
        end = body.find("\nexport ")
        body = body if end < 0 else body[:end]
        if "await teamRowsByIds(" not in body:
            bad.append("G-SS-12 requirePrimaryShopTeam 的活店读腿未走袋 ⇒ 冻结层接袋面丢失")
        if "Teams.query().whereIn(" in body:
            bad.append("G-SS-12 requirePrimaryShopTeam 仍在对 teams 现查（旧形状未收）")
    if "return await Teams.withTrashed(Teams.query()).where('id', teamId).first()" not in src:
        bad.append("G-SS-12 getTeamDoc 的 seeing-trashed 单读形状被改 ⇒ 软删店鉴权语义漂移（该腿禁接袋）")
    return bad


def test_g_ss_12_冻结件接袋面与禁接面():
    src = read_text(ROOT / TEAM_ACCESS)
    bad = check_frozen_leg(src)
    assert not bad, "\n".join(bad)
    # 自证一：把旧形状塞回 requirePrimaryShopTeam 必红
    assert check_frozen_leg(src.replace(
        "const snapshotRows = await teamRowsByIds(ids.map((n) => Number(n)))",
        "const snapshotRows = await Teams.query().whereIn(ids).where('status', 'active').exec()",
    )), "旧形状塞回冻结件却判绿 ⇒ G-SS-12 的接袋面是死闸"
    # 自证二：把 getTeamDoc 误接进袋（摘掉 withTrashed）必红
    assert check_frozen_leg(src.replace(
        "Teams.withTrashed(Teams.query())", "await teamRowsByIds([teamId]) || Teams.query()", 1,
    )), "getTeamDoc 被误接进袋仍判绿 ⇒ G-SS-12 的禁接面是死闸"


def test_g_ss_9_自证_旧形态必红():
    lib = read_text(ROOT / LIB)
    auth = read_text(ROOT / AUTH_FILE)

    # 形态一：读腿漂移回逐点现查（锚点＝鉴权文件当前的快照读腿；锚点漂移即 fail-loud）
    anchor_leg = "const live = await teamRowsByIds(ids, trx)"
    assert anchor_leg in auth, "G-SS-2 探针锚点漂移：鉴权文件的读腿已改名，先修探针再谈判据"
    assert check_auth_single_source(auth.replace(
        anchor_leg,
        "const live = await Teams.query(qOpts).where('status', 'active').exec()",
    )), "旧形状塞回鉴权文件却判绿 ⇒ G-SS-2 是死闸"

    bodies = _collect_roster_bodies()
    if bodies and any(bodies.values()):
        key = next(k for k in bodies if bodies[k])
        stripped = dict(bodies)
        stripped[key] = bodies[key].replace("invalidateTeamSnapshot()", "/* 漏调 */")
        assert check_invalidation_roster(stripped), "删掉一枚失效调用却判绿 ⇒ G-SS-3 是死闸"
    else:
        fake = {("synthetic.ts", "writeLeg"): "await Teams.create({}); await invalidateTeamSnapshot()"}
        broken = {("synthetic.ts", "writeLeg"): "await Teams.create({});"}
        assert not check_invalidation_roster(fake), "合成样本（已调失效）不应判红"
        assert check_invalidation_roster(broken), "删掉失效调用却判绿 ⇒ G-SS-3 是死闸"

    # 形态三：TTL 被抬档
    assert check_lib_shape(lib.replace(
        "SNAPSHOT_TTL_MS = 30_000", "SNAPSHOT_TTL_MS = 600_000",
    )), "TTL 抬到 10 min 仍判绿 ⇒ G-SS-4 是死闸"

    # 形态四：事务腿也读袋（绕袋守卫被摘掉 ⇒ 事务内命中袋、看不见未提交写入）
    assert check_lib_shape(lib.replace(BYPASS_GUARD, "if (snapshotDisabled()) {", 1)), \
        "摘掉事务绕袋守卫仍判绿 ⇒ G-SS-5 是死闸"
    # 形态五：绕袋但没把 trx 递给现查（读的是池里另一条连接的已提交态）
    assert check_lib_shape(lib.replace(TRX_FETCH_LEG, "fetchRows()", 1)), \
        "事务腿丢 client 仍判绿 ⇒ G-SS-5 的 client 面是死闸"


def check_model_hook_backstop(lib_src: str, teams_src: str) -> list:
    """G-SS-13：失效上收 Lucid 模型钩子（第二十四批·甲乙并的乙腿）。

    钉两件事，缺一即红：
      ① 钩子在位＝承载位挂 `Teams.after('save')` 与 `Teams.after('delete')`。
         名册（G-SS-3）认的是「谁写了店」，八枚点位之外的实例写（主干 Japa 里 30+ 处
         `Teams.create()`）不经控制器 ⇒ 没有这层兜底，袋就靠 TTL 硬扛。
      ② 钩子禁落生成物＝`models/Teams.ts` 里不得出现失效调用。那件由 `tools/gen_db_schema.py`
         按 canon 整档覆盖，写进去的钩子下次生成必丢——丢的那一刻就是 G-SS-11 的重演。
    """
    bad = []
    for anchor in MODEL_HOOK_ANCHORS:
        if anchor not in lib_src:
            bad.append("G-SS-13 承载位缺模型钩子：%s ⇒ 名册之外的实例写留陈旧袋" % anchor)
    if "invalidateTeamSnapshot" in teams_src:
        bad.append("G-SS-13 失效调用落进了生成物 models/Teams.ts ⇒ 下次 gen_db_schema 覆盖即丢")
    return bad


def test_g_ss_13_模型钩子兜实例写():
    lib = read_text(ROOT / LIB)
    teams = read_text(ROOT / TEAMS_MODEL)
    bad = check_model_hook_backstop(lib, teams)
    assert not bad, "\n".join(bad)
    # 自证一：逐枚摘钩子必红（Lucid 无 restore 事件，del/restore 走 save ⇒ save 那枚是唯一兜底）
    for anchor in MODEL_HOOK_ANCHORS:
        assert check_model_hook_backstop(lib.replace(anchor, "", 1), teams), \
            "摘掉模型钩子「%s」仍判绿 ⇒ G-SS-13 的钩子面是死闸" % anchor
    # 自证二：把失效调用塞进生成物必红（锚点漂移即 fail-loud，防探针变死闸）
    anchor_soft = "static override softDeletes = true"
    assert anchor_soft in teams, (
        "G-SS-13 探针锚点漂移：模型模板的软删声明已改名，先修探针再谈判据"
    )
    assert check_model_hook_backstop(
        lib, teams.replace(anchor_soft, anchor_soft + "\n  // invalidateTeamSnapshot()")
    ), "钩子落进生成物仍判绿 ⇒ G-SS-13 的禁落位面是死闸"


# ── G-SS-14 门禁选测面：本件必须在 GUARD_SUITE 里 ──
def _guard_suite_items() -> list:
    """现读 `pytest_scope.GUARD_SUITE`（K5 后＝真 tuple，消费点直接迭代、无 `.split()` 侥幸）。

    按文件路径装载而不动 sys.path：该件模块级只有常量与函数定义，不碰 git、不读库，装载零副作用。
    """
    import importlib.util

    spec = importlib.util.spec_from_file_location("_app_pytest_scope_probe", ROOT / SCOPE_FILE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    suite = mod.GUARD_SUITE
    if isinstance(suite, tuple):
        return list(suite)
    # 兼容旧 str 形态（隐式拼接）：一旦出现即说明 K5 修正被回退，判红由形状守卫另行拦截
    return suite.split()


def check_suite_membership(items: list) -> list:
    bad = []
    if SELF_NAME not in items:
        bad.append(
            "G-SS-14 选测盲区复发＝`pytest_scope.GUARD_SUITE` 不含本守卫 ⇒ 改 `server/tests/bridge/**`／"
            "袋承载位／`TeamsController` 时裁剪集选不到它，已落地件可被合并头整档回退而门禁全程不响"
        )
    return bad


def test_g_ss_14_本件入门禁守卫套件():
    items = _guard_suite_items()
    bad = check_suite_membership(items)
    assert not bad, "\n".join(bad)
    # 自证：把本件从套件里摘掉必红（防后来者顺手删回去）
    assert check_suite_membership([x for x in items if x != SELF_NAME]), \
        "摘掉 GUARD_SUITE 里的本件仍判绿 ⇒ G-SS-14 是死闸"


def check_wired_legs(texts: dict) -> list:
    """G-SS-15：第二十七批裁甲＋裁丙(name) 的 16 枚接袋点位逐枚点名（2026-10-22 删积分域后 14 枚、
    2026-10-23 删报表域后 13 枚）。

    每枚钉两面，缺一即红：
      ① 袋出口锚点在位（该读腿确实换了数据源）；
      ② 旧现查形状已摘（防同一枚读腿留两份口径、或改动只做一半）。
    `texts`＝{相对路径 → 文件文本}，由调用方读取（自证时传改写过的副本）。
    """
    bad = []
    for path, anchor, gone in WIRED_LEGS:
        text = texts.get(path, "")
        if not text:
            bad.append("G-SS-15 接袋点位文件读空：%s" % path)
            continue
        if anchor not in text:
            bad.append("G-SS-15 %s 缺袋出口锚点：%s ⇒ 该读腿漂移回逐点现查" % (path, anchor))
        if gone and gone in text:
            bad.append("G-SS-15 %s 仍含旧现查形状：%s ⇒ 接袋只做一半，同一枚读腿两份口径并存" % (path, gone))
    return bad


def test_g_ss_15_接袋点位逐枚点名():
    paths = sorted({w[0] for w in WIRED_LEGS})
    texts = {p: read_text(ROOT / p) for p in paths}
    bad = check_wired_legs(texts)
    assert not bad, "\n".join(bad)
    # 自证：逐枚摘掉袋出口锚点必红（防死闸）
    for path, anchor, _ in WIRED_LEGS:
        probe = dict(texts)
        probe[path] = texts[path].replace(anchor, "", 1)
        assert check_wired_legs(probe), "摘掉 %s 的接袋锚点仍判绿 ⇒ G-SS-15 是死闸" % path
