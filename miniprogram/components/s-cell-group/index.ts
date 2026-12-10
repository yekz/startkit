const __sDebugBehavior_SCellGroup = require('../_s-debug-behavior/index');
Component({
  behaviors: [__sDebugBehavior_SCellGroup],
  options: {
    // 具名 slot（header）必须开 multipleSlots（全组件普查补）；默认槽（cell 行）不受影响
    multipleSlots: true,
  },
  properties: {
    title: { type: String, value: '' },
    subtitle: { type: String, value: '' }
  },
  relations: {
    '../s-cell/index': {
      type: 'descendant',
      linked() {
        this.updateChildren();
      },
      unlinked() {
        this.updateChildren();
      }
    }
  },
  methods: {
    // 标记首/末行：末行不画发丝分隔线；首末行补卡片内距呼吸
    updateChildren() {
      const nodes = this.getRelationNodes('../s-cell/index') || [];
      nodes.forEach((node: WechatMiniprogram.Component.TrivialInstance, i: number) => {
        node.setData({
          isFirstChild: i === 0,
          isLastChild: i === nodes.length - 1
        });
      });
    }
  }
});
