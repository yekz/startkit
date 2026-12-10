// 后台共享类型（消费方＝teams/auth 与各页面）

export interface TeamInfo {
  /** 主键（自增整数；类型保留 number | string 兼容历史取值）。 */
  id: number | string;
  name: string;
  address?: string;
  status: string;
  my_role: string;
  version: number;
  settings?: {
    /** 业绩考核三键（方案 §7／R15）：店级开关＋两枚日阈值（金额，0=该腿不考核）。
     *  真值由服务端 transformers/team.ts 恒回三键（含 0）且**只对该店 owner 回**——非 owner 拿不到键，
     *  编辑位须按「键缺失=不显示开关」处理（禁会撒谎的开关）。 */
    perf_review_enabled?: boolean;
    perf_review_min?: number;
    perf_review_reward?: number;
  };
}

export interface UserInfo {
  openid: string;
  nickname: string;
  /** 真名/备注名（后台顶栏真名优先显示，空则回退 nickname）。 */
  display_name?: string;
  avatar_url: string;
  phone?: string;
}

export interface AuditLogInfo {
  id?: number | string;
  team_id: string;
  user_id: string;
  action: string;
  target_type: string;
  target_id: string;
  before: unknown;
  after: unknown;
  created_at: string;
}

export interface BackupLogInfo {
  id?: number | string;
  type: string;
  file: string;
  size: number;
  doc_count: number;
  checksum: string;
  status: string;
  created_at: string;
}

/** 错误日志（error_log，后台「设置-错误日志」tab）。
 * source: server(后端) | client(前端上报)；kind: exception(未预期异常) | defense(越权/冲突) | js(前端JS) | warn(告警)。 */
export interface ErrorLogInfo {
  id?: number | string;
  action: string;
  source: string;
  kind: string;
  client_source?: string; // mp | web（仅 source=client）
  client_type?: string; // error | unhandledrejection（仅 source=client）
  message: string;
  stack?: string;
  page?: string;
  team_id?: string | null;
  team_name?: string | null;
  openid?: string | null;
  code?: number;
  msg?: string;
  created_at: string;
}
