// utils/svg-data-uri.ts — SVG 源 → base64 data URI 的唯一入口（铁律 2.6：同一实现只许一份）。
//
// 为什么必须有这一件：微信 `<image>` 不认本地 .svg 路径，只认 base64 SVG data URI；小程序没有 btoa，
//   唯一编码通道＝`wx.arrayBufferToBase64`（ArrayBuffer 进、base64 串出）。故把编码收在本文件，
//
// 编码口径＝UTF-8：先 `unescape(encodeURIComponent(svg))` 把串展开成 UTF-8 字节，再交 wx 编码。
//   （用途名／款名／日期）写进 SVG 文本，latin1 会把码位 >0xFF 的字符截成低 8 位 ⇒ SVG 文本坏掉、
//   图静默空白；而图标源（custom-tab-bar/tab-icons.ts、components/s-icon/index.ts）现查
//   非 ASCII 字面量计数＝0，纯 ASCII 输入下两种编码逐字节同解——取 UTF-8 对所有消费点
//   「只可能对、不可能错」，取 latin1 则给未来的中文图标埋一枚坏图。
//
// 落桩面：`wx.arrayBufferToBase64` 在 `tests/miniprogram/harness.js` 有显式真桩（同步返 base64 串），
//   故测试里经本入口出的 data URI 可解码还原 SVG（`page-driven-hot.test.js` 逐点对账折线）。
//   本文件仍是产品码里的唯一编码入口（页面层/组件层禁写第二份），该收口靠约定与铁律 2.6，不靠脚本。
//   口径提醒：`scripts/check_wx_stub_coverage.mjs` 对全文做正则、**不剥注释**，故本档提及该 API
//   一律让名字收尾在反引号上——写成带括号或点的调用形态会被算成一枚调用位点。

/**
 * SVG 字符串 → `data:image/svg+xml;base64,…`（UTF-8 编码，非 ASCII 内容安全）。
 * @param svg 完整 SVG 文档串（含 `<svg …>` 根标签）
 */
export function svgToDataUri(svg: string): string {
  const utf8 = unescape(encodeURIComponent(svg));
  const buf = new ArrayBuffer(utf8.length);
  const view = new Uint8Array(buf);
  for (let i = 0; i < utf8.length; i += 1) view[i] = utf8.charCodeAt(i);
  return 'data:image/svg+xml;base64,' + wx.arrayBufferToBase64(buf);
}
