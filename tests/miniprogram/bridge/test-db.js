// tests/miniprogram/bridge/test-db.js —— TestDb：测试态数据层 facade
//
// 命名（改名收口）：本模块原文件名/类名 `sqlite-db.js` / `TestDb` / `TestCommand` 系
//   better-sqlite3 时代遗留，落库目标早已是 MySQL 测试库。 迁移方案 S7.1
//   曾计划改名为 `bridge/sql-db.js` 但未执行（当时以注释消歧代替）；本批按效率审计 §5 收口为
//   **`test-db.js` / `TestDb` / `TestCommand`**——名字描述**职责**（测试态数据层）而非引擎，
//   比 S7.1 原计划的 `sql-db` 更不会再随换库而过期。改名波及面＝本文件 + `harness.js` 的 require
//   + 三处注释/简报（`bridge/index.js`、`fixtures/canon-fixture.js`、`_e2e_brief.md`）。
//   ⚠️ 历史 dated 记录（`docs/testing/E2E-用户故事映射.md` 的  两条、
//   `docs/system/待办取证.md`）里的旧名**不回改**——那是当时的观测现场，改了等于篡改取证。
//
// 数据落库：与业务侧同指一个 MySQL 测试库（L0-3 拍板：坚持 MySQL + 异步化）。
// 桥的 syncAll/rawSeed/truncateAll/rawUpdate 全部为**异步**（mysql2 无同步 API），
// 故本 facade 的 all/seed/clear 也改为异步，90 个测试文件的调用点随之 async-ify。
//
// 接口面是  实测扫出来的，不是猜的：
//   db.all 505 · db.seed 36 · db.command 2 · db.collection().doc().update() 1
//   （db.col / db.aggregate 只出现在注释里，无真实调用，故不实现）

// 新后端由 Service 层自己算，测试侧传进来的 command 对象只需能被识别、不炸。
class TestCommand {
  constructor(op, value) {
    this.op = op;
    this.value = value;
  }
  and(other) { return new TestCommand('and', [this, other]); }
  or(other) { return new TestCommand('or', [this, other]); }
}

const cmd = {
  in: (v) => new TestCommand('in', v),
  nin: (v) => new TestCommand('nin', v),
  all: (v) => new TestCommand('all', v),
  neq: (v) => new TestCommand('neq', v),
  lt: (v) => new TestCommand('lt', v),
  lte: (v) => new TestCommand('lte', v),
  gt: (v) => new TestCommand('gt', v),
  gte: (v) => new TestCommand('gte', v),
  exists: (v) => new TestCommand('exists', v),
  and: (v) => new TestCommand('and', Array.isArray(v) ? v : [v]),
  or: (v) => new TestCommand('or', Array.isArray(v) ? v : [v]),
  inc: (v) => new TestCommand('inc', v),
  mul: (v) => new TestCommand('mul', v),
  push: (v) => new TestCommand('push', v),
  set: (v) => new TestCommand('set', v),
  remove: (v) => new TestCommand('remove', v),
  unset: (v) => new TestCommand('unset', v),
};

class TestDb {
  /** @param bridge 已加载的 adonis-bridge 模块命名空间 */
  constructor(bridge) {
    if (!bridge) throw new Error('TestDb 需要已加载的 bridge（先 await ensureBridge()）');
    this._b = bridge;
    this.command = cmd;
  }

  // ---- 测试辅助（与云 SDK 同名同语义，全部异步：底层 MySQL 无同步 API）----
  async all(name) { return await this._b.syncAll(name); }
  async seed(name, docs) { await this._b.rawSeed(name, docs || []); }
  async clear() { await this._b.truncateAll(); }

  /** 幂等建集合：MySQL 表由 migration 建好，这里只需容忍已存在。 */
  async createCollection(name) {
    const t = String(name || '').replace(/^(test|prod)_/, '');
    const exists = this._b.syncTables().includes(t);
    if (!exists) throw new Error(`[TestDb] 表不存在（应由 migration 建）: ${t}`);
  }

  RegExp({ regexp, options }) { return { __regex: true, regexp, options: options || '' }; }

  /** 只实现实测用到的 doc(id).update(data)；其余链式方法显式报错，避免静默假绿。 */
  collection(name) {
    const self = this;
    return {
      doc(id) {
        return {
          update(data) {
            // data 原样写列（落 MySQL 测试库）。表名与列名由 migration 建好，
            // 本层不做字段白名单/别名映射——写错列名由 MySQL 直接报错，不静默吞。
            return (async () => ({ stats: { updated: await self._b.rawUpdate(name, id, data) } }))();
          },
          async get() { return { data: (await self._b.syncAll(name) || []).find((r) => String(r.id) === String(id)) || null }; },
        };
      },
    };
  }
}

module.exports = { TestDb, TestCommand, cmd };
