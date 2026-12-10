// transformers/notify-point.ts — NotificationPointConfigs 行 → notify_point.save 出网视图（显式白名单）
//
// 收口站点：controllers/NotifyPointController.ts::save 的出网一律经本层投影，禁直吐裸模型实例。
//
// 白名单 = 通知点配置的产品字段 6 键。
//   `cc_user_ids` 出网仍是 JSON **字符串原样**（模型无 jsonArrayColumns，消费端自行 parse，
//   见 wire.ts 该面注释；禁投影层 parse）。
// 刻意剔除列：`created_at`／`updated_at` 两枚——save 响应在唯一消费端
//   （admin-web NotificationCenterView.vue:425-431）零读取，随后按 notify_point 前缀 invalidate 重拉
//   list，而 list 面由 NotifyPointController.ts::list 手拼、本就不出时间列。
//
// 【契约面】`notify_point.save` 的在册出参 = `wire.ts::NotificationPointConfigRowDTO`（6 键），
//   与本文件 item() 白名单同源。键集单源约束：本文件 item() 与 wire.ts 的字段表必须同集，
//   任一增删列须两处同批改。
//
// 约束（base.ts 三条硬约束）：纯函数、零 DB 查询、零 HttpContext；字段逐个显式声明，禁 `...rest`。
import { BaseTransformer } from './base.js'
import type { NotificationPointConfigRowDTO } from './wire.js'

/** NotificationPointConfigs 行的读取面（与模型列声明同构，测试可直接喂 plain object） */
export type NotifyPointConfigRow = {
  id: number
  notify_type: string
  /** booleanColumns 成员：读路径（after:find）与写路径（赋 boolean）均为真 boolean */
  enabled: boolean
  external: boolean
  /** TEXT 列存 JSON 序列化串；模型未声明 jsonArrayColumns ⇒ 出网原样字符串 */
  cc_user_ids: string
  wechat_rate_limit_seconds: number
}

/**
 * notify_point.save 出网视图 = 在册 6 键（继承 wire.ts 真相）。
 * 重述 `wechat_rate_limit_seconds` 与本文件 NotifyPointConfigRow 读取面同名同源，
 * 供 extractDtos 在产物镜像里保留本投影的独立面名。
 */
export interface NotifyPointConfigRowDTO extends NotificationPointConfigRowDTO {
  wechat_rate_limit_seconds: number
}

class _NotifyPointConfigTransformer extends BaseTransformer<NotifyPointConfigRow, NotifyPointConfigRowDTO> {
  item(src: NotifyPointConfigRow): NotifyPointConfigRowDTO {
    return {
      id: src.id,
      notify_type: src.notify_type,
      enabled: src.enabled,
      external: src.external,
      cc_user_ids: src.cc_user_ids,
      wechat_rate_limit_seconds: src.wechat_rate_limit_seconds,
    }
  }
}

export const NotifyPointConfigTransformer = new _NotifyPointConfigTransformer()
