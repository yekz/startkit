// 全局配置：云环境 ID 与业务常量（深色主题沿用 原型契约；现行设计令牌）
// P2-⑩：env 不再硬编码——按 wx.getAccountInfoSync().miniProgram.envVersion 派生：
//   develop→dev / trial→test / release→prod；无小程序环境（Node 单测/基础库不支持）时回退 'test'
// 核收口：微信审核通道 envVersion='develop' 却跑在真机上，旧判据（只看 version）会把它
//   打进 127.0.0.1——那是手机自身的 localhost，必然 ERR_CONNECTION_REFUSED。故 dev 分支收窄为
//   「develop 且 platform==='devtools'」双条件；真机（含审核通道）无论 version 取值一律走生产域名。
function resolveEnvMeta() {
  let version = '';
  try {
    if (typeof wx !== 'undefined' && typeof wx.getAccountInfoSync === 'function') {
      const info = wx.getAccountInfoSync();
      version = (info && info.miniProgram && info.miniProgram.envVersion) || '';
    }
  } catch (e) {
    // 无 AccountInfo（如工具预览异常）→ 按未取到处理（走生产域名）
  }
  let platform = '';
  try {
    if (typeof wx !== 'undefined' && typeof wx.getSystemInfoSync === 'function') {
      const sysInfo = wx.getSystemInfoSync();
      platform = (sysInfo && sysInfo.platform) || '';
    }
  } catch (e) {
    // 无 SystemInfo → 视为非开发者工具：宁可打生产也不打手机本机
  }
  let env = 'test';
  if (version === 'develop' && platform === 'devtools') env = 'dev';
  else if (version === 'trial') env = 'test';
  else if (version === 'release') env = 'prod';
  return { env, version, platform };
}

const common = require('@app/common');
const { PROD_API_BASE } = require('./utils/canon-endpoints.generated'); // 生产域名（canon 单一事实源，禁止手改）
import type { ThumbTier } from '@app/common'; // 缩略图档位型（'sm' | 'md'），纯类型导入、编译期擦除

const ENV_META = resolveEnvMeta();
const ENV = ENV_META.env;
// 生产分支取 canon 生成物；dev 分支的 127.0.0.1:3340 端口真值 = canon.d/deploy.yaml dev_server_port
// （两处口径不同：域名走生成物、端口走字面比对）。
const API_BASE = ENV === 'dev' ? 'http://127.0.0.1:3340' : PROD_API_BASE;

// 启动一行环境日志（审核/真机排障判据：vConsole 可见 envVersion、平台与实际域名，截图即可定位环境错配）
console.log('[env] envVersion=' + (ENV_META.version || '(none)')
  + ' platform=' + (ENV_META.platform || '(none)') + ' → ' + ENV + ' ' + API_BASE);

/**
 * 统一解析文件 URL（头像迁移）。
 * avatar_url 存库约定：
 *   - 新上传 → /uploads/avatars/xxx.jpg（相对路径，server Drive uploads）
 *   - http(s)://xxx（全限定 URL，可能来自 admin-web 或历史）
 *   - 空 → 返回 ''
 * 渲染侧（<image src> / Vue <img>）统一调此函数 → 得到可直接用的 URL。
 */
function resolveUploadUrl(url: string) {
  if (!url || typeof url !== 'string') return '';
  if (url.startsWith('/uploads/')) return API_BASE + url;
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  return url; // 其他情况原样返回（兼容未知协议）
}

/**
 * 统一解析 server 静态资源 URL（主题资源外置）。
 * 资源落 `server/public/`（git 跟踪，随部署发布；URL 路径即文件路径、无前缀）：
 *   canon 声明 `/mp/themes/tab/hello-kitty/1.png`（生成期由 gen_theme_code.py 拼内容 hash `?v=xxxxxxxx`）
 *   → 渲染侧必须经本函数拼 apiBase 才能得到可直接使用的地址。
 * 与 resolveUploadUrl 的分工：
 *   - `/uploads/**` = 用户运行态数据（Drive 管理、gitignored）
 *   - `/mp/**`      = 代码资产（主题图等，git 跟踪、内容 hash 版本化）
 * 渲染侧（<image src>）统一调本函数。
 */
function resolveStaticUrl(url: string) {
  if (!url || typeof url !== 'string') return '';
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  // server 静态根下的绝对路径（/mp/...、/uploads/... 等）→ 拼 apiBase
  if (url.startsWith('/')) return API_BASE + url;
  return ''; // 未知形态不渲染，避免 <image> 报错
}

/**
 * 缩略图地址解析：
 * raw（落库值）→ 可直接渲染的缩略图 URL。档位判据：显示位 ≤200rpx → 'sm'；>200rpx / 全宽 / 长正文渲染 → 'md'；
 * 全屏预览 / 上传中本地文件 / AI 核验 → 不调本函数（保持原图）。
 * 派生规则单源 = @app/common 的 thumbUrl（纯字符串）；非 /uploads/ 形态（外链、空值、已派生）
 * 或缩略图不存在时由渲染侧 error 回退原图 —— 本函数失败语义 = 退回原标题地址（等价原图）。
 */
function resolveThumbUrl(url: string, tier: ThumbTier) {
  return resolveUploadUrl(common.thumbUrl(url, tier));
}

module.exports = {
  // 该字段零消费方，仅留下一份与 canon.d/env.yaml 重复的裸写值副本（SSOT 违规面）。
  env: ENV,
  // 新后端 HTTP API 基址（本字段即「小程序切新后端」的唯一开关）：
  //   dev（仅开发者工具，见 resolveEnvMeta 双条件）→ 本地 server，端口 = canon.d/deploy.yaml dev_server_port
  //   trial/release/其余（含真机 develop＝审核通道）→ ECS 生产域名，真值 = canon.d/env.yaml backend.productionBaseUrl
  apiBase: API_BASE,
  pageSize: 20,
  maxPhotos: 3,
  // 统一解析 avatar_url / 图片 URL（相对路径拼 apiBase）
  resolveUploadUrl,
  // 统一解析 server 静态资源 URL（/mp/** 等，拼 apiBase）
  resolveStaticUrl,
  // 缩略图档位地址（sm/md），仅展示位用；预览/本地临时文件保持原图
  resolveThumbUrl,
  // 附件引用形态判据（写侧拒收 / 读侧是否渲染共用）。规则本体单源在
  // @app/common::isUploadRef（三端同一份），此处只做出口、不加第二条规则。
  isUploadRef: common.isUploadRef,
};
