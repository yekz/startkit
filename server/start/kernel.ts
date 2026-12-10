// start/kernel.ts — AdonisJS v7 正确格式
// server.use = 全局 middleware（所有请求，路由匹配前）
// router.use = 路由级 middleware（匹配后，handler 前）
// router.named = 命名 middleware（路由组显式引用）
// server.errorHandler = 全局错误处理器
import server from '@adonisjs/core/services/server'
import router from '@adonisjs/core/services/router'

// ── 错误处理器 ──
server.errorHandler(() => import('#exceptions/handler'))

// ── 全局 middleware（所有请求） ──
// P2-21：OTel 必须最先——span 覆盖整条请求链路，在 bodyparser 之前创建
server.use([
  () => import('@adonisjs/otel/otel_middleware'),
  // 小程序端静态资源（server/public/，URL 路径即文件路径，无前缀）。
  // 插在最前段：静态文件请求无需解析请求体，早于 bodyparser 省一次无谓解析；
  // fallthrough=true —— 未命中 public 的文件直接放行后续 middleware/路由，
  // 故与 /uploads（start/routes.ts 手写路由）互不干扰。
  () => import('@adonisjs/static/static_middleware'),
  () => import('#middleware/body_parser_middleware'),
  // CORS 统一走 @adonisjs/cors（配置见 config/cors.ts：origin 白名单 + X-Device-Id 等放行头）
  () => import('@adonisjs/cors/cors_middleware'),
  () => import('#middleware/json_body_middleware'),
])

// ── 路由级 middleware（匹配后） ──
// otel_attributes 放最后——auth_extract 已注入 auth_user，bodyparser 已解析 body.team_id
router.use([
  () => import('#middleware/auth_extract_middleware'),
  () => import('#middleware/otel_attributes_middleware'),
])

// ── 命名 middleware（路由组显式引用） ──
// 8 种旧 auth 类型完整映射 + 2 种安全加固 middleware
export const middleware = router.named({
  // 基础登录检查（ctx.auth_user 存在且 active）
  auth: () => import('#middleware/require_user_middleware'),
  // 店铺访问鉴权（注入 ctx.state.teamId/team/role/perms/member）
  team_access: () => import('#middleware/require_team_access_middleware'),
  // 店铺 owner 鉴权（基于成员记录 role=owner）
  owner: () => import('#middleware/require_owner_middleware'),
  // 店铺 owner 鉴权（基于 team.owner_id，可操作任意状态店铺）
  owned_team: () => import('#middleware/require_owned_team_middleware'),
  // 具体权限点鉴权（需先过 team_access，options: { perms, teamKey }）
  perm: () => import('#middleware/require_perm_middleware'),
  // 跨店平台级权限鉴权（options: { perms }）
  any_perm: () => import('#middleware/require_any_perm_middleware'),
  // 全局管理权限鉴权（任一可见店有该 perm 即可，options: { perms }）
  any_team_perm: () => import('#middleware/require_any_team_perm_middleware'),
  // 组织运营主店鉴权（排班/请假/考勤）
  primary: () => import('#middleware/require_primary_middleware'),
  // 安全加固 L1：/health 端点 token 校验（.env 配 HEALTH_CHECK_TOKEN；未配则跳过）
  health_token: () => import('#middleware/health_token_middleware'),
})
