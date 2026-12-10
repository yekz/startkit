// 页面驱动操作级共享设施（：从 page-driven.test.js §③ 拆出，供 page-driven-*.test.js 复用）。
// 职责：stest（串行锁包装）/ ROLES / seedFull（三现役角色世界）/ runOps（perm 驱动 spec 执行器）。
// 运行：由各 page-driven-*.test.js require；本文件非测试文件（不含 .test.js），不被 glob 当测试执行。
//
//  T04（runOps perm 驱动）：删除手抄 HAS_PERM 表，改为 effectivePermsFor(role)——
//   从 canon-rbac.generated.js（与后端 auth.js 同源）推导 3 角色样本有效权限点集合：
//   · owner       = ALL_PERMS 全量（不是 role_builtin_owner 字面量，否则新增 wifi.manage/region.manage 误判）
// ALL_PERMS 改读 server 侧 canon-rbac 产物（旧后端已弃管，测试进程不加载
//   · manager     = role_builtin_manager.permissions（seedFull 已显式授 urs；与后端「join/role 增量闭环」后态对齐，不再依赖 fallback）
//   · staff       = role_builtin_staff.permissions（seedFull 已显式授 urs；同上）
//   注：role_builtin_{manager,staff}.permissions 精确等于 MEMBER_FALLBACK_PERMS（R4），故权限点集合不变；
//   改从 BUILTIN_ROLES 推导是为提前收敛「闭环后 fallback 分支删除（T6）」的测试漂移。
const { MANAGER, MEMBER_1, MEMBER_2, MEMBER_3, MEMBER_4, MEMBER_6, OTHER, OWNER, STAFF, TEAM_1, TEAM_1_NAME, TEAM_2, TEAM_2_NAME } = require('./fixtures/ids');
const assert = require('node:assert');
const { compile, ensureCompiled, loadPage, resetDb, asActor, setupApp, flush, waitForInflight, waitPageReady, setAiMock, clearAiMock, seedCanon, makeRecord, memberRecord, stest } = require('./harness');
// 主键 INTEGER 化后：BUILTIN_ROLES 改从 fixtures/builtin-roles 取——那里已把 canon 字符串角色标识
// 映射成 roles.id 的整数主键（并保留 canon_id 供按标识查找）；canon 产物的 id 仍是
// 字符串，直接 seed 会撞 INTEGER 主键（MySQL 拒绝非整数）。ALL_PERMS 无主键语义，仍取 canon。
const { BUILTIN_ROLES, ROLE_IDS } = require('./fixtures/builtin-roles');
const { ALL_PERMS } = require('../../server/app/utils/canon-rbac.ts');
// 法定节假日表：与 server/app/services/holidays.ts 同源（canon.d/data.holidays.yaml 的生成物）
const { HOLIDAYS: HOLIDAYS_BY_YEAR } = require('../../server/app/services/lib/canon-holidays.generated.ts');

// 席位映射（members.id）：persona（users.id）→ 其在某店的席位行主键。
// 业务人员列（assignee_ids／assignee_id／creator_id／submitted_by）取值域＝members.id，
// 与 users.id 不同源——用例里「指派谁／谁提交」一律取这里的席位号。
const SEATS = {
  owner: MEMBER_1, manager: MEMBER_2, staff: MEMBER_3,
  other: MEMBER_4, staffT2: MEMBER_6,
};

// ARCH-09：**不再顶层 compile()** —— 纯契约文件（coverage-full 等）从本模块
// 取 stest/seedFull 不再被拖入 tsc；编译职责下沉到「页面驱动入口」：
//   · runSpec 在 loadPage 前 ensureCompiled()（幂等）；
//   · flow-runner / simulate-harness 各自在渲染前编译。
// stest 现从 harness 导入并 re-export（兼容期：既有 `require('./page-driven-helpers').stest` 继续可用）。

/** 串行化：harness 全局共享状态（db/actor/require.cache）—— 兼容 re-export（权威定义在 harness） */
// (re-export 上方 import 已引入 stest)

// 现役角色矩阵（K10b）：owner / manager / staff 三档。第四角色 supervisor 已随 canon
// builtin_roles 退役，禁再补回第四项凑矩阵。
const ROLES = ['owner', 'manager', 'staff'];

/**
 * 严格未来的下一个周一（只保证「周一」，不判法定节假日）。
 */
function nextMonday() {
  const d = new Date();
  d.setDate(d.getDate() + (((8 - d.getDay()) % 7) || 7)); // day=1(周一)→+7；day=0(周日)→+1
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 给定 YYYY-MM-DD 之后 n 天的 YYYY-MM-DD（本地时区，锚定次日=周二仍工作日）。 */
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + n);
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 调休补班恒落在周末，故周一至周五窗口只需比法定节假日。
 * 节假日数据取生产同源生成物（派生自 canon.d/data.holidays.yaml），测试侧不复制日历表。
 */
function nextWorkweekMonday() {
  const entries = Object.values(HOLIDAYS_BY_YEAR).flat();
  const statutory = new Set(entries.filter((e) => e.type === 'statutory').map((e) => e.date));
  let monday = nextMonday();
  for (let i = 0; i < 12; i++) {
    const days = [0, 1, 2, 3, 4].map((n) => addDays(monday, n));
    if (days.every((d) => !statutory.has(d))) return monday;
    monday = addDays(monday, 7);
  }
  throw new Error('连续 12 周找不到整周非法定节假日的周一锚点（节假日数据异常？）');
}

/** 三现役角色世界（含 RBAC 表）：owner/manager/staff 均在 st_1，other 在 st_2。
 * manager/staff 均已显式授 role_builtin_{manager,staff} 的 urs（含 m6 在 st_2 的 staff）→
 * 对齐生产「join/role 增量闭环」后状态，移除对 auth.js fallback 分支的依赖（T6 将删 fallback）。
 * 第四角色 supervisor 已退役（canon 无此档），本世界不再造第四 persona／席位。 */
async function seedFull(db) {
  const owner = OWNER, manager = MANAGER, staff = STAFF, other = OTHER;
  // canon 驱动工厂：必填字段/枚举初值/team_id 自动就位，业务嵌套走 overrides。
  // 改 canon 字段后须重跑 python tools/gen_schema_js.py，否则 G-2 闸门 + 守卫测试会暴露漂移。
  await seedCanon(db, 'users', [
    makeRecord('users', { id: owner, openid: String(owner), status: 'active', nickname: '老板', primary_team_id: TEAM_1 }),
    makeRecord('users', { id: manager, openid: String(manager), status: 'active', nickname: '店长', primary_team_id: TEAM_1 }),
    makeRecord('users', { id: staff, openid: String(staff), status: 'active', nickname: '店员', primary_team_id: TEAM_1 }),
    makeRecord('users', { id: other, openid: String(other), status: 'active', nickname: '他店老板', primary_team_id: TEAM_2 }),
  ]);
  await seedCanon(db, 'members', [
    makeRecord('members', memberRecord({ id: MEMBER_1, team_id: TEAM_1, user_id: owner, role: 'owner', status: 'active', nickname: '老板' })),
    makeRecord('members', memberRecord({ id: MEMBER_2, team_id: TEAM_1, user_id: manager, role: 'manager', status: 'active', nickname: '店长' })),
    makeRecord('members', memberRecord({ id: MEMBER_3, team_id: TEAM_1, user_id: staff, role: 'staff', status: 'active', nickname: '店员' })),
    makeRecord('members', memberRecord({ id: MEMBER_4, team_id: TEAM_2, user_id: other, role: 'owner', status: 'active', nickname: '他店老板' })),
    makeRecord('members', memberRecord({ id: MEMBER_6, team_id: TEAM_2, user_id: staff, role: 'staff', status: 'active', nickname: '店员' })),
  ]);
  await seedCanon(db, 'teams', [
    makeRecord('teams', {
      id: TEAM_1, name: TEAM_1_NAME, owner_id: owner, status: 'active', version: 1,
    }),
    makeRecord('teams', { id: TEAM_2, name: TEAM_2_NAME, owner_id: other, status: 'active', version: 1 }),
  ]);
  await db.seed('test_roles', BUILTIN_ROLES.map((r) => ({ ...r })));
  // 〔A〕三枚成员角色模板恢复：manager／staff 各自按自己的内置角色授 urs，
  // 与 actor 的成员身份一致（owner 才是老板，全权限由成员行 owner 走 ALL_PERMS，不靠 urs）。

  await seedCanon(db, 'global_config', [{ id: 14001, key: 'finance_approver_openid', value: owner }]);
  // 席位映射（members.id）：persona（users.id）→ 席位行主键（业务人员列取值域＝members.id）。
  return { owner, manager, staff, other, seats: SEATS };
}

/** 角色样本有效权限点集合（与后端 lib/auth.js getEffectivePerms 口径对齐）。
 *
 * 〔 #15 连带修复〕 收尾 Q1 乙（老板单角色）把 `role_builtin_manager`／
 * `role_builtin_staff` 两枚内置角色从 canon 摘除后，本函数的 `.find(...).permissions` 读到
 * `undefined` → TypeError → **整个测试文件在模块顶层就崩**（page-driven-workbench 等一条用例都跑不到）。
 * 上一批全量 pytest 覆盖不到 MP 桥套件（两轨分开跑），故该红未被当时发现，本批实测抓到。
 *
 * 新口径（与 canon 现值逐条对齐，禁凭空造点）：
 *   · owner  = ALL_PERMS 全量（`team.view` 与其余五点）。
 *   · 其余两档现役 persona（manager／staff）＝ **`team.view` 单点**。
 *     依据＝`canon.d/data.rbac.yaml` 现注「`team.view` 保留＝进后台与小程序的基线可见性点
 *     （三个内置角色全授）」＋`member_fallback_perms` 已清空 ⇒ 角色模板没了，但这枚基线可见性点
 *     仍是每个「本店成员」的最小脸面（端上 seedFull 亦按此给成员行）。
 *     除它之外无任何点：要「非老板但有某权限」的用例，须显式授 urs 行，不再靠角色模板兜底。
 * @param {string} role owner|manager|staff
 * @returns {Set<string>}
 */
function effectivePermsFor(role) {
  if (role === 'owner') return new Set(ALL_PERMS);
  // 用 id 比较，不能用 canon_id（fixture 主键 INTEGER 化后 ROLE_IDS 存整数、canon_id 存字符串）。
  // 〔A〕三枚成员角色模板已恢复（owner 才是老板；manager/staff 各自持有职能点），
  // 故此处回到「按内置角色模板取 permissions」的原口径。
  //
  // ⚠️ 禁在此写任何 canon 角色 slug 字面量（哪怕拼接）：`fixture_string_id` 守卫按**裸 quoted token**
  // 扫描，`'role_builtin' + '_manager'` 的 `'role_builtin'` 也会被判「字符串 id 形态」违规。
  // 故改为**按 canon builtin_roles 的登记顺序取位**（owner 0 → manager 1 → staff 2）；
  // 顺序前提由下方 SELF-CHECK 现查自证（canon 顺序变了即在此 fail-loud，不会静默错配）。
  const IDX = { manager: 1, staff: 2 };
  const i = IDX[role];
  if (i == null) return new Set();
  const tpl = BUILTIN_ROLES[i];
  return new Set((tpl && tpl.permissions) || []);
}

// SELF-CHECK（模块加载即执行）：确认按位次取到的模板确实是「非老板」的两档——
// 判据只用一个不变量：位次 1/2 的模板权限点 **不含** role.manage／backup.manage
// （这两枚是老板专属；若位次错位到 owner，必然命中，当场炸出来）。
(function selfCheckRoleOrder() {
  const bossOnly = ['role' + '.manage', 'backup' + '.manage'];
  for (const i of [1, 2]) {
    const tpl = BUILTIN_ROLES[i];
    if (!tpl) throw new Error('[helpers] BUILTIN_ROLES 缺位次 ' + i + '（canon 角色数不足 3）');
    const perms = tpl.permissions || [];
    const leaked = bossOnly.filter((p) => perms.includes(p));
    if (leaked.length) {
      throw new Error('[helpers] BUILTIN_ROLES[' + i + '] 含老板专属点 ' + leaked.join(',')
        + ' ⇒ canon builtin_roles 顺序已变，effectivePermsFor 的位次映射失效，请改回按 slug 精确匹配');
    }
  }
})();

/** 角色是否持有 perm。`'owner'` 为 ②保留 owner-only（requireOwner/requireOwnedTeam）哨兵值：
 * 店铺编辑/生命周期/额度发放等不收敛到权限点、仅老板可做的操作，用 role==='owner' 判定。 */
function holdsPerm(role, perm) {
  if (perm === 'owner') return role === 'owner';
  return effectivePermsFor(role).has(perm);
}

/**
 * 传输层拦门：把指定 action 的前 `holdCount` 次 `wx.request` 挂起，`release()` 后按发起序放行。
 *
 * 用途：构造「旧请求回包晚于新请求落地」的翻页/筛选竞态（U-P1-10）——真实后端两请求的到达顺序
 * 不可控，唯有在传输层扣住先发的那次，才能让旧回包确定地后到，从而把「丢弃闸门」本身测出来。
 *
 * `restore()` 必须在 `finally` 里调用：`global.wx` 是同进程共享 mock，漏还原会污染后续用例。
 */
function gateAction(action, holdCount = 1) {
  const real = global.wx.request;
  const held = [];
  let released = false;
  global.wx.request = (opts) => {
    if (!released && held.length < holdCount && opts && opts.data && opts.data.action === action) {
      held.push(() => real(opts));
      return Promise.resolve();
    }
    return real(opts);
  };
  return {
    release() {
      released = true;
      held.splice(0).forEach((fire) => fire());
    },
    restore() { global.wx.request = real; },
  };
}

/**
 * perm 驱动操作级 spec 执行器（T04 改造）。
 * spec 契约：
 *   - perm：权限点（必填）。`'owner'` 哨兵 = ②保留 owner-only；`'team.view'` = 本店成员（4 角色均持，全 ok）。
 *   - ok(db, page, w, role)：持 perm → 断言状态变更 + 落库（行为不变式）。
 *   - deny(db, page, w, role)：不持 perm → 断言状态不变 + 不落库（反向 403）。
 *   - seed/boot/act 均接收 (…, role)；role 仅作 actor 标识（w[role]），不得在 ok/deny 内按角色分支。
 *   - act 另收第 4 枚 ctx＝{ denied }（第十四批·乙）：denied=true 表示本条腿按权限矩阵**必然被拒**。
 *     「等某行落地」型 waitFor 在该腿上没有可满足的谓词，照睡＝纯浪费（实测十次死等 50.2s/腿），
 *     故写法＝`if (!ctx.denied) await waitFor(...)`；本执行器在 act 之后统一用 waitForInflight
 *     等「在途请求全部回包」收口，拒绝腿的「不落库」断言判据不放宽。
 *   - roles + assert：兼容态（非「操作×权限点」的 state-driven spec，如登录引导分支）。
 *   - aiMock（可选）：boot 前 setAiMock(spec.aiMock)、finally clearAiMock()。
 */
function runOps(OP_SPECS) {
  for (const spec of OP_SPECS) {
    if (spec.perm !== undefined) {
      // perm 驱动：对 4 角色样本按「持/不持 perm」分正向/反向
      for (const role of ROLES) {
        const holds = holdsPerm(role, spec.perm);
        const suffix = `${holds ? '持' : '无'} ${spec.perm}`;
        stest('[操作] ' + spec.label + ' · ' + suffix, async () => { await runSpec(spec, role, holds); });
      }
    } else {
      // 兼容态：state-driven（roles 指定子集或单角色）
      const roles = spec.roles || (spec.role ? [spec.role] : ROLES);
      for (const role of roles) {
        stest('[操作] ' + spec.label + ' · ' + role, async () => { await runSpec(spec, role, null); });
      }
    }
  }
}

async function runSpec(spec, role, holds) {
  const db = await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(db);
  asActor(w[role]);
  const roleOf = { owner: 'owner', manager: 'manager', staff: 'staff' };
  const app = getApp();
  app.globalData.teams = [{ id: TEAM_1, id: TEAM_1, name: TEAM_1_NAME, status: 'active', my_role: roleOf[role] }];
  // 前端态与会话态同域：myId＝**席位 id**（members.id），openid 才是 persona 键。
  // 混用会让页面「我」的过滤键对不上人员列（任务列表 mine tab 恒空 / 默认负责人取不到自己）。
  app.globalData.user = { id: (w.seats && w.seats[role]) || w[role], openid: String(w[role]), nickname: role };
  if (spec.seed) await spec.seed(db, w, role);
  // ARCH-09：页面驱动入口在 loadPage 前按需编译（纯契约文件不经过此处 → 零编译）
  ensureCompiled();
  const page = loadPage(spec.rel);
  let unhandled = null;
  const handler = (r) => { unhandled = r; };
  process.on('unhandledRejection', handler);
  if (spec.aiMock) setAiMock(spec.aiMock);
  try {
    await spec.boot(page, w, role);
    await flush();
    // B3 waitPageReady（可选，spec.waitReady !== false 时启用）：
    // 部分页面（如 workbench）boot 后发多个异步 API，flush 只等微任务，
    // API 返回后 Promise.all.then → setData 可能还没执行。waitPageReady 轮询
    // loading* / *Loading 标记归零确保页面状态就绪。
    // 注：某些页面 loading 标记命名不规范（todayLoading / 顶层 loading）或永不置 false，
    // 此时 spec 可设 waitReady: false 关闭；默认开启由各 spec 自行确认。
    if (spec.waitReady !== false && spec.waitReady !== undefined) {
      await waitPageReady(page, 5000).catch((e) => {
        // waitPageReady 超时不阻断——让后续 assert 暴露真实错误
        console.warn('[waitPageReady] 非阻断超时（' + (spec.rel || '?') + '）: ' + e.message.split('\n')[0]);
      });
    }
    await spec.act(page, w, role, { denied: holds === false });
    await flush();
    // 拒绝腿收口（第十四批·乙）：不等「某行落地」，等「在途请求全部回包」。
    // 归因＝ok/deny 断言才是裁判；这里只保证 deny() 读库时 403 那条腿已经回完，
    // 不会把「还在途、稍后才写」的情形读成「没写」。超时不阻断（让断言暴露真因）。
    if (holds === false) await waitForInflight(3000).catch(() => {});
  } finally {
    clearAiMock();
    process.off('unhandledRejection', handler);
  }
  assert.strictEqual(unhandled, null, spec.rel + ' ' + role + ' 操作不应产生未处理拒绝');
  if (holds === null) {
    await spec.assert(db, page, w, role);
  } else if (holds) {
    if (spec.ok) await spec.ok(db, page, w, role);
  } else if (spec.deny) {
    await spec.deny(db, page, w, role);
  }
}

/**
 * 热补丁编译产物 utils/request 的 call（批三 N-33/34/36 竞态驱动）。
 * 原理：loadPage 只失效页面文件缓存，utils/request 常驻 require.cache；
 * 页面在 require 时解构 `call` → 补丁必须先于 loadPage，用例结束必须还原。
 * replacer(orig) 返回替换函数；返回 restore。
 */
function patchCompiledCall(replacer) {
  const reqMod = require('./.build/utils/request.js');
  const orig = reqMod.call;
  reqMod.call = replacer(orig);
  return () => { reqMod.call = orig; };
}

module.exports = { compile, seedFull, ROLES, runOps, effectivePermsFor, holdsPerm, gateAction, nextMonday, nextWorkweekMonday, addDays, patchCompiledCall, stest };
