// 机器生成 · 禁手改 —— 唯一手写源：cache.mjs（ESM）
// 生成器：packages/common/scripts/gen-cjs.mjs；改逻辑请改 cache.mjs 后运行 node packages/common/scripts/gen-cjs.mjs
'use strict';
// @app/common/cache —— 客户端缓存（P2-⑥：namespace + TTL + JSON 序列化统一封装）
// 适配器注入模式：web 传 localStorage 适配、mp 传 wx.setStorageSync 适配；核心逻辑单副本。
// 纯 JS、无 Node 内置库（微信构建 npm 约束）；TTL=0 表示不过期。

/**
 * 创建带 namespace + TTL + JSON 的缓存实例。
 * @param {{get: function(string): *, set: function(string, *): void, remove: function(string): void}} adapter 存储适配器
 * @param {{namespace?: string, ttl?: number}} [options] namespace 前缀（防键冲突）；ttl 毫秒（0=不过期）
 * @returns {{get: function(string): *, set: function(string, *): void, remove: function(string): void}}
 */
function createCache(adapter, options) {
  const ns = (options && options.namespace) || '';
  const ttl = (options && options.ttl) || 0;
  const key = (k) => (ns ? ns + ':' + k : k);
  return {
    get(k) {
      const raw = adapter.get(key(k));
      if (raw === null || raw === undefined) return undefined;
      let box;
      try {
        box = typeof raw === 'string' ? JSON.parse(raw) : raw;
      } catch (e) {
        return undefined; // 脏数据按未命中处理
      }
      if (box && typeof box === 'object' && 'v' in box && 'exp' in box) {
        if (box.exp && Date.now() > box.exp) {
          adapter.remove(key(k)); // 惰性清理过期项
          return undefined;
        }
        return box.v;
      }
      return raw; // 兼容非本封装写入的裸值
    },
    set(k, v) {
      const box = { v: v, exp: ttl ? Date.now() + ttl : 0 };
      try {
        adapter.set(key(k), JSON.stringify(box));
      } catch (e) {
        // 存储满/序列化失败静默（缓存失败不阻断业务）
      }
    },
    remove(k) {
      adapter.remove(key(k));
    },
  };
}

/** web 适配：localStorage（同步）。 */
function localStorageAdapter() {
  return {
    get: (k) => localStorage.getItem(k),
    set: (k, v) => localStorage.setItem(k, v),
    remove: (k) => localStorage.removeItem(k),
  };
}

/** 小程序适配：wx.setStorageSync（同步；wx 为小程序全局，仅 mp 环境调用本函数）。 */
function wxStorageAdapter() {
  return {
    get: (k) => wx.getStorageSync(k),
    set: (k, v) => wx.setStorageSync(k, v),
    remove: (k) => wx.removeStorageSync(k),
  };
}

module.exports = { createCache, localStorageAdapter, wxStorageAdapter };
