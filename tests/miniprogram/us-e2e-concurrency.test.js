// 用户故事 E2E · 域「并发与乐观锁」（多人同时编辑的乐观锁冲突）。
//
// 一条用户故事 = 一条跨角色步骤链（flow-runner.runFlow）：
//   ② 店铺乐观锁：缺 version → 400；有效 version 更新成功；旧 version 重放 → 409
// 全程 fail-loud。
const { TEAM_1 } = require('./fixtures/ids');
const { runFlow } = require('./flow-runner');
const { call } = require('./harness');
const assert = require('node:assert');

