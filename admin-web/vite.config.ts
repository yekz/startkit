/// <reference types="vitest" />
import { defineConfig, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import tailwindcss from '@tailwindcss/vite';

// 构建戳（P2-23 ①版本闸的判据）：短 sha + 构建时刻，build 时写进 dist/index.html 的 <meta name="app-build">。
// 运行时两份都读得到才判得动：所载包从自身 DOM 读，现役包 no-store 拉 /index.html 读（见 src/utils/version-gate.ts）。
// dev 不注入（apply: 'build'）⇒ 判不出 ⇒ 版本闸静默；git 不可用（导出包/CI）不阻断构建，落 unknown。
function buildStamp(): string {
  let commit: string;
  try {
    commit = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim() || 'unknown';
  } catch {
    commit = 'unknown';
  }
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${commit}+${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

// 小程序组件 demo 的独立 HTML 稿（源在 docs/design/小程序端/，由 python scripts/gen_component_demo.py 生成）。
// 后台「演示」页（/demo）要从「后台组件范本」跳到「小程序组件 demo」对照看。
// 该 HTML 不在 admin-web 目录内，故走本插件桥接：
//   dev   —— 中间件直读源文件（不复制副本，避免两份漂移；改完重跑生成器即时可见）
//   build —— 复制进 dist，线上与后台同源可取（nginx 只服务 dist，不需要额外 location）
// 只桥接这一个具名文件，不做目录级放行（避免把整个 docs 暴露出去）。
const COMPONENT_DEMO = {
  url: '/component-demo-v3.1.html',
  src: path.resolve(import.meta.dirname, '../docs/design/小程序端/component-demo-v3.1.html'),
  missingHint: '组件 demo 源文件缺失，请先跑：python scripts/gen_component_demo.py',
};

const componentDemoStatic: Plugin = {
  name: 'component-demo-static',
  configureServer(server) {
    // configureServer 内直接 use ⇒ 早于 vite 内部中间件，不会被 root 内的 404 截胡
    server.middlewares.use(COMPONENT_DEMO.url, (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      fs.readFile(COMPONENT_DEMO.src, (err, buf) => {
        if (err) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(`${COMPONENT_DEMO.missingHint}\n路径：${COMPONENT_DEMO.src}`);
          return;
        }
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(buf);
      });
    });
  },
  writeBundle(options) {
    const outDir = options.dir || path.resolve(import.meta.dirname, 'dist');
    const dest = path.join(outDir, path.basename(COMPONENT_DEMO.url));
    if (!fs.existsSync(COMPONENT_DEMO.src)) {
      this.warn(`${COMPONENT_DEMO.missingHint}（${COMPONENT_DEMO.src}）`);
      return;
    }
    fs.copyFileSync(COMPONENT_DEMO.src, dest);
  },
};

const appBuildStamp = {
  name: 'app-build-stamp',
  apply: 'build' as const,
  transformIndexHtml() {
    return [
      {
        tag: 'meta',
        attrs: { name: 'app-build', content: buildStamp() },
        injectTo: 'head-prepend' as const,
      },
    ];
  },
};

// admin-web 工程配置：Vue3 + Vite + TS；vitest 内联配置
// 说明：后台请求经 VITE_API_BASE（默认同源 /api）打到 server（AdonisJS），由 nginx/vite 反代，body {action,data} + Bearer token
// cacheDir 指向 scripts/tmp（gitignored），避免沙箱对 node_modules/.vite 的写入限制
export default defineConfig({
  plugins: [
    vue(),
    // Tailwind CSS v4（CSS-first 配置，入口见 src/styles/theme.css；preflight 在 @layer base）
    tailwindcss(),
    appBuildStamp,
    componentDemoStatic,
  ],
  resolve: {
    alias: {
      // shadcn-vue 约定别名（tsconfig paths 同步）
      '@': path.resolve(import.meta.dirname, 'src'),
      // Tier 1：跨端共享 const enum typings
      '@app/common/canon-enums': path.resolve(import.meta.dirname, '../packages/common/canon-enums.types.ts'),
      // Tier 2：函数级共享包 —— 强制走 ESM 入口 index.mjs，避免 Rollup commonjs 插件遗漏子模块 CJS 转译
      // （之前 vite build 产物里还残留 module.exports，浏览器 ESM 环境报 "module is not defined"）
      '@app/common': path.resolve(import.meta.dirname, '../packages/common/index.mjs'),
    },
  },
  cacheDir: path.resolve(import.meta.dirname, '../scripts/tmp/vite-cache'),
  optimizeDeps: {
    include: ['@app/common'],
// force 强制预构建（默认开，解决 symlink 包 @app/common 改内容后
    // vite 缓存不自动 invalidate 导致白屏）；VITE_FORCE_OPTIMIZE=0 可临时跳过
    force: process.env.VITE_FORCE_OPTIMIZE !== '0',
  },
  // E2E 冒烟：同源代理 /api → AdonisJS 本地开发后端（server/，.env PORT=3340）
// POST /api 为兼容入口（见 server/start/routes.ts）
// dev 端口 3333→3340（与本工作区 server/.env 解耦并行会话的 3333）
  server: {
    port: 5181,
// strictPort 禁止端口被占时静默换号——换号会让 dev 实例悄悄堆积，
    // 且有进程残留时直接 fail-fast，配合 scripts/dev.sh 的特征级清理保证单实例。
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3340',
        changeOrigin: true,
      },
      // 静态资源代理：头像/附件等 uploads/* 走同一个后端（server/ 直接服务磁盘）
      '/uploads': {
        target: 'http://127.0.0.1:3340',
        changeOrigin: true,
      },
      // 审批中心 SSE（@adonisjs/transmit，方案）：端点在 server 根路径 __transmit/*
      '/__transmit': {
        target: 'http://127.0.0.1:3340',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    // 每次构建清空 dist（避免 hash 资源堆积，线上 nginx 目录出现多版本残留）
    emptyOutDir: true,
    // @app/common 是 CJS/ESM 混合包，需强制转译 CJS 子模块到 ESM
    commonjsOptions: {
      transformMixedEsModules: true,
    },
    // P3⑨：把大三方依赖拆成独立 vendor chunk，并给单组设上限。
    // 背景：AuditMonthlyView 路由已改异步（router/index.ts），但该懒加载 chunk 内联了
    // echarts + zrender，单文件 519.8 KB，超过 500 KB 告警线。
    // echarts 与 zrender 互相 import，按包边界单独 manualChunks 会被合并回同一个块；
    // 改用 Rolldown 原生 codeSplitting groups + maxSize：组内按大小再切成多块。
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // echarts + zrender 合计约 500 KB（源码尺寸更大），按源码约 900 KB 一组切，产物约 4 块
            { name: 'vendor-echarts', test: /node_modules[\\/](echarts|zrender)[\\/]/, maxSize: 900000 },
            // reka-ui / lucide 等 UI 依赖合计约 365 KB
            { name: 'vendor-ui', test: /node_modules[\\/](reka-ui|@lucide|qrcode|vue-sonner|class-variance-authority|clsx|tailwind-merge)[\\/]/, maxSize: 900000 },
            { name: 'vendor-vue', test: /node_modules[\\/](@vue|vue|vue-router|@tanstack|@vueuse)[\\/]/ },
            { name: 'vendor-editor', test: /node_modules[\\/](md-editor-v3|@codemirror|codemirror|markdown-it)[\\/]/ },
            { name: 'vendor-net', test: /node_modules[\\/](axios|@adonisjs)[\\/]/ },
          ],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    // 环境成本：默认每个测试文件建一次 jsdom（19 文件 = 19 次，占 vitest 时长 65%）。
    // 只做「不需要 DOM 的测试改 node 环境」这一项安全收敛（12 个文件带 @vitest-environment node）。
    // 不用 isolate:false 跨文件复用：实测 --sequence.shuffle 下 query-tab.test.ts 会因共享
    // location/模块态而假红（顺序依赖），违反「禁假绿」纪律。也不用 vmThreads：它会破坏
    // process.env.TZ 的进程内即时生效语义（time.test.ts / badges.test.ts 假红）。
    // 开启 vitest transform 缓存（默认 true）：按源码内容哈希失效，正确性不受影响。
    // 沙箱 node_modules 写入限制已由上方 cacheDir（scripts/tmp/vite-cache）规避，二者独立。
    // admin-web/tests/ 目录不存在，只保留 src 下的实际用例模式。
    include: ['src/**/*.test.ts'],
  },
});
