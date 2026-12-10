// server/database/seeders/BaselineSeeder.ts
// 基准数据造数 —— 空库首次初始化时执行，为 database_seeder 提供 loadBaseline() 所需的
// 账号基座（租户 / 平台账号 / 成员身份 / C 端用户 / 待接受邀请）与表单引擎全局配置。
//
// 【基线规模】刻意保持最小：1 个测试租户、1 名平台管理员、3 条成员行（管理员／员工／
//   已移除各一条）、2 名 C 端用户、1 张待接受邀请。多租户链路的第二个租户由用例自建，
//   不进基线——基线越大，测试之间的隐式耦合越难查。
//
// 【openid 口径】占位假值的判定单源 = server/app/services/openid.ts：仅 28 位标准形态判为
//   真人，余者一律占位。platform_admins 第 1 行用一条真实 openid，让扫码能直连 SaaS 管理后台；
//   其余各行用互不相同的 `o_fake_*`。不能用 ''（openid 上有 UNIQUE，空串只占一个键位，
//   第二个空串即 1062），也不能用 null（NOT NULL 列直接 1048）。
//
// 【执行顺序（文件名排序已固化）】01_BaselineSeeder → 02_ApprovalFlowSeeder →
//   03_ApprovalFormSeeder → 04_database_seeder
//
// 【角色 ID 硬约束】整型 id 由 server/app/auth/builtin-role-ids.ts 的 BUILTIN_ROLE_IDS 给出，
//   键集与 canon `builtin_roles` 逐名相等，由 tests/test_rbac_builtin_roles_sync.py 对账。
//
// 【循环外键陷阱】teams.created_by → members.id，而 members.team_id → teams.id。
//   SET FOREIGN_KEY_CHECKS = 0 包裹整个插入块。
//
// 【幂等】先 DELETE + AUTO_INCREMENT=1 重建。
import { BaseSeeder } from '@adonisjs/lucid/seeders'
import db from '@adonisjs/lucid/services/db'
import { BASELINE_TABLES } from '../seeder_lib/baseline_tables.js'
import { BUILTIN_ROLES } from '../../app/utils/canon-rbac.js'
import { builtinRoleIdOf } from '../../app/auth/builtin-role-ids.js'

/** 统一 FK_CHECKS 开关包装 */
async function fkBlock<T>(fn: () => Promise<T>): Promise<T> {
  await db.rawQuery('SET FOREIGN_KEY_CHECKS = 0')
  try { return await fn() }
  finally { await db.rawQuery('SET FOREIGN_KEY_CHECKS = 1') }
}

export default class extends BaseSeeder {
  override async run() {
    console.log('[BaselineSeeder] 开始灌基准数据（幂等 · 最小基线 1 租户）...')

    // ── 0. 清空基准表（BASELINE_TABLES 顺序已保证先子表后主表）──
    await fkBlock(async () => {
      for (const t of BASELINE_TABLES) await db.rawQuery(`DELETE FROM \`${t}\``)
      for (const t of BASELINE_TABLES) await db.rawQuery(`ALTER TABLE \`${t}\` AUTO_INCREMENT = 1`)
    })
    console.log('  ✓ 基准表已清空')

    // ── 1. roles（canon 生成物直读，禁第二份权限字面量）──
    //    显式整型 id = BUILTIN_ROLE_IDS 约定；scope 决定后台准入域，随角色一起落库。
    const roleId = new Map<string, number>()
    await fkBlock(async () => {
      for (const r of BUILTIN_ROLES) {
        const id = builtinRoleIdOf(r.id)
        if (id == null) throw new Error(`[seeder] canon 角色 ${r.id} 不在 BUILTIN_ROLE_IDS 显式映射，须同步该表`)
        roleId.set(r.id, id)
        await db.rawQuery(
          'INSERT INTO `roles` (`id`, `name`, `permissions`, `scope`, `builtin`, `version`, `desc`) VALUES (?, ?, ?, ?, 1, 1, ?)',
          [id, r.name, JSON.stringify(r.permissions), r.scope, r.desc ?? null],
        )
      }
    })
    console.log(`  ✓ roles: ${BUILTIN_ROLES.length}（canon 直读，id 由 BUILTIN_ROLE_IDS 映射）`)

    // 内置角色 id 一律从 canon 直读表解析；缺任一枚即 fail-fast，避免外键写入无效 role_id
    const mustRoleId = (key: string): number => {
      const v = roleId.get(key)
      if (v === undefined) throw new Error(`[seeder] missing builtin role: ${key}`)
      return v
    }

    // ── 2. teams（1 个测试租户）──
    const TENANTS: [number, string, string, number][] = [
      // [id, name, plan, created_by(member.id)]
      [1, '测试租户', 'standard', 1],
    ]
    await fkBlock(async () => {
      for (const [id, name, plan, createdBy] of TENANTS) {
        await db.rawQuery(
          'INSERT INTO `teams` (`id`, `name`, `status`, `plan`, `version`, `created_by`, `sort_order`) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [id, name, 'active', plan, 1, createdBy, 1],
        )
      }
    })
    console.log(`  ✓ teams: ${TENANTS.length}`)

    // ── 3. members（租户内身份行；唯一键 = (openid, team_id)）──
    //    租户档三枚角色各一条活样本，另加一条 removed 供软删/收回可见性类负例复用。
    const MEMBERS: [number, number, string, number, string, string][] = [
      // [id, team_id, openid, role_id, status, nickname]
      [1, 1, 'o_fake_tenant_owner_001', mustRoleId('role_builtin_owner'), 'active', '测试老板'],
      [2, 1, 'o_fake_tenant_manager_002', mustRoleId('role_builtin_manager'), 'active', '测试店长'],
      [3, 1, 'o_fake_tenant_staff_003', mustRoleId('role_builtin_staff'), 'active', '测试店员'],
      [4, 1, 'o_fake_tenant_left_004', mustRoleId('role_builtin_staff'), 'removed', '测试离职员'],
    ]
    await fkBlock(async () => {
      for (const [id, teamId, openid, memberRoleId, status, nickname] of MEMBERS) {
        await db.rawQuery(
          'INSERT INTO `members` (`id`, `team_id`, `openid`, `role_id`, `status`, `nickname`, `display_name`, `joined_at`) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())',
          [id, teamId, openid, memberRoleId, status, nickname, nickname],
        )
      }
    })
    console.log(`  ✓ members: ${MEMBERS.length}`)

    // ── 4. platform_admins（平台层账号，不隶属任何租户）──
    //    第 1 行是占位 openid＝本机扫码进 SaaS 管理后台的入口账号（部署新项目时替换）。
    const PLATFORM_ADMINS: [number, string, number, string][] = [
      // [id, openid, role_id, nickname]
      [1, 'o_fake_platform_admin_001', mustRoleId('role_builtin_platform_admin'), '平台运营'],
      [2, 'o_fake_platform_ops_002', mustRoleId('role_builtin_platform_admin'), '平台运营备'],
    ]
    await fkBlock(async () => {
      for (const [id, openid, adminRoleId, nickname] of PLATFORM_ADMINS) {
        await db.rawQuery(
          'INSERT INTO `platform_admins` (`id`, `openid`, `role_id`, `status`, `nickname`, `display_name`) VALUES (?, ?, ?, ?, ?, ?)',
          [id, openid, adminRoleId, 'active', nickname, nickname],
        )
      }
    })
    console.log(`  ✓ platform_admins: ${PLATFORM_ADMINS.length}`)

    // ── 5. users（C 端用户，无租户归属）──
    const END_USERS: [number, string, string | null, string][] = [
      // [id, openid, phone, status]
      [1, 'o_fake_end_user_001', '13900000001', 'active'],
      [2, 'o_fake_end_user_002', '13900000002', 'disabled'],
    ]
    await fkBlock(async () => {
      for (const [id, openid, phone, status] of END_USERS) {
        await db.rawQuery(
          'INSERT INTO `users` (`id`, `openid`, `nickname`, `display_name`, `phone`, `status`) VALUES (?, ?, ?, ?, ?, ?)',
          [id, openid, `C端用户${id}`, `C端用户${id}`, phone, status],
        )
      }
    })
    console.log(`  ✓ users(C 端): ${END_USERS.length}`)

    // ── 6. invitations（待接受邀请，承接入伙生命周期）──
    const INVITATIONS: [number, string, number, string][] = [
      // [id, code, role_id, status]
      [1, 'TEST0001', mustRoleId('role_builtin_staff'), 'pending'],
    ]
    await fkBlock(async () => {
      for (const [id, code, inviteRoleId, status] of INVITATIONS) {
        await db.rawQuery(
          'INSERT INTO `invitations` (`id`, `team_id`, `code`, `role_id`, `status`, `invited_by`, `expires_at`) VALUES (?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 7 DAY))',
          [id, 1, code, inviteRoleId, status, MEMBERS[0]?.[0]],
        )
      }
    })
    console.log(`  ✓ invitations: ${INVITATIONS.length}`)

    // ── 7. 最终校验 ──
    const [tRows] = await db.rawQuery('SELECT COUNT(*) AS c FROM `teams`')
    const [mRows] = await db.rawQuery('SELECT COUNT(*) AS c FROM `members`')
    const [pRows] = await db.rawQuery('SELECT COUNT(*) AS c FROM `platform_admins`')
    const [uRows] = await db.rawQuery('SELECT COUNT(*) AS c FROM `users`')
    console.log(
      `\n[BaselineSeeder] ✅ 完成 teams=${tRows[0].c} members=${mRows[0].c}`
      + ` platform_admins=${pRows[0].c} users=${uRows[0].c}`,
    )
    console.log(`[BaselineSeeder]   → 下一步：node ace db:seed --files database/seeders/ApprovalFlowSeeder`)
    console.log(`[BaselineSeeder]   → 然后：  node ace db:seed（业务数据）`)
  }
}
