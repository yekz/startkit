// server/app/services/lib/wxTpl.ts — 微信模板 ID 配置态判定（叶子模块，零依赖）
// 存在理由：「某模板 ID 是否真的可发」被 wechat.ts（通道判定 / 发送门控）与 wxSubscription.ts
// （订阅真值盘点）共同需要，两边各自实现会漂移，故下沉成叶子、同引一份。
// 消费方：wechat.ts（wechatNotifyReady / sendEmployeeRelationMsg）、wxSubscription.ts。

/** 模板是否已配置真实 ID（空值 / 未登记均视为未配置）。 */
export function tplConfigured(templateId: string | null | undefined): boolean {
  return !!templateId
}
