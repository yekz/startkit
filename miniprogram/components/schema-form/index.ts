// schema-form：通用表单渲染器
// 对 formData 不做原地修改——所有变更通过 triggerEvent('change', {field, value})
// 回传父页面收集，保持单向数据流。
// 配置一律走 config 模块单例（apiBase/resolveUploadUrl），禁从 globalData 取 config
// ——globalData 上从未挂载 config 字段，误读恒为 undefined，会导致 apiBase 为空、
// wx.uploadFile 拿到相对路径直接 fail 报「上传网络失败」（任务详情表单图片上传故障根因）。
const { showToast } = require('../../utils/toast');
const config = require('../../config');
const { uploadFile } = require('../../utils/upload');
const { isRuleVisible } = require('../../utils/form-rules');

interface FormRule {
  field: string;
  title: string;
  type: 'text' | 'textarea' | 'number' | 'single_select' | 'multi_select' | 'datetime' | 'image' | 'checklist' | 'person_select';
  required?: boolean;
  allRequired?: boolean;
  placeholder?: string;
  options?: Array<{ label: string; value: string | number }>;
  items?: Array<{ key: string; title: string }>;
  maxCount?: number;
  /** 导出列映射：提交后业务域按此把表单值冗余落到业务表列（如 sales_user_id），端上只透传 */
  export_key?: string;
  /** 条件可见：条件字段值 ∈ values 才渲染；判据单源 utils/form-rules.ts */
  visible_when?: { field?: string; values?: Array<string | number> };
}

/** image 字段渲染对象：url=经 resolveUploadUrl 解析的可渲染原图地址（预览/回退位）；
 *  thumb=经 resolveThumbUrl 的 sm 缩略图（网格小图位）；
 *  raw=提交后端的原始值（相对路径 /uploads/...） */
interface ImageFile {
  url: string;
  thumb?: string;
  raw: string;
  type?: string;
  status?: string;
  percent?: number;
}

/** 图片上传：通道单源 = utils/upload.uploadFile（POST {apiBase}/api/upload），返回后端原始 url
 *  （相对路径 /uploads/photos/xxx.jpg）。
 *  返回值必须过 config.isUploadRef（判据单源 = @app/common）：只有指向服务器上真实文件的引用才允许
 *  回写表单，形态不合（如设备本地临时路径 wxfile://）当场抛错——禁把取不到字节的地址当已上传附件。 */
async function uploadImage(tempFilePath: string, subDir = 'photos'): Promise<string> {
  const raw = await uploadFile(tempFilePath, subDir);
  if (!config.isUploadRef(raw)) throw new Error('上传返回的附件地址无效，请重试');
  return raw;
}

Component({
  properties: {
    rules: { type: Array, value: [] as FormRule[] },
    formData: { type: Object, value: {} as Record<string, unknown> },
    errorMap: { type: Object, value: {} as Record<string, string> },
    // person_select 动态选项（label=成员姓名，value=user_id）——由父页面/容器按店注入，规则内不配静态 options
    personOptions: { type: Array, value: [] as Array<{ label: string; value: number }> },
    // 控件持有）；只参与 visible_when 判定，不参与收集——出参仍只收 rules 声明字段（getPayload 在面板层）。
    context: { type: Object, value: {} as Record<string, unknown> },
    // 只读回显（任务完成情况）：禁用全部输入控件 + 隐藏图片上传/删除入口，表单值不回流
    readonly: { type: Boolean, value: false },
  },

  data: {
    selectedIdx: {} as Record<string, number>,     // single_select → value 对应 options 下标
    datePart: {} as Record<string, string>,          // datetime → 日期片段
    timePart: {} as Record<string, string>,          // datetime → 时间片段
    multiValues: {} as Record<string, Record<string, boolean>>, // multi_select → { value: true } 快速查询
    imageFiles: {} as Record<string, ImageFile[]>,   // image → 兜底空数组（渲染对象形状 = ImageFile，提交值单源仍是 formData 的 raw）
    visibleMap: {} as Record<string, boolean>,       // 条件可见：字段 → 当前是否渲染
    pickerVisible: false,
    pickerTitle: '',
    pickerOptions: [] as Array<{ label: string; value: string | number }>,
    pickerKeys: { label: 'label', value: 'value' },
    pickerField: '',
    pickerValue: [0],
  },

  observers: {
    'formData, rules, personOptions, context'(
      fd: Record<string, unknown>,
      rules: FormRule[],
      personOpts: Array<{ label: string; value: number }>,
      ctx: Record<string, unknown>,
    ) {
      // 重算条件可见表 + single_select/person_select 选中下标 + datetime 片段 + multi_select 快速查值表 + image 空数组兜底
      const visMap: Record<string, boolean> = {};
      const selIdx: Record<string, number> = {};
      const dtDate: Record<string, string> = {};
      const dtTime: Record<string, string> = {};
      const mVal: Record<string, Record<string, boolean>> = {};
      const imgF: Record<string, ImageFile[]> = {};
      for (const r of rules || []) {
        visMap[r.field] = isRuleVisible(r, fd || {}, ctx || {});
        if (r.type === 'single_select' && r.options) {
          const v = fd?.[r.field];
          const idx = r.options.findIndex((o) => String(o.value) === String(v));
          selIdx[r.field] = idx >= 0 ? idx : 0;
        }
        if (r.type === 'person_select') {
          const opts = personOpts || [];
          const v = fd?.[r.field];
          const idx = opts.findIndex((o) => String(o.value) === String(v));
          selIdx[r.field] = idx >= 0 ? idx : 0;
        }
        if (r.type === 'datetime') {
          const v = fd?.[r.field] as string | undefined;
          if (v) {
            const m = v.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/);
            if (m) { dtDate[r.field] = m[1] ?? ''; dtTime[r.field] = m[2] ?? ''; }
          }
        }
        if (r.type === 'multi_select') {
          const arr = Array.isArray(fd?.[r.field]) ? (fd[r.field] as unknown[]) : [];
          const map: Record<string, boolean> = {};
          for (const v of arr) map[String(v)] = true;
          mVal[r.field] = map;
        }
        if (r.type === 'image') {
          // formData 契约 = string[]（提交值：相对路径 /uploads/...）；
          // 渲染统一转 ImageFile：url 经 resolveUploadUrl 拼基址，raw 保留提交原值
          const arr = Array.isArray(fd?.[r.field]) ? (fd[r.field] as unknown[]) : [];
          imgF[r.field] = arr
            .map((u) => (typeof u === 'string' ? u : (u as ImageFile)?.raw || ''))
            .filter(Boolean)
            .map((raw) => ({ url: config.resolveUploadUrl(raw), thumb: config.resolveThumbUrl(raw, 'sm'), raw }));
        }
      }
      this.setData({ selectedIdx: selIdx, datePart: dtDate, timePart: dtTime, multiValues: mVal, imageFiles: imgF, visibleMap: visMap });
    },
  },

  methods: {
    /** text / textarea / number 统一 s-input input 事件 */
    onInput(e: WechatMiniprogram.Input) {
      const field = e.currentTarget.dataset.field as string;
      const rule = (this.properties.rules as FormRule[]).find((r) => r.field === field);
      let v: unknown = e.detail.value;
      if (rule?.type === 'number') {
        const n = Number(v);
        v = Number.isFinite(n) && v !== '' ? n : '';
      }
      this.triggerEvent('change', { field, value: v });
    },

    /** single_select → 打开 s-picker */
    openPicker(e: WechatMiniprogram.TouchEvent) {
      const field = e.currentTarget.dataset.field as string;
      const rule = (this.properties.rules as FormRule[]).find((r) => r.field === field);
      if (!rule) return;
      // single_select 用规则内静态 options；person_select 用动态注入的 personOptions（value=user_id）
      const opts = rule.type === 'person_select'
        ? (this.properties.personOptions as Array<{ label: string; value: number }>)
        : rule.options;
      if ((rule.type !== 'single_select' && rule.type !== 'person_select') || !opts || !opts.length) return;
      const currentIdx = this.data.selectedIdx[field] || 0;
      this.setData({
        pickerVisible: true,
        pickerTitle: rule.title,
        pickerOptions: opts,
        pickerField: field,
        pickerValue: [currentIdx],
      });
    },

    onPickerConfirm(e: WechatMiniprogram.CustomEvent) {
      const idx = Number(e.detail.value[0]);
      const field = this.data.pickerField;
      const rule = (this.properties.rules as FormRule[]).find((r) => r.field === field);
      // person_select 的选项来自 personOptions，其余走规则内 options
      const opts = rule && rule.type === 'person_select'
        ? (this.properties.personOptions as Array<{ label: string; value: number }>)
        : rule && rule.options;
      if (rule && opts) {
        const opt = opts[idx];
        if (opt) this.triggerEvent('change', { field, value: opt.value });
      }
      this.setData({ pickerVisible: false });
    },

    onPickerCancel() {
      this.setData({ pickerVisible: false });
    },

    /** multi_select → checkbox-group 返回选中 value 数组 */
    onMultiChange(e: WechatMiniprogram.CustomEvent) {
      const field = e.currentTarget.dataset.field as string;
      this.triggerEvent('change', { field, value: e.detail.value });
    },

    /** datetime → 日期 picker 变更 */
    onDateChange(e: WechatMiniprogram.CustomEvent) {
      const field = e.currentTarget.dataset.field as string;
      const d = String(e.detail.value);
      const t = this.data.timePart[field] || '00:00';
      this.setData({ [`datePart.${field}`]: d });
      this.triggerEvent('change', { field, value: `${d} ${t}` });
    },

    /** datetime → 时间 picker 变更 */
    onTimeChange(e: WechatMiniprogram.CustomEvent) {
      const field = e.currentTarget.dataset.field as string;
      const t = String(e.detail.value);
      const d = this.data.datePart[field] || '';
      this.setData({ [`timePart.${field}`]: t });
      if (d) this.triggerEvent('change', { field, value: `${d} ${t}` });
    },

    /** image → 选图 → 上传 → 回写 URL 数组。
     *  formData 存 string[]（URL 数组），imageFiles 存 s-upload 格式对象（含 status/url）供 WXML 渲染。 */
    onImagePick(e: WechatMiniprogram.TouchEvent) {
      const field = e.currentTarget.dataset.field as string;
      const rule = (this.properties.rules as FormRule[]).find((r) => r.field === field);
      if (!rule || rule.type !== 'image') return;
      const maxCount = rule.maxCount || 9;
      const current = Array.isArray(this.data.imageFiles[field]) ? this.data.imageFiles[field] : [];
      const remain = Math.max(0, maxCount - current.length);
      if (remain <= 0) { showToast({ title: `最多 ${maxCount} 张`, icon: 'none' }); return; }

      wx.chooseMedia({
        count: remain,
        mediaType: ['image'],
        sourceType: ['album', 'camera'],
        success: async (res) => {
          const temps = (res.tempFiles || []).map((f) => f.tempFilePath);
          if (!temps.length) return;
          wx.showLoading({ title: '上传中…', mask: true });
          const doneUrls: string[] = [];
          const doneObjs: unknown[] = [...current];
          let failed = 0;
          let firstMsg = '';
          // 逐张独立结算：某张失败只丢那一张，已落到服务器盘的其余几张照常回填并回写 formData
          // （整批丢弃会在后端留下没人引用的孤儿文件，前端也白传）
          for (const p of temps) {
            try {
              const url = await uploadImage(p, 'photos');
              doneUrls.push(url);
              doneObjs.push({ url: config.resolveUploadUrl(url), thumb: config.resolveThumbUrl(url, 'sm'), raw: url, type: 'image', status: 'done', percent: 100 });
            } catch (err) {
              failed += 1;
              // 语义与原 (err && err.message) 等价：非 Error/空值取不到 message 时落空串
              const em = (err as Error | null | undefined)?.message;
              if (!firstMsg) firstMsg = em || '';
            }
          }
          wx.hideLoading();
          if (doneUrls.length) {
            this.setData({ [`imageFiles.${field}`]: doneObjs });
            // 回写 formData：父页面统一存储 string[]
            const prev = Array.isArray(this.properties.formData?.[field]) ? (this.properties.formData[field] as string[]) : [];
            this.triggerEvent('change', { field, value: [...prev, ...doneUrls] });
          }
          // 失败只报数量／原因，不掩盖已成功的张数：回写的 formData 里恒只有真引用，无本地临时路径
          if (failed) {
            showToast({ title: failed === 1 ? (firstMsg || '上传失败') : `${failed} 张上传失败，请重试`, icon: 'none' });
          }
        },
      });
    },

    /** image → 移除某张（按 index）。 */
    onImageRemove(e: WechatMiniprogram.TouchEvent) {
      const field = e.currentTarget.dataset.field as string;
      const index = Number(e.currentTarget.dataset.index);
      const list = Array.isArray(this.data.imageFiles[field]) ? [...this.data.imageFiles[field]] : [];
      list.splice(index, 1);
      this.setData({ [`imageFiles.${field}`]: list });
      // 同步回写 formData string[]：取 raw（提交原值）——url 自起是绝对地址，
      // 拿它回写会把 /uploads/... 相对契约换成全限定 URL（提交值单源恒为 raw）
      const urls = list.map((o) => (o && (o.raw || o.url)) || '').filter(Boolean);
      this.triggerEvent('change', { field, value: urls });
    },

    /** 网格缩略图加载失败（未回填 / 生成失败）→ 该格退回原图，不裂图。 */
    onThumbError(e: WechatMiniprogram.TouchEvent) {
      const field = e.currentTarget.dataset.field as string;
      const index = Number(e.currentTarget.dataset.index);
      const list = Array.isArray(this.data.imageFiles[field]) ? this.data.imageFiles[field] : [];
      const f = list[index] as ImageFile | undefined;
      if (!f || !f.thumb || f.thumb === f.url) return;
      this.setData({ [`imageFiles.${field}[${index}].thumb`]: f.url });
    },

    /** image → 预览。 */
    onImagePreview(e: WechatMiniprogram.TouchEvent) {
      const field = e.currentTarget.dataset.field as string;
      const index = Number(e.currentTarget.dataset.index);
      const list = Array.isArray(this.data.imageFiles[field]) ? this.data.imageFiles[field] : [];
      if (list[index] && list[index].url) {
        wx.previewImage({ current: list[index].url, urls: list.map((o) => o.url).filter(Boolean) });
      }
    },

    /** checklist → checkbox-group 返回选中 key 数组；转成 {key: true} 对象 */
    onChecklistChange(e: WechatMiniprogram.CustomEvent) {
      const field = e.currentTarget.dataset.field as string;
      const selected = e.detail.value as string[];
      const rule = (this.properties.rules as FormRule[]).find((r) => r.field === field);
      const obj: Record<string, boolean> = {};
      for (const it of rule?.items || []) obj[it.key] = selected.indexOf(it.key) >= 0;
      this.triggerEvent('change', { field, value: obj });
    },
  },
});