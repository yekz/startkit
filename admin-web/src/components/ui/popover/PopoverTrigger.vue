<script setup lang="ts">
import type { PopoverTriggerProps } from 'reka-ui'
import type { HTMLAttributes } from 'vue'
import { PopoverTrigger } from 'reka-ui'

const props = defineProps<PopoverTriggerProps & { class?: HTMLAttributes['class'] }>()
</script>

<template>
  <PopoverTrigger
    data-slot="popover-trigger"
    v-bind="props"
    :class="props.class"
  >
    <slot />
  </PopoverTrigger>
</template>