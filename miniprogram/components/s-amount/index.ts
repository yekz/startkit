const __sDebugBehavior_SAmount = require('../_s-debug-behavior/index');
const { money } = require('../../utils/format');

// 金额唯一件：全仓金额位统一消费本组件，禁页面手写金额色值。
// tone/size 白名单归一（未知值落缺省，fail-closed）；空值/非数落「—」，禁假 0。
// text 直通档：调用方给的是已含符号/币符的成品串时原样排印，色/字重/字号仍归本件。
const TONES: Record<string, string> = { gold: 'gold', gain: 'gain', loss: 'loss', plain: 'plain' };
const SIZES: Record<string, string> = { sm: 'sm', md: 'md', lg: 'lg' };

/** 金额位入参＝属性 `value`（声明 `type: null` ⇒ 数／串／空都会进来，故按 unknown 取形）；空值与非数一律「—」，禁假 0 */
function textOf(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return money(n);
}

Component({
  behaviors: [__sDebugBehavior_SAmount],
  properties: {
    value: { type: null, value: null },
    text: { type: String, value: '' },
    tone: { type: String, value: 'gold' },
    size: { type: String, value: 'md' }
  },
  data: {
    _text: '—',
    _tone: 'gold',
    _size: 'md'
  },
  observers: {
    'value, text, tone, size': function (value: unknown, text: string, tone: string, size: string) {
      this.setData({ _text: text || textOf(value), _tone: TONES[tone] || 'gold', _size: SIZES[size] || 'md' });
    }
  }
});
