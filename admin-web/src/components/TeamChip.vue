<script setup lang="ts">
/**
 * TeamChip — 团队名称统一展示组件
 * 胶囊包裹 + Building2 图标 + 店铺名
 *
 * Props:
 *   name:  店铺名称（显示文本）
 *   size:  sm / md（默认 md）
 *   tone:  默认 secondary（浅灰），或 outline / success 等
 */
import { Building2 } from '@lucide/vue'
import { computed } from 'vue'
import { Badge } from '@/components/ui/badge'

const props = withDefaults(defineProps<{
  name: string
  size?: 'sm' | 'md'
  tone?: 'default' | 'secondary' | 'outline' | 'success' | 'warning'
}>(), {
  size: 'md',
  tone: 'outline',
})

const szClass = computed(() => props.size === 'sm' ? 'px-2 py-0.5 text-xs gap-1' : 'px-2.5 py-1 text-sm gap-1.5')
const iconSz = computed(() => props.size === 'sm' ? 12 : 14)
</script>

<template>
  <Badge
    :variant="tone"
    class="inline-flex items-center font-medium rounded-full border"
    :class="szClass"
  >
    <Building2
      :size="iconSz"
      class="shrink-0"
    />
    <span class="truncate max-w-[160px]">{{ name }}</span>
  </Badge>
</template>
