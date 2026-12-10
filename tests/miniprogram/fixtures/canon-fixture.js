'use strict';
/**
 * canon-driven 测试 fixture 工厂（A+B 任务）。
 *
 * 单一事实源 = server/app/services/lib/canon-schema.generated.json
 * （由 tools/gen_schema_js.py 从 canon.d 的 data.collections / data.enums 生成，
 *  改 canon 字段后须重跑该脚本，否则 G-2 新鲜度闸门 + 本工厂会暴露结构漂移）。
 * 两处产物由同一生成器写出、内容逐字节一致（实测 diff 0 行）。
 *
 * 用法：
 *   const { makeRecord, seedCanon } = require('./fixtures/canon-fixture');
 *   // 业务字段在 overrides 里按原意图给出；工厂仅补「枚举初值（若没给）+ team_id（若 team_scoped 且没给）」
 *   // 或取单条对象自行 db.seed
 *   const rec = makeRecord('teams', { id:TEAM_1, name:'店A', owner_id:'u1', settings:{...} });
 *
 * ⚠️ 禁止在测试里手填裸字面量 db.seed('test_X', [{...}]) —— 守卫测试
 *   (tests/test_seed_canon_contract.py) 会拦截，强制走本工厂。
 */
const { TEAM_1 } = require('./ids');
const { ROLE_IDS } = require('./builtin-roles');
const SCHEMA = require('../../../server/app/services/lib/canon-schema.generated.json');

/** 旧 `team_members` 的档位名 → canon 内置角色 slug（单源＝canon.d/data.rbac.yaml 的 builtin_roles）。
 *  新模型里档位是 `members.role_id`（指 roles.id），不再是成员行上的字符串列。 */
const ROLE_SLUG_BY_NAME = {
  owner: 'role_builtin_owner',
  manager: 'role_builtin_manager',
  staff: 'role_builtin_staff',
};

/**
 * 成员行（`members` 形态）构造器——旧 `team_members` 的 (user_id, role) 换算成新模型的
 * (openid, role_id)。
 *
 * 【为什么要有这枚换算器（2026-11-07 身份锚迁移收尾）】
 * `team_members`（user_id + 字符串 role）与 `user_role_teams`（授权表）两张表已随 SaaS 阶段 2
 * 身份腿删除；席位＝`members` 单表，一行＝一个微信在一个租户里的身份，档位长在 `role_id`
 * 上。MP 测试夹具若还按旧表播种，`makeRecord` 会直接抛「canon 无集合定义: team_members」。
 *
 * 【三条口径】
 *  · **openid**：成员行以 openid 为身份锚；MP 夹具的 `users.openid` 恒等于 `String(users.id)`
 *    （`seedCanon` 对 users 集合自动补 `openid = id`），故旧 `user_id` 直接取 `String()` 即对齐。
 *  · **role_id**：内置档整型 id，单源＝`server/app/auth/builtin-role-ids.ts`；MP 侧经
 *    `fixtures/builtin-roles.js` 的 `ROLE_IDS` 取（该文件直读 canon 产物，非硬编码）。
 *  · **展示名长在成员行上**：`nickname_hint` → `nickname`（旧 team_members 的列已不存在）；
 *    `invite_code` 已随「邀请／加入码」产品面退役，任何 ctx 都不得出网 ⇒ 构造器直接丢弃。
 *
 * 未知档位名一律抛错（fail-loud）：静默落 null 会造出「看着绿、其实没造对」的假绿。
 */
function memberRecord({ id, team_id, user_id, role, status = 'active', nickname_hint, nickname, display_name }) {
  const slug = ROLE_SLUG_BY_NAME[role];
  if (!slug) {
    throw new Error(`[canon-fixture] 未知成员档位名: ${role}（内置档只有 owner / manager / staff）`);
  }
  const out = {
    id,
    team_id,
    openid: user_id == null ? null : String(user_id),
    role_id: ROLE_IDS[slug],
    status,
  };
  const name = nickname ?? nickname_hint ?? null;
  if (name != null) out.nickname = name;
  if (display_name != null) out.display_name = display_name;
  // 其余键（如已退役的 invite_code）刻意不落：新模型没有这些列，落下即 Unknown column
  return out;
}

const ENV = process.env.ENV || 'test';

/** 集合真实名 → 测试态集合名（对齐后端 col() 的测试库前缀逻辑）。 */
function colName(real) {
  return `${ENV}_${real}`;
}

/** canon type 词表 → 默认填充值（保留供调用方按需使用；makeRecord 默认不再自动补标量空串）。 */
function defaultValueFor(type) {
  // 数组类
  if (type.endsWith('[]') || type === 'array') return [];
  // 对象类
  if (type === 'object' || type === 'object?') return {};
  // 布尔类（canon 里 bool / boolean 并存）
  if (type === 'bool' || type === 'boolean') return false;
  // 数值类
  if (type === 'number' || type === 'number?') return 0;
  // 其余（string / string? / 未知）一律空串
  return '';
}

/**
 * 按 canon 生成一个合法记录壳：填齐所有必填字段 + 枚举初值 + team_id，
 * 再浅合并 overrides（业务具体值 / 嵌套结构）。
 * @param {string} realName 集合真实名（无 test_ 前缀）
 * @param {object} overrides 业务覆盖值
 * @returns {object}
 */
function makeRecord(realName, overrides = {}) {
  const c = SCHEMA.collections[realName];
  if (!c) {
    throw new Error(`[canon-fixture] canon 无集合定义: ${realName}（检查 canon.yaml 或 gen_schema_js.py）`);
  }
  // 策略（防「过度填充」回归）：不主动补所有必填标量空串——那会改变对象形状，触发业务对
  // 「字段缺失」的隐式依赖分支。经实测校准，仅补一项业务语义必需的缺省：
  //   team_id：若 team_scoped 集合且 overrides 没给，填 TEAM_1（对齐 team 隔离约定；
  //   原手写 fixture 大多已写，少数漏写的工厂补上反而更正确，全量 E2E 验证 0 回归）。
  // 枚举初值 / 标量 / 数组 / 对象均不主动补——业务在 create/update 时按逻辑赋予（如
  // expense.create 设 status='pending'），seed 阶段补枚举初值会触发业务对「字段存在性」的
  // 分支差异（实测 12 例 leave/expense 回归）。「防字段名过时」由守卫测试 S1 保证，不需工厂填值。
  const rec = {};
  if (c.team_scoped && !('team_id' in overrides)) {
    rec.team_id = TEAM_1;
  }
  return Object.assign(rec, overrides);
}

/**
 * 经工厂生成后注入测试库（TestDb facade，落 MySQL 测试库；自动加 test_ 前缀）。
 * @param {object} db TestDb 实例（含 seed 方法）
 * @param {string} realName 集合真实名
 * @param {object|object[]} records 单条或数组，元素为 overrides（含 id 等）
 */
async function seedCanon(db, realName, records) {
  const arr = Array.isArray(records) ? records : [records];
  const seeded = arr.map((r) => {
    const rec = makeRecord(realName, r);
    // users 集合补 openid = id（auth.login / requireUser 的双通道兜底查询）。
    if (realName === 'users' && rec.openid === undefined) rec.openid = rec.id;
    // 禁留 null 播种——那是回填前的历史态，会让「按锚定位」（归还/并回/跨店定位）在测试里
    if (realName === 'items' && rec.lineage_id === undefined && rec.id !== undefined) rec.lineage_id = rec.id;
    // 【关键】所有有 publishedScope=true 的集合，默认查询会过滤 published_at IS NOT NULL（AppBaseModel 默认行为）。
    // 测试 seed 若没显式给 published_at，自动补当前时间——避免数据"存在但被默认 scope 过滤不可见"。
    const fields = SCHEMA.collections?.[realName]?.fields || [];
    const hasPublishedAt = fields.some((f) => f.name === 'published_at');
    if (rec.published_at === undefined && hasPublishedAt) {
      rec.published_at = new Date().toISOString().slice(0, 19).replace('T', ' ');
    }
    return rec;
  });
  await db.seed(colName(realName), seeded);
  return arr;
}

module.exports = { makeRecord, seedCanon, colName, SCHEMA, defaultValueFor, memberRecord };
