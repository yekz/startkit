<!--
  区块标题 + 口径说明：统计类页面每个区块标题右侧挂「?」，hover 显示口径说明。
  本组件只负责展示；指标口径由服务端与 canon 定义，避免用户对着数字猜定义。
-->
<script setup lang="ts">
import { Info } from '@lucide/vue';

const props = withDefaults(defineProps<{
  text: string;
  tip?: string;
  class?: string;
}>(), { tip: undefined, class: undefined });
</script>

<template>
  <div
    class="mb-2 mt-4 flex items-center gap-(--gap-base) font-semibold"
    :class="props.class"
  >
    <span>{{ text }}</span>
    <span
      v-if="tip"
      class="group relative inline-flex cursor-help items-center text-muted-foreground"
    >
      <Info class="size-3.5" />
      <span
        class="pointer-events-none absolute left-1/2 top-full z-20 mt-1.5 w-[280px] -translate-x-1/2 rounded-(--style-card-radius) border bg-popover p-2 text-xs font-normal leading-relaxed text-popover-foreground opacity-0 shadow-md transition-opacity group-hover:opacity-100"
      >{{ tip }}</span>
    </span>
  </div>
</template>
