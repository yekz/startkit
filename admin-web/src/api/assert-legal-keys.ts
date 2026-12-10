// 契约层「按键白名单」断言（admin-web 侧，开发期生效）。
// 判据数据 = ./action-keys.generated.ts（自动生成，禁手改）。生成链：
//   python tools/gen_action_contract.py --write
//     → node tools/survey_contract_in_blast.js --emit-keys
//     → 同一份字节落 admin-web/src/api 与 miniprogram/utils 两处。
// 口径：
//   · 合法键 = 契约 `in` ∪ registry defaults ∪ 实体 id 键（生成期三路并集，legalKeysOf() 单源）。
//   · null＝裸基底 action（`in` 无精确声明）→ 跳过断言，避免把「契约没写」误报成「调用写错」。
//   · team_id 是 auth 围栏键，任何 action 都允许携带。
//   · ACTION_KNOWN_EXCESS＝历史越键欠账（--gate 基线件），运行时放行但单列；收敛后重新生成即缩表。
//   · 只查顶层键。嵌套对象归 server 的 Vine schema 管，本断言不递归。
import { ACTION_LEGAL_KEYS, ACTION_KNOWN_EXCESS } from './action-keys.generated';

const AUTH_FENCE_KEYS = ['team_id'] as const;

/** 返回契约外键名（升序）；空数组＝通过。未知 action 与裸基底 action 一律放行。 */
export function checkActionKeys(action: string, data?: Record<string, unknown> | null): string[] {
  if (!data || typeof data !== 'object') return [];
  const legal = ACTION_LEGAL_KEYS[action];
  if (!legal) return [];
  const allowed = new Set<string>([...legal, ...AUTH_FENCE_KEYS, ...(ACTION_KNOWN_EXCESS[action] || [])]);
  return Object.keys(data)
    .filter((k) => !allowed.has(k))
    .sort();
}

/** 开发期硬断言：命中契约外键即抛错。生产剪枝落在调用点（`client.ts` 的开发环境闸），本模块不读环境变量。 */
export function assertLegalKeys(action: string, data?: Record<string, unknown> | null): void {
  const bad = checkActionKeys(action, data);
  if (bad.length) {
    throw new Error(`[contract] ${action} 收到契约外键：${bad.join(', ')}`);
  }
}
