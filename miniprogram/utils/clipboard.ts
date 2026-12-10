// 剪贴板复制唯一入口（页面层/组件层禁直调 wx.setClipboardData）。
//
// 背景：wx.setClipboardData 复制成功后微信会自带弹一个原生「内容已复制」提示，
// 与跟主题的 s-toast 气泡叠加成双 toast（搬家箱「导出清单」）。
//
// 抑制口径（三条，缺一都会漏出原生提示）：
//   ① 成功回调里立刻 wx.hideToast()——关掉已渲染的原生提示；wx.hideToast 只作用于
//      wx.showToast 的原生层，不会影响 s-toast 组件气泡；
//   ② 隔一帧再补关一次——覆盖「原生提示晚于成功回调渲染」的时序；
//   ③ 补关之后才发我们的提示：此时若页面取不到 <s-toast> 实例而回退原生 toast，
//      回退的提示也不会被自己关掉。
const { showToast } = require('./toast');

/** 原生提示补关的时延（ms）：短到用户无感，长到覆盖平台侧提示渲染。 */
const NATIVE_TOAST_SUPPRESS_MS = 80;

/**
 * 复制文本到剪贴板，并抑制微信自带的原生提示。
 * @param text 待复制文本（null/undefined 归一为空串）
 * @param title 复制成功后的主题提示文案；缺省只复制、不发提示
 * @param icon 提示图标（success → ✅ / none → 纯文字）
 */
function copyText(text: unknown, title?: string, icon: 'success' | 'none' = 'none') {
  wx.setClipboardData({
    data: String(text === null || text === undefined ? '' : text),
    success: () => {
      wx.hideToast();
      setTimeout(() => {
        wx.hideToast();
        if (title) showToast({ title, icon });
      }, NATIVE_TOAST_SUPPRESS_MS);
    },
    fail: () => showToast({ title: '复制失败', icon: 'none' }),
  });
}

module.exports = { copyText };
