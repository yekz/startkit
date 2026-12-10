// 数据源 = ai.ask/conversationDetail 的 blocks（AI 回答），
// 为 server 应答时由 markdown 解析的两层受限节点树：
//   块级 {t:'h1'|'h2'|'p'|'li', level?, runs, anchor?} / {t:'img', src, alt} / {t:'table', head, rows} / {t:'code', text} / {t:'quote', runs}
//   行内 runs {t:'text'|'b'|'i'|'code'|'link'|'img', text?, href?}
//   渲染成主题色可点文本，点击 triggerEvent('reftap', {type,id}) 交页面路由（Markdown 基座无 ref，ref 仅 AI 回答腿有）。
// 安全：server 侧已白名单过滤（仅 /uploads/ 图片 + 安全 href），组件侧不二次放行任意内容。
// 图片点击 → wx.previewImage 组内滑动（相对路径经 config.resolveUploadUrl 拼 apiBase）。
const { copyText } = require('../../utils/clipboard');
const config = require('../../config');

/**
 * 锚点滚动头部偏移（px）：页面根 .page 无额外 padding（s-navbar 负边距顶格），
 * 但 s-navbar fixed 顶格占位 = 状态栏(20~44) + 导航条(44) + 底部留白(--sp-md 24rpx≈12px)，
 * 取中上值保证锚点标题不被导航遮住。真机胶囊实测值可通过 s-navbar statusBarHeight 细化，
 * 此处常量够用（±10px 内观感差异）。
 */
const ANCHOR_NAV_OFFSET = 88;

/** 受限 markdown 节点树（server 保存/应答时生成，见文件头注释）：组件侧只认这份形状、
 *  按 `t` 分支取用，缺键一律 falsy 走原样输出。服务端未导出类型单源，故在此就近声明。 */
type MdRun = { t: string; text?: string; href?: string; orig?: string };
type MdBlock = {
  t: string;
  text?: string;
  src?: string;
  alt?: string;
  /** 图片位回退/预览地址（applyBlocks 派生，非服务端字段） */
  orig?: string;
  anchor?: string;
  level?: number;
  runs?: MdRun[];
  head?: string[];
  rows?: string[][];
};

Component({
  properties: {
    /** 块级节点数组（服务端 markdown 解析产出的两层受限节点树） */
    blocks: { type: Array, value: [] },
  },

  data: {
    /** 渲染块树（blocks 派生：图片位 src/href 换成 md 缩略图，另带 orig＝原图回退/预览地址） */
    viewBlocks: [] as MdBlock[],
    /** 全文图片组（previewImage 组内滑动数据源，恒为原图绝对地址） */
    imgUrls: [] as string[],
  },

  observers: {
    blocks(blocks: MdBlock[]) {
      this.applyBlocks(blocks);
    },
  },

  lifetimes: {
    attached() {
      this.applyBlocks(this.data.blocks);
    },
  },

  methods: {
    /** blocks → viewBlocks：图片节点补两枚地址——
     *  显示位＝md 档缩略图（正文图全宽 ≈1125px 物理命中 md 1080），预览/回退位＝原图；
     *  imgUrls 收集全篇原图供 previewImage 组内滑动。 */
    applyBlocks(blocks: MdBlock[]) {
      const urls: string[] = [];
      const view = (blocks || []).map((b) => {
        if (b && b.t === 'img' && b.src) {
          const orig = config.resolveUploadUrl(b.src);
          if (orig) urls.push(orig);
          return { ...b, src: config.resolveThumbUrl(b.src, 'md'), orig };
        }
        if (b && Array.isArray(b.runs)) {
          const runs = b.runs.map((r) => {
            if (r && r.t === 'img' && r.href) {
              const orig = config.resolveUploadUrl(r.href);
              if (orig) urls.push(orig);
              return { ...r, href: config.resolveThumbUrl(r.href, 'md'), orig };
            }
            return r;
          });
          return { ...b, runs };
        }
        return b;
      });
      this.setData({ viewBlocks: view, imgUrls: urls });
    },
    /** 缩略图加载失败（未回填 / 生成失败）→ 该位切原图；已回退则不再重试（防回环）。
     *  块级图带 data-bi，行内图另带 data-ri（runs 下标）。 */
    onImgError(e: WechatMiniprogram.BaseEvent<WechatMiniprogram.IAnyObject, { bi?: number | string; ri?: number | string }>) {
      const ds = e.currentTarget.dataset;
      const bi = Number(ds.bi);
      const block = (this.data.viewBlocks || [])[bi];
      if (!block) return;
      if (ds.ri != null && ds.ri !== '') {
        const ri = Number(ds.ri);
        const run = block.runs && block.runs[ri];
        if (!run || !run.orig || run.href === run.orig) return;
        this.setData({ [`viewBlocks[${bi}].runs[${ri}].href`]: run.orig });
        return;
      }
      if (!block.orig || block.src === block.orig) return;
      this.setData({ [`viewBlocks[${bi}].src`]: block.orig });
    },
    /** 块级图片点击 → 组内预览（原图） */
    onImgTap(e: WechatMiniprogram.BaseEvent<WechatMiniprogram.IAnyObject, { orig?: string; src?: string }>) {
      const ds = e.currentTarget.dataset;
      const url = ds.orig || (ds.src ? config.resolveUploadUrl(ds.src) : '');
      if (!url) return;
      wx.previewImage({ current: url, urls: this.data.imgUrls.length ? this.data.imgUrls : [url] });
    },
    /**
     * 锚点滚动：主路径用页面级跨组件选择器 `#mdv >>> #锚点`
     * （wx.pageScrollTo selector 自基础库 2.23 支持 >>> 穿透自定义组件；工程 libVersion 3.17.0），
     * 页面层一次调用直达目标节点，无需手工查坐标。
     * 选择器未命中/环境不支持 → fail 回调 → 组件内保底查询（scrollToAnchorFallback）。
     * 组件标签 id `#mdv` 由宿主页面 wxml 提供。
     */
    scrollToAnchor(anchor: string) {
      if (!anchor) return;
      if (typeof wx.pageScrollTo !== 'function') return;
      wx.pageScrollTo({
        selector: `#mdv >>> #${anchor}`,
        duration: 300,
        fail: () => this.scrollToAnchorFallback(anchor),
      });
    },
    /**
     * 保底：组件内两段独立查询算滚动目标。
     * exec 派发的只是「当次已注册」的请求——节点 rect 与 viewport 滚动量必须各自建查询、
     * 各自 exec，不能在 exec 之后的回调里往同一链上追加注册（真机上追加段永不执行）。
     * 目标 scrollTop = 当前滚动 + 节点距视口 top - 头部偏移（s-navbar fixed 顶格 ≈ 88px）。
     * 无节点/查询异常 → 静默 no-op（不滚也不炸）。
     */
    scrollToAnchorFallback(anchor: string) {
      if (!anchor) return;
      let query: WechatMiniprogram.SelectorQuery | null = null;
      try {
        query = this.createSelectorQuery();
        if (query && typeof query.in === 'function') query = query.in(this);
      } catch {
        return; // 查询构造异常 → 静默降级
      }
      if (!query || typeof query.select !== 'function') return;
      try {
        query
          .select(`#${anchor}`)
          .boundingClientRect((rect) => {
            if (!rect || typeof rect.top !== 'number') return;
            const vq =
              typeof wx.createSelectorQuery === 'function' ? wx.createSelectorQuery() : null;
            if (!vq || typeof vq.selectViewport !== 'function') return;
            vq
              .selectViewport()
              .scrollOffset((s) => {
                const cur = s && typeof s.scrollTop === 'number' ? s.scrollTop : 0;
                const target = Math.max(0, cur + rect.top - ANCHOR_NAV_OFFSET);
                if (typeof wx.pageScrollTo === 'function') {
                  wx.pageScrollTo({ scrollTop: target, duration: 300 });
                }
              })
              .exec();
          })
          .exec();
      } catch {
        /* 查询异常 → 静默降级（不滚也不炸） */
      }
    },
    /** 链接点击：小程序无内嵌浏览器，复制外链到剪贴板（server 已白名单 http/https/相对路径）；
     *  `#锚点` → 组件内锚点滚动（正文内嵌目录/章节链接）。 */
    onLinkTap(e: WechatMiniprogram.BaseEvent<WechatMiniprogram.IAnyObject, { href?: string }>) {
      const href = e.currentTarget.dataset.href;
      if (!href) return;
      if (href.startsWith('#')) {
        this.scrollToAnchor(href.slice(1));
        return;
      }
      if (/^https?:\/\//i.test(href)) {
        copyText(href, '链接已复制');
      }
    },
    /** 行内实体 ref 点击（AI 回答专用）→ 交页面路由到对应实体详情。
     *  type/id 语义与 ai-shared.collectEntities 一致（跨店聚合 id 为 `teamId::id`），
     *  由页面 goEntity 按既有口径拆店。组件不解析、不跳转（组件不该知道路由表）。 */
    onRefTap(e: WechatMiniprogram.BaseEvent<WechatMiniprogram.IAnyObject, { type?: string; id?: string }>) {
      const { type, id } = e.currentTarget.dataset;
      if (type && id) this.triggerEvent('reftap', { type, id });
    },
    /** 行内图片点击（runs 内）：预览原图 */
    onInlineImgTap(e: WechatMiniprogram.BaseEvent<WechatMiniprogram.IAnyObject, { orig?: string; href?: string }>) {
      const ds = e.currentTarget.dataset;
      const url = ds.orig || (ds.href ? config.resolveUploadUrl(ds.href) : '');
      if (!url) return;
      wx.previewImage({ current: url, urls: this.data.imgUrls.length ? this.data.imgUrls : [url] });
    },
  },
});
