// 底部导航线性图标源（stroke=currentColor）。
// 作为图标形状的单一事实源（SSOT）；运行时按主题色替换 currentColor 并编码为 data URI，
// 使 tab 图标跟随主题变色（替代原先写死品牌红的 -active.png 双份图 + CSS 灰度 hack）。
// 规格：24×24、stroke-width 1.5、圆角端点。
// 注：微信 <image> 不支持本地 .svg 路径，但支持 base64 SVG data URI；故此处内联，
// 避免运行时异步读取文件导致首帧闪烁。
// 原 /assets/tabbar/*.svg 遗留副本已清理（仅 5 个、缺 approval，
// 本就是不完整副本）；本文件内联内容即权威源，历史版本见 git（清理前 commit）。
export const TAB_ICONS: Record<string, string> = {
  workbench:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
  task:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6h11"/><path d="M9 12h11"/><path d="M9 18h11"/><path d="M4.5 6l1 1 1.5-2"/><path d="M4.5 12l1 1 1.5-2"/><path d="M4.5 18l1 1 1.5-2"/></svg>',
  approval:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M9 15l2 2 4-4"/></svg>',
  attendance:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="16" y1="2" x2="16" y2="6"/></svg>',
  inventory:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>',
  more:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>',
};
