// verify-fetch.ts — 核验中心数据拉取单源（N-11，审计）
//
// 旧姿势：task.list 缺省请求（无 status、无分页 → 后端默认 20 条窗口）再客户端
// filter submitted/escalated——第 21 条起核验积压被静默吞掉。本模块把过滤下沉到
// 服务端（task.list 支持 status + SQL 层分页），列表拉全、角标读 total，两口径同源。
import { post } from '../api/client';
import type { TaskInstanceWireDTO } from '@app/common';

// 行型单源＝契约 `task.list` 的出网 DTO（`TaskInstanceWireDTO`，源 TaskService/ApiController）。
//  批⑳ 收口：此处曾是 `{ id: number|string; status: string; [key: string]: unknown }`
// 的宽松骨架——业务键全落在索引签名＝unknown，消费页（`VerifyView.vue`）只能靠 `as` 收窄，
// 且 `id: number | string` 在主键整型化后已是谎言（wire 出网是 number）。骨架撤掉，
// 出参直接由 `post()` 的字面量重载从 `ActionContract` 推。
// ⚠️ 下方 `res?.`／`|| []` 是运行期防线、不是类型噪音（`post` 回传的是网关 `data`，脏响应可缺
//    `instances` 甚至为 null，见 verify-fetch.test.ts「脏响应按空处理不抛」那条）——禁按「类型已保证」删掉。
const PAGE_SIZE = 100; // 后端 normalizePagination max=100
const MAX_PAGES = 50;  // 安全上限：total 异常时防无限翻页（5000 条积压封顶）

/** 按状态从服务端过滤拉全（page 循环到 total 为界；短页即停兜底脏响应）。 */
export async function fetchByStatus(status: 'submitted' | 'escalated'): Promise<TaskInstanceWireDTO[]> {
  const acc: TaskInstanceWireDTO[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await post<{ instances?: TaskInstanceWireDTO[]; total?: number }>('task.list', {
      status, page, page_size: PAGE_SIZE,
    });
    const rows = res.instances || [];
    acc.push(...rows);
    if (rows.length < PAGE_SIZE || acc.length >= (res.total ?? acc.length)) return acc;
  }
  return acc;
}

/** badge 计数：不拉行，各一次 page_size=1 读 total 之和（与 fetchByStatus 同过滤口径）。 */
export async function countVerifyPending(): Promise<number> {
  const one = async (status: 'submitted' | 'escalated') => {
    try {
      const res = await post('task.list', { status, page: 1, page_size: 1 });
      return (res.total) || 0;
    } catch {
      return 0;
    }
  };
  return (await one('submitted')) + (await one('escalated'));
}
