// s-debug-badge：调试红标（老板调试模式专用，非业务组件）
// 用途：调试开关打开后，由 s-debug-behavior 动态挂到每个 S 组件根节点左上角，
//       红底白字显示组件英文名（隐藏统一前缀 s-，显示 card / cell / button…）。
//       仅在调试模式渲染，普通用户不可见。
Component({
  properties: {
    name: { type: String, value: '' } // 组件英文名（如 s-card）
  },
  data: {
    display: '' // 去前缀后的展示名（s-card → card）
  },
  observers: {
    // 剥离统一前缀 s-，让红标更紧凑、聚焦组件本名；非 s- 开头则原样显示（防御性，当前 48 处传参均 s- 前缀）
    name(name) {
      const display = name && name.startsWith('s-') ? name.slice(2) : name;
      this.setData({ display });
    }
  }
});