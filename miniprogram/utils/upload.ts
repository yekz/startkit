// miniprogram/utils/upload.ts — 自建后端统一上传封装（云存储迁移）
//
//   POST {apiBase}/api/upload（UploadController，multipart → Drive uploads disk）
// 返回**相对路径** /uploads/<subDir>/<rand>.jpg —— 全后端消费契约：
//   - ai-shared.toAiImageInput  拍照 AI 核验把 /uploads/ 形态剥回相对路径后读本库字节
//   - TaskService.submitInstance  checkpoint_photos/file_ids → buildLegacyContent 拼 /uploads/
//   - ExpenseService attachments：JSON 落库前剥临时签名串（credentials 形态），其余原样
//   - ItemService photo_urls：JSON 原样落库
//   - 渲染侧统一 config.resolveUploadUrl 拼基址（/uploads/）
//
// 用法：
//   const { uploadFile, uploadBatchAsRequestMethod } = require('../utils/upload');
//   // 单文件
//   const rel = await uploadFile(tempFilePath, 'photos');  // → '/uploads/photos/xxx.jpg'
//   // s-upload requestMethod 适配（传入 temps 数组，返回改写后的 files 数组，status=done + url=后端路径）
//   <s-upload requestMethod="{{onUpload}}" ... />
//   onUpload: (temps) => uploadBatchAsRequestMethod(temps, 'photos')

const config = require('../config');
const { isUploadRef } = config; // 判据单源 = @app/common::isUploadRef（经 config 出口）

/**
 * 上传本地临时文件到自建后端（单文件）。
 * @param {string} filePath 本地临时路径（wx.chooseMedia / wx.chooseImage 产物）
 * @param {string} [subDir='photos'] 白名单子目录（avatars / photos / attachments / receipts / credentials）
 *   credentials＝凭证类：返回的是带签名 `?e=&s=` 的临时对外 URL，
 *   过期后须重新取数刷新（服务端读投影单源重签），禁把签名当持久引用。
 * @returns {Promise<string>} 相对路径（/uploads/<subDir>/<rand>.jpg）；失败 reject(new Error(msg))
 */
function uploadFile(filePath: string, subDir = 'photos'): Promise<string> {
  return new Promise((resolve, reject) => {
    const base = config.apiBase || '';
    const token = wx.getStorageSync('syt_token') || '';
    wx.uploadFile({
      url: `${base}/api/upload`,
      filePath,
      name: 'file',
      header: token ? { Authorization: `Bearer ${token}` } : {},
      formData: { subDir },
      success: (res) => {
        try {
          const body = JSON.parse(res.data || '{}');
          if (body.code === 0 && body.data && body.data.url) resolve(body.data.url);
          else reject(new Error(body.msg || '上传失败'));
        } catch (e) {
          reject(new Error('上传响应解析失败'));
        }
      },
      fail: () => reject(new Error('上传网络失败')),
    });
  });
}

/**
 * s-upload requestMethod 适配器：接收 s-upload 传入的 temps 数组（{ url: 本地临时路径, type, status:'loading' }），
 * 内部逐个调 uploadFile 拿到后端相对路径，**原地改写**同一批对象后返回 temps 本身。
 *
 * 契约（s-upload/index.ts 定死，违约会导致「选图无反应」）：
 *   s-upload 用 done.find(d => d.url === f.url) 把结果匹配回 all 数组——
 *   若返回**新对象且 url 已改写**，find 恒失配 → success 永不触发 → 受控列表零渲染（UI 静默）。
 *   故必须：① 改写 f 本身（引用同一性）；② 补 _displaySrc（s-upload 预览/兜底位用
 *   `item._displaySrc || item.url`，/uploads/ 相对路径不可直接渲染）；③ 补 _thumbSrc
 *   （网格显示位用 `item._thumbSrc || item._displaySrc || item.url`，
 *   新上传走 upload.ts 服务端钩子即时产物，sm 缩略图与落库同批生成）。范式对齐 expense/submit.ts uploadMethod。
 * 任一失败 → 抛错，s-upload 会整体标记 fail 事件。
 *
 * @param {any[]} temps s-upload 传入的临时文件数组
 * @param {string} [subDir='photos'] 上传子目录
 * @returns {Promise<any[]>} 原地改写后的同一数组
 */
// s-upload 传入的临时文件项（本函数原地改写 url/status/_displaySrc/_thumbSrc/percent）。
// 纯类型层，字段并集只覆盖本文件实际读写的键，不约束运行期真实对象。
interface UploadTempFile {
  url: string;
  type?: string;
  status?: string;
  _displaySrc?: string;
  _thumbSrc?: string;
  percent?: number;
  [k: string]: unknown;
}

async function uploadBatchAsRequestMethod(temps: UploadTempFile[], subDir = 'photos') {
  await Promise.all(temps.map(async (f: UploadTempFile) => {
    const rel = await uploadFile(f.url, subDir);
    // 服务端回的路径必须是「指向服务器上真实文件」的引用；否则当场抛错（s-upload 会把该格标 error
    // 并只发 fail 事件），禁把设备本地临时路径冒充成已就绪附件提交上去。
    if (!isUploadRef(rel)) throw new Error('上传返回的附件地址无效，请重试');
    f.url = rel;
    f._displaySrc = config.resolveUploadUrl(rel);
    f._thumbSrc = config.resolveThumbUrl(rel, 'sm');
    f.status = 'done';
    f.percent = 100;
  }));
  return temps;
}

module.exports = { uploadFile, uploadBatchAsRequestMethod };