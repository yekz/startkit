<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

// 统一加载指示器：只用转圈动画，禁「加载中」文案。尺寸按 size 取值。
const props = withDefaults(
  defineProps<{
    /** 尺寸：sm=16 / default=24 / large=32 */
    size?: 'sm' | 'default' | 'large';
    class?: HTMLAttributes['class'];
  }>(),
  { size: 'default', class: undefined }
);

const SIZE_CLS: Record<NonNullable<typeof props.size>, string> = {
  sm: 'size-4',
  default: 'size-6',
  large: 'size-8',
};
</script>

<template>
  <div
    class="flex items-center justify-center py-12"
    :class="cn(props.class)"
  >
    <Spinner :class="SIZE_CLS[props.size]" />
  </div>
</template>
