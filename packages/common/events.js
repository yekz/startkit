// 机器生成 · 禁手改 —— 唯一手写源：events.mjs（ESM）
// 生成器：packages/common/scripts/gen-cjs.mjs；改逻辑请改 events.mjs 后运行 node packages/common/scripts/gen-cjs.mjs
// @app/common/events —— 轻量领域事件总线（Observer）
// 解耦 handler 内联副作用（审计/库存流水/通知/低库存告警）：业务主流程只 emit，
// 副作用作为订阅者独立注册并失败隔离，不污染主响应。
// 约束：纯 JS、禁 Node 内置库（微信构建 npm 限制）；默认单例 + createEventBus() 工厂（单测隔离用）。
'use strict';

function createEventBus() {
  const listeners = {};
  return {
    on(event, fn) { (listeners[event] = listeners[event] || []).push(fn); return () => this.off(event, fn); },
    once(event, fn) { const w = async (p) => { this.off(event, w); return fn(p); }; return this.on(event, w); },
    off(event, fn) { listeners[event] = (listeners[event] || []).filter((f) => f !== fn); },
    async emit(event, payload) {                       // 同步 await + 订阅者失败隔离
      for (const fn of (listeners[event] || []).slice()) {
        try { await fn(payload); } catch (e) { console.error(`[events] ${event} fail`, e); }
      }
    },
  };
}
const bus = createEventBus();                          // 默认单例：服务端启动期注册订阅者
module.exports = { createEventBus, on: bus.on.bind(bus), once: bus.once.bind(bus), off: bus.off.bind(bus), emit: bus.emit.bind(bus) };
