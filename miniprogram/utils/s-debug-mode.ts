// 调试模式全局开关（实时性：加 pub/sub，开关变化即推送，无需切页）。
// 实时性：isDebugOn 每次直读 storage（组件 attached 次数少，无性能顾虑）——
// 但开关切换后已挂载的页面/组件不会自动刷新，故引入 subscribe 供 theme-behavior 订阅刷新。
const STORAGE_KEY = 's-debug-on';

function isDebugOn(): boolean {
  try {
    return wx.getStorageSync(STORAGE_KEY) === true;
  } catch (e) {
    return false;
  }
}

const listeners = new Set<(on: boolean) => void>();

function subscribe(cb: (on: boolean) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function unsubscribe(cb: (on: boolean) => void): void {
  listeners.delete(cb);
}

function setDebugOn(on: boolean): void {
  try {
    wx.setStorageSync(STORAGE_KEY, on);
  } catch (e) {
    /* ignore */
  }
  listeners.forEach((cb) => cb(on));
}

module.exports = { STORAGE_KEY, isDebugOn, setDebugOn, subscribe, unsubscribe };
