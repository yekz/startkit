// 图片预览统一 Behavior：上传图片「点击看大图 + 多图左右滑动」的唯一入口。
//
// 用法 1（wxml 直绑，推荐）：
//   <image bind:tap="previewImages" data-url="{{item}}" data-urls="{{group}}" />
//   页/组件 js：behaviors: [previewBehavior]
// 用法 2（需查表或变换时编程式）：this.previewUrls(urls, current)
//
// 约定（接入新图片位请照此）：
//   1) urls 传「同一组图片」的全部地址 —— 同一字段、同一条单据；wx.previewImage 原生支持组内左右滑动。
//   2) 地址必须是可直接加载的绝对 URL。上传落库是 /uploads/<subDir>/xx.jpg 相对路径，
//      页面 setData 前必须先过 config.resolveUploadUrl（渲染侧统一契约云存储迁移）。
//      传相对路径 → 预览白屏（小程序把 / 开头当包内资源找）。
//   3) 空地址自动过滤；current 不在列表内时回退首图（防「点了第 3 张却从第 1 张开」）。
/** 绑在图片节点上的 dataset：data-url 当前图、data-urls 同组列表（缺省时退化单图预览）。 */
type PreviewDataset = { url?: string; urls?: string[] };

module.exports = Behavior({
  methods: {
    /**
     * 预览一组图片（多图左右滑动）。
     * @param urls 同组全部图片地址（绝对 URL）
     * @param current 起始展示的图；缺省或不在组内 → 首图
     */
    previewUrls(urls: string[], current?: string) {
      const list = (urls || []).filter((u) => !!u);
      if (!list.length) return;
      const cur = current && list.indexOf(current) >= 0 ? current : list[0];
      wx.previewImage({ current: cur, urls: list });
    },

    /**
     * wxml 事件入口：从 dataset 取 url（当前图）与 urls（同组列表）。
     * data-urls 缺省时退化为单图预览。
     */
    previewImages(e: WechatMiniprogram.BaseEvent<WechatMiniprogram.IAnyObject, PreviewDataset>) {
      const ds: PreviewDataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
      const url = ds.url || '';
      const urls = ds.urls || (url ? [url] : []);
      this.previewUrls(urls, url);
    },
  },
});
