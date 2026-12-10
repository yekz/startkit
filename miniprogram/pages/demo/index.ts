const themeBehavior = require('../../utils/theme-behavior');

Component({
  behaviors: [themeBehavior],
  data: {
    // 顶部 tab：组件（全量） / 业务组件（业务向精选汇总）——双端同步
    demoTab: 'components', // 'components' | 'business'
    // s-modal / s-sheet / s-dialog / s-action-sheet
    modalVisible: false,
    sheetVisible: false,
    dialogVisible: false,
    actionSheetVisible: false,
    actionSheetActions: [
      { text: '查看详情' },
      { text: '编辑' },
      { text: '删除', danger: true }
    ],
    // s-approval-card（统一审批卡示例）
    demoRejectedMeta: [
      { label: '类型', value: '报销 · 采购' },
      { label: '金额', value: '¥ 368.00' }
    ],
    // s-swiper
    carouselSlides: [
      { kicker: '新功能', title: '团队盘点上线', cta: '立即体验 ›' },
      { kicker: '公告', title: '本周排班已更新', cta: '查看排班 ›' },
      { kicker: '提示', title: '库存预警规则调整' }
    ],
    // s-quick-grid
    quickItems: [
      { icon: '📋', label: '盘点' },
      { icon: '📅', label: '排班' },
      { icon: '📦', label: '库存' },
      { icon: '💬', label: '反馈' }
    ],
    // s-tabs
    demoTabs: [
      { label: '全部' },
      { label: '待办', count: 5 },
      { label: '已完成' }
    ],
    tabActive: 0,
    // s-filter
    demoFilterOptions: [
      { label: '全部', value: 'all' },
      { label: '待审核', value: 'pending' },
      { label: '处理中', value: 'processing' },
      { label: '已完成', value: 'done' },
      { label: '已驳回', value: 'rejected' }
    ],
    demoFilterValue: 'all',
    // s-search
    demoSearchValue: '',
    // s-picker
    pickerVisible: false,
    pickerOptions: [
      { label: '生鲜', value: 'fresh' },
      { label: '干货', value: 'dry' },
      { label: '饮品', value: 'drink' },
      { label: '日用品', value: 'daily' }
    ],
    pickerKeys: { label: 'label', value: 'value' },
    pickerResult: '',
    // s-upload
    uploadFiles: []
  },
  methods: {
    // ---- 顶部 tab：组件 / 业务组件 ----
    onDemoTabTap(e: WechatMiniprogram.TouchEvent) {
      const tab = (e.currentTarget.dataset.tab || 'components') as string;
      if (tab !== this.data.demoTab) {
        this.setData({ demoTab: tab });
        wx.pageScrollTo({ scrollTop: 0, duration: 0 });
      }
    },

    // ---- 交互演示 ----
    openModal() { this.setData({ modalVisible: true }); },
    closeModal() { this.setData({ modalVisible: false }); },

    openSheet() { this.setData({ sheetVisible: true }); },
    closeSheet() { this.setData({ sheetVisible: false }); },

    openDialog() { this.setData({ dialogVisible: true }); },
    closeDialog() { this.setData({ dialogVisible: false }); },
    onDialogConfirm() { this.showToast('已确认'); },

    openActionSheet() { this.setData({ actionSheetVisible: true }); },
    closeActionSheet() { this.setData({ actionSheetVisible: false }); },
    onActionSelect(e: WechatMiniprogram.CustomEvent) {
      this.showToast('选择了：' + e.detail.action.text);
    },

    showToast(msg: string) {
      const toast = this.selectComponent('#demo-toast');
      if (toast) toast.show({ message: msg || '操作成功' });
    },

    onQuickSelect(e: WechatMiniprogram.CustomEvent) {
      this.showToast('快捷入口：' + e.detail.item.label);
    },

    // s-tabs
    onTabChange(e: WechatMiniprogram.CustomEvent) {
      this.setData({ tabActive: e.detail.index });
    },

    // s-filter
    onFilterChange(e: WechatMiniprogram.CustomEvent) {
      this.setData({ demoFilterValue: e.detail.value });
    },

    // s-search
    onSearch(e: WechatMiniprogram.CustomEvent) {
      this.setData({ demoSearchValue: e.detail.value });
      this.showToast('搜索：' + e.detail.value);
    },

    // s-picker
    openPicker() { this.setData({ pickerVisible: true }); },
    onPickerChange(e: WechatMiniprogram.CustomEvent) {
      const val = e.detail.value;
      const opt = this.data.pickerOptions.find((o: { value: string; label: string }) => o.value === val[0]);
      this.setData({ pickerVisible: false, pickerResult: opt ? opt.label : val[0] });
    },
    onPickerCancel() { this.setData({ pickerVisible: false }); },

    // s-upload
    onUploadSuccess(e: WechatMiniprogram.CustomEvent) {
      this.showToast('上传成功');
    },
    onUploadFail(e: WechatMiniprogram.CustomEvent) {
      this.showToast('上传失败');
    },
    onUploadRemove(e: WechatMiniprogram.CustomEvent) {
      this.showToast('已移除');
    },

    // s-fab（悬浮操作按钮演示，仅 toast 提示，无业务语义）
    onFabTap() {
      this.showToast('FAB 点击演示');
    },

    // s-box-tag（宿主用 data-* 取箱/店 ID，真实页由宿主 navTo；demo 仅 toast）
    onDemoBoxTagTap(e: WechatMiniprogram.CustomEvent) {
      const ds = e.currentTarget.dataset;
      this.showToast('箱链接：' + (ds.boxId || '') + ' @' + (ds.teamId || ''));
    },

    // s-chip（可点快捷胶囊，业务数据挂宿主 data-*，组件只抛 tap；demo 仅 toast）
    onDemoChipTap(e: WechatMiniprogram.CustomEvent) {
      this.showToast('胶囊点击：' + (e.currentTarget.dataset.q || ''));
    },

    onDemoItemTap(e: WechatMiniprogram.CustomEvent) {
      this.showToast('物品卡：' + (e.currentTarget.dataset.name || ''));
    },

    // s-item-card 动作槽示例（slot 内 s-button 用 catchtap 阻断冒泡，不触发整卡 tap）
    onDemoItemAction() {
      this.showToast('动作槽按钮点击（catchtap 已拦截）');
    }
  }
});
