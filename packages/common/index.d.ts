// @app/common 类型声明（三端 tsc 消费；与 index.js／index.mjs 的导出集合**逐名一致**）
// 判据：本文件只声明入口真实导出的成员——声明了入口没导出的名字＝幽灵类型（tsc 绿、
// require 侧 undefined），三面对账守卫 = tests/test_common_export_surface.py。
// 包内保留未导出的能力（cache / events / validate 原语 / logger.LEVELS / error-map.describeError）
// 不进本文件；启用时先在消费端落消费点，再三入口（js／mjs／d.ts）同批追加。

// ---- fmt ----
export declare function east8Today(): string;
export declare function daysUntil(dateStr: string | null | undefined): number | null;
export declare function pad(n: number): string;
export declare function formatDate(iso: string | null | undefined): string;
/** 是否周六日（与 weekdayOf 同口径：6=周六、7=周日）。 */
export declare function isWeekend(date: string): boolean;
/** 「永不过期」保质期哨兵（落库即此值；三端读侧一律短路显示「永不过期」，禁任何一端另立字面量） */
export declare const NEVER_EXPIRE_DATE: '2999-12-31';

// ---- datetime 归一化（MySQL prepare 钩子）----
export declare function normalizeDateTime(v: unknown): unknown;

// ---- logger ----
export interface LoggerOptions {
  minLevel?: 'debug' | 'info' | 'warn' | 'error';
  report?: (level: string, msg: string, meta?: unknown) => void;
}
export interface Logger {
  debug(msg: unknown, meta?: unknown): void;
  info(msg: unknown, meta?: unknown): void;
  warn(msg: unknown, meta?: unknown): void;
  error(msg: unknown, meta?: unknown): void;
}
export declare function createLogger(prefix?: string, opts?: LoggerOptions): Logger;

// ---- error-map ----
export declare function isUnauthorized(code: unknown): boolean;
export declare function normalize(
  res: { code?: number; msg?: string; data?: unknown } | null | undefined,
  messages?: Record<number, string> | null
): { ok: true; data: unknown } | { ok: false; code?: number; msg: string };

// ---- action-contract（自动生成，勿手动改） ----
export type { ActionContract, ActionName, ActionContractEntry } from './action-contract';

// ---- DTO types（自动生成，勿手动改；Transformer 返回的纯数据结构） ----
// 由手工白名单改为 `export type *`——wire.ts 新增的 XxxRowDTO/XxxDetailDTO 等
// 几十个 wire 契约 DTO 不再需要逐个登记，只要 dtos.d.ts 存在即全量可达前端。
// 消费端用法：import { type ItemsRowDTO } from '@app/common'。
export type * from './dtos';

// ---- 缩略图 URL 派生（服务端预生成 thumbs/<档>/…，目录名不带点；方案 docs/方案/-服务端图片缩略图方案.md）----
/** 缩略图档位名：sm 长边 480（≤200rpx 小图位）/ md 长边 1080（hero / KB 全宽）；像素值单源在 server 生成端 */
export declare type ThumbTier = 'sm' | 'md';
/** 相对路径核心变换：photos/x.jpg → thumbs/<tier>/photos/x.webp（发射格式统一 webp）；非相对路径/已派生/坏档位 → 原样 */
export declare function thumbRelPath(rel: string, tier: ThumbTier): string;
/** /uploads/ 形态 URL → thumbs 派生（非 /uploads/、已派生、坏档位 → 原样）；凭证类（/uploads/credentials/）恒原样——不产缩略且签名不可剪 */
export declare function thumbUrl(url: string, tier: ThumbTier): string;

// ---- 上传引用形态判据（写侧拒收 ＋ 读侧渲染兜底共用；与 index.js/index.mjs 同实现）----
/** 可落库/可渲染的附件引用：`uploads/…`（可带 `/uploads/` 前缀与凭证签名串）、`https://…`；设备本地临时路径（wxfile:// 等）判 false */
export declare function isUploadRef(url: unknown): boolean;

// ---- TeamScope（跨端统一：真实 team_id 字符串 | '__all__' 全店哨兵）----
/** 全部店铺哨兵值（admin-web auth.ts ALL_TEAMS 的跨端单一出口） */
export declare const ALL_TEAMS: '__all__';
/** 跨端统一 team 作用域：真实 team id 字符串 | 全店哨兵 | null/undefined（未选） */
export declare type TeamScope = string | '__all__';
/** 判断是否全部店铺作用域 */
export declare function isAllTeams(scope: unknown): boolean;
/** TeamScope → 后端 API 参数：真实 scope 返回字符串，全店/空值返回 undefined（后端识别缺省为全店聚合） */
export declare function normalizeTeamScope(scope: unknown): string | undefined;