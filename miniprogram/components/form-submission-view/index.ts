const { call } = require('../../utils/request');
const config = require('../../config');
const { DESC } = require('../../utils/canon-enums.generated');

/**
 * 字段规则（形状单源 server/app/services/FormSchemaValidator.ts::FormRule 的出网形态）。
 * 只声明渲染消费的键；required/aiCheck/threshold/export_key 不参与展示。
 */
interface RuleOption { label?: unknown; value?: unknown }
interface RuleItem { key?: unknown; title?: unknown }
interface FormRule {
  field?: unknown;
  title?: unknown;
  type?: unknown;
  options?: RuleOption[] | null;
  items?: RuleItem[] | null;
}

interface SubmissionRow {
  id: number;
  slot: string;
  content: string;
  ai_status: string | null;
  /** 核验结果 JSON 串（含 by_field 与顶层 summary）；降级时的可判别原因段在这里 */
  ai_result: string | null;
  submitted_at: string | null;
}

/** 注入模式（页面已持有整行 DTO）只读这几枚键 */
interface SubmissionInjection {
  id?: number;
  slot?: string;
  content?: unknown;
  ai_status?: string | null;
  ai_result?: string | null;
  submitted_at?: string | null;
}

interface ChecklistItem {
  key: string;
  title: string;
  checked: boolean;
}

interface DisplayField {
  key: string;
  label: string;
  kind: 'text' | 'image' | 'array' | 'object' | 'checklist';
  value?: unknown;
  imageUrls?: string[];    // 原图绝对地址（预览位 + 缩略图失败回退位）
  imageThumbs?: string[];  // sm 缩略图（网格显示位）
  textArray?: string[];
  objectText?: string;
  items?: ChecklistItem[];
  note?: string;
}

interface SubmissionCard {
  id: number;
  slot: string;
  /** 挂载点中文短标签（canon form_mount_slot，取括号前段）；查不到回落原键 */
  slotLabel: string;
  aiStatus: string | null;
  /** AI 核验状态中文短标签；无状态恒空串（徽标位不渲染） */
  aiLabel: string;
  /** AI 降级（skipped）时的原因说明；其余状态恒空串（不占位） */
  aiNote: string;
  submittedAt: string | null;
  fields: DisplayField[];
}

/** canon 枚举 desc 即展示文案，括号后是解释语，徽标位只取前段（与后台 shortText 同口径）。 */
function enumShort(enumKey: string, value: string | null | undefined): string {
  if (!value) return '';
  const map = (DESC as Record<string, Record<string, string>>)[enumKey] || {};
  const parts = String(map[value] || value).split('（');
  return parts[0] ?? '';
}

/** 用户 id → 姓名（全局成员缓存 app.globalData.userMap，进小程序时已拉一次）；未命中回落原 id */
function personName(id: unknown): string {
  const key = String(id);
  const app = typeof getApp === 'function' ? getApp() : null;
  const map = (app && app.globalData && app.globalData.userMap) || {};
  const u = map[key];
  return (u && (u.display_name || u.nickname)) || key;
}

function isEmptyValue(v: unknown): boolean {
  if (v === null || v === undefined || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(v as Record<string, unknown>).length === 0;
  return false;
}

function detectFieldKind(v: unknown): DisplayField['kind'] {
  if (Array.isArray(v)) {
    if (v.length > 0 && typeof v[0] === 'string' && /^(https?:)?\/\//.test(String(v[0]))) {
      return 'image';
    }
    if (v.length > 0 && typeof v[0] === 'string' && /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(String(v[0]))) {
      return 'image';
    }
    return 'array';
  }
  if (v !== null && typeof v === 'object') {
    return 'object';
  }
  return 'text';
}

/** 图片数组 → 渲染契约：<image src> / previewImage 的 urls 必须是绝对 URL——
 *  落库形态为 /uploads/... 相对路径时经 config.resolveUploadUrl 拼基址（http(s) 原样通过）；
 *  显示位另派生 sm 缩略图（imageThumbs），缩略图缺失/失败由渲染侧 error 回退 imageUrls 原图 */
function imageField(key: string, label: string, raw: unknown[]): DisplayField {
  const urls = raw.map((u) => config.resolveUploadUrl(String(u)));
  return {
    key,
    label,
    kind: 'image',
    value: raw,
    imageUrls: urls,
    imageThumbs: raw.map((u) => config.resolveThumbUrl(String(u), 'sm')),
  };
}

/** 值形态兜底渲染（无规则快照，或规则未覆盖的 content 残键） */
function fieldFromValue(key: string, raw: unknown, label: string): DisplayField {
  const kind = detectFieldKind(raw);
  const field: DisplayField = { key, label, kind, value: raw };
  if (kind === 'image' && Array.isArray(raw)) {
    return imageField(key, label, raw);
  }
  if (kind === 'array' && Array.isArray(raw)) {
    field.textArray = raw.map((u) => String(u));
  } else if (kind === 'object' && raw !== null && typeof raw === 'object') {
    field.objectText = JSON.stringify(raw);
  }
  return field;
}

function optionLabel(options: RuleOption[] | null | undefined, v: unknown): string {
  const hit = (options || []).find((o) => String(o && o.value) === String(v));
  return String((hit && hit.label) || v);
}

/** 勾选项值形态＝{ itemKey: boolean, _note?: string }（服务端 validateContent 同口径） */
function checklistField(key: string, label: string, raw: unknown, items: RuleItem[] | null | undefined): DisplayField {
  const vv = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  return {
    key,
    label,
    kind: 'checklist',
    value: raw,
    items: (items || [])
      .filter((it): it is RuleItem & { key: string } => !!it && typeof it.key === 'string')
      .map((it) => ({
        key: String(it.key),
        title: String(it.title || it.key),
        checked: vv[String(it.key)] === true,
      })),
    note: typeof vv._note === 'string' ? vv._note : '',
  };
}

/**
 * 单条规则 → 展示字段：标题取规则 title，值按规则 type 还原成表单语义
 * （选项出 label、人员出姓名、勾选项出 ✓/○ 与备注）。
 * 规则外形态（type 缺失或与值不匹配）落 fieldFromValue 兜底，禁把裸 JSON 当正文。
 */
function fieldFromRule(r: FormRule, raw: unknown, labels?: Record<string, string>): DisplayField {
  const key = String(r.field);
  const label = String(r.title || (labels && labels[key]) || key);
  const type = String(r.type || '');

  if (type === 'checklist') return checklistField(key, label, raw, r.items);
  if (type === 'image' && Array.isArray(raw)) return imageField(key, label, raw);

  let text: string | null = null;
  if (type === 'single_select') {
    text = optionLabel(r.options, raw);
  } else if (type === 'multi_select' && Array.isArray(raw)) {
    text = raw.map((x) => optionLabel(r.options, x)).join('、');
  } else if (type === 'person_select') {
    text = Array.isArray(raw) ? raw.map((x) => personName(x)).join('、') : personName(raw);
  } else if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
    text = typeof raw === 'boolean' ? (raw ? '是' : '否') : String(raw);
  }
  if (text !== null) return { key, label, kind: 'text', value: text };
  return fieldFromValue(key, raw, label);
}

/**
 * 有规则快照＝按规则顺序出字段，规则未覆盖的 content 键补在后面（快照与数据不同源时禁静默丢内容）；
 * 无规则＝退回逐键值形态猜测（历史行为，消费方未传 rules 时逐字不变）。
 */
function buildFields(
  content: Record<string, unknown>,
  labels?: Record<string, string>,
  rules?: FormRule[],
): DisplayField[] {
  const out: DisplayField[] = [];
  if (rules && rules.length > 0) {
    const used = new Set<string>();
    for (const r of rules) {
      if (!r || typeof r.field !== 'string') continue;
      used.add(r.field);
      const raw = content[r.field];
      if (isEmptyValue(raw)) continue;
      out.push(fieldFromRule(r, raw, labels));
    }
    for (const key of Object.keys(content)) {
      if (used.has(key) || isEmptyValue(content[key])) continue;
      out.push(fieldFromValue(key, content[key], (labels && labels[key]) || key));
    }
    return out;
  }
  for (const key of Object.keys(content)) {
    out.push(fieldFromValue(key, content[key], (labels && labels[key]) || key));
  }
  return out;
}

function normalizeContent(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const p = JSON.parse(raw);
      return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

/** 规则入参可为数组或 form_rules 原始 JSON 串（版本快照出网即串） */
function normalizeRules(raw: unknown): FormRule[] {
  let arr: unknown = raw;
  if (typeof arr === 'string') {
    try {
      arr = JSON.parse(arr);
    } catch {
      return [];
    }
  }
  return Array.isArray(arr) ? (arr as FormRule[]) : [];
}

/**
 * 从 `ai_result` 取「为什么转人工」的一段原因（顶层 summary 在降级时即原因段 join）。
 * 只在 `ai_status==='skipped'`（AI 降级转人工）时展示——passed/rejected 的判定话术另有出处，
 * 不得在此重复消费，否则员工会把「AI 结论」误读成「AI 故障说明」。
 * 解析失败/无内容一律空串：展示面不得因诊断信息而报错。
 */
function buildAiNote(aiResult: string | null, aiStatus: string | null): string {
  if (aiStatus !== 'skipped' || !aiResult) return '';
  try {
    const parsed = JSON.parse(aiResult) as Record<string, unknown>;
    const summary = parsed && typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
    return summary.slice(0, 120);
  } catch {
    return '';
  }
}

/** 整行 DTO → 卡片（注入模式与自取模式共用，禁两端字段构造分叉） */
function buildCard(
  row: SubmissionInjection,
  slotFallback: string,
  labels: Record<string, string> | undefined,
  rules: FormRule[],
): SubmissionCard | null {
  const fields = buildFields(normalizeContent(row.content), labels, rules);
  const slot = String(row.slot || slotFallback || '');
  const aiStatus = row.ai_status || null;
  if (!slot && fields.length === 0) return null;
  return {
    id: Number(row.id) || 0,
    slot,
    slotLabel: enumShort('form_mount_slot', slot),
    aiStatus,
    aiLabel: enumShort('form_ai_status', aiStatus),
    aiNote: buildAiNote(row.ai_result ?? null, aiStatus),
    submittedAt: row.submitted_at || null,
    fields,
  };
}

Component({
  properties: {
    teamId: { type: Number, value: 0 },
    refType: { type: String, value: '' },
    refId: { type: Number, value: 0 },
    // 表单挂载点键（如 approval_leave）——★禁改名回 slot：slot 是框架保留属性名（插槽分发），
    // 与属性同名时行为随宿主组件 multipleSlots 状态漂移⇒ 一律走 mountSlot
    mountSlot: { type: String, value: '' },
    /** 注入模式：外部直接给表单内容对象（页面已持有数据时免自取请求）；非空则不走 listForRef */
    content: { type: null, value: null },
    /** 注入模式（整行）：页面已持有 form_submission 行（含 ai_status / submitted_at）时直接喂整行 */
    submission: { type: Object, value: null as SubmissionInjection | null },
    /** 字段 key → 展示标签 映射（如审批附加表单取 form_schemas 的 field/title 对） */
    labels: { type: Object, value: {} as Record<string, string> },
    /** 该提交当时版本的字段规则（数组或 form_rules JSON 串）；不传＝按值形态猜测渲染（历史行为） */
    rules: { type: null, value: null as unknown },
  },

  data: {
    loading: false,
    cards: [] as SubmissionCard[],
    errorMsg: '',
  },

  observers: {
    'content, submission, teamId, refType, refId, mountSlot, rules'(
      content: Record<string, unknown> | null,
      submission: SubmissionInjection | null,
      teamId: number,
      refType: string,
      refId: number,
      mountSlot: string,
      rules: unknown,
    ) {
      const ruleList = normalizeRules(rules);
      const labels = this.properties.labels as Record<string, string>;
      if (submission && typeof submission === 'object') {
        this._fromRow(submission, ruleList, labels);
      } else if (content && typeof content === 'object') {
        this._fromContent(content, ruleList, labels);
      } else if (teamId && refType && refId) {
        this._load();
      } else {
        this.setData({ cards: [], errorMsg: '' });
      }
    },
  },

  methods: {
    /** 行 → 卡片展示用的 AI 降级原因段（挂在 methods 上＝桥测试可直接喂行，不必造假网络） */
    _aiNoteOf(aiResult: string | null, aiStatus: string | null): string {
      return buildAiNote(aiResult, aiStatus);
    },

    /** 行 + 规则 → 展示字段（同上：桥测试直调，不必造组件实例） */
    _fieldsOf(content: Record<string, unknown>, labels: Record<string, string> | undefined, rules: unknown): DisplayField[] {
      return buildFields(normalizeContent(content), labels, normalizeRules(rules));
    },

    /** 注入模式（整行）：含 ai_status / submitted_at 的完整卡片 */
    _fromRow(row: SubmissionInjection, rules: FormRule[], labels: Record<string, string>) {
      const card = buildCard(row, this.properties.mountSlot || '', labels, rules);
      this.setData({ loading: false, cards: card ? [card] : [], errorMsg: '' });
    },

    /** 注入模式（裸内容）：由页面传入的 content 直接构建单卡（slot 标签取 properties.mountSlot） */
    _fromContent(content: Record<string, unknown>, rules: FormRule[], labels: Record<string, string>) {
      const cards: SubmissionCard[] = [];
      const normalized = normalizeContent(content);
      if (Object.keys(normalized).length > 0) {
        const slot = this.properties.mountSlot || '';
        cards.push({
          id: 0,
          slot,
          slotLabel: enumShort('form_mount_slot', slot),
          aiStatus: null,
          aiLabel: '',
          aiNote: '',
          submittedAt: null,
          fields: buildFields(normalized, labels, rules),
        });
      }
      this.setData({ loading: false, cards, errorMsg: '' });
    },

    async _load() {
      this.setData({ loading: true, errorMsg: '' });
      try {
        const params: Record<string, unknown> = {
          team_id: this.properties.teamId,
          ref_type: this.properties.refType,
          ref_ids: [this.properties.refId],
        };
        if (this.properties.mountSlot) params.slot = this.properties.mountSlot;

        const rows = (await call('form_submission.listForRef', params)) as SubmissionRow[];
        const rules = normalizeRules(this.properties.rules);
        const labels = this.properties.labels as Record<string, string>;
        const cards: SubmissionCard[] = [];
        for (const r of rows || []) {
          const card = buildCard(r, this.properties.mountSlot || '', labels, rules);
          if (card) cards.push(card);
        }
        this.setData({ loading: false, cards });
      } catch (e) {
        this.setData({ loading: false, errorMsg: (e as Error).message || String(e) });
      }
    },

    onImageTap(e: WechatMiniprogram.TouchEvent) {
      const url = e.currentTarget.dataset.url as string;
      const urls = (e.currentTarget.dataset.urls as string[]) || [url];
      if (url) {
        wx.previewImage({ current: url, urls });
      }
    },
    /** 缩略图加载失败（未回填 / 生成失败）→ 该格切原图；已回退则不再重试（防回环）。 */
    onThumbError(e: WechatMiniprogram.TouchEvent) {
      const ds = (e.currentTarget.dataset || {}) as Record<string, string>;
      const ci = Number(ds.ci);
      const card = (this.data.cards || [])[ci];
      const field = card && card.fields && card.fields[Number(ds.fi)];
      const orig = field && field.imageUrls && field.imageUrls[Number(ds.ii)];
      if (!field || !field.imageThumbs || !orig || field.imageThumbs[Number(ds.ii)] === orig) return;
      this.setData({ [`cards[${ci}].fields[${Number(ds.fi)}].imageThumbs[${Number(ds.ii)}]`]: orig });
    },
  },
});