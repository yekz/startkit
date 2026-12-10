// src/utils/url.ts — URL 解析工具（头像迁移）
// 统一 avatar_url / 图片 URL 的三端渲染适配：
//   - /uploads/xxx → server Drive uploads（新链路）→ 拼 API base
//   - http(s)://xxx → 原样
import { thumbUrl } from '@app/common';

export const API_BASE: string = (import.meta.env.VITE_API_BASE as string | undefined) || '/api';

/**
 * 解析 avatar_url / 图片 URL → 浏览器可直接用的 <img src>。
 * @param raw 存库值（/uploads/xxx 或 http(s)://xxx）
*/
export function resolveAssetUrl(raw: string): string {
  if (!raw) return '';
  if (raw.startsWith('/uploads/')) {
    if (API_BASE.startsWith('http')) {
      const host = API_BASE.replace(/\/api\/?$/, '');
      return host + raw;
    }
    return raw; // 同源部署：/uploads/xxx 直接可用
  }
  if (raw.startsWith('http://') || raw.startsWith('https://')) return raw;
  return raw;
}

/**
 * 缩略图地址（服务端缩略图批，方案 docs/方案/-服务端图片缩略图方案.md §5.3）：
 * 显示尺寸 ≤200rpx（≈100pt）的小图/头像 → 'sm'；>200rpx / 全宽 / 长正文渲染 → 'md'。
 * 全屏预览 / 上传中本地文件保持原图（不调本函数）。
 * 派生规则单源 = @app/common 的 thumbUrl：非 /uploads/ 形态（外链、空值、已派生）原样返回。
*/
export function thumbSrc(raw: string, tier: 'sm' | 'md'): string {
  return resolveAssetUrl(thumbUrl(raw, tier));
}

/**
 * 缩略图 <img> 加载失败的兜底链（缩略图批，方案 §5.3「重点展示位 error 回退切原图」）：
 * 未回填 / 缩略图生成失败（含 sharp 不支持的格式变体）时切回原图，不裂图。
 * 用法：`@error="onThumbError($event, raw)"`——raw 必须是落库原值（非缩略图地址）。
 * 回退一次即打 dataset 标记不再重试——浏览器会把 img.src 归一化为绝对地址，而原图地址可能是
 * 同源相对路径（resolveAssetUrl 的 '/uploads/...' 分支），直接比较 src 判重恒不等 → 会无限重试。
 */
export function onThumbError(e: Event, raw: string | null | undefined): void {
  const img = e.target as HTMLImageElement | null;
  if (!img || img.dataset.thumbFallback === '1') return;
  const orig = resolveAssetUrl(raw || '');
  if (!orig) return;
  img.dataset.thumbFallback = '1';
  img.src = orig;
}
