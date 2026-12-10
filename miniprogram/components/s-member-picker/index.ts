// s-member-picker：成员多选底部弹层（任务「分配给谁」重建落地）。
//
// 背景：pages/task/index 的「新建任务」sheet 需要选择负责人/关注人，项目无现成成员多选组件
// （pages/swap 只有单选，s-picker 是单列单选）。
//
// 语义：
//   - options: 成员候选列表（由页面经 member.list 拉取并过滤 status==='active' 后传入，组件不发起网络请求）
//     [{ user_id, display_name, nickname, avatar_url, role }]
//   - value:   已选 user_id 数组（number[]）
//   - visible: 弹层显隐
//   - 底部「确定」→ confirm 回传 { value: number[] }（含空数组），由页面负责校验；取消/遮罩 → cancel。
//   - 组件内不触发任何 call action（纯展示+回调），不产生 ratchet 欠账。
//   - 顶部已选区：点 × 可取消选中；列表 checkbox 勾选切换。
const __sDebugBehavior_SMemberPicker = require('../_s-debug-behavior/index');
import type { ActionContract } from '@app/common';

// 视图模型从契约 out 派生（`ActionContract['member.list']['out']` = 出网形状单源），
// 本组件不发起请求，只消费页面传入的 member.list 投影子集。
type MemberRow = ActionContract['member.list']['out']['members'][number];
/** 入参 options 的候选形状（页面按 member.list 投影后传入）。 */
type MemberOption = Pick<MemberRow, 'user_id' | 'display_name' | 'nickname'>;
/** 数据侧预计算行＝顶部 chips 与候选列表共用（wxml 只取 user_id/name/checked）。 */
type MemberChip = { user_id: number; name: string; display_name: string; nickname: string; checked: boolean };

function toNum(v: unknown): number {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

Component({
  behaviors: [__sDebugBehavior_SMemberPicker],
  properties: {
    visible: { type: Boolean, value: false },
    title: { type: String, value: '选择成员' },
    options: { type: Array, value: [] as MemberOption[] },
    value: { type: Array, value: [] },
  },
  data: {
    selected: [] as number[],   // 内部工作副本（弹层打开时同步自 value）
    selectedMembers: [] as MemberChip[], // 已选成员详情（用于顶部 chips 展示）
    // 候选行 = options × selected 的预计算投影（WXML 表达式不支持任何方法调用，勾选态须在数据侧算好）
    rows: [] as MemberChip[],
  },
  observers: {
    'visible, value': function (visible: boolean, value: number[]) {
      if (visible) this.syncSelected(value);
    },
    options(opts: MemberOption[]) {
      this.buildSelectedMembers(opts);
    },
  },
  lifetimes: {
    attached() {
      this.syncSelected(this.data.value);
      this.buildSelectedMembers(this.data.options);
    },
  },
  methods: {
    // 打开时以外部 value 为初始选中集
    syncSelected(value: number[]) {
      const arr = Array.isArray(value) ? value : [];
      const selected = [...new Set(arr.map(toNum).filter(Boolean))];
      this.setData({ selected });
      this.buildSelectedMembers(this.data.options);
    },

    // 派生数据单源：selectedMembers（顶部 chips）+ rows（候选列表带 checked 勾选态），
    // 每次 selected/options 变化整体重建，wxml 侧零方法调用。
    buildSelectedMembers(opts: MemberOption[]) {
      const list = Array.isArray(opts) ? opts : [];
      const selected = this.data.selected || [];
      const rows: MemberChip[] = list
        .filter((m) => m)
        .map((m) => {
          const uid = toNum(m.user_id);
          return {
            user_id: uid,
            name: m.display_name || m.nickname || '同事',
            display_name: m.display_name || '',
            nickname: m.nickname || '',
            checked: selected.indexOf(uid) >= 0,
          };
        });
      const selectedMembers = rows.filter((r) => r.checked);
      this.setData({ selectedMembers, rows });
    },

    onToggle(e: WechatMiniprogram.TouchEvent) {
      const uid = toNum(e.currentTarget.dataset.uid);
      if (!uid) return;
      const selected = this.data.selected.slice();
      const idx = selected.indexOf(uid);
      if (idx >= 0) selected.splice(idx, 1);
      else selected.push(uid);
      this.setData({ selected });
      this.buildSelectedMembers(this.data.options);
    },

    // 顶部已选区：点 chip 上的 × 移除
    onRemoveChip(e: WechatMiniprogram.TouchEvent) {
      const uid = toNum(e.currentTarget.dataset.uid);
      if (!uid) return;
      const selected = this.data.selected.filter((v: number) => v !== uid);
      this.setData({ selected });
      this.buildSelectedMembers(this.data.options);
    },

    onConfirm() {
      this.triggerEvent('confirm', { value: this.data.selected.slice() });
      this.setData({ visible: false });
    },
    onCancel() {
      this.triggerEvent('cancel');
      this.setData({ visible: false });
    },
  },
});