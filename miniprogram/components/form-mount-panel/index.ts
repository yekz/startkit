// form-mount-panel：表单挂载容器
// 职责：
//   1. 调 form_submission.resolveForRef 拉指定 slots 的生效挂载 + 已有提交
//   2. 挂载全渲染：一个 slot 回几条挂载就渲染几条 schema-form（丙），
//      formData 从已有 submission.content 回填或初始化
//   3. 暴露 resolve() / validate() / getPayload() / patchFormData() 给父页面调用
//   4. 任何字段变更 → emit('change', {slot, field, value, exportKey}) + emit('valid', boolean)
//
// 加载时序：resolve() 起即视为骨架已展示，三种出口（提前返回/成功/异常）都要等满
//   MIN_SKELETON_MS 才切态；mounted/error 事件随之延后，父页面「表单就绪」判据与之一致。

const { call } = require('../../utils/request');
const { isRuleVisible } = require('../../utils/form-rules');
import type { ActionContract } from '@app/common';

/** 挂载解析回包（契约 out 单源，禁手抄 DTO 键）。 */
type ResolveOut = ActionContract['form_submission.resolveForRef']['out'];
type ListForRefOut = ActionContract['form_submission.listForRef']['out'];

/**
 * 骨架最短展示时长（ms）：即使挂载瞬间就返回，骨架也至少停留这么久再切表单。
 * 作用有二：① 「骨架一闪而过再跳成表单」观感上就是一次闪烁，压住最短时长才读得成一次切换；
 * ② 保证外壳（s-sheet）的高度冻结测量一定发生在就位之前，否则快网下高度过渡根本不会播。
 * 唯一调节旋钮：需要更快或更慢，改这里（全仓面板统一口径，不做逐处配置）。
 */
const MIN_SKELETON_MS = 300;

// valid 广播去重（上一枚已广播的判定值，按组件实例持有）：宿主把 valid 写进页级 data，
// 页级 data 一变就重渲染整棵模板树，子组件属性随之回灌、contexts observer 再跑一遍。
// 广播无条件出口时这条链闭合 = 每次渲染都触发一次新的渲染，页面卡死（渲染自激环）。
// 判据 = 只在上次广播之后判定值真的变了才 triggerEvent，环在第一轮收敛。
const lastValidBroadcast = new WeakMap<object, boolean>();

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/** 表单规则读取面：契约侧 `formRules` 为 `Record<string, unknown>[]`（form-engine 规则 JSON 不出网形状），
 *  本面板按其消费键收窄，故取规则处按本形状断言。 */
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
  export_key?: string;
  /** 条件可见：条件字段值 ∈ values 才渲染/校验/出参；判据单源 utils/form-rules.ts */
  visible_when?: { field?: string; values?: Array<string | number> };
}

/** 单条挂载解析（契约 out 派生，挂载行＝服务端 `FormMountRowDTO` 白名单投影，变体显示名取平铺单键
 *  `slot`/`schema_id`/`version`/`enabled`/`form_rules` 是历史平铺形态
 *  （现契约把挂载行嵌在 `mount` 子对象、规则走 `formRules`），两种回包都认，故保留可选读取面。 */
type MountInfo = ResolveOut['mounts'][number] & {
  slot?: string;
  schema_id?: number;
  version?: number;
  enabled?: boolean;
  form_rules?: FormRule[];
};

/** 已有提交（契约 out 派生，即服务端 `FormSubmissionRowDTO`）。 */
type SubmissionInfo = ResolveOut['submissions'][number];

interface SlotForm {
  slot: string;
  title: string;
  rules: FormRule[];
  formData: Record<string, unknown>;
  errorMap: Record<string, string>;
  // 多挂载全渲染（丙）：同一 slot 可返回多条生效挂载，逐条成表单。
  // mountIndex = 该 slot 内的挂载序号（0 = 首条，与旧「只渲染 mounts[0]」口径同形，
  // 单挂载时标题/间距/回填全部保持不变）；模板据此把变更事件路由回正确的那一份。
  mountIndex?: number;
  // 只读回显（完成态）：提交人信息
  submitterId?: string;
  submitterName?: string;
  submittedAt?: string;
}

function initFormDataFromRules(rules: FormRule[]): Record<string, unknown> {
  const fd: Record<string, unknown> = {};
  for (const r of rules || []) {
    if (r.type === 'checklist') {
      const obj: Record<string, boolean> = {};
      for (const it of r.items || []) obj[it.key] = false;
      fd[r.field] = obj;
    } else if (r.type === 'multi_select') {
      fd[r.field] = [];
    } else {
      fd[r.field] = '';
    }
  }
  return fd;
}

function mergeFormData(initial: Record<string, unknown>, override: Record<string, unknown> | undefined | null): Record<string, unknown> {
  if (!override) return initial;
  const out = { ...initial };
  for (const key of Object.keys(override)) {
    const v = override[key];
    if (v !== undefined && v !== null) out[key] = v;
  }
  return out;
}

function isEmptyValue(v: unknown): boolean {
  if (v === '' || v == null) return true;
  if (Array.isArray(v) && v.length === 0) return true;
  if (typeof v === 'object' && !Array.isArray(v) && v !== null) {
    const keys = Object.keys(v as Record<string, unknown>);
    if (keys.length === 0) return true;
    return keys.every((k) => {
      const x = (v as Record<string, unknown>)[k];
      return x === false || x === '' || x == null;
    });
  }
  return false;
}

/** submission.content 可能是 JSON 字符串或对象，统一解析为对象。 */
function parseSubmissionContent(content: unknown): Record<string, unknown> | undefined {
  if (typeof content === 'string') {
    try { return JSON.parse(content); } catch (e) { return undefined; }
  }
  if (content && typeof content === 'object') return content as Record<string, unknown>;
  return undefined;
}

/** slot → 页级上下文（缺省空对象）。判据语义＝utils/form-rules.ts（formData 优先、缺位回落 context）。 */
function slotContext(contexts: Record<string, Record<string, unknown>>, slot: string): Record<string, unknown> {
  return (contexts && contexts[slot]) || {};
}

/** 挂载定位字段：现契约把挂载行嵌在 `mount` 子对象里，历史形态直接平铺，两种回包都认。 */
function mountSchemaRef(mount: MountInfo): { schemaId: number; version: number } {
  const row = mount.mount;
  const schemaId = row && row.schema_id != null ? row.schema_id : mount.schema_id;
  const version = row && row.version != null ? row.version : mount.version;
  return { schemaId: Number(schemaId), version: Number(version) };
}

/** 变体显示名（mount.schema_name 平铺单键）；缺失返回空串。 */
function mountVariantName(mount: MountInfo): string {
  const row = mount.mount;
  const name = row && row.schema_name;
  return name ? String(name) : '';
}

/** 多挂载时的条目标题：slot 配置名 + 变体名（无变体名退化为序号）。
 *  单挂载不走这里（标题沿用 slotTitles 原值），保证常态零排版变化。 */
function mountTitle(baseTitle: string, mount: MountInfo, idx: number): string {
  const variant = mountVariantName(mount);
  if (variant) return baseTitle ? `${baseTitle} · ${variant}` : variant;
  if (baseTitle) return `${baseTitle}（${idx + 1}）`;
  return `表单 ${idx + 1}`;
}

/** 编辑态回填取哪一份提交：
 *  单挂载（常态）＝submissions[0]；
 *  多挂载＝按 (schema_id, schema_version) 精确匹配，匹配不到按空表单初始化
 *    ——禁把 A 变体的提交塞进 B 变体的表单（字段集不同，塞进去就是脏数据）。 */
function pickSubmissionContent(
  mount: MountInfo,
  subs: SubmissionInfo[],
  multi: boolean,
): Record<string, unknown> | undefined {
  if (!subs || !subs.length) return undefined;
  const [first] = subs;
  if (!first) return undefined;
  if (!multi) return parseSubmissionContent(first.content);
  const ref = mountSchemaRef(mount);
  const hit = subs.find((s) => Number(s.schema_id) === ref.schemaId && Number(s.schema_version) === ref.version);
  return hit ? parseSubmissionContent(hit.content) : undefined;
}

Component({
  properties: {
    // 注：微信小程序 Component properties 不支持联合类型 [Array, String]，
    // 故只用 Array；resolve() 内部已做 String→Array 归一化
    slots: { type: Array, value: [] },
    teamId: { type: Number, value: 0 },
    refType: { type: String, value: '' },
    refId: { type: Number, value: 0 },
    shiftEndTime: { type: String, value: '' },
    slotTitles: { type: Object, value: {} as Record<string, string> },
    // 只读回显模式（任务完成态）：禁用编辑，按提交人多份渲染。
    // mounts（表单结构）仍查 refType/refId（模板级）；submissions（已提交数据）
    // 改查 subRefType/subRefId（实例级，一人一份，会签多份）。
    readonly: { type: Boolean, value: false },
    subRefType: { type: String, value: '' },
    subRefId: { type: Number, value: 0 },
    // 提交人 ID → 姓名映射（父页面从 member.list 构造）
    nameMap: { type: Object, value: {} as Record<string, string> },
    // person_select 动态选项（label=成员姓名，value=user_id）——父页面按 team 注入，透传 schema-form
    personOptions: { type: Array, value: [] as Array<{ label: string; value: number }> },
    // 值只由宿主页级控件持有），透传 schema-form 的 context 属性，并参与本面板四处可见性判定
    // （validate／已填写探测／getPayload／_emitValid）——单一判据 utils/form-rules.ts。
    contexts: { type: Object, value: {} as Record<string, Record<string, unknown>> },
    // 「打开弹层的那一次 setData」里同步置真 → 首帧即骨架。语义 = 只加不减：闸开恒出骨架
    // （盖过内部残留的上一轮 slotForms），闸关仍按内部三态（loading/resolved/slotForms）走；
    // 起因：面板实例跨关闭存活，重开首帧先渲染上一轮表单、+50ms resolve 才塌回骨架 = 闪一下。
    gateLoading: { type: Boolean, value: false },
    // card 模式：自带卡片外观（仿 s-section）+ 标题；无挂载/无提交时整卡不渲染
    card: { type: Boolean, value: false },
    cardTitle: { type: String, value: '' },
    cardSubtitle: { type: String, value: '' },
  },

  data: {
    // 三态收敛：初始即「未 resolve」态 → 首帧出骨架，不再先渲染空态。
    // resolved 只在 resolve 跑完（含无挂载/无 teamId 的提前返回）才置 true，空态随之解禁。
    loading: true,
    resolved: false,
    slotForms: [] as SlotForm[],
    // 骨架行：label + 输入位 × 3，按挂载表单规模占位，减少就位时的高度跳变
    skeletonLines: [
      { rows: [{ width: '30%', height: 24, radius: 8 }, { width: '100%', height: 88, radius: 16 }] },
      { rows: [{ width: '30%', height: 24, radius: 8 }, { width: '100%', height: 88, radius: 16 }] },
      { rows: [{ width: '30%', height: 24, radius: 8 }, { width: '100%', height: 88, radius: 16 }] },
    ],
  },

  observers: {
    /** 页级上下文变化（如售后切 HIC）：可见集随之变化 → 重广播 valid，宿主按钮态不滞后 */
    contexts() {
      this._emitValid();
    },
  },

  methods: {
    async resolve() {
      // 新一轮解析＝判定基线作废：面板实例跨弹层关闭存活，去重缓存不清就会把
      // 「与上一轮同值」的新表单判成静默，宿主按开层默认值放行提交。
      lastValidBroadcast.delete(this as unknown as object);

      const slotsRaw = this.properties.slots;
      const slotsArr: string[] = Array.isArray(slotsRaw)
        ? (slotsRaw as string[])
        : (slotsRaw ? [slotsRaw as string] : []);

      // 骨架起始时刻：本方法一进入即视为骨架已展示（三种出口都须等满 MIN_SKELETON_MS）
      const skeletonAt = Date.now();
      const settle = async () => {
        const wait = MIN_SKELETON_MS - (Date.now() - skeletonAt);
        if (wait > 0) await sleep(wait);
      };

      if (!slotsArr.length || !this.properties.teamId) {
        await settle();
        this.setData({ loading: false, resolved: true, slotForms: [] });
        this.triggerEvent('mounted', { count: 0 });
        return;
      }

      this.setData({ loading: true });

      try {
        const readonly = !!this.properties.readonly;
        // 只读回显：submissions 走独立业务 ref（如 task_instance，一人一份）；
        // mounts（表单 rules）仍走挂载 ref（如 task_template）。
        const useSubRef = readonly && !!this.properties.subRefType && !!this.properties.subRefId;
        const nameMap = (this.properties.nameMap || {}) as Record<string, string>;

        const results = await Promise.all(slotsArr.map(async (slot) => {
          const mountData: Record<string, unknown> = {
            team_id: this.properties.teamId,
            slot,
          };
          if (this.properties.refType) mountData.ref_type = this.properties.refType;
          if (this.properties.refId) mountData.ref_id = this.properties.refId;
          if (this.properties.shiftEndTime) mountData.shift_end_time = this.properties.shiftEndTime;
          const mountRes: ResolveOut | null = await call('form_submission.resolveForRef', mountData).catch(() => null);

          let subs: SubmissionInfo[] = [];
          if (useSubRef) {
            const subRes: ListForRefOut | null = await call('form_submission.listForRef', {
              team_id: this.properties.teamId,
              ref_type: this.properties.subRefType,
              ref_ids: [this.properties.subRefId],
              slot,
            }).catch(() => null);
            subs = Array.isArray(subRes) ? subRes : [];
          } else {
            subs = (mountRes && mountRes.submissions) || [];
          }
          return {
            slot,
            mounts: (mountRes && mountRes.mounts) || [],
            submissions: subs,
          };
        }));

        const slotForms: SlotForm[] = [];
        const slotTitlesMap = (this.properties.slotTitles || {}) as Record<string, string>;

        for (let i = 0; i < results.length; i++) {
          const res = results[i];
          if (!res || !res.mounts || !res.mounts.length) continue;

          const baseTitle = slotTitlesMap[res.slot] || '';

          if (readonly) {
            // 完成态：每份提交渲染一个只读表单（会签任务多位负责人 → 多份）。
            // 表单结构仍取首条挂载——只读按「提交人」分份，不按「变体」分份。
            const mount: MountInfo | undefined = res.mounts[0];
            if (!mount) continue;
            const rules = (mount.formRules || mount.form_rules || []) as unknown as FormRule[];
            for (const sub of res.submissions || []) {
              const formData = mergeFormData(initFormDataFromRules(rules), parseSubmissionContent(sub.content));
              const submitterId = sub.submitted_by ? String(sub.submitted_by) : '';
              slotForms.push({
                slot: res.slot,
                title: baseTitle,
                rules,
                formData,
                errorMap: {},
                submitterId,
                submitterName: (submitterId && nameMap[submitterId]) || '',
                submittedAt: sub.submitted_at || '',
              });
            }
          } else {
            // 编辑态：挂载全渲染（丙）。
            // 回包给几条就渲染几条，不再只取 mounts[0]：读侧 resolveMounts 的生效集是
            const multi = res.mounts.length > 1;
            for (let mi = 0; mi < res.mounts.length; mi++) {
              const mount: MountInfo | undefined = res.mounts[mi];
              if (!mount) continue;
              const rules = (mount.formRules || mount.form_rules || []) as unknown as FormRule[];
              const formData = mergeFormData(
                initFormDataFromRules(rules),
                pickSubmissionContent(mount, res.submissions, multi),
              );
              slotForms.push({
                slot: res.slot,
                title: multi ? mountTitle(baseTitle, mount, mi) : baseTitle,
                rules,
                formData,
                errorMap: {},
                mountIndex: mi,
              });
            }
          }
        }

        await settle();
        this.setData({ loading: false, resolved: true, slotForms });
        this._emitValid();
        this.triggerEvent('mounted', { count: slotForms.length });
      } catch (e) {
        await settle();
        this.setData({ loading: false, resolved: true });
        this.triggerEvent('error', { err: (e as Error).message || String(e) });
      }
    },

    onSlotFormChange(e: WechatMiniprogram.CustomEvent) {
      const ds = (e.currentTarget.dataset || {}) as { slot?: string; idx?: number | string };
      const { field, value } = e.detail as { field: string; value: unknown };

      const slotForms = this.data.slotForms as SlotForm[];
      // 多挂载后同一 slot 可能对应 slotForms 里的多条，故按渲染序号定位；
      // dataset.idx 缺失（老调用路径）时退回按 slot 找首条——单挂载场景两者等价。
      let idx = ds.idx === undefined || ds.idx === null || ds.idx === '' ? -1 : Number(ds.idx);
      if (idx < 0 || idx >= slotForms.length) {
        idx = slotForms.findIndex((s) => s.slot === ds.slot);
      }
      if (idx < 0) return;

      const target = slotForms[idx];
      if (!target) return;
      const slot = target.slot;
      const keyPrefix = `slotForms[${idx}]`;
      this.setData({
        [`${keyPrefix}.formData.${field}`]: value,
        [`${keyPrefix}.errorMap.${field}`]: '',
      });

      // exportKey：命中的规则的导出键（无 export_key 给空串）。宿主据此识别「这枚变更是不是
      // 自己关心的字段」（如建单页监测某枚举字段变化后清关联项），免宿主猜 field 名。
      const hitRule = target.rules.find((r) => r.field === field);
      this.triggerEvent('change', { slot, field, value, exportKey: (hitRule && hitRule.export_key) || '' });
      this._emitValid();
    },

    /**
     * 把单号/顾客/金额注入挂载表单对应字段）。valuesByExportKey：export_key → 值。
     * 只写命中的字段并清该字段错误，未配 export_key 的键静默跳过（表单无此字段不算异常——
     * 服务端建单侧还有一层派生兜底，页侧注入只是「让人看见」）。
     * 目前按 slot 命中第一条（多挂载下带出语汇针对的是「同一逻辑表单」，多份同 slot 属异常态，
     * 由 validate 的同栏位闸拦截，此处不重复处理）。
     */
    patchFormData(slot: string, valuesByExportKey: Record<string, unknown>) {
      const slotForms = this.data.slotForms as SlotForm[];
      const idx = slotForms.findIndex((s) => s.slot === slot);
      if (idx < 0) return;
      const sf = slotForms[idx];
      if (!sf) return;
      const updates: Record<string, unknown> = {};
      for (const r of sf.rules) {
        const k = r.export_key;
        if (!k || !(k in valuesByExportKey)) continue;
        updates[`slotForms[${idx}].formData.${r.field}`] = valuesByExportKey[k];
        updates[`slotForms[${idx}].errorMap.${r.field}`] = '';
      }
      if (!Object.keys(updates).length) return;
      this.setData(updates);
      this._emitValid();
    },

    validate(): boolean {
      const slotForms = this.data.slotForms as SlotForm[];
      const contexts = (this.properties.contexts || {}) as Record<string, Record<string, unknown>>;
      let allValid = true;
      const updates: Record<string, unknown> = {};

      for (let i = 0; i < slotForms.length; i++) {
        const sf = slotForms[i];
        if (!sf) continue;
        const errors: Record<string, string> = {};
        for (const r of sf.rules) {
          // 条件不可见字段：不校验（含必填）——与出参剔除同一判据（单源 utils/form-rules.ts）
          if (!isRuleVisible(r, sf.formData, slotContext(contexts, sf.slot))) continue;
          const v = sf.formData[r.field];
          if (r.type === 'checklist') {
            // checklist：formData = { itemKey: true/false } 对象
            const items = r.items || [];
            if (r.allRequired) {
              // 全部勾选
              const allChecked = items.every((it) => !!(v && (v as Record<string, unknown>)[it.key]));
              if (!allChecked) {
                errors[r.field] = '请勾选全部项';
                allValid = false;
              }
            } else if (r.required) {
              // 至少勾一个
              const anyChecked = items.some((it) => !!(v && (v as Record<string, unknown>)[it.key]));
              if (!anyChecked) {
                errors[r.field] = '请至少勾选一项';
                allValid = false;
              }
            }
          } else if (r.required) {
            if (isEmptyValue(v)) {
              errors[r.field] = `${r.title} 必填`;
              allValid = false;
            }
          }
        }
        updates[`slotForms[${i}].errorMap`] = errors;
      }

      // 写侧闸（丙 多挂载全渲染的配套）：同一 slot 渲染多条挂载时，父页面按 slot 单键组装
      // 故同 slot 内「已填写」的表单超过一条即判不合格——宁可拦下来让人只填一份，禁默默丢数据。
      const filled: Record<string, number[]> = {};
      for (let i = 0; i < slotForms.length; i++) {
        const sf = slotForms[i];
        if (!sf) continue;
        // 「已填写」＝可见字段中至少一枚非空（条件隐藏的字段不计，与校验/出参同一判据）
        if (sf.rules.some((r) => isRuleVisible(r, sf.formData, slotContext(contexts, sf.slot)) && !isEmptyValue(sf.formData[r.field]))) {
          (filled[sf.slot] = filled[sf.slot] || []).push(i);
        }
      }
      for (const idxs of Object.values(filled)) {
        if (idxs.length < 2) continue;
        allValid = false;
        for (const i of idxs) {
          const errors = (updates[`slotForms[${i}].errorMap`] as Record<string, string>) || {};
          const cur = slotForms[i];
          const anchor = cur?.rules[0]?.field;
          if (anchor) errors[anchor] = '同一栏位只可填写一份表单';
          updates[`slotForms[${i}].errorMap`] = errors;
        }
      }

      this.setData(updates);
      this._broadcastValid(allValid);
      return allValid;
    },

    getPayload(): Array<{ slot: string; content: Record<string, unknown> }> {
      const slotForms = this.data.slotForms as SlotForm[];
      const contexts = (this.properties.contexts || {}) as Record<string, Record<string, unknown>>;
      return slotForms.map((sf) => {
        const content: Record<string, unknown> = {};
        for (const r of sf.rules) {
          // 条件不可见字段不出参（服务端 validateContent 同判据，两处禁单改一处）
          if (!isRuleVisible(r, sf.formData, slotContext(contexts, sf.slot))) continue;
          content[r.field] = sf.formData[r.field];
        }
        return { slot: sf.slot, content };
      });
    },

    _emitValid() {
      const slotForms = this.data.slotForms as SlotForm[];
      const contexts = (this.properties.contexts || {}) as Record<string, Record<string, unknown>>;
      let allValid = true;
      for (const sf of slotForms) {
        for (const r of sf.rules) {
          // 条件不可见字段不参与必填判定（单源 utils/form-rules.ts）
          if (!isRuleVisible(r, sf.formData, slotContext(contexts, sf.slot))) continue;
          const v = sf.formData[r.field];
          if (r.type === 'checklist') {
            const items = r.items || [];
            if (r.allRequired) {
              if (!items.every((it) => !!(v && (v as Record<string, unknown>)[it.key]))) { allValid = false; break; }
            } else if (r.required) {
              if (!items.some((it) => !!(v && (v as Record<string, unknown>)[it.key]))) { allValid = false; break; }
            }
          } else if (r.required) {
            if (isEmptyValue(v)) { allValid = false; break; }
          }
        }
        if (!allValid) break;
      }
      this._broadcastValid(allValid);
    },

    /** valid 广播唯一出口：判定值与上一枚相同则不出事件（断开宿主 setData 回灌本面板的渲染环） */
    _broadcastValid(allValid: boolean) {
      const self = this as unknown as object;
      if (lastValidBroadcast.get(self) === allValid) return;
      lastValidBroadcast.set(self, allValid);
      this.triggerEvent('valid', allValid);
    },
  },
});
