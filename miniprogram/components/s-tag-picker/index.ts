const __sDebugBehavior_STagPicker = require('../_s-debug-behavior/index');

// s-tag-picker 标签经典多选（字段区胶囊回显 + s-sheet 多选弹层从 app.wxss 半组件化族收口）。
// 受控 value：外部 setData 更新即同步回显（entry 档案 chip 联动回填依赖此语义）；
// 弹层为确认制草稿（打开时从 value 拷贝草稿，取消/遮罩关闭 = 丢弃草稿），胶囊 × 为即时直删。
Component({
  behaviors: [__sDebugBehavior_STagPicker],
  properties: {
    /** 已选标签（受控） */
    value: { type: Array, value: [] as string[] },
    /** 全量可选标签池 */
    pool: { type: Array, value: [] as string[] },
    /** 弹层标题 */
    title: { type: String, value: '选择标签' },
    /** 空回显占位（pool 非空时展示） */
    placeholder: { type: String, value: '选择标签' },
    /** pool 为空时的占位提示 */
    emptyHint: { type: String, value: '暂无标签，可在管理后台添加' },
  },
  data: {
    showPicker: false,
    draftTags: [] as string[],
    // WXML 表达式不支持 Array.includes，选中态须在数据侧算好
    tagOptions: [] as { name: string; checked: boolean }[],
  },
  methods: {
    openTagPicker() {
      const draft = [...(this.data.value || [])];
      const pool = this.data.pool || [];
      this.setData({
        showPicker: true,
        draftTags: draft,
        tagOptions: pool.map((name: string) => ({ name, checked: draft.includes(name) })),
      });
    },
    onSheetClose() {
      this.setData({ showPicker: false });
    },
    toggleDraftTag(e: WechatMiniprogram.TouchEvent) {
      const name = e.currentTarget.dataset.name as string;
      const draft = [...this.data.draftTags];
      const idx = draft.indexOf(name);
      if (idx >= 0) draft.splice(idx, 1);
      else draft.push(name);
      const pool = this.data.pool || [];
      this.setData({
        draftTags: draft,
        tagOptions: pool.map((n: string) => ({ name: n, checked: draft.includes(n) })),
      });
    },
    confirmTagPicker() {
      this.setData({ showPicker: false });
      this.triggerEvent('confirm', { value: [...this.data.draftTags] });
    },
    removeTag(e: WechatMiniprogram.TouchEvent) {
      const name = e.currentTarget.dataset.name as string;
      const next = (this.data.value || []).filter((t: string) => t !== name);
      this.triggerEvent('change', { value: next });
    },
  },
});
