// 剔除项唯一来源 = 服务端契约字段 dropped_tags：
// 入库只落池内词，但「剔了哪些」必须告诉用户——页面自算剔除会让服务端收不到池外词，也就回不出该字段，
// 且本地比池与 ItemService.splitTagsInPool 变成两份口径。
// icon 口径：有剔除时降级为 none（纯文字警示），禁用 success 绿勾盖掉「某个标签其实没保存上」。
/** @param res item.create / item.update / item.updateMaster 的响应 */
function savedToast(res: { dropped_tags?: string[] } | null | undefined, base: string) {
  const dropped = res && Array.isArray(res.dropped_tags) ? res.dropped_tags : [];
  if (!dropped.length) return { title: base, icon: 'success' };
  return { title: `${base}，标签「${dropped.join('、')}」不在标签池未保存`, icon: 'none' };
}

/** AI 解析回填时的池外标签提示（尚未入库，措辞区别于 savedToast 的「未保存」） */
function aiIgnoredHint(tags: string[]) {
  return `标签「${tags.join('、')}」不在标签池，已忽略（可在后台添加）`;
}

module.exports = { savedToast, aiIgnoredHint };
