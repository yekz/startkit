const __sDebugBehavior_SInfoList = require('../_s-debug-behavior/index');

// 详情信息表：多行键值紧凑表，替 s-detail-row 堆叠。
// rows 项 = { k, label, value, kind, tone, size, url, userId, userName, fallback, suffix, suffixTone }
// 归一 fail-closed：未知 kind 落 text；link 缺 url 降级 text（禁拼空地址进跳转）；text/link 空值落「—」。

/** 行型白名单＝KINDS 的键集＝index.wxml 的 wx:elif 分支（加一型须同时改 wxml 与该表） */
type RowKind = 'text' | 'link' | 'amount' | 'user';
const KINDS: Record<string, RowKind> = { text: 'text', link: 'link', amount: 'amount', user: 'user' };

/**
 * 页面 ts 预格式化、组件零业务判定）。全位取可选：缺位由下面的归一落缺省，不当类型错误抛给调用方。
 */
interface RowInput {
  k?: string;
  label?: string;
  /** text/link＝展示串；amount＝原数值（交 s-amount 格式化）；user＝人名 */
  value?: string | number | null;
  kind?: string;
  tone?: string;
  size?: string;
  url?: string;
  /** user 行：用户 id（走全局头像缓存）；与 userName 并给＝名字直出、头像仍按 id 取 */
  userId?: string | number;
  userName?: string;
  fallback?: string;
  /** text 行的值后缀（瑕疵详情「到货日期（到货N天后上报）」）；其余 kind 不渲染 */
  suffix?: string;
  /** 后缀语气：'brand'＝主题色（--brand-ink，语义同页面 .is-late）；缺省随值色 */
  suffixTone?: string;
}

/** 视图行＝index.wxml 的消费面（dk＝wx:key；_value/_hair 是本件自算的装饰位；其余位原样透传子件） */
interface RowView {
  k: string;
  dk: string;
  label: string;
  kind: RowKind;
  _value: string;
  _hair: boolean;
  value: string | number | null | undefined;
  tone: string;
  size: string;
  url: string;
  userId: string;
  userName: string;
  fallback: string;
  suffix: string;
  suffixTone: string;
}

/**
 * 行项取形：非普通对象（null／原始值／数组）一律按空行归一。
 * `rows` 是外部属性，运行时形状不由本件保证——这里只做「能不能安全读位」的判定，读位仍逐位落缺省。
 */
function rowOf(r: unknown): RowInput | null {
  return r !== null && typeof r === 'object' && !Array.isArray(r) ? (r as RowInput) : null;
}

Component({
  behaviors: [__sDebugBehavior_SInfoList],
  properties: {
    rows: { type: Array, value: [] },
    labelWidth: { type: String, value: '128rpx' }
  },
  data: {
    _rows: [] as RowView[],
    _labelWidth: '128rpx'
  },
  observers: {
    'rows, labelWidth': function (rows: unknown, labelWidth: string) {
      const list: unknown[] = Array.isArray(rows) ? rows : [];
      const n = list.length;
      const _rows: RowView[] = list.map((item: unknown, i: number): RowView => {
        const r = rowOf(item);
        let kind: RowKind = KINDS[(r && r.kind) || ''] || 'text';
        if (kind === 'link' && !(r && r.url)) kind = 'text';
        const v = r && r.value;
        const empty = v === null || v === undefined || v === '';
        // 键位取原始值再分两路：k 供事件出参（缺位落 ''），dk 供 wx:key（缺位落 `i${i}` 保唯一）
        const rawKey = r ? r.k : undefined;
        return {
          k: rawKey === undefined || rawKey === null ? '' : rawKey,
          dk: rawKey === undefined || rawKey === null ? `i${i}` : rawKey,
          label: (r && r.label) || '',
          kind,
          _value: empty ? '—' : String(v),
          _hair: i < n - 1,
          value: v,
          tone: (r && r.tone) || '',
          size: (r && r.size) || '',
          url: (r && r.url) || '',
          userId: r && r.userId !== undefined && r.userId !== null && r.userId !== '' ? String(r.userId) : '',
          userName: (r && r.userName) || '',
          fallback: (r && r.fallback) || '',
          suffix: (r && r.suffix) || '',
          suffixTone: (r && r.suffixTone) || ''
        };
      });
      this.setData({ _rows, _labelWidth: /^[\d.]+(rpx|px)$/.test(labelWidth || '') ? labelWidth : '128rpx' });
    }
  },
  methods: {
    onRowTap(e: WechatMiniprogram.BaseEvent<WechatMiniprogram.IAnyObject, { idx?: string | number }>) {
      const idx = Number(e.currentTarget.dataset.idx);
      const r = this.data._rows[idx];
      // 仅 link 行出事件；url 空＝不抛不跳（禁拼空参进路由）
      if (r && r.kind === 'link' && r.url) this.triggerEvent('rowtap', { k: r.k, url: r.url });
    }
  }
});
