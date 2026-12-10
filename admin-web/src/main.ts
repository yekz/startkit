// 后台入口：Vue3 + shadcn-vue（Reka UI）+ Tailwind v4 + 路由 + 主题（深浅色可切换）
import { createApp } from 'vue';
import App from './App.vue';
import router from './router';
import { restoreToken } from './teams/auth';
// vue-sonner v2 起样式不再自动注入：必须显式引入，否则 Toaster 无 fixed 定位等样式，
// 全后台 toast「看不见」（修复：任务模板保存等操作的成功/失败提示全部隐形）
import 'vue-sonner/style.css';
import './styles/theme.css';
import RelativeTime from './components/RelativeTime.vue';
import UserBadge from './components/UserBadge.vue';
import { initErrorMonitor, reportVueError } from './utils/error-monitor';
import { VueQueryPlugin, QueryClient } from '@tanstack/vue-query';

// TanStack Query 全局配置（阶段三）
// staleTime 30s：避免页面切换时瞬时 refetch（数据 30s 内视为新鲜）
// retry 1：业务错误已由 post 的 catch 层统一 toast 提示，避免重复弹错
// throwOnError false：让 useQuery 的 error ref 捕获错误，而非直接抛到组件树
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      throwOnError: false,
      refetchOnWindowFocus: false,
    },
    mutations: {
      retry: 0,
      throwOnError: false,
    },
  },
});

// 会话失效全局登出（方案A）：任何接口返回 401（token 失效）→ 清登录态 + 弹回登录页。
// 回调注册于 client 而非直接 import（解耦，防 client↔auth 循环依赖）；notify401 已先清内存 token。
// 带 redirect 保留当前 fullPath，重新登录后回跳原页。
import { registerUnauthorizedHandler } from './api/client';
import { logout } from './teams/auth';

restoreToken();
registerUnauthorizedHandler(() => {
  logout();
  const cur = router.currentRoute.value.fullPath;
  if (cur !== '/login') {
    void router.push({ path: '/login', query: { redirect: cur } });
  }
});
// 前端 JS 错误全局监听：window error/unhandledrejection → client.error.report → error_log
initErrorMonitor();

const app = createApp(App);
// Vue 渲染/生命周期错误：生产环境 Vue 默认只 console.error 不 rethrow，
// window error 监听收不到 → 错误日志缺数据。挂 errorHandler 后 dev/prod 全量捕获（保留 console 输出）。
app.config.errorHandler = (err, _instance, info) => {
  console.error(err);
  reportVueError(err, info);
};
app.use(router).use(VueQueryPlugin, { queryClient }).component('RelativeTime', RelativeTime).component('UserBadge', UserBadge).mount('#app');
