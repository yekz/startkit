// server/tests/server-clock-preload.cjs —— 跨进程时钟旋钮的服务端腿（批 U3 甲）
//
// 谁来加载：`server/tests/bootstrap.ts` 的 `startServer()` **只在 `TEST_FIXED_TIME` 非空时**
//   把它经 `NODE_OPTIONS=--require "<绝对路径>"` 注进 server 子进程；未设＝spawn 的命令行与 env
//   一字不变＝生产/普通测试路径零变化。为什么不是给命令行加 `--require`：那一跳落在 tsx 的 CLI 父进程上，
//   真跑 server 的是它另起的子进程（实跑踩过：父进程打印了「已钉在」、探针里 `new Date()` 仍是真实墙钟）。
//   路径两侧的双引号是给含空格的仓库路径保词用的，node 的 NODE_OPTIONS 解析只认双引号（单引号实测失败）。
// 为什么必须是独立的一件、而不是在 `bin/server.ts` 里加一行：
//   那等于让生产入口 import 测试代码（＝第四期报告 §7 OD-12「测试资产对设计的反向绑架」正好是这件事），
//   而 `--require` 的腿整个住在 `server/tests/` 里，`bin/server.ts` 一字未动。
// 为什么必须写成 `.cjs` 而不是 `.js`（实跑踩过：`ReferenceError: require is not defined in ES module scope`）：
//   预载发生在 tsx 转译器注册**之前**，此件必须能被裸 node 当 CJS 加载；而 `server/package.json` 里有
//   `"type": "module"`，同目录的 `.js` 会被 node 判成 ESM。`.cjs` 后缀直接锁定 CJS，与最近 package.json 无关。
//   它 require 的仓库根 `tests/time-freeze.js` 本身是 CJS（根 package.json 无 `type` 字段），故全链不需转译。
// 判据面：本件是设施的**第三个转出点**（另两个＝`server/tests/helpers.ts` §C4 的 TS 轨、
//   `tests/miniprogram` 轨的 harness require），转出点名单钉在 `tests/test_time_control.py`，
//   多一个少一个都判红——日期覆写的绝对判据仍只有 `tests/time-freeze.js` 一处。
'use strict'

const { freezeClockFromEnv } = require('../../tests/time-freeze.js')

const frozenAt = freezeClockFromEnv()
if (frozenAt !== null) {
  // 打一行 stdout：bootstrap 把它并进 _serverStderrTail/stdout 尾巴，红点时能直接看出
  // 「本轮 server 时钟是被钉过的、钉在哪」，不必猜。
  console.log(`[server-clock-preload] 🕐 server 进程 JS 时钟已钉在 ${new Date(frozenAt).toISOString()}（TEST_FIXED_TIME）`)
}
