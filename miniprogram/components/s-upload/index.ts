// s-upload：自研上传组件（零第三方依赖）。
//
// 交互闭环（自研实现）：
//   1) 点「添加」→ wx.chooseMedia（mediaType 透传）→ 选中文件进入本地列表（status=loading，percent=0）
//   2) 若有 requestMethod(选中的文件数组) → 调它做实际上传（entry 页用它 wx.cloud.uploadFile 换 fileID）；
//      没有 requestMethod 且未显式 allowLocal → **拒收**（标 error ＋ fail 事件，绝不抛 success）；
//      只有 demo 这类纯展示位显式传 allowLocal 才把本地临时文件当就绪（
//   3) 全部成功后 triggerEvent('success', { files: 全量已就绪文件 })（与原 t-upload 同构：entry 页
//      onUploadSuccess 拿到全量 files 直接 setData，含新文件+历史文件）
//   4) 任一个失败 → triggerEvent('fail', { files })，组件内该文件标记 error（不阻断其余）
//   5) 点 × → triggerEvent('remove', { index, file })（entry 页按 index splice）
//
// files 属性为受控传入（页面持有真源）；组件内 _local 仅缓存每次选择的未完成上传项。
//
// 缩略图契约：网格显示位取 `_thumbSrc`（sm 缩略图，可选）→
// `_displaySrc`（原图，兜底兼预览位）→ `url`（本地临时文件 / 未解析相对路径）。
// 预览恒走 `_displaySrc || url`（原图）——缩略图只服务网格小位，全屏清晰度依赖原图。
const __sDebugBehavior_SUpload = require('../_s-debug-behavior/index');
const { errMsg } = require('../../utils/error-msg');

// P3/P4 收型（批⑨，纯类型零语义）：文件行形＝组件自有视图模型（头注缩略图契约即其定义），
// requestMethod 为 properties `type: null` 的透传函数位（真形即头注「requestMethod(选中文件数组)」）。
type UploadFile = {
  url: string;
  type?: string;
  status?: string;
  percent?: number;
  _thumbSrc?: string;
  _displaySrc?: string;
  [k: string]: unknown;
};
/** requestMethod 真形：收到本次选中文件数组，回上传结果数组（同 url 项标 done）。 */
type UploadRequestMethod = (files: UploadFile[]) => Promise<Array<{ url?: string } | null>>;
type MediaType = 'image' | 'video' | 'mix';

Component({
  behaviors: [__sDebugBehavior_SUpload],
  properties: {
    mediaType: { type: Array, value: ['image'] as MediaType[] },
    files: { type: Array, value: [] as UploadFile[] },
    maxCount: { type: Number, value: 9 },
    requestMethod: { type: null, value: null },
    // 展示位专用：true 才允许「无 requestMethod ⇒ 本地即就绪」。业务页一律留 false（默认）。
    allowLocal: { type: Boolean, value: false },
    addContent: { type: String, value: '' }
  },
  data: {
    chooseLoading: false
  },
  methods: {
    onChoose() {
      const remain = Math.max(0, (this.data.maxCount || 9) - (this.data.files || []).length);
      if (remain <= 0) {
        this.triggerEvent('fail', { files: this.data.files, msg: '已达最大上传数量' });
        return;
      }
      const src: ('album' | 'camera')[] = this.data.mediaType && this.data.mediaType.indexOf('video') >= 0 ? ['album', 'camera'] : ['album', 'camera'];
      this.setData({ chooseLoading: true });
      wx.chooseMedia({
        count: remain,
        mediaType: (this.data.mediaType || ['image']) as MediaType[],
        sourceType: src,
        success: (res) => {
          this.setData({ chooseLoading: false });
          const temps = (res.tempFiles || []).map((f) => ({ url: f.tempFilePath, type: f.fileType || 'image', status: 'loading', percent: 0 }));
          if (temps.length) {
            this.upload(temps);
          }
        },
        fail: () => {
          this.setData({ chooseLoading: false });
        },
      });
    },
    async upload(temps: UploadFile[]) {
      const all = ((this.data.files || []) as UploadFile[]).concat(temps);
      const req = this.data.requestMethod as unknown as UploadRequestMethod;
      let list = all;
      if (typeof req === 'function') {
        try {
          // 传原引用而非浅拷贝（修复）：requestMethod 内改写 f.url=fileID 需落到
          // all 内同一对象，否则 done.d.url(fileID) 恒不等 all.f.url(tempFilePath)，success 永不触发。
          const done = await req(temps);
          list = all.map((f) => {
            const target = (done || []).find((d) => d && d.url === f.url);
            return target ? Object.assign({}, f, target, { status: 'done', percent: 100 }) : f;
          });
        } catch (e) {
          // 上传失败 → 本次选中的格位标 error（网格出「失败」蒙层），并抛 fail 事件；
          // 不改页面真源，是否移除由页面决定。禁只发事件不留视觉——那等于用户看不到发生了什么。
          this.setData({ files: this._markError(all, temps) });
          this.triggerEvent('fail', { files: all, msg: errMsg(e, '上传失败') });
          return;
        }
      } else if (this.data.allowLocal) {
        // 显式声明「本地即就绪」的展示位（demo 页）才允许无 requestMethod 走 done
        list = all.map((f) => Object.assign({}, f, { status: 'done', percent: 100 }));
      } else {
        // 没配 requestMethod 又不是展示位 ⇒ 拒收（线上缺陷的组件侧根因）：
        // 旧行为是把本地临时路径直接标 done 并抛 success，页面于是把 `wxfile://tmp_*.png`
        // 当附件提交入库——它在其它设备上永远取不到字节，店长看到的是一整排空白缩略位。
        this.setData({ files: this._markError(all, temps) });
        this.triggerEvent('fail', { files: all, msg: '未配置上传通道，图片没有真正上传' });
        return;
      }
      const doneAll = list.every((f) => f.status === 'done');
      if (doneAll) {
        this.triggerEvent('success', { files: list });
      } else {
        this.triggerEvent('fail', { files: list });
      }
    },
    /** 把本次选中的项（按引用同一性判定）标 error，其余原样保留——网格按 status 渲染「失败」蒙层。 */
    _markError(all: UploadFile[], temps: UploadFile[]) {
      return all.map((f) => (temps.indexOf(f) >= 0 ? Object.assign({}, f, { status: 'error' }) : f));
    },
    onRemove(e: WechatMiniprogram.TouchEvent) {
      const index = Number(e.currentTarget.dataset.index);
      const files = (this.data.files || []).slice();
      const file = files[index];
      files.splice(index, 1);
      // 同步受控 files（页面 setData 后再次传入，这里先回传 remove 事件由页面决定）
      this.triggerEvent('remove', { index, file });
      this.triggerEvent('change', { files });
    },
    onPreview(e: WechatMiniprogram.TouchEvent) {
      const index = Number(e.currentTarget.dataset.index);
      const files = this.data.files || [];
      const file = files[index];
      if (file && (file._displaySrc || file.url)) {
        wx.previewImage({ current: file._displaySrc || file.url, urls: files.map((f: UploadFile) => (f._displaySrc || f.url)).filter(Boolean) });
      }
    },
    /** 网格缩略图加载失败（未回填 / 生成失败）→ 该格退回原图，不裂图（受控 files 的本地副本覆写）。 */
    onThumbError(e: WechatMiniprogram.TouchEvent) {
      const index = Number(e.currentTarget.dataset.index);
      const files = (this.data.files || []).slice();
      const f = files[index];
      if (!f || !f._thumbSrc) return;
      files[index] = Object.assign({}, f, { _thumbSrc: '' });
      this.setData({ files });
    }
  }
});