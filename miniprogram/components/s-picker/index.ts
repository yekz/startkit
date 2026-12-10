// s-picker：自研选择器（方案 A：底部弹层选项列表，零第三方依赖）。
//
// 两种模式：
//   1. 单列模式（默认，契约不变）：visible/title/value/options/keys/autoClose + change/cancel。
//      语义与原 t-picker 严格一致：value = 选中项下标数组（单列 → [idx]）；change 回传 { value: [idx] }。
//   2. 级联模式（cascade=true）：tree 传树形节点 [{ label, children? }]，
//      弹层内逐级下钻（点有子级的选项进入下一层，面包屑 + 返回；叶子直接确认；
//      非根层提供「选定『已选路径』」支持停在中间层——对应原多列滚轮「滚到任一层确认」语义）。
//      change 回传 { value: 'A>B>C', path: ['A', 'B', 'C'] }；autoClose 在确认时生效。
//
// 决策背景：原第三方选择器的 ESM 产物无法被 miniprogram-simulate
// require，导致引用其组件的页面无法做渲染级测试。s-picker 全部使用页均为底部弹层选项列表形态
// （滚轮物理/动量/虚拟滚动是过剩能力），对齐 s-action-sheet 视觉家族。
const __sDebugBehavior_SPicker = require('../_s-debug-behavior/index');

interface CascadeNode {
  label: string;
  children?: CascadeNode[];
}

interface DrillLevel {
  nodes: CascadeNode[];
  selectedIdx: number; // -1 = 本层未选
  label: string;       // 本层标题（父级名）
}

Component({
  behaviors: [__sDebugBehavior_SPicker],
  options: {
    // 具名 slot 必须开 multipleSlots（全组件普查补，先例 s-navbar）：
    // 不声明时 slot="content" 内容投进默认匿名槽位、本件无匿名槽 ⇒ 整棵不渲染
    multipleSlots: true,
  },
  properties: {
    visible: { type: Boolean, value: false },
    title: { type: String, value: '请选择' },
    value: { type: Array, value: [] },
    options: { type: Array, value: [] },
    keys: { type: Object, value: { label: 'label', value: 'value' } },
    autoClose: { type: Boolean, value: true },
    /* 级联模式开关：tree 传树形节点，弹层内逐级下钻 */
    cascade: { type: Boolean, value: false },
    tree: { type: Array, value: [] as CascadeNode[] }
  },
  data: {
    /* 级联态：下钻层栈 + 末层节点 + 面包屑文本（WXML 表达式不可调函数，路径文本在数据侧算好） */
    drillLevels: [] as DrillLevel[],
    drillNodes: [] as CascadeNode[],
    drillPathText: '',
    drillParentText: ''
  },
  observers: {
    'visible, tree': function(visible: boolean) {
      if (visible && this.data.cascade) this._resetDrill();
    }
  },
  methods: {
    onOptionTap(e: WechatMiniprogram.TouchEvent) {
      if (this.data.cascade) {
        this._onCascadeTap(e);
        return;
      }
      const idx = Number(e.currentTarget.dataset.index);
      if (this.data.autoClose) {
        this.setData({ visible: false });
      }
      this.triggerEvent('change', { value: [idx] });
    },

    /* ---- 级联模式 ---- */

    _resetDrill() {
      const nodes = (this.data.tree || []) as CascadeNode[];
      this.setData({
        drillLevels: [{ nodes, selectedIdx: -1, label: '' }],
        drillNodes: nodes,
        drillPathText: '',
        drillParentText: ''
      });
    },

    /* 已选路径 labels：末层用传入下标补齐（下钻/确认/返回共用） */
    _pathLabels(levels: DrillLevel[], lastSelectedIdx: number): string[] {
      const labels: string[] = [];
      for (let i = 0; i < levels.length; i += 1) {
        const lvl = levels[i];
        if (!lvl) continue;
        const idx = i === levels.length - 1 ? lastSelectedIdx : lvl.selectedIdx;
        if (idx >= 0) {
          const node = lvl.nodes[idx];
          if (node) labels.push(node.label);
        }
      }
      return labels;
    },

    _onCascadeTap(e: WechatMiniprogram.TouchEvent) {
      const idx = Number(e.currentTarget.dataset.index);
      const levels = this.data.drillLevels.map((l: DrillLevel) => ({ ...l }));
      const cur = levels[levels.length - 1];
      if (!cur) return;
      const node = cur.nodes[idx];
      if (!node) return;
      const children = node.children || [];
      if (children.length) {
        // 有子级：下钻一层（当前层记录选中，供返回后高亮与路径回溯）
        cur.selectedIdx = idx;
        levels.push({ nodes: children, selectedIdx: -1, label: node.label });
        const pathLabels = this._pathLabels(levels, -1);
        this.setData({
          drillLevels: levels,
          drillNodes: children,
          drillPathText: pathLabels.join(' > '),
          drillParentText: pathLabels.join('>')
        });
        return;
      }
      // 叶子：确认整条路径
      const pathLabels = this._pathLabels(levels, idx);
      if (this.data.autoClose) this.setData({ visible: false });
      this.triggerEvent('change', { value: pathLabels.join('>'), path: pathLabels });
    },

    /* 非根层：确认当前已选路径（允许停在中间层，对应原滚轮任意层确认语义） */
    onCascadeConfirm() {
      const levels = this.data.drillLevels;
      const last = levels[levels.length - 1];
      if (!last) return;
      const pathLabels = this._pathLabels(levels, last.selectedIdx);
      if (!pathLabels.length) return;
      if (this.data.autoClose) this.setData({ visible: false });
      this.triggerEvent('change', { value: pathLabels.join('>'), path: pathLabels });
    },

    onCascadeBack() {
      if (this.data.drillLevels.length <= 1) return;
      const levels = this.data.drillLevels.slice(0, -1);
      const last = levels[levels.length - 1];
      if (!last) return;
      const pathLabels = this._pathLabels(levels, last.selectedIdx);
      this.setData({
        drillLevels: levels,
        drillNodes: last.nodes,
        drillPathText: pathLabels.join(' > '),
        drillParentText: pathLabels.join('>')
      });
    },

    onCancel() {
      this.setData({ visible: false });
      this.triggerEvent('cancel');
    }
  }
});
