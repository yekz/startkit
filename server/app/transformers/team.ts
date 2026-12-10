// transformers/team.ts — Team 模型 → API 视图
// 约束：纯函数，字段白名单显式声明，敏感字段剔除（owner_id/deleted_at/remind_log）
//       settings 出网＝业绩考核三键，且只对该店 owner 回（见下方 item() 内注释）
//       version 为公开乐观锁契约（小程序/管理端 update/delete 均依赖），不可剔除
import { BaseTransformer } from './base.js'
import type Teams from '../models/Teams.js'


/** DECIMAL(12,2) 扁平列 → 出网数字：mysql2 回的是字符串（'1000.00'），NULL/脏值一律落 0＝不考核 */
function decimalOf(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim())
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0
}

export interface TeamDTO {
  id: number
  name: string
  address: string | null
  description: string | null
  logo_url: string | null
  status: string
  sort_order: number
  created_by: number
  version: number
  created_at: string | null
  updated_at: string | null
  /** 扩展字段：由调用方按需注入（不在 model 里） */
  my_role?: string
  is_view?: boolean
  /** 店级设置出网（仅该店 owner 回）：物品全局可见开关（缺省=true）＋审核规则原样回显
   *  ＋业绩考核三键（是否考核／日最低标准／日奖励标准，编辑位读真值用） */
  settings?: {
    perf_review_enabled?: boolean
    perf_review_min?: number
    perf_review_reward?: number
  }
}

class _TeamTransformer extends BaseTransformer<Teams, TeamDTO> {
  item(src: Teams, ctx?: Record<string, unknown>): TeamDTO {
    // 白名单：只返回前端需要的字段，敏感字段（owner_id/deleted_at/remind_log）剔除
    const dto: TeamDTO = {
      id: src.id,
      name: src.name,
      address: src.address ?? null,
      description: src.description ?? null,
      logo_url: src.logo_url ?? null,
      status: src.status,
      sort_order: src.sort_order ?? 0,
      created_by: src.created_by ?? 0,
      version: src.version ?? 1,
      created_at: src.created_at ?? null,
      updated_at: src.updated_at ?? null,
    }
// 扩展字段：model 实例临时属性（list() 里的 my_role/is_view）先写
    // 调用方挂载的临时键（模型未声明列）：交叠型收敛读取形状
    const anySrc = src as Teams & { my_role?: string; is_view?: boolean }
    if (anySrc.my_role) dto.my_role = anySrc.my_role
    if (anySrc.is_view !== undefined) dto.is_view = anySrc.is_view
    // ctx 注入后写 → 覆盖 model 临时属性（调用方显式传入的 ctx 优先级更高）
    if (ctx && 'my_role' in ctx) dto.my_role = ctx.my_role as string
    if (ctx && 'is_view' in ctx) dto.is_view = ctx.is_view as boolean
    // settings 出网：只回业绩考核三键，且只回给该店 owner。
    // 缺键会让已关的开关刷新后显示成「开」（会撒谎的开关），故真值必须由服务端给，禁前端本地乐观回显。
    if (dto.my_role === 'owner') {
      const settings: NonNullable<TeamDTO['settings']> = {}
      // 业绩考核三键读腿：后台与小程序的编辑位吃的就是这三枚真值。
      // 恒回三键（含 0）——缺键会让已关的考核开关刷新后
      // 显示成「开」、已填的阈值显示成默认值，那正是本文件上面注释点名的「会撒谎的开关」。
      // DECIMAL 列经 mysql2 是字符串（'1000.00'），出网归一成 number，端上禁再做二次解析。
      settings.perf_review_enabled = src.settings_perf_review_enabled !== false
      settings.perf_review_min = decimalOf(src.settings_perf_review_min)
      settings.perf_review_reward = decimalOf(src.settings_perf_review_reward)
      dto.settings = settings
    }
    return dto
  }
}

export const TeamTransformer = new _TeamTransformer()
export type TeamTransformerType = typeof TeamTransformer
