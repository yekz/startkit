// 小程序端到端测试 harness（node，无需 DevTools / 微信运行时）
// 原理：
//   1) 用 miniprogram 自带的 tsc 把小程序 .ts 源码编译到 .build（绕过空 .js 脚手架）
//   2) 进程内直调新后端（AdonisJS 桥，M5 单轨），
//      桥的 invoke 走「routes 映射 + 统一鉴权 + 模拟登录」真实 main 入口语义
//   3) 在 node 里实现 Page/Component/Behavior/App/getApp/wx 全局，加载真实页面方法，
//      驱动「用户间闭环」并断言 page.data + 后端状态。
process.env.ENV = 'test';
process.env.NODE_ENV = 'test';
// E-17 认证链路（wx.login → POST /api/auth/login）在测试降级模式下 code 即 openid
// （server/app/services/wechat-auth.ts code2session 的 mock 路径）。server/.env 已注入真实
// 凭据且缺省不设 WECHAT_MOCK，不在此置位则 auth.login 会真调微信 jscode2session（拿假 code
// 必然 401/502）→ 登录链路测试挂。与 server/tests/bootstrap.ts:29 的 Japa 侧做法对齐。
process.env.WECHAT_MOCK = '1';

const { MANAGER, MEMBER_1, MEMBER_2, MEMBER_3, MEMBER_4, OTHER, OWNER, STAFF, TEAM_1, TEAM_1_NAME, TEAM_2, TEAM_2_NAME } = require('./fixtures/ids');
const path = require('path');
const fs = require('fs');
const Module = require('module');
const test = require('node:test'); // stest（withLock 串行化包装）从 pdh 移入本模块（ARCH-09：契约文件无编译）
const { execFileSync } = require('child_process');
const { seedCanon, makeRecord, memberRecord } = require('./fixtures/canon-fixture');
// M5 桥（单轨）：恒切新后端（进程内直调）。
// 测试文件本身一行都不用改（P-1：用例是等价性资产，不是改造对象）。
const { ensureBridge, bridgeSync } = require('./bridge');
const { TestDb } = require('./bridge/test-db');
// 可控时钟（墙钟时间炸弹专用）：设施本体在 tests/time-freeze.js，此处转出以维持
// 「小程序用例统一从 ./harness 取工具」的单一导入面。用法见该文件头注释。
const { freezeClock, restoreClock, withFrozenClock } = require('../time-freeze');

const ROOT = path.resolve(__dirname, '..', '..'); // app
const MINI = path.join(ROOT, 'miniprogram');
const BUILD = path.join(__dirname, '.build');
const TSC = path.join(MINI, 'node_modules', 'typescript', 'bin', 'tsc');
const buildCache = require('./build-cache'); // ARCH-10：编译缓存纯函数（manifest 内容 hash，替代 mtime）

// ── 位级计时（第十一批，落地乙）──────────────────────────────────
// 缺口（§19.2 辛）：MP 腿此前只有**腿级**读数（末趟绿门 153.292s），拆不到函数位，
//   于是「每用例的 resetDb/setupApp/flush 各值多少」只能估算，优化点无法立项。
// 本段把热点各挂一个 {ms, n} 计数器（重绑定见文件末尾），进程退出时以 `P` 行写进
//   与成本标记同一份 TSV（MP_COST_MARK）：
//   P\t<phase>\t<累计 ms>\t<次数>\t<该进程被测文件>
// 为什么 P 行不会污染成本表（读码定的判据，非猜测）：
//   scripts/mp_shard_plan.mjs::parseCostMark 只收 kind==='S'/'E'，其余整行 `continue` 丢弃；
//   它按 \t 切分后只取前 3 段 ⇒ 第 4/5 段同样无害。
// 未设 MP_COST_MARK 时仍照常计数（Date.now() 级开销，相对被测体可忽略），只是不落盘。
//
// 成本标记的**产生点已移出本文件**（落地丙）：原 S/E 段在这里，代价是
//   成本面＝「require harness.js 的文件」全集——盘上 159 支、表内只有 156 条，缺的 3 支
//   本文件，故**永远不会被回填**，每轮都按未知成本走轮转。第十批 §19.2 戊 判「首跑即由
//   backfill 自动回填」是把机制判错了，本批更正。现在标记由
//   tests/miniprogram/cost-mark.mjs 经 `node --import` 预加载产生（对全部被测文件生效），
//   本文件不得再写 S/E——两处同写会让 parseCostMark 把 E 配到较新的 S 上，
//   ms 退化成两次 require 之间的空隙（反向自证见 tests/test_mp_shard_mode.py）。
const _PH = Object.create(null);
function _phAdd(name, ms) {
  const p = _PH[name] || (_PH[name] = { ms: 0, n: 0 });
  p.ms += ms;
  p.n += 1;
}
function _timeSync(name, fn) {
  return function (...args) {
    const t0 = Date.now();
    try { return fn.apply(this, args); } finally { _phAdd(name, Date.now() - t0); }
  };
}
function _timeAsync(name, fn) {
  return async function (...args) {
    const t0 = Date.now();
    try { return await fn.apply(this, args); } finally { _phAdd(name, Date.now() - t0); }
  };
}
if (process.env.MP_COST_MARK) {
  const _phOut = path.resolve(process.env.MP_COST_MARK);
  // --test-isolation=process 下子进程的 argv[1] 即被测文件；`node -e`（如主进程预编译）无 argv[1]。
  const _phSelf = process.argv[1]
    ? path.relative(ROOT, path.resolve(process.argv[1])).split(path.sep).join('/')
    : '-';
  process.on('exit', () => {
    for (const name of Object.keys(_PH)) {
      try {
        fs.appendFileSync(_phOut, `P\t${name}\t${_PH[name].ms}\t${_PH[name].n}\t${_phSelf}\n`);
      } catch (_e) { /* 计时落盘失败绝不能影响测试判定 */ }
    }
  });
}

// 业务 token 打桩（B2 登录态）：request.ts doCall 的 getToken() 三级回退
// （内存缓存→globalData→storage）必须非空才放行页面请求；fake app 此前从未设 token，
// 页面 boot 的 onLoad/数据拉取一律 fail-fast「未登录：缺少 token」（红区 88 条 401 根因）。
// 桥鉴权身份认 global.__actor，token 仅作 request.ts 门槛——用固定 mock 值即可（与
const TOKEN_MOCK = 'mock-token';

// ---------- require 钩子：@/ -> .build；@app/common -> 共享包实体 ----------
// 小程序源码（.ts -> .build）不引用 wx-server-sdk（单轨新后端 ），
// 本钩子仅服务 .build 产物对 @/、@app/common 的解析。
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  // 三端共享层（建包 @app/common）：.build 编译产物 require 共享包时，
  // Node 从 tests/ 向上解析不到 miniprogram/node_modules → 显式映射到实体副本。
  // 真实小程序环境由 DevTools「构建 npm」产出 miniprogram_npm 解析，本钩子仅服务测试 harness。
  if (request === '@app/common') {
    return path.join(MINI, 'node_modules', '@app', 'common', 'index.js');
  }
  if (request.startsWith('@/')) {
    try {
      return origResolve.call(this, path.join(BUILD, request.slice(2)), parent, isMain, options);
    } catch (e) {
      return origResolve.call(this, request, parent, isMain, options);
    }
  }
  return origResolve.call(this, request, parent, isMain, options);
};

// ---------- 编译小程序 .ts -> .build ----------
// ARCH-10：新鲜度判定从「mtime 大小比较」改为 **manifest 内容 hash**——
//   manifest.json 记录「参与编译的 .ts 源码集合 + tsconfig 内容」的聚合 key，
//   mtime 不再参与判定（根治 08-21 跑旧实现、08-23 孤儿产物两类 mtime 判定缺陷）。
//   纯函数口径见 build-cache.js（与 pytest 守卫 test_build_cache_fresh.py 共用）。
const MANIFEST = path.join(BUILD, 'manifest.json');
const LOCK = path.join(BUILD, '.lock'); // 编译锁目录（O_EXCL 语义；.build 已 gitignore，锁随其忽略）

// 参与编译的源码根（与 tsconfig.sim.json include 对齐）
const SRC_ROOTS = ['app.ts', 'config.ts', 'version.ts', 'pages', 'utils', 'components', 'custom-tab-bar'];

function _currentCacheKey() {
  const entries = buildCache.collectSourceEntries(MINI, SRC_ROOTS);
  const cfgPath = path.join(MINI, 'tsconfig.sim.json');
  const tsconfigSha = fs.existsSync(cfgPath) ? buildCache.sha256(fs.readFileSync(cfgPath)) : '';
  return buildCache.computeCacheKey(entries, tsconfigSha);
}

function _loadManifest() {
  if (!fs.existsSync(MANIFEST)) return null;
  return buildCache.parseManifest(fs.readFileSync(MANIFEST, 'utf-8'));
}

function _writeManifest(key) {
  // 产物登记（孤儿 .js 不入 manifest → 不参与新鲜度/加载路径；后续构建覆盖写即可）
  const files = {};
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      if (name === '.lock') continue;
      const fp = path.join(d, name);
      const st = fs.statSync(fp);
      if (st.isDirectory()) walk(fp);
      else if (fp.endsWith('.js')) {
        files[path.relative(BUILD, fp).replace(/\\/g, '/')] = buildCache.sha256(fs.readFileSync(fp));
      }
    }
  };
  if (fs.existsSync(BUILD)) walk(BUILD);
  const m = { version: buildCache.CACHE_VERSION, key, builtAt: new Date().toISOString(), files };
  writeFileAtomic(MANIFEST, JSON.stringify(m, null, 2));
}

// .build 是否新鲜（manifest.key === 当前 key **且登记产物均在盘上**）→ 新鲜则复用不重编。
// 补产物存在性校验（待办 L65 第 7 类）——此前只比 key，manifest 在而产物被清
//   时误判 fresh 跳过 tsc，43 页齐报「编译产物不存在」。传 BUILD 即启用该校验。
function _buildIsFresh() {
  const m = _loadManifest();
  return buildCache.manifestFresh(m, _currentCacheKey(), BUILD);
}

// 跨进程编译锁：tsc 是共享 .build 的写操作，多进程并行 node --test 时必须互斥
// （08-19 并发 tsc 竞态损坏教训）。锁 = .build/.lock 目录（mkdir O_EXCL 语义），
// 锁内写 pid 供「持有者崩溃后回收陈旧锁」；等待超时 fail-loud。
function withBuildLock(fn, timeoutMs = 180000) {
  const sleepSync = (ms) => {
    try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
    catch (e) { /* 主线程限制降级忙等 */ }
  };
  if (!fs.existsSync(BUILD)) fs.mkdirSync(BUILD, { recursive: true });
  const start = Date.now();
  for (;;) {
    try {
      fs.mkdirSync(LOCK); // 已存在 → EEXIST → 等待
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // 陈旧锁回收：锁内 pid 进程已退出（ESRCH）→ 删锁重试
      const pidFile = path.join(LOCK, 'pid');
      if (fs.existsSync(pidFile)) {
        try {
          const pid = Number(fs.readFileSync(pidFile, 'utf-8'));
          process.kill(pid, 0);
        } catch (e2) {
          if (e2.code === 'ESRCH') {
            try { fs.rmSync(LOCK, { recursive: true, force: true }); } catch (e3) {}
            continue;
          }
        }
      }
      if (Date.now() - start > timeoutMs) {
        throw new Error('[harness] 等待 .build 编译锁超时（' + timeoutMs + 'ms）—— 检查是否有残留 tsc 进程');
      }
      sleepSync(80);
    }
  }
  try {
    try { fs.writeFileSync(path.join(LOCK, 'pid'), String(process.pid)); } catch (e) {}
    return fn();
  } finally {
    try { fs.rmSync(LOCK, { recursive: true, force: true }); } catch (e) {}
  }
}

// 同步静态资源（.wxml/.wxss/.json）到 .build，供 miniprogram-simulate 四件套加载。
// tsc 只产出 .js，静态文件需 1:1 平移到 .build 对应目录（pages/components/custom-tab-bar）。
// 逐文件按 mtime 判断，缺失或过期才拷贝（沙箱禁删除，这里只做新增/覆盖写，安全）。
// ARCH-10：静态资源与缓存 key 解耦（key 只 hash .ts + tsconfig），保持 mtime 拷贝不变。
function syncStaticAssets() {
  const srcRoots = ['pages', 'components', 'custom-tab-bar'];
  for (const rel of srcRoots) {
    const srcDir = path.join(MINI, rel);
    if (!fs.existsSync(srcDir)) continue;
    const walk = (d) => {
      for (const name of fs.readdirSync(d)) {
        const fp = path.join(d, name);
        const st = fs.statSync(fp);
        if (st.isDirectory()) { walk(fp); continue; }
        if (!/\.(wxml|wxss|json)$/.test(name)) continue;
        const dst = path.join(BUILD, path.relative(MINI, fp));
        if (fs.existsSync(dst) && fs.statSync(dst).mtimeMs >= st.mtimeMs) continue; // 新鲜，跳过
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.writeFileSync(dst, fs.readFileSync(fp));
      }
    };
    walk(srcDir);
  }
  mergeGlobalUsingComponents();
}

// 把 app.json 全局 usingComponents 并入 .build 页面 json（仅 .build，源模板不动）。
// 背景：真机微信支持 app.json 全局注册（如 s-card），但 miniprogram-simulate 只读
// 组件自身 json（src/index.js register()），全局件在测试渲染下必「component not found」。
// 不走 load options 的 usingComponents override——它会经共享 readJson 缓存污染所有
// 嵌套组件的注册映射（实测把失败面从 19 页扩大到 45 页）。
function mergeGlobalUsingComponents() {
  let globals;
  try {
    globals = JSON.parse(fs.readFileSync(path.join(MINI, 'app.json'), 'utf8')).usingComponents;
  } catch (e) {
    return; // app.json 缺失/损坏交由源码侧守卫报错，这里不连坐
  }
  if (!globals || !Object.keys(globals).length) return;
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      const fp = path.join(d, name);
      const st = fs.statSync(fp);
      if (st.isDirectory()) { walk(fp); continue; }
      if (!/\.json$/.test(name)) continue; // 页面配置与页面 js 同名（index.json / detail.json …）
      if (!fs.existsSync(fp.replace(/\.json$/, '.js'))) continue; // 无同名 js = 非页面四件套，不动
      let json;
      try { json = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { continue; }
      const uc = json.usingComponents || {};
      const added = Object.entries(globals).filter(([k]) => !(k in uc));
      if (!added.length) continue;
      json.usingComponents = Object.assign({}, uc, Object.fromEntries(added));
      writeFileAtomic(fp, JSON.stringify(json, null, 2) + '\n');
    }
  };
  const pagesBuild = path.join(BUILD, 'pages');
  if (fs.existsSync(pagesBuild)) walk(pagesBuild);
}

// 原子写 + 仅在内容变化时写：多个测试文件并发 require harness 会并发写同一文件，
// 非原子 writeFileSync 会产生截断/交错（实测）。用于 tsconfig 重写与
// 静态资源同步（.build/.wxml/.wxss/.json）。
function writeFileAtomic(fp, content) {
  const existing = fs.existsSync(fp) ? fs.readFileSync(fp, 'utf-8') : null;
  if (existing === content) return;
  const tmp = fp + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, fp); // POSIX rename 原子替换，避免并发读到中间态
}

// 进程内 tsc 重编译幂等标志：11 个 coverage-full-*.test.js 顶层各 compile() 一次，
// node:test 单进程串行；本标志保证 tsc 重编译（含新鲜度判定）仅执行一次，
// 后续调用直接跳过。tsconfig 重写仍每轮执行（见下）。
let _tscDone = false;

// 静态资源同步的进程内幂等标志（第十一批·落地丙）。
// 立项依据不是推测，是本批位级计时（落地乙）的读数：`compile` 一趟全量被调 **1 024 次**
//   （159 支文件 × 平均 6.4 次，来自页面驱动的 ensureCompiled→loadPage 路径），
//   累计 10.8s、均 10.5ms —— 而这 1 024 次里真正需要走盘的可能只有每进程第一次：
//   同一进程内没人改 miniprogram/ 源码，`syncStaticAssets()` 的两次全树 statSync 遍历
//   （pages/components/custom-tab-bar 的 .wxml/.wxss/.json ＋ .build 页面 json 合并）
//   第 2..N 次必然全量判「新鲜」，是纯空转。
// 为什么一次就够（逐条对盘，不是「大概安全」）：
//   · syncStaticAssets 的拷贝判据是 mtime 比较（`dst.mtimeMs >= src.mtimeMs` 即跳过），
//     重复调用不改任何已就位文件；
//   · mergeGlobalUsingComponents 只在页面 json 缺全局件时写（`if (!added.length) continue`），
//     第二次调用必然 no-op；
//   · 它写在 tsc 之前，而 tsc 的 outDir 只产 .js ⇒ 重编译不会把已同步的静态件打回过期；
//   · 唯一会改变源码/产物的路径是**重编译**（MP_NO_CACHE/MP_REBUILD），故 forceRebuild 时
//     复位标志、本轮照旧全量同步，保持那条逃生口语义一字不动。
let _staticSynced = false;
function ensureStaticAssets(force) {
  if (_staticSynced && !force) return;
  syncStaticAssets();
  _staticSynced = true;
}

function compile() {
  // 静态资源同步需优先于 early-return（复用 .build 时也保证 .wxml/.wxss/.json 新鲜）；
  // 进程内幂等，见上面 ensureStaticAssets 的论证。
  // 逃生口：MP_NO_CACHE=1（每次强制编译，正确性优先）/ MP_REBUILD=1（强制重编，兼容旧语义）
  //   —— 强制重建这一路每次都重新全量同步，语义与本批改造前逐字相同。
  const forceRebuild = !!(process.env.MP_NO_CACHE || process.env.MP_REBUILD);
  ensureStaticAssets(forceRebuild);
  const cfgPath = path.join(MINI, 'tsconfig.sim.json');
  // 始终重写 tsconfig（仅一次廉价文件写入）：outDir 用相对路径，避免把绝对路径写进仓库触发
  // 「禁止硬编码绝对路径」ratchet（§5.1）。提前到 early-return 之前，保证复用 .build 时也能刷新配置。
  // 原子写 + 内容比对：多测试文件并发 require 时避免 writeFileSync 截断竞争。
  writeFileAtomic(
    cfgPath,
    JSON.stringify({
      compilerOptions: {
        target: 'ES2017',
        // 与 miniprogram/tsconfig.json 同口径（NodeNext）：TS 6.x 对 moduleResolution=node 直接判
        // TS5107 弃用并在配置阶段就退出，桥测日志会被几十条编译器噪声淹没。
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        lib: ['ES2017'],
        esModuleInterop: true,
        allowJs: false,
        noEmit: false,
        noEmitOnError: false,
        skipLibCheck: true,
        strict: false,
        noImplicitAny: false,
        resolveJsonModule: true,
        types: ['miniprogram-api-typings'],
        outDir: path.relative(MINI, BUILD),
        rootDir: '.',
      },
      include: ['app.ts', 'config.ts', 'version.ts', 'pages/**/*.ts', 'utils/**/*.ts', 'components/**/*.ts', 'custom-tab-bar/**/*.ts'],
      exclude: ['node_modules', 'miniprogram_npm', 'typings', '.build'],
    })
  );
  // 幂等：本进程内 tsc 重编译只跑一次（首次判定后设 _tscDone）。
  if (!_tscDone) {
    // forceRebuild 见函数头（同一表达式，两路共用一份，避免两处判据漂移）
    const fresh = !forceRebuild && _buildIsFresh();
    if (!fresh) {
      // 编译可观测（ARCH-09）：MP_COMPILE_TRACE=1 时打印触发源，供「契约文件零编译」验证
      if (process.env.MP_COMPILE_TRACE) {
        const stack = (new Error()).stack || '';
        const frame = stack.split('\n').find((l) => l.includes('.test.js') || l.includes('flow-runner') || l.includes('page-e2e-runner') || l.includes('page-driven-helpers'));
        console.warn('[harness][compile-trace] compile 被触发' + (frame ? ' ← ' + frame.trim() : ''));
      }
      console.warn('[harness] .build 缓存未命中（或强制重建），进入编译（manifest 内容 hash 判定）');
      // 锁内 tsc + 写 manifest：并发进程互斥；锁内二次检查（先到者编译后，后到者应复用）
      withBuildLock(() => {
        if (forceRebuild || !_buildIsFresh()) {
          // 注意：不删除 .build —— tsc 会覆盖旧产物；删除操作在本沙箱被 safe-delete 拦截，
          // 强制重建（MP_REBUILD/MP_NO_CACHE）依赖 tsc 覆盖写而非先清空。
          try {
            execFileSync('node', [TSC, '-p', cfgPath], { cwd: MINI, stdio: 'inherit' });
          } catch (e) {
            // noEmitOnError:false 下类型错误仍会产出 .js；仅告警，不中断（测试用编译产物即可）
            console.warn('[harness] tsc 存在类型告警（已忽略，仍产出 .build）：', e.message.split('\n')[0]);
          }
          _writeManifest(_currentCacheKey());
        }
      });
    }
    _tscDone = true;
  }
}

// ---------- setData 路径赋值（支持 a[0].b） ----------
function setPath(obj, p, value) {
  const parts = String(p).replace(/\[(\d+)\]/g, '.$1').split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (cur[key] == null) cur[key] = /^\d+$/.test(parts[i + 1]) ? [] : {};
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
}
function clone(o) {
  return o == null ? o : JSON.parse(JSON.stringify(o));
}

// ---------- 全局运行时 ----------
let lastPageOpts = null;
const RESERVED = new Set(['data', 'behaviors', 'methods', 'lifetimes', 'options', 'observers', 'relations', 'externalClasses', 'properties']);

global.__db = null;
global.__actor = null;
global.__impersonateToken = null;
// 导航记录器：403 踢回/登录跳转等「页面主动导航」场景可断言（resetDb 时清零）
global.__nav = { back: 0, navigateTo: [], redirectTo: [], reLaunch: [], switchTab: [] };

// ---------- AI mock（工程师 C：opt-in 拦截 ai.* 动作，默认不生效） ----------
// qa 页的 ai.ask 真实链路依赖 QWEN_API_KEY + 外部 https，
// 页面级确定性成功路径测试用固定 fixture 取代。仅拦截「action 前缀 ai. 且已设置 mock」的调用，
// 未命中（无 key / 函数返回 null）→ 落到真实后端（保留 fallback 语义）；非 ai.* 动作一律不拦截。
let aiMock = null;
/** 设置 AI mock。mock 形态二选一：
 *  - 静态 Map：{ 'ai.ask': payload }（键＝action 名，值＝该 action 的返回结构）
 *  - 函数：(action, data) => payload | null（可按入参动态返回）
 * 命中（payload 非空）时 wx.cloud.callFunction 直接返回 { result: { code: 0, msg: 'ok', data: payload } }，
 * payload 即真实 ai 路由的返回结构（前端 call() 语义与真实一致）。
 * 由 resetDb()（spec 间）与 runOps finally clearAiMock()（spec 内）双保险清理，杜绝跨 spec 泄漏。 */
function setAiMock(mock) { aiMock = mock; }
function clearAiMock() { aiMock = null; }

/**
 * 强制「无 AI Key」环境（降级分支专用）：
 * 桥在进程内动态 import 并 boot Adonis，dotenv 在 boot 时才把 server/.env 的 QWEN_API_KEY
 * 灌进 process.env——测试文件顶层的 `delete process.env.QWEN_API_KEY` 与 boot 竞态，会被回填；
 * 且 ConfigService 有 5 分钟进程内缓存。故降级用例须在桥就绪后调用本函数：删 env + 清配置缓存。
 */
async function clearAiKey() {
  delete process.env.QWEN_API_KEY;
  try {
    const mod = await import(path.resolve(__dirname, '../../server/app/services/ConfigService.ts'));
    if (typeof mod.clearConfigCache === 'function') mod.clearConfigCache();
  } catch { /* 桥未就绪时后续调用会走真实分支，由断言暴露 */ }
}

// 合成 fake app：Proxy，未定义的方法自动 no-op；globalData 为持久对象。
// 不加载真实 app.ts，避免其运行时副作用污染测试。
// startImpersonate/exitImpersonate：返回 Promise 的契约（时序修复）——
//   startImpersonate 立即反映 globalData.impersonating（首页渲染模拟条）
//   exitImpersonate 复位相关字段并撤销 impersonate_token（harness db 会话清除）。
function makeFakeApp() {
  const real = {
    globalData: { loggedIn: true, profile_complete: true, primaryTeamId: TEAM_1, teams: [], token: TOKEN_MOCK, impersonateToken: '', impersonating: false, impersonatedName: '', impersonatedRole: '' },
    getTeamId: () => TEAM_1,
    waitLogin: () => Promise.resolve(),
    isLoggedIn: () => true,
    ensureTeam: () => Promise.resolve(TEAM_1),
    setTeam: () => {},
    getUser: () => null,
    startImpersonate(info) {
      this.globalData.impersonateToken = (info && info.token) || 'tok';
      this.globalData.impersonating = true;
      this.globalData.impersonatedName = (info && info.name) || '';
      this.globalData.impersonatedRole = (info && info.role) || '';
      return Promise.resolve();
    },
    exitImpersonate() {
      this.globalData.impersonateToken = '';
      this.globalData.impersonating = false;
      this.globalData.impersonatedName = '';
      this.globalData.impersonatedRole = '';
      if (global.__impersonateToken) global.__impersonateToken = null;
      return undefined;
    },
  };
  return new Proxy(real, {
    get(t, p) {
      if (p in t) return t[p];
      if (p === 'globalData') return t.globalData;
      return () => {};
    },
    set(t, p, v) {
      t[p] = v;
      return true;
    },
  });
}

global.__app = makeFakeApp();
global.App = () => global.__app;
global.getApp = () => global.__app;

// 每个测试前配置当前登录态与所属店
// （新用户必填）：新增 profile_complete 参数——splash 路由分支据「资料完整度 + 可见店」分流
function setupApp({ primaryTeamId = TEAM_1, loggedIn = true, teams = [{ id: TEAM_1, id: TEAM_1, name: TEAM_1_NAME, status: 'active' }], profile_complete = true } = {}) {
  const app = global.__app;
  app.globalData.loggedIn = loggedIn;
  app.globalData.profile_complete = profile_complete;
  app.globalData.primaryTeamId = primaryTeamId;
  app.globalData.teams = teams;
  app.getTeamId = () => primaryTeamId;
  app.waitLogin = () => Promise.resolve();
  app.isLoggedIn = () => loggedIn;
  app.ensureTeam = () => Promise.resolve(primaryTeamId);
  return app;
}

global.Behavior = (opts) => opts;
global.Component = (opts) => opts;
global.Page = (opts) => {
  lastPageOpts = opts;
};

global.getCurrentPages = () => [{ route: 'pages/login/login' }];

// 后端信封统一转发（E-17/M6）：wx.cloud.callFunction 与 wx.request **共享同一条后端路由**——
// 修复前 callFunction 与 request 各写各的，request mock 只返回空 Promise、永不触发回调
// （约  之前一直如此），页面切到 wx.request 后请求永不 settle → page-driven 假回归。
// 统一语义：
//   · AI mock 拦截（opt-in）：ai.* 动作且已 setAiMock → 直接回 { code:0, msg:'ok', data: payload }；
//     未命中 → 落到真实后端（保留 fallback 语义）。
//   · 单轨：进程内桥直调新后端（bridge.invoke，身份注入 global.__actor）

// 返回统一 { code, msg, data } 信封（与 call() 既有约定一致）。
//
// 在途请求计数（第十四批·乙）：拒绝腿要等的不是「某行落地」（本就永不落地），而是「请求已回包」。
// 固定窗睡满既不证明回包、也不证否回包（实测十次死等＝50.2s/腿，谓词腿本身只 0.4ms），
// 故这里登记进出，由 waitForInflight 给出可判据的归零时刻。ai.* 命中 mock 时不发请求，不计数。
let _inflight = 0;
function inflightCount() { return _inflight; }
function beginInflight() { _inflight += 1; }
function endInflight() { if (_inflight > 0) _inflight -= 1; }
async function waitForInflight(timeoutMs = 3000, intervalMs = 10) {
  return waitFor(() => _inflight === 0, timeoutMs, intervalMs);
}

async function _invokeEnvelope(action, payload, impToken) {
  if (aiMock && typeof action === 'string' && action.startsWith('ai.')) {
    const hit = typeof aiMock === 'function' ? aiMock(action, payload) : aiMock[action];
    if (hit) return { code: 0, msg: 'ok', data: hit };
  }
  beginInflight();
  try {
    const b = await ensureBridge();
    return await b.invoke(action, payload || {}, global.__actor, impToken || global.__impersonateToken || undefined);
  } finally {
    endInflight();
  }
}

// ── 回调式 wx 的统一发腿口径（老板改裁 R9 甲 → 兜底按真机语义发回调）──────
// 旧兜底只 `return () => Promise.resolve({})`：不报错、也不回调。产品码里靠 `success:`／`fail:`
//   推进的链路在测试中停在原地，用例照样绿——这就是「空转计绿」。本段把「发回调」定成一条口径，
//   桩和兜底共用，不再各写一份。
// 三条分类（判据＝产品码 32 个落兜底位点的实测形态，扫描器 scripts/tmp/scan-wx-callback-shape.js）：
//   ① 监听注册类（on*/off*）＝只登记、不触发。真机也只在事件发生时回调，立即回调等于伪造事件。
//   ② 单参函数（`wx.nextTick(cb)`）＝微任务里执行 cb，与真机「本次数据更新渲染完成后执行」同形。
//   ③ options 对象＝默认 success→complete；把 API 名加进 `global.__wxFailApis` 即改发 fail→complete
//      （success 为默认腿、fail 腿可注入）。产品码 28 处 `fail:` 降级分支由此可驱动。
// 返回值一律仍是 Promise：真机多数 wx API 也返回 Promise，既有 `await` 调用方不因本批翻转。
// 同步式 API（getAccountInfoSync / arrayBufferToBase64 / getFileSystemManager /
//   getMenuButtonBoundingClientRect）由调用方**直接取返回值**，兜底发回调救不了它们的形状，
//   故逐枚落显式真桩（见下方 `const wx` 对象内的四处），不落进本段兜底。
const WX_LISTENER_APIS = new Set([
  'onKeyboardHeightChange', 'offKeyboardHeightChange', 'onThemeChange', 'offThemeChange',
  'onWindowResize', 'offWindowResize', 'onNetworkStatusChange', 'offNetworkStatusChange',
  'onAccelerometerChange', 'offAccelerometerChange',
]);

/** 该 API 本轮是否被切到 fail 腿。 */
function _wxIsFailDriven(name) {
  return global.__wxFailApis instanceof Set && global.__wxFailApis.has(name);
}

/**
 * 按 options 里的 success/fail/complete 发腿（同步发，与本文件既有桩 login/chooseImage 同口径）。
 * @param name API 名（拼进 errMsg，供用例断言「哪枚接口失败的」）
 * @param opts 调用方传入的 options（可能为空）
 * @param okResult success 腿的返回值
 * @returns 恒 resolve 的 Promise（fail 腿也不 reject：产品码不 await 时不该炸测试进程，语义由 fail 回调承担）
 */
function _wxCallbackLegs(name, opts, okResult) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const failDriven = _wxIsFailDriven(name);
  const res = failDriven ? { errMsg: `mock ${name}:fail` } : { ...okResult, errMsg: `mock ${name}:ok` };
  if (failDriven) {
    if (typeof o.fail === 'function') o.fail(res);
  } else if (typeof o.success === 'function') {
    o.success(res);
  }
  if (typeof o.complete === 'function') o.complete(res);
  return Promise.resolve(res);
}

/**
 * 显式桩的 fail 腿短路：仅当该 API 被 `__wxFailApis` 点名时发 fail→complete 并返回 Promise；
 * 否则返回 null，桩体继续走自己的 success 形态（形状特殊的返回值不必塞进通用分支）。
 */
function _wxFailLegOnly(name, opts) {
  if (!_wxIsFailDriven(name)) return null;
  return _wxCallbackLegs(name, opts, {});
}

// wx mock（默认方法为 no-op；关键方法具体化）
const wx = {
  cloud: {
    init() {},
    callFunction: async ({ data }) => {
      // 【M5 后端切换（修复）+ AI mock 拦截】
      // 与 wx.request 共用 _invokeEnvelope 统一路由：页面代码走 callFunction 或 wx.request
      // 都必须按后端开关分流（adonis → bridge.invoke；否则 → 旧 api.main），且 ai.* 动作
      // 在 setAiMock 命中时直接回固定 payload。路由逻辑收敛到一处，杜绝两 mock 漂移。
      const res = await _invokeEnvelope(data.action, data.data, data.impersonate_token);
      return { result: res };
    },
    database: () => global.__db,
    uploadFile: async () => ({ fileID: 'https://cdn.example.com/mock/' + Date.now() }),
    downloadFile: async () => ({ tempFilePath: '/tmp/mock' }),
  },
  // 顶层 wx.uploadFile —— 自建后端上传唯一通道（UploadController 契约，云存储迁移后）。
  // 页面经 utils/upload.ts 统一封装调用 POST {apiBase}/api/upload；success 收到 { statusCode, data: JSON字符串 }，
  // 后端返回相对路径 /uploads/<subDir>/mock-<ts>.jpg（对齐 UploadController：{code,msg,data:{url,rel,subDir}}）。
  // fail/complete 双回调语义齐全（真实 wx.uploadFile 回调式；测试全部走 success 分支）。
  uploadFile(opts) {
    const failed = _wxFailLegOnly('uploadFile', opts);
    if (failed) return failed;
    const { success, complete, formData, header } = opts || {};
    const subDir = (formData && formData.subDir) || 'photos';
    const url = `/uploads/${subDir}/mock-${Date.now()}.jpg`;
    const res = {
      statusCode: 200,
      data: JSON.stringify({ code: 0, msg: 'ok', data: { url, rel: `${subDir}/mock-${Date.now()}.jpg`, subDir } }),
    };
    // 记录本次上传调用（含鉴权 header），断言「须带 Bearer token」用（头像线上 401 盲区根治）
    global.__uploads = global.__uploads || [];
    global.__uploads.push({ url: opts.url, filePath: opts.filePath, subDir, header: header || null });
    if (typeof success === 'function') success(res);
    if (typeof complete === 'function') complete(res);
    return Promise.resolve(res);
  },
  // E-17 登录链（request.ts call('auth.login') / relogin 均先 wx.login 取 code）：
  // 测试降级模式（WECHAT_MOCK=1，见文件头）下 code 即 openid——返回当前 actor 的**字符串**形态
  // （后端 AuthController.login 严格 `typeof body.code === 'string'`，数字直接 400 缺少登录 code；
  //  actor 经主键 INTEGER 化后是数字，String() 转回字符串才符合真实 wx.login 契约）。
  login(opts) {
    const failed = _wxFailLegOnly('login', opts);
    if (failed) return failed;
    const r = { code: String(global.__actor == null ? '' : global.__actor) || 'mock-login-code' };
    if (opts && typeof opts.success === 'function') opts.success(r);
    if (opts && typeof opts.complete === 'function') opts.complete(r);
    return Promise.resolve(r);
  },
  // 导航（记录调用，供 403 踢回/登录跳转断言）；回调腿与真机同形，fail 可由 __wxFailApis 驱动
  navigateTo(o) {
    const failed = _wxFailLegOnly('navigateTo', o);
    if (failed) return failed;
    global.__nav.navigateTo.push((o && o.url) || '');
    return _wxCallbackLegs('navigateTo', o, {});
  },
  redirectTo(o) {
    const failed = _wxFailLegOnly('redirectTo', o);
    if (failed) return failed;
    global.__nav.redirectTo.push((o && o.url) || '');
    return _wxCallbackLegs('redirectTo', o, {});
  },
  switchTab(o) {
    const failed = _wxFailLegOnly('switchTab', o);
    if (failed) return failed;
    global.__nav.switchTab.push((o && o.url) || '');
    return _wxCallbackLegs('switchTab', o, {});
  },
  reLaunch(o) {
    const failed = _wxFailLegOnly('reLaunch', o);
    if (failed) return failed;
    global.__nav.reLaunch.push((o && o.url) || '');
    return _wxCallbackLegs('reLaunch', o, {});
  },
  navigateBack(o) {
    const failed = _wxFailLegOnly('navigateBack', o);
    if (failed) return failed;
    global.__nav.back += 1;
    return _wxCallbackLegs('navigateBack', o, {});
  },
  // 下拉刷新收尾／标题栏：发腿口径与导航一致（fail 可注入），返回值仍取兜底同形（Promise.resolve({})）
  stopPullDownRefresh(opts) {
    const failed = _wxFailLegOnly('stopPullDownRefresh', opts);
    if (failed) return failed;
    return _wxCallbackLegs('stopPullDownRefresh', opts, {});
  },
  setNavigationBarTitle(opts) {
    const failed = _wxFailLegOnly('setNavigationBarTitle', opts);
    if (failed) return failed;
    return _wxCallbackLegs('setNavigationBarTitle', opts, {});
  },
  // 新落桩（补）：页面级标题栏／窗口背景色；回调式，fail 可注入
  setNavigationBarColor(opts) {
    const failed = _wxFailLegOnly('setNavigationBarColor', opts);
    if (failed) return failed;
    return _wxCallbackLegs('setNavigationBarColor', opts, {});
  },
  setBackgroundColor(opts) {
    const failed = _wxFailLegOnly('setBackgroundColor', opts);
    if (failed) return failed;
    return _wxCallbackLegs('setBackgroundColor', opts, {});
  },
  // 反馈
  // 错误 toast 守卫：页面内 `.catch(e => wx.showToast({icon:'none'}))` 会把逻辑错误
  // 静默成 toast，导致「页面打不开/操作失败」假绿。此处记录所有 icon:'none' 且 title 非空的调用到
  // global.__errorToasts，页面驱动测试据此 fail-loud（success 类 toast 不拦截）。
  showToast(opts) {
    const failed = _wxFailLegOnly('showToast', opts);
    if (failed) return failed;
    if (opts && (opts.icon === 'none' || opts.icon === undefined) && opts.title) {
      global.__errorToasts = global.__errorToasts || [];
      global.__errorToasts.push(opts.title);
    }
    return _wxCallbackLegs('showToast', opts, {});
  },
  // 新落桩（补）：关闭原生 toast（clipboard.ts 压制「内容已复制」用），回调式
  hideToast(opts) {
    const failed = _wxFailLegOnly('hideToast', opts);
    if (failed) return failed;
    return _wxCallbackLegs('hideToast', opts, {});
  },
  showModal(opts) {
    // 回调式与 Promise 式双支持（前端 wifi.ts 等用 success 回调）
    const failed = _wxFailLegOnly('showModal', opts);
    if (failed) return failed;
    const r = { confirm: true, cancel: false };
    if (opts && typeof opts.success === 'function') opts.success(r);
    if (opts && typeof opts.complete === 'function') opts.complete(r);
    return Promise.resolve(r);
  },
  showLoading() {},
  hideLoading() {},
  showActionSheet(opts) {
    // 回调式与 Promise 式双支持（member.invite 用 success 回调）
    const failed = _wxFailLegOnly('showActionSheet', opts);
    if (failed) return failed;
    const r = { tapIndex: 0 };
    if (opts && typeof opts.success === 'function') opts.success(r);
    if (opts && typeof opts.complete === 'function') opts.complete(r);
    return Promise.resolve(r);
  },
  // 存储
  getStorageSync: (k) => (global.__storage || {})[k],
  setStorageSync: (k, v) => {
    global.__storage = global.__storage || {};
    global.__storage[k] = v;
  },
  removeStorageSync: (k) => {
    if (global.__storage) delete global.__storage[k];
  },
  chooseImage(opts) {
    const failed = _wxFailLegOnly('chooseImage', opts);
    if (failed) return failed;
    const r = { tempFilePaths: ['/tmp/mock.jpg'] };
    if (opts && typeof opts.success === 'function') opts.success(r);
    if (opts && typeof opts.complete === 'function') opts.complete(r);
    return Promise.resolve(r);
  },
  chooseMedia(opts) {
    // size 字段（工程师 C）：batch.takePhotos 按 f.size ≤ 15MB 过滤，缺 size 会被全部拒收；
    const failed = _wxFailLegOnly('chooseMedia', opts);
    if (failed) return failed;
    const r = { tempFiles: [{ tempFilePath: '/tmp/mock.jpg', size: 1024 }] };
    if (opts && typeof opts.success === 'function') opts.success(r);
    if (opts && typeof opts.complete === 'function') opts.complete(r);
    return Promise.resolve(r);
  },
  // 图片预览：记录调用，供「上传图片点击看大图」用例断言
  // —— urls 是否覆盖整组图（多图左右滑动的前提）、current 是否为被点击的那张。
  previewImage(opts) {
    const failed = _wxFailLegOnly('previewImage', opts);
    if (failed) return failed;
    global.__preview = global.__preview || [];
    global.__preview.push(opts || {});
    return _wxCallbackLegs('previewImage', opts, {});
  },
  // 剪贴板：记录调用，供「复制绑定码/邀请口令」用例断言
  // —— 复制的是否为弹层展示的码（全局记录，resetDb 时清零，与 __nav/__preview 同构）。
  //  补齐回调腿：本桩此前只记录 data、不回调 success（真机必回调），故「复制成功后压制原生
  //   提示 → 发主题气泡」整条链路在基座上不可测，`clipboard-copy.test.js` 只能就地自建桩。现按统一口径发腿。
  setClipboardData(opts) {
    global.__clipboard = global.__clipboard || [];
    global.__clipboard.push((opts && opts.data) || '');
    return _wxCallbackLegs('setClipboardData', opts, {});
  },
  // 隐私授权（Bug②「点更新头像无反应」）：chooseAvatar 属隐私接口，未同意时原生
  // 选择器静默不弹。requirePrivacyAuthorize 记录调用供用例断言「点头像有兜底拉起」；
  // 已同意场景真机直接 success 无弹窗，此处同步走 success。
  requirePrivacyAuthorize(opts) {
    const failed = _wxFailLegOnly('requirePrivacyAuthorize', opts);
    if (failed) return failed;
    global.__privacy = global.__privacy || [];
    global.__privacy.push(opts || {});
    if (opts && typeof opts.success === 'function') opts.success({});
    if (opts && typeof opts.complete === 'function') opts.complete({});
    return Promise.resolve({});
  },
  scanCode(opts) {
    const failed = _wxFailLegOnly('scanCode', opts);
    if (failed) return failed;
    const r = { result: 'SYT-LOGIN:12345678' };
    if (opts && typeof opts.success === 'function') opts.success(r);
    if (opts && typeof opts.complete === 'function') opts.complete(r);
    return Promise.resolve(r);
  },
  getSetting(opts) {
    const failed = _wxFailLegOnly('getSetting', opts);
    if (failed) return failed;
    const r = { authSetting: { 'scope.userLocation': true } };
    if (opts && typeof opts.success === 'function') opts.success(r);
    if (opts && typeof opts.complete === 'function') opts.complete(r);
    return Promise.resolve(r);
  },
  authorize(opts) {
    const failed = _wxFailLegOnly('authorize', opts);
    if (failed) return failed;
    if (opts && typeof opts.success === 'function') opts.success({});
    if (opts && typeof opts.complete === 'function') opts.complete({});
    return Promise.resolve({});
  },
  openSetting(opts) {
    const failed = _wxFailLegOnly('openSetting', opts);
    if (failed) return failed;
    if (opts && typeof opts.success === 'function') opts.success({});
    if (opts && typeof opts.complete === 'function') opts.complete({});
    return Promise.resolve({});
  },
  startWifi(opts) {
    const failed = _wxFailLegOnly('startWifi', opts);
    if (failed) return failed;
    if (opts && typeof opts.success === 'function') opts.success({});
    if (opts && typeof opts.complete === 'function') opts.complete({});
    return Promise.resolve({});
  },
  getConnectedWifi(opts) {
    const failed = _wxFailLegOnly('getConnectedWifi', opts);
    if (failed) return failed;
    const r = { wifi: { SSID: 'mock-wifi', BSSID: 'aa:bb:cc:dd:ee:ff' } };
    if (opts && typeof opts.success === 'function') opts.success(r);
    if (opts && typeof opts.complete === 'function') opts.complete(r);
    return Promise.resolve(r);
  },
  getLocation(opts) {
    const failed = _wxFailLegOnly('getLocation', opts);
    if (failed) return failed;
    const r = { latitude: 22.5, longitude: 113.9 };
    if (opts && typeof opts.success === 'function') opts.success(r);
    if (opts && typeof opts.complete === 'function') opts.complete(r);
    return Promise.resolve(r);
  },
  chooseLocation(opts) {
    const failed = _wxFailLegOnly('chooseLocation', opts);
    if (failed) return failed;
    const r = { name: 'mock-loc', address: 'mock-addr', latitude: 22.5, longitude: 113.9 };
    if (opts && typeof opts.success === 'function') opts.success(r);
    if (opts && typeof opts.complete === 'function') opts.complete(r);
    return Promise.resolve(r);
  },
  // 新落桩（补）：单参函数／滚动／振动／文件下载／监听注册。
  //   · nextTick：真机在「本次数据更新渲染完成后」执行，返回 undefined；此处用微任务同形，吞返回值语义。
  //   · pageScrollTo：回调式，主路径与保底两段都消费（fail 可注入供保底链路用例驱动）。
  //   · downloadFile：真机回调 res 含 tempFilePath + statusCode；sha 预取链路按 statusCode===200 分支，
  //     故必须回真实形状（旧兜底回 Promise 对象，产品码恒判失败）。
  nextTick(fn) {
    if (typeof fn === 'function') Promise.resolve().then(fn);
    return undefined;
  },
  pageScrollTo(opts) {
    const failed = _wxFailLegOnly('pageScrollTo', opts);
    if (failed) return failed;
    return _wxCallbackLegs('pageScrollTo', opts, {});
  },
  vibrateShort(opts) {
    const failed = _wxFailLegOnly('vibrateShort', opts);
    if (failed) return failed;
    return _wxCallbackLegs('vibrateShort', opts, {});
  },
  downloadFile(opts) {
    const failed = _wxFailLegOnly('downloadFile', opts);
    if (failed) return failed;
    const r = { tempFilePath: `/tmp/mock-download-${Date.now()}`, statusCode: 200 };
    if (opts && typeof opts.success === 'function') opts.success(r);
    if (opts && typeof opts.complete === 'function') opts.complete(r);
    return Promise.resolve(r);
  },
  // 监听注册／注销：只登记、不触发（真机只在事件发生时回调）。on 返回注册句柄供测试主动派发。
  onKeyboardHeightChange(cb) {
    global.__wxKeyboardHeightCallbacks = global.__wxKeyboardHeightCallbacks || [];
    if (typeof cb === 'function') global.__wxKeyboardHeightCallbacks.push(cb);
  },
  offKeyboardHeightChange(cb) {
    const list = global.__wxKeyboardHeightCallbacks || [];
    global.__wxKeyboardHeightCallbacks = cb ? list.filter((f) => f !== cb) : [];
  },
  onThemeChange(cb) {
    global.__wxThemeChangeCallbacks = global.__wxThemeChangeCallbacks || [];
    if (typeof cb === 'function') global.__wxThemeChangeCallbacks.push(cb);
  },
  // 前端 doPunch 里 sysInfo.platform==='devtools' 时伪造 DEVTOOLS SSID
  getSystemInfoSync: () => ({ platform: 'devtools' }),
  getWindowInfo: () => ({}),
  getAppBaseInfo: () => ({}),
  // 同步式 API 真桩（补，R9 甲改档）。这四位**调用方直接取返回值**，
  //   Proxy 兜底回的是 Promise ⇒ 形状就是错的（`config.ts` 拿到 `.miniProgram === undefined`、
  //   `s-navbar` 拿到 `.top === undefined`、`svg-data-uri.ts` 拼出 `base64,[object Object]`）。
  //   桩值口径＝「形状转正、像素与域名一根不动」：
  //   · envVersion 'trial' → `config.ts::resolveEnvMeta` 派生 env='test'，与补桩前的实际解析结果逐字相同
  //   · 胶囊 (top 26, height 32, right 375) → `s-navbar` 官方公式算得 navBarHeight 44／capH 32／rightPad 0，
  //     与该组件自己的回落默认值同形 ⇒ 本批不改动任何导航条像素
  getAccountInfoSync: () => ({ miniProgram: { envVersion: 'trial', appId: 'wxmockappid0000', version: 'dev' } }),
  getMenuButtonBoundingClientRect: () => ({ top: 26, left: 300, right: 375, bottom: 58, width: 75, height: 32 }),
  // ArrayBuffer → base64（真机同形：原始字节进、base64 串出，非 ASCII 走 UTF-8 字节面）
  arrayBufferToBase64: (buf) => Buffer.from(buf).toString('base64'),
  // 文件系统（产品码唯一消费点＝custom-tab-bar 主题图标预取的 saveFile）
  getFileSystemManager: () => ({
    saveFile(opts) {
      const tempFilePath = (opts && opts.tempFilePath) || '/tmp/mock';
      return _wxCallbackLegs('saveFile', opts, { savedFilePath: `wxfile://tmp${tempFilePath}` });
    },
  }),
  request(opts) {
    const failed = _wxFailLegOnly('request', opts);
    if (failed) return failed;
    // E-17/M6（修复）：页面已从 wx.cloud.callFunction 切到 wx.request
    // （miniprogram/utils/request.ts doCall），旧实现 `async () => ({ data: {} })` 永不触发
    // success/fail → request.ts 内 new Promise 永不 settle → 页面请求挂起（假回归根因）。
    // 此处按真实 wx.request 回调语义补全：{ url, method, data, header, success, fail, complete }，
    // 成功 success({ statusCode, data })、失败 fail({ errMsg })，恒调 complete。
    const { url, method, data, header, success, fail, complete } = opts || {};
    const body = data || {};
    let action = body.action;
    let payload = body.data;
    let impToken = body.impersonate_token;
    // relogin 例外（request.ts relogin()）：POST {apiBase}/api/auth/login，body 为裸 { code }
    // （无 action 包裹）→ 映射到 auth.login 契约；普通请求 body = { action, data, ... }。
    if (!action && typeof url === 'string' && url.endsWith('/api/auth/login')) {
      action = 'auth.login';
      payload = body;
    }
    if (!action) {
      const errMsg = '[harness] wx.request mock 未识别请求: ' + url + ' body=' + JSON.stringify(body);
      if (typeof fail === 'function') fail({ errMsg });
      if (typeof complete === 'function') complete({ errMsg });
      return Promise.resolve();
    }
    // 回调式 + 兼容 promise 式调用方（真实 wx.request 返回 RequestTask；此 mock 返回请求 Promise）
    return Promise.resolve()
      .then(() => _invokeEnvelope(action, payload, impToken))
      .then((res) => {
        // statusCode 透传：后端统一 HTTP 200 + {code,msg,data}（ApiController.handle 语义），
        // request.ts 的 relogin 按 r.statusCode === 200 判 token 落位。
        if (typeof success === 'function') success({ statusCode: 200, data: res });
        if (typeof complete === 'function') complete({ statusCode: 200, data: res });
      })
      .catch((e) => {
        const errMsg = (e && e.message) || 'mock 请求失败';
        if (typeof fail === 'function') fail({ errMsg });
        if (typeof complete === 'function') complete({ errMsg });
      });
  },
  // SelectorQuery 全链 mock（补）：兼容两种消费链——
  //   ① 假勤页 _scrollColIntoView（#6）：q.in(this).select(sel).boundingClientRect(); .scrollOffset(); q.exec(cb)
  //   ② 工作台 computeWeekMetrics：select(sel).boundingClientRect().exec(cb)
  // harness 无真实渲染 → 链上任意方法自返回同一节点、**不回调**（与旧 mock 行为一致，
  // 消费侧对「回调永不触发」已天然容忍：几何查询静默不滚/不刷新）。
  createSelectorQuery: () => {
    const r = {};
    r.in = () => r;
    r.select = () => r;
    r.selectAll = () => r;
    r.boundingClientRect = () => r;
    r.scrollOffset = () => r;
    r.fields = () => r;
    r.exec = () => r;
    return r
  },
  // 默认兜底：任意未知 API 返回 no-op
  _default: null,
};
// 未落桩 wx API 的兜底（审计 R9 甲先「记账可见化」； 老板改裁＝**行为也转正**）。
// 记账面保留：`global.__unstubbedWx`（name → 命中次数），供 `scripts/check_wx_stub_coverage.mjs`
//   的静态对账与运行时观察共同使用，棘轮只降不升。
// 行为面改写：兜底不再「不报错也不回调」。它按 `_wxCallbackLegs` 上方的三条分类发腿
//   （监听类只登记／单参函数微任务执行／options 对象发 success→complete，可切 fail）。
//   ⇒ 「产品码调了没桩的接口」从「用例静默空转计绿」变成「链路真的跑；跑歪了就红」。
global.__unstubbedWx = Object.create(null);
global.__wxFailApis = global.__wxFailApis || new Set();
global.wx = new Proxy(wx, {
  get(target, prop) {
    if (prop in target) return target[prop];
    if (typeof prop !== 'string') return undefined;
    global.__unstubbedWx[prop] = (global.__unstubbedWx[prop] || 0) + 1;
    return (...args) => {
      const arg = args[0];
      if (WX_LISTENER_APIS.has(prop)) {
        // 监听注册／注销：真机只在事件发生时回调，兜底不得伪造事件 ⇒ 只记账、不发腿
        return Promise.resolve({ errMsg: `mock ${prop}:ok` });
      }
      if (typeof arg === 'function') {
        Promise.resolve().then(() => arg());
        return Promise.resolve({ errMsg: `mock ${prop}:ok` });
      }
      return _wxCallbackLegs(prop, arg, {});
    };
  },
});

// ---------- 页面实例 ----------
function createPage(opts) {
  const page = { data: clone(opts.data || {}) };
  const methods = {};
  (opts.behaviors || []).forEach((b) => {
    if (!b) return;
    Object.assign(page.data, clone(b.data || {}));
    Object.assign(methods, b.methods || {});
  });
  Object.assign(methods, opts.methods || {});
  Object.keys(methods).forEach((k) => {
    page[k] = methods[k].bind(page);
  });
  // 顶层函数属性（页面方法直接写在 Page({}) 里）
  Object.keys(opts).forEach((k) => {
    if (typeof opts[k] === 'function' && !RESERVED.has(k) && page[k] === undefined) {
      page[k] = opts[k].bind(page);
    }
  });
  page.setData = (patch, cb) => {
    Object.entries(patch || {}).forEach(([k, v]) => setPath(page.data, k, v));
    if (typeof cb === 'function') cb();
  };
  // $nextTick：对齐小程序 setData 回调语义——延后到渲染/微任务排空后执行（B1 补位，
// swap/leave/expense 页面 onLoad 用 `this.$nextTick(=> formPanel?.resolve())`；
  // harness 此前未提供该 API 致 39 条红。语义 = flush 后执行回调，不阻塞调用方）。
  page.$nextTick = (fn) => {
    if (typeof fn !== 'function') return;
    void flush().then(() => fn());
  };
  // tabBar 打桩：5 个 tab 页 onShow 用 `this.getTabBar && this.getTabBar()` 对齐选中态
  // （无桩时短路跳过 markActive，页面驱动不完整；有桩可断言 markActive 被调用）
  page.getTabBar = () => ({ markActive: (key) => { page.__tabActive = key; } });
  page.selectComponent = () => null;
  page.selectAllComponents = () => [];
  page.triggerEvent = () => {};
  page.$emit = () => {};
  return page;
}

function loadPage(rel) {
  const fp = path.join(BUILD, rel + '.js');
  if (!fs.existsSync(fp)) throw new Error(`编译产物不存在: ${fp}（先运行 compile()）`);
  delete require.cache[require.resolve(fp)];
  // 同步捕获本模块的 Page(opts)/Component(opts)：不依赖全局 lastPageOpts（require 缓存未失效时会拿到陈旧 opts）。
  // Component 构造页面（路径 B 迁移）走 global.Component，与 Page 构造器一并捕获、交由 createPage 统一处理。
  let captured = null;
  const origPage = global.Page;
  const origComponent = global.Component;
  global.Page = (opts) => { captured = opts; };
  global.Component = (opts) => { captured = opts; };
  try {
    require(fp);
  } finally {
    global.Page = origPage;
    global.Component = origComponent;
  }
  if (!captured) throw new Error('页面未注册 Page()/Component(): ' + rel);
  return createPage(captured);
}

// ---------- 测试助手 ----------
// 异步桥就绪入口：非 node:test 上下文（如 scripts/check-wxml-handlers.js /
// check-wxml-render.js）没有 before() 钩子，须在调 resetDb() 前显式 await 一次，
// 否则单轨（恒 bridgeSync）下桥从未加载即抛「桥未就绪」（任务 #7 暴露）。
async function ensureBridgeReady() {
  await ensureBridge();
}

async function resetDb() {
  // 数据库数据会跨用例残留，故「重置」= 全表 truncate（语义等价于重建测试库）。
  // 断言侧走 Lucid MySQL（L0-3 拍板：坚持 MySQL + 异步化），clear 为异步。
  global.__db = new TestDb(bridgeSync());
  await global.__db.clear();
  global.__storage = {};
  global.__impersonateToken = null;
  global.__nav = { back: 0, navigateTo: [], redirectTo: [], reLaunch: [], switchTab: [] };
  global.__preview = []; // 图片预览调用记录不跨用例残留
  global.__clipboard = []; // 剪贴板调用记录不跨用例残留
  global.__privacy = []; // 隐私授权调用记录不跨用例残留（Bug②）
  global.__uploads = []; // 上传调用记录（url/filePath/formData/header），头像 token 盲区修复后启用
  global.__errorToasts = [];
  global.__wxKeyboardHeightCallbacks = []; // 键盘高度监听句柄不跨用例残留
  global.__wxThemeChangeCallbacks = []; // 主题变化监听句柄不跨用例残留
  global.__wxFailApis = new Set(); // fail 腿注入不跨用例残留（漏清会让下一例静默走降级分支）
  aiMock = null; // AI mock 不跨 spec 泄漏（runOps finally clearAiMock 双保险）
  // 模拟登录态复位：runOps 对同一 spec 的 4 角色串行执行，前一角色（持权限）可能已进入模拟态——
  // 拒绝角色若不复位，会看到残留的 impersonating=true（时序用例暴露）。
  // runSpec 每次 setupApp 重建 teams/primaryTeamId，但不重置 impersonate 字段，故在此兜底清零。
  if (global.__app && global.__app.globalData) {
    global.__app.globalData.impersonateToken = '';
    global.__app.globalData.impersonating = false;
    global.__app.globalData.impersonatedName = '';
    global.__app.globalData.impersonatedRole = '';
    global.__app.globalData.teamChoice = '';
  }
  return global.__db;
}
function asActor(openid) {
  global.__actor = openid;
}
function setImpersonate(token) {
  global.__impersonateToken = token;
  if (global.__app) global.__app.globalData.impersonateToken = token;
}

// ---------- 全局用途池播种（单一源·规则 11.2，禁各 spec 文件再自带 seedPurposes 副本） ----------
const PURPOSE = {
  FOOD: 5001,        // 食品
  DAILY: 5002,       // 日用品
  ELECT: 5003,       // 电子
  FURN: 5004,        // 家具
  CLEAN: 5005,       // 清洁
  COND: 5006,        // 调味品
  TABLEWARE: 5007,   // 餐具
  LIGHTING: 5008,    // 灯具
  STAPLE: 5009,      // 主食
  TOOL: 5010,        // 工具
  APPLIANCE: 5011,   // 家电
  MILK: 5012,        // 乳品
  OTHER: 5013,       // 其他
  BEVERAGE: 5014,    // 饮品
  DEVICE: 5015,      // 设备
  COLLECT: 5016,     // 收藏
};
const PURPOSE_NAMES = {
  FOOD: '食品', DAILY: '日用品', ELECT: '电子', FURN: '家具', CLEAN: '清洁',
  COND: '调味品', TABLEWARE: '餐具', LIGHTING: '灯具', STAPLE: '主食', TOOL: '工具',
  APPLIANCE: '家电', MILK: '乳品', OTHER: '其他', BEVERAGE: '饮品', DEVICE: '设备',
  COLLECT: '收藏',
};
/** 用途池 seed 行（供需要自定 seed 时序/子集的调用方复用；键序即 sort 序）。 */
function purposesSeed(keys = Object.keys(PURPOSE)) {
  return keys.map((k, i) => ({
    id: PURPOSE[k], team_id: null, name: PURPOSE_NAMES[k],
    parent_id: 0, path: PURPOSE_NAMES[k], sort: i, version: 1, created_by: null, created_at: '2026-01-01',
  }));
}
/** 播种全局用途池（DELETE+INSERT 幂等整集合覆盖），返回 {KEY: id} 常量映射。 */
async function seedPurposes(db, keys) {
  // 让尚在保留域的旧夹具不必逐个改调用点（写入已无落点）。
  return { ...PURPOSE };
}

// 预置双店世界（复用越权矩阵语义，集合名带 test_ 前缀）
// 改用 canon 驱动的 fixture 工厂：必填字段/枚举初值/team_id 自动就位，
// 业务特定嵌套（teams.settings.audit_rules 等）走 overrides。改 canon 字段后须重跑
// python tools/gen_schema_js.py，否则 G-2 新鲜度闸门 + 守卫测试会暴露结构漂移。
async function seedWorld(db, { owner = OWNER, manager = MANAGER, staff = STAFF, other = OTHER, team = TEAM_1 } = {}) {
  // openid 必须写：桥的 resolveActor 用 users.openid → members.openid 换成**席位行**身份；
  // 缺值则 auth_user 停在 users.id，业务层把 persona 号当 members.id 用 → 403／指派失败等假红。
  await seedCanon(db, 'users', [
    makeRecord('users', { id: owner, openid: String(owner), status: 'active', nickname: '老板' }),
    makeRecord('users', { id: manager, openid: String(manager), status: 'active', nickname: '店长' }),
    makeRecord('users', { id: staff, openid: String(staff), status: 'active', nickname: '店员' }),
    makeRecord('users', { id: other, openid: String(other), status: 'active', nickname: '他店老板' }),
  ]);
  await seedCanon(db, 'members', [
    makeRecord('members', memberRecord({ id: MEMBER_1, team_id: team, user_id: owner, role: 'owner', status: 'active' })),
    makeRecord('members', memberRecord({ id: MEMBER_2, team_id: team, user_id: manager, role: 'manager', status: 'active' })),
    makeRecord('members', memberRecord({ id: MEMBER_3, team_id: team, user_id: staff, role: 'staff', status: 'active' })),
    makeRecord('members', memberRecord({ id: MEMBER_4, team_id: TEAM_2, user_id: other, role: 'owner', status: 'active' })),
  ]);
  await seedCanon(db, 'teams', [
    makeRecord('teams', {
      id: team, name: TEAM_1_NAME, owner_id: owner, status: 'active', version: 1,
      }),
    makeRecord('teams', { id: TEAM_2, name: TEAM_2_NAME, owner_id: other, status: 'active', version: 1 }),
  ]);
  // 席位映射（members.id）：persona（users.id）→ 席位行主键。业务人员列取值域＝members.id，
  // 与 users.id 不同源；用例里「指派谁／谁提交」必须取这里的席位号。
  return { owner, manager, staff, other, seats: { owner: MEMBER_1, manager: MEMBER_2, staff: MEMBER_3, other: MEMBER_4 } };
}

// 旧写法经桥 toRow() 静默丢弃（__droppedColumns）只会拿到 undefined：不报错但恒假，
// 或对空数组做 .every() 恒真的真空绿。server 侧同口径见 server/tests/helpers.ts boxOfItem 家族。
/** 行所在箱 id（无成员行 → null）。同箱同行唯一（uk_bi_box_item），取成员行 id 最小者即现行关系。 */
async function boxOfItem(db, itemId) {
  const rows = await db.all('test_box_items');
  const hit = rows.filter((r) => Number(r.item_id) === Number(itemId)).sort((a, b) => a.id - b.id)[0];
  return hit ? Number(hit.box_id) : null;
}
/** 箱内物品行 id 数组（按成员行 id 升序）。 */
async function boxedItemIds(db, boxId) {
  const rows = await db.all('test_box_items');
  return rows
    .filter((r) => Number(r.box_id) === Number(boxId))
    .sort((a, b) => a.id - b.id)
    .map((r) => Number(r.item_id));
}
/** box_items 成员 seed 行（装箱关系写入的规范入口；调用方自行 seedCanon(db,'box_items',[r…])）。 */
function boxItemRecord(over = {}) {
  return makeRecord('box_items', Object.assign({ quantity: null, created_by: OWNER }, over));
}

// 直接走真实后端（与小程序 callFunction 同链路）
// 成功返回 res.data；失败抛出带 .code 的错误（与 越权矩阵 语义一致）
async function call(action, data = {}, actor) {
  if (actor) asActor(actor);
  // E-17 适配：auth.login 需微信 code（后端严格检查 typeof === 'string'），
  // 测试侧不手动传时自动注入 String(actor) 作为 mock code（与 wx.login mock 同源）
  if (action === 'auth.login' && !(data && data.code)) {
    data = { ...data, code: String(global.__actor == null ? '' : global.__actor) };
  }
  let res;
  // 进程内直调新后端（不起端口、不过 router，身份由桥注入 ctx.auth_user）
  const b = await ensureBridge();
  res = await b.invoke(action, data || {}, global.__actor, global.__impersonateToken || undefined);
  if (res.code === 0) return res.data;
  const e = new Error(res.msg || 'error');
  e.code = res.code;
  throw e;
}

// 等 Lucid/knex Promise 链 settle——必须用 setImmediate（纯 Promise.resolve/交替都不够）。
// 轮数语义＝固定轮数排空，改档必须先过对拍闸（工程纪律见审计 §19.7 第 4 条）；缺省 4000 轮。
// 为什么固定轮数：事件驱动候选实测全部劣化——①「事件循环空闲」判定把渲染类误判掉 6-11 条；
// ②「在途请求感知」让页面流程用例反慢 19.6s；③ 24ms 时间窗掉用例。
// 成本面：单次 flush 的 95% 是事件循环排空地板，不在途真活上（审计 §23.3），
// 因此「降轮数」是这条腿上唯一有量级的杠杆，也正因如此它必须先过对拍闸——
// `tools/mp_flush_differential.py` 按「用例名 → 判定」集合逐档比基线腿与候选腿，
// 任一枚翻转／缺失／多出即判红。`MP_FLUSH_ROUNDS` 就是喂给那把闸的候选旋钮。
// 未设 `MP_FLUSH_ROUNDS` 时轮数与逐轮原语同本批之前逐字相同（守卫 tests/test_mp_flush_gate.py）。
function _flushRounds() {
  const raw = process.env.MP_FLUSH_ROUNDS
  if (raw == null || raw === '') return 4000
  // 只认十进制正整数原样：`1e3`／`0x10`／`' 4000 '` 一律红。Number() 会把它们静默换算成别的轮数，
  // 而对拍的结论只在「候选档确实跑了那 N 轮」时成立。
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(`[harness] MP_FLUSH_ROUNDS 须为十进制正整数（收到 ${JSON.stringify(raw)}）：对拍候选档禁静默换算／回落`)
  }
  return Number(raw)
}
const _FLUSH_ROUNDS = _flushRounds();
// 分窗计时（观测面·只在成本采集开启时走）：把一次 flush 的 n 轮切成 10 段，每段落一条
// `P flushW<段号>` 行。用途＝回答「时间花在排空的前几轮还是后几轮」——平坦＝纯排空地板，
// 首段凸起＝真正在途的工作。总轮数与逐轮原语与快路径逐字相同，只多两枚 hrtime 调用。
// 快路径（未设 MP_COST_MARK）保持单循环形态，零额外分支。
const _FLUSH_WINDOWS = 10;
const _flushWindowed = !!process.env.MP_COST_MARK;
async function flush(n = _FLUSH_ROUNDS) {
  if (_flushWindowed) {
    const step = Math.ceil(n / _FLUSH_WINDOWS);
    for (let w = 0; w < _FLUSH_WINDOWS; w++) {
      const rounds = Math.min(step, n - w * step);
      if (rounds <= 0) break;
      const t0 = process.hrtime.bigint();
      for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
      _phAdd('flushW' + w, Math.round(Number(process.hrtime.bigint() - t0) / 1e6));
    }
    await waitForInflight(3000).catch(() => {});
    return;
  }
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
  await waitForInflight(3000).catch(() => {});
}
//   // 结算收口（待办行51记录⑦定性）：setImmediate 排水只清微任务，桥响应是真异步
  // I/O——共享库时延抬升（当日 migration:run 后模板加深）即把「flush 后立刻快照客户端态」的
  // 用例推成确定性红（MP 全量 25 红全族根因，10-14 同树绿对今日红为环境轴差而非提交轴差）。
  // 在途请求归零（3s 上限，超时不阻断让断言暴露真因）后 flush 才算真排空。两条分支都收。
// （补注：上面注释块为本结算收口的判定账，flush 本体两条分支各挂一枚 waitForInflight。）

/**
 * B3 waitFor 原语：轮询等待 predicate() 返回 truthy，超时 fail-loud。
 * 设计：与 flush（固定轮数）互补——flush 解决"微任务/渲染排空"，waitFor 解决"业务状态就绪"。
 *       await waitFor(() => db.all('approval_tasks').length > 0, 5000)
 * 异常：timeout 时抛带快照的 Error，避免断言信息为零。
 */
async function waitFor(predicate, timeoutMs = 3000, intervalMs = 50) {
  const start = Date.now();
  const _probe = !!process.env.MP_WAITFOR_PROBE;
  let polls = 0;
  let lastValue = undefined;
  while (Date.now() - start < timeoutMs) {
    polls++;
    // 等待拆成两段计时：`wpre`＝predicate 本体（谓词若是查库，这段就是真成本），
    // `wsleep`＝轮询间隔的地板。两者的次数比给出「每次等待睡了几轮」。
    // 出口两枚 `wReady`/`wTimeout` 的 ms 列＝该次等待实际买下的墙钟、次数列＝次数，
    // 于是全腿一行就能读出「死等总共吃掉多少」，不必再从 sleep 减出来。
    let t0 = process.hrtime.bigint();
    try {
      const result = await predicate();
      _phAdd('wpre', Math.round(Number(process.hrtime.bigint() - t0) / 1e6));
      lastValue = result;
      if (result) {
        _phAdd('wReady', Date.now() - start);
        if (_probe) _wfProbe(start, polls, true, predicate);
        return true;
      }
    } catch (e) {
      _phAdd('wpre', Math.round(Number(process.hrtime.bigint() - t0) / 1e6));
      // predicate 内部抛错（如 db 表不存在）也视为"未就绪"，继续等
      lastValue = `[predicate threw: ${e.message}]`;
    }
    t0 = process.hrtime.bigint();
    if (intervalMs > 0) await new Promise((r) => setTimeout(r, intervalMs));
    else await new Promise((r) => setImmediate(r));
    _phAdd('wsleep', Math.round(Number(process.hrtime.bigint() - t0) / 1e6));
  }
  _phAdd('wTimeout', Date.now() - start);
  if (_probe) _wfProbe(start, polls, false, predicate);
  throw new Error(`[waitFor] 超时 ${timeoutMs}ms，最后值: ${typeof lastValue === 'string' ? lastValue : JSON.stringify(lastValue)}`);
}

// 一次性取证出口（MP_WAITFOR_PROBE=1）：把每次 waitFor 的「等了多久 / 轮询几轮 / 是否超时 /
// 谓词原文」打到 stderr，供归因「哪一处等待在空耗」。默认关闭，不影响判定。
function _wfProbe(start, polls, ready, predicate) {
  try {
    process.stderr.write(
      `[b13-waitFor] ${Date.now() - start}ms polls=${polls} ${ready ? 'READY' : 'TIMEOUT'} :: ` +
      String(predicate).replace(/\s+/g, ' ').slice(0, 90) + '\n',
    );
  } catch (_e) { /* 取证输出失败不影响判定 */ }
}

/**
 * 等页面异步加载完成：所有 loading* 标记归零 + todayPunchLoading/skeleton 标记归零。
 * runSpec 里 boot 后调用——解决"flush 后 API 未返回"的时序问题。
 * 若页面无任何 loading 标记，fallback 等一轮 flush + sleep 保底。
 */
async function waitPageReady(page, timeoutMs = 5000) {
  if (!page || !page.data) { await flush(); return; }
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const d = page.data;
    const loadingKeys = Object.keys(d).filter((k) => k.startsWith('loading') && d[k] === true);
    const skeleton = Object.keys(d).filter((k) => k.includes('Loading') && d[k] === true);
    if (loadingKeys.length === 0 && skeleton.length === 0) { await flush(); return; }
    await new Promise((r) => setImmediate(r));
  }
  throw new Error(`[waitPageReady] 超时 ${timeoutMs}ms，仍有 loading: ${Object.keys(page.data).filter((k) => (k.startsWith('loading') || k.includes('Loading')) && page.data[k] === true).join(',')}`);
}

// ---------- 串行锁：node --test 默认并发执行子测试，而本 harness 大量使用全局共享状态
// （lastPageOpts / global.__db / global.__actor / require.cache）。并发 loadPage 会互相踩踏，
// 故所有测试体须经此锁串行化。返回 fn 的执行结果。
let _mutex = Promise.resolve();
function withLock(fn) {
  const p = _mutex.then(() => fn(), () => fn());
  _mutex = p.then(() => {}, () => {});
  return p;
}

// stest：串行化测试注册（ARCH-09 从 page-driven-helpers 移入本模块——契约文件可零编译取用，
// 不再被 pdh 顶层 compile() 拖入 tsc）。node:test 单文件内顺序执行，跨文件由 node --test 进程隔离。
function stest(name, fn) {
  test(name, async () => { await withLock(fn); });
}

// ensureCompiled：页面驱动入口（runSpec/runFlow/renderPage）在 loadPage 前调用的幂等编译保证。
// ARCH-09：纯契约文件（call 直连、无页面）**不**调本函数 → 零编译；渲染文件经本函数按需编译。
function ensureCompiled() {
  compile();
}

// ── 位级计时的重绑定落点（落地乙，必须在 module.exports 之前）─────────────────
// 函数声明创建的是**可变绑定**，故就地替换后：内部互调（ensureCompiled→compile、
// waitPageReady→flush/waitFor、runSpec→setupApp/loadPage）与导出面读到的都是包装版，
// 两条通路共用同一计数器、不会漏计。包装体只做「计时 + 原样转调」（见文件头），
// 参数/返回值/异常语义不变。
// 计数会重叠（waitPageReady 内含 flush/waitFor），所以 P 行的 ms **不可相加当墙钟**，
// 只用来看「同一位在不同轮次/不同片里的相对量级」。
compile = _timeSync('compile', compile);
loadPage = _timeSync('loadPage', loadPage);
setupApp = _timeSync('setupApp', setupApp);
resetDb = _timeAsync('resetDb', resetDb);
seedWorld = _timeAsync('seedWorld', seedWorld);
ensureBridgeReady = _timeAsync('bridgeReady', ensureBridgeReady);
flush = _timeAsync('flush', flush);
waitFor = _timeAsync('waitFor', waitFor);
call = _timeAsync('call', call);
// 页面侧请求腿（callFunction / wx.request 两入口共用）：与 call() 是同一条桥，
// 但页面驱动的用例经本函数而非 call()，此前这一段完全不在位级榜上。
_invokeEnvelope = _timeAsync('invoke', _invokeEnvelope);

module.exports = { compile, ensureCompiled, isBuildFresh: _buildIsFresh, loadPage, resetDb, ensureBridgeReady, asActor, setImpersonate, seedWorld, setupApp, call, clone, flush, waitFor, waitPageReady, inflightCount, beginInflight, endInflight, waitForInflight, withLock, stest, setAiMock, clearAiMock, clearAiKey, getErrorToasts, BUILD, seedCanon, makeRecord, memberRecord, freezeClock, restoreClock, withFrozenClock, seedPurposes, purposesSeed, PURPOSE, boxOfItem, boxedItemIds, boxItemRecord,
  // 对拍闸探针（第十六批段③）：`_flushRoundsForProbe` ＝本腿加载期真正生效的那枚轮数，
  // `_flushRoundsFromEnv` ＝纯推导函数（给守卫直接喂 env 值查 fail-loud 分支）。除守卫外无消费方。
  _flushRoundsForProbe: _FLUSH_ROUNDS, _flushRoundsFromEnv: _flushRounds };

/** 读取本次 spec 产生的错误 toast（icon:'none' 且有 title 的 showToast 调用）。 */
function getErrorToasts() {
  return global.__errorToasts || [];
}
