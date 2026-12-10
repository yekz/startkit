// 业务实体跳转路由唯一入口（AI 回答行内 ref / 任何「点实体进详情」场景共用）
//
// 为什么收口：同一张 type → 路由表在 qa 页与工作台浮窗各写一份时必然漂移，
// 表现为「同一个实体在全屏问答里能点开、在工作台浮窗里点不动」。实体路由是全局语义，
// 只允许一个定义处（本文件）。
//
// id 口径：跨店聚合回答的实体 id 锚定「teamId::id」；
// 单店回答 id 原样、team_id 由调用方透传。空店（老板全店模式）下透传 team_id=''，
// 由详情页/masterDetail 走各自聚合兜底——**不要**在这里做「空店回退选店」，
// 那会把全局问答降级成单店问答，掩盖问题而非解决问题。

/** 路由构造器：(实体 id, 店 id) => 页面 url */
const BUILDERS: Record<string, (id: string, teamId: string) => string> = {
  task: (id, s) => `/pages/task-detail/index?instance_id=${id}&team_id=${s}`,
};

/**
 * 实体 → 页面 url。未知 type 或空 id 返回空串（调用方据此不跳，不抛）。
 * @param rawId 实体 id，可能是 `teamId::id` 形态（跨店聚合）
 * @param teamId 当前上下文店 id（空串=全店模式）
 */
export function entityUrl(type: string, rawId: unknown, teamId: string): string {
  const build = BUILDERS[type];
  if (!build) return '';
  let raw = String(rawId === null || rawId === undefined ? '' : rawId);
  if (!raw) return '';
  let team = teamId;
  const sep = raw.indexOf('::');
  if (sep >= 0) {
    // 跨店聚合：id 自带店前缀，以它为准（当前上下文店可能是空串）
    team = raw.slice(0, sep);
    raw = raw.slice(sep + 2);
  }
  if (!raw) return '';
  return build(raw, team);
}
