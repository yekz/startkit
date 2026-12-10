<script setup lang="ts">
import type { PopoverContentEmits, PopoverContentProps } from 'reka-ui'
import type { HTMLAttributes } from 'vue'
import { reactiveOmit } from '@vueuse/core'
import {
  PopoverContent,
  PopoverPortal,
  useForwardPropsEmits,
} from 'reka-ui'
import { cn } from '@/lib/utils'

defineOptions({
  inheritAttrs: false,
})

const props = withDefaults(
  defineProps<PopoverContentProps & { class?: HTMLAttributes['class']; portal?: boolean }>(),
  {
    align: 'center',
    sideOffset: 4,
    portal: true,
  },
)
const emits = defineEmits<PopoverContentEmits>()

const delegatedProps = reactiveOmit(props, 'class', 'portal')

const forwarded = useForwardPropsEmits(delegatedProps, emits)

const contentClass = cn(
  'bg-popover text-popover-foreground data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 ring-foreground/30 z-50 w-72 rounded-(--style-elem-radius) p-3 shadow-md ring-1 outline-none',
  props.class,
)
</script>

<template>
  <PopoverPortal v-if="portal">
    <PopoverContent
      data-slot="popover-content"
      v-bind="{ ...$attrs, ...forwarded }"
      :class="contentClass"
    >
      <slot />
    </PopoverContent>
  </PopoverPortal>
  <PopoverContent
    v-else
    data-slot="popover-content"
    v-bind="{ ...$attrs, ...forwarded }"
    :class="contentClass"
  >
    <slot />
  </PopoverContent>
</template>