<script setup lang="ts">
import type { TabsListProps } from 'reka-ui'
import type { HTMLAttributes } from 'vue'
import type { TabsListVariants } from '.'
import { reactiveOmit } from '@vueuse/core'
import { TabsList } from 'reka-ui'
import { cn } from '@/lib/utils'
import { tabsListVariants } from '.'

const props = withDefaults(defineProps<TabsListProps & {
  class?: HTMLAttributes['class']
  variant?: TabsListVariants['variant']
// size 档位（对齐 Input / SelectTrigger / Button）。高度权威在 TabsList，
  // TabsTrigger 自身无高度（h-[calc(100%-1px)] 随列表填充），故 size 只落此处；
  // 仅横向生效，纵向布局仍 h-fit（见 docs/design/管理后台/视觉规范.md §3.5）。
  size?: TabsListVariants['size']
}>(), {
  variant: 'default',
  size: 'default',
})

const delegatedProps = reactiveOmit(props, 'class', 'variant', 'size')
</script>

<template>
  <TabsList
    data-slot="tabs-list"
    :data-variant="variant"
    :data-size="size"
    v-bind="delegatedProps"
    :class="cn(tabsListVariants({ variant, size }), props.class)"
  >
    <slot />
  </TabsList>
</template>
