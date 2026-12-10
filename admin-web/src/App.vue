<template>
  <router-view />
  <!-- 全局 toast 出口（vue-sonner；client.ts 全局错误提示依赖其挂载） -->
  <Toaster
    rich-colors
    position="top-right"
  />
</template>

<script setup lang="ts">
// 根组件：仅承载路由出口（布局在 AdminLayout 内）+ 全局 toast 出口 + 主题加载（per-user）
import { onMounted, watch } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';
import { Toaster } from '@/components/ui/sonner';
import { auth } from './teams/auth';
import { loadTheme } from './teams/theme';
import { startApprovalRealtime } from './composables/use-approval-realtime';

const queryClient = useQueryClient();
onMounted(() => {
  void loadTheme();
  // 审批中心 SSE 失效信号订阅（方案；内部按登录态/店铺视角自动对齐）
  startApprovalRealtime(queryClient);
});
// 登录/登出后按当前用户重新加载主题偏好
watch(() => auth.token, () => { void loadTheme(); });
</script>
