// server/app/controllers/approval-center-shapes.ts — ApprovalCenterController 的读取面／出网面形状单源
//
// 为什么存在：`tests/test_architecture.py::test_file_size_ratchets` 冻结了
//   ApprovalCenterController.ts 的行数基线（巨型文件只减不增，新内容必须落在新文件），
//   削显式 any 时补的真实型声明照该口径落本文件（同族先例 = services/lib/item-shapes.ts）。
// 纪律：本文件只收审批中心消费的**类型面**，不放函数、不放常量（运行期零内容，编译后即擦除，
//   不给控制器增加任何 require）。新增键前先确认控制器里确有读取点，
//   禁加 `[key: string]: unknown` 索引签名（那等于把 any 袋换成 unknown 袋）。
import type { HttpContext } from '@adonisjs/core/http'
import type { ApprovalCenterItemDTO } from '../transformers/index.js'

/** 审批操作人（auth 链注入 ctx 的 auth_user 形状；控制器内多处签名复用） */
export type Actor = { id: number; openid: string }

/**
 * 审批中心各 handler 的 ctx 形状 = HttpContext ＋ auth 链注入的 auth_user。
 * 具名型单源（控制器内多处签名共用同一枚 auth 槽），auth 槽的读取纪律见 api/ctx-auth.ts。
 */
export type CenterCtx = HttpContext & { auth_user: Actor }

/** pickTasks 的读取面：该函数只读 approval_tasks 这几列（Lucid 模型实例直接可入）。
 *  调用侧以泛型 T 承接，去重前后是同一批实例、无中间拷贝。 */
export interface TaskPickRow {
  id: number
  business_type: string
  business_id: number
  team_id: number
  status: string
  node_seq: number
}

/** detail 的审批任务行：leave/expense/swap 三个 kind 的 tasks 组装成同一形状，
 *  供 actions 计算（currentTask）与 swap 的 timeline 生成消费；其余键不下发。 */
export interface DetailTaskRow {
  id: number
  node_seq: number
  node_name: string
  approver_id: number | null
  status: string
  comment: string | null
  review_at: string | null
  created_at: string | null
  updated_at: string | null
  approver_name: string
  kind: string | null
}

/** timeline 条目：leave/expense 的原生 `timeline` JSON 列条目 ＋ swap 由 approval_tasks 生成的条目。
 *  控制器只读这 5 枚键（user_id 反查姓名、其余透传端上渲染），故只声明这 5 枚；
 *  JSON 列里的其它键由展开原样带出，运行期形状不变。 */
export interface TimelineEntry {
  user_id?: number | null
  user_name?: string
  type?: string
  at?: string | null
  comment?: string | null
}

/** detail 的头部块：三个 kind 各填自己的键，kind 未入任何分支（如 stock）时保持 `{}`，
 *  控制器尾部只追加 applicant_left ⇒ 出网键集合与原实现一致，故全部声明为可选。 */
export interface DetailHeader {
  title?: string
  status?: string
  applicantId?: number | null
  applicantName?: string
  createdAt?: string | null
  fields?: { label: string; value: string }[]
  /** G-3：申请人当前在本店的在职状态标注（仅标注、非拦截门） */
  applicant_left?: boolean
}

/** detail 的各域扩展块：kind 各填自己的键、未填键端上收不到 ⇒ 出网形状逐字不变 */
export interface DetailExtra {
}



/** approval.center 的 data 面：4 枚常键 ＋ 分页 opt-in 时才挂的 3 枚可键
 *  （`total/page/page_size` 由 `if (pg)` 分支后置挂 ⇒ 声明为可选，出网键集合不变）。 */
export interface CenterResponseData {
  items: ApprovalCenterItemDTO[]
  counts: { todo: number; all: number; initiated: number }
  is_admin: boolean
  admin_kinds: string[]
  total?: number
  page?: number
  page_size?: number
}
