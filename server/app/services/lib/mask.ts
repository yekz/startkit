// services/lib/mask.ts — 日志/出参脱敏的单一事实源
//
// 为什么需要：`users.openid` / `users.feishu_open_id` / `phone` 是可直接定位到自然人的标识，
//   落日志即把用户身份写进运维可见面（PM2 out.log、告警转发、排查时粘贴的日志片段）。
//   脱敏若散落各处、各自内联 slice，新增日志点必漏。本文件收敛为唯一实现。
//
// 保留前 6 位的作用：微信 openid 恒为 `o` + 27 位 base64url 随机串，前 6 位足以在日志里
//   区分不同用户、关联同一用户的多次日志，同时使原始标识不可还原。
import { createHash } from 'node:crypto'

/** 默认保留位数——微信 openid / feishu_open_id 的推荐值。手机号等短标识调用方显式传更小值。 */
const DEFAULT_KEEP = 6

/**
 * 标识脱敏：保留前 `keep` 位 + `***`。
 * 空串 / 非字符串 / 长度不足以安全保留（`length <= keep`）时一律返回 `'***'`，不外泄任何字符。
 */
export function maskId(v: unknown, keep: number = DEFAULT_KEEP): string {
  if (typeof v !== 'string' || !v) return '***'
  if (!Number.isFinite(keep) || keep <= 0) return '***'
  if (v.length <= keep) return '***'
  return v.slice(0, keep) + '***'
}

/**
 * 短指纹：供日志关联「同一次尝试 / 同一个码」，但**不可由指纹还原原值**。
 * 用途——需要在日志里保留可关联性、又绝不能落明文凭据的字段（如绑定码）。
 * 取 sha256 前 8 位十六进制：碰撞概率对「同一窗口内的少量尝试」足够低，且长度恒定不泄漏长度信息。
 */
export function fingerprint(v: unknown): string {
  if (typeof v !== 'string' || !v) return '-'
  return createHash('sha256').update(v).digest('hex').slice(0, 8)
}
