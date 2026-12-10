// s-upload 的文件项垫片（跨页共用：页面持有 files 真源，组件经 triggerEvent 回传同名数组）。
// （`properties: { files: { type: Array } }` 在 TS 里落 `any[]`），故形状在此钉成全局 ambient。
// 本文件不得出现顶层 import／export，否则 ambient 全局失效。

/** 上传附件项：`url` 是后端相对引用（/uploads/…）或上传前的本机临时路径（wxfile://、http://tmp/）。 */
interface UploadItem {
  url: string;
  /** done=已就绪可提交；error=该格失败（组件内标红）；uploading=进行中 */
  status?: string;
  percent?: number;
  /** 原图展示位（服务端缩略图批由读投影补，带签名，禁当持久引用） */
  _displaySrc?: string;
  /** 网格缩略位（sm 缩略图，可选） */
  _thumbSrc?: string;
  [k: string]: unknown;
}
