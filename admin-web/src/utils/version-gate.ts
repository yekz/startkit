// 后台版本闸（P2-23 ①）：登录时判「浏览器所载的前端包」是否已落后于服务端现役包，落后即提示一键刷新。
// 判据 = 构建戳比对：构建戳由 vite 插件 app-build-stamp 在 build 时写进 index.html 的 <meta name="app-build">，
// 所载包从自身 DOM 读、现役包用 no-store 拉一次 /index.html 读（nginx 对 /index.html 已 expires -1，见
// nginx 配置）。dev（vite serve）不注入该 meta ⇒ 判不出 ⇒ 静默，不打扰本地开发。
import { toast } from 'vue-sonner';

const META_TAG = /<meta[^>]*name=["']app-build["'][^>]*>/;
const CONTENT_ATTR = /content=["']([^"']+)["']/;

/** 从 index.html 源码取 app-build 的 content；无 meta（dev／上一代未注入的包）返回空串。 */
export function parseBuildStamp(html: string): string {
  const tag = html.match(META_TAG)?.[0];
  if (!tag) return '';
  return tag.match(CONTENT_ATTR)?.[1] || '';
}

/** 当前页面所载 index.html 的构建戳（= 加载本 bundle 的那份 HTML）。 */
export function localBuildStamp(): string {
  return document.querySelector('meta[name="app-build"]')?.getAttribute('content') || '';
}

/**
 * 拉一次现役 index.html 与所载包比对。
 * 返回 unknown = 判不出（任一侧无戳／请求失败），调用侧禁据此提示。
 */
export async function checkReleaseDrift(): Promise<'ok' | 'stale' | 'unknown'> {
  const local = localBuildStamp();
  if (!local) return 'unknown';
  let html: string;
  try {
    const res = await fetch(`/index.html?_r=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return 'unknown';
    html = await res.text();
  } catch {
    return 'unknown';
  }
  const served = parseBuildStamp(html);
  if (!served) return 'unknown';
  if (served === local) return 'ok';
  toast.warning('后台已发布新版本，请刷新页面加载新版', {
    description: `线上 ${served} · 当前 ${local}`,
    duration: 15000,
    action: { label: '立即刷新', onClick: () => { reloadApp(); } },
  });
  return 'stale';
}

/** 整页重载（index.html 不缓存 ⇒ 重载即取现役包）。 */
export function reloadApp(): void {
  window.location.reload();
}
