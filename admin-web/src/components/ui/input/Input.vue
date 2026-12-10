<script setup lang="ts">
import { ref } from 'vue'
import type { HTMLAttributes } from 'vue'
import { useVModel } from '@vueuse/core'
import { cn } from '@/lib/utils'

const props = withDefaults(defineProps<{
  defaultValue?: string | number
  modelValue?: string | number
  class?: HTMLAttributes['class']
// size 档位（对齐 SelectTrigger / Button 的既有形态）。
  // 唯一出口契约：紧凑输入框走 size="sm"（= --ctl-sm），默认档 size="default"（= --ctl-h）；
  // 档位值由 --ctl-* 令牌单源提供并随 --style-scale 缩放，页面不得手写静态高度覆盖
  // （见 docs/design/管理后台/视觉规范.md §3.5，守卫 G-A1）。
  size?: 'sm' | 'default'
}>(), {
  size: 'default',
})

const emits = defineEmits<{
  (e: 'update:modelValue', payload: string | number): void
}>()

const modelValue = useVModel(props, 'modelValue', emits, {
  passive: true,
  defaultValue: props.defaultValue,
})

const root = ref<HTMLInputElement | null>(null)
defineExpose({ focus: () => root.value?.focus() })
</script>

<template>
  <input
    ref="root"
    v-model="modelValue"
    data-slot="input"
    :data-size="size"
    :class="cn(
      'dark:bg-input/30 border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 disabled:bg-input/50 dark:disabled:bg-input/80 data-[size=default]:h-(--ctl-h) data-[size=sm]:h-(--ctl-sm) rounded-(--style-elem-radius) border bg-transparent px-(--input-px) py-1 text-xs transition-colors file:h-6 file:text-xs file:font-medium focus-visible:ring-1 aria-invalid:ring-1 md:text-xs w-full min-w-0 outline-none file:inline-flex file:border-0 file:bg-transparent file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
      props.class,
    )"
  >
</template>
