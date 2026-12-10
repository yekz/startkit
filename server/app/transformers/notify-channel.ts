// transformers/notify-channel.ts — NotifyChannels 模型 → API 视图
//
// 出处：《三端契约层引入方案》§3 阶段一 Step 2「裸模型出参收口」（notify 域）。
// 接线面 = `notify_channel.{list,save,toggle}`（三处响应均经本层投影，不出模型实例）。
//
// 收件人展示名口径（「平铺单键，三端同轮改」）：
//   · `user` 关系对象不出网；list 侧 preload('user') 的结果拍平成单键
//     `user_display_name` = display_name → nickname → phone 依次取首个非空，
//     三者皆空或关系缺失为 null。
//   · UI 兜底文案「未知用户」归 admin-web 渲染侧（NotifyChannelsView.vue），
//     服务端只出 null，禁把文案写进投影。
//
//   · `webhook_url` **保留出网**——它是配置项而非用户凭据，且编辑弹窗（NotifyChannelsView.vue:191）
//     要把原值回填进 Input 才能保存；前端只做掩码展示（mask()）。剔除即打断设置页，故不动。
//   · `user_id` 保留（列表行内展示 + 编辑回填）。
//
// 时间列剔除（批L-8）：`created_at`／`updated_at` 不出网——NotifyChannelsView.vue 行内只绑
//   id／channel_type／is_primary／status／user_id／user_display_name／scope／webhook_url／last_sent_at；
//   save 响应零消费后按前缀 invalidate 重拉（:202-209），toggle 只读 status（:220）。
//   任一改回须同批核过消费面，禁为凑键数加回。
//
// 三条硬约束（base.ts）：纯函数 / 无 DB 查询 / 无 HttpContext；显式列字段，无 ...rest。
import { BaseTransformer } from './base.js'
import type { NotifyChannelRowDTO } from './wire.js'
import type NotifyChannels from '../models/NotifyChannels.js'

/** preload('user') 只 select('id','display_name','nickname','phone')；未加载时为 undefined */
type LoadedUser = { display_name?: string | null; nickname?: string | null; phone?: string | null } | null | undefined

class _NotifyChannelTransformer extends BaseTransformer<NotifyChannels, NotifyChannelRowDTO> {
  item(src: NotifyChannels): NotifyChannelRowDTO {
    const u: LoadedUser = (src as unknown as { user?: LoadedUser }).user
    return {
      id: src.id,
      user_id: src.user_id,
      channel_type: src.channel_type,
      webhook_url: src.webhook_url,
      // is_primary 由 AppBaseModel booleanColumns 统一 cast（tinyint → boolean），此处不再归一
      is_primary: src.is_primary,
      scope: src.scope ?? null,
      status: src.status,
      user_display_name: u?.display_name || u?.nickname || u?.phone || null,
      last_sent_at: src.last_sent_at ?? null,
    }
  }
}

export const NotifyChannelTransformer = new _NotifyChannelTransformer()
