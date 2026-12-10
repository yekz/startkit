<script setup lang="ts">
// 统一页面头部：标题（左）+ 副标题（左，可选）+ 操作按钮组（右，可选）
// 用法：
//   <PageHeader title="店铺管理" subtitle="说明文字">
//     <template #action><Button>…</Button></template>
//   </PageHeader>
//   badge 用 #badge 插槽（标题右侧，如 WiFi 待审核计数）
import type { HTMLAttributes } from 'vue';

const props = withDefaults(defineProps<{
  title?: string;
  subtitle?: string;
  class?: HTMLAttributes['class'];
}>(), { title: undefined, subtitle: undefined, class: undefined });
</script>

<template>
  <div
    class="mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
    :class="props.class"
  >
    <div class="min-w-0">
      <div class="flex flex-wrap items-center gap-(--gap-base) text-lg font-semibold leading-6">
        <slot name="title">
          {{ title }}
        </slot>
        <slot name="badge" />
      </div>
      <div
        v-if="subtitle || $slots.subtitle"
        class="mt-0.5 text-xs text-muted-foreground"
      >
        <slot name="subtitle">
          {{ subtitle }}
        </slot>
      </div>
    </div>
    <div
      v-if="$slots.action"
      class="flex flex-wrap items-center gap-(--gap-base)"
    >
      <slot name="action" />
    </div>
  </div>
</template>