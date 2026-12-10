<script setup lang="ts">
import type { CheckboxRootEmits, CheckboxRootProps } from 'reka-ui'

import type { CheckboxCheckedState } from 'reka-ui'
import type { HTMLAttributes } from 'vue'
import { computed } from 'vue'
import { CheckIcon } from '@lucide/vue'
import { reactiveOmit } from '@vueuse/core'
import { CheckboxIndicator, CheckboxRoot, useForwardProps } from 'reka-ui'
import { cn } from '@/lib/utils'

const props = defineProps<CheckboxRootProps & {
  /**
   * 受控勾选态桥接：reka CheckboxRoot 仅认 modelValue（emits 只有 update:modelValue），
   * checked 未声明时作为 attrs 落到 DOM，勾选态恒由 modelValue=undefined 决定 → 恒显未勾选。
   * 组件层映射：传 checked 时以其为准（转为 modelValue 传给根组件），点击回写 update:checked。
   * 未传 checked 时保持 modelValue 原生语义。
   */
  checked?: boolean | 'indeterminate'
  class?: HTMLAttributes['class']
}>()
const emit = defineEmits<CheckboxRootEmits & {
  'update:checked': [value: boolean]
}>()

// checked/modelValue 由组件层接管映射，其余 props 转发根组件
const delegatedProps = reactiveOmit(props, 'class', 'checked', 'modelValue')

const forwarded = useForwardProps(delegatedProps)

const rootModelValue = computed(() => props.checked !== undefined ? props.checked : props.modelValue)

function onModelValue(v: CheckboxCheckedState): void {
  emit('update:modelValue', v)
  if (props.checked !== undefined) emit('update:checked', v === true)
}
</script>

<template>
  <CheckboxRoot
    v-slot="slotProps"
    data-slot="checkbox"
    v-bind="forwarded"
    :model-value="rootModelValue"
    :class="cn('border-input dark:bg-input/30 data-checked:bg-primary data-checked:text-primary-foreground dark:data-checked:bg-primary data-checked:border-primary aria-invalid:aria-checked:border-primary aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 flex size-4 items-center justify-center rounded-(--style-elem-radius) border transition-colors group-has-disabled/field:opacity-50 focus-visible:ring-1 aria-invalid:ring-1 peer relative shrink-0 outline-none after:absolute after:-inset-x-3 after:-inset-y-2 disabled:cursor-not-allowed disabled:opacity-50', props.class)"
    @update:model-value="onModelValue"
  >
    <CheckboxIndicator
      data-slot="checkbox-indicator"
      class="[&>svg]:size-3.5 grid place-content-center text-current transition-none"
    >
      <slot v-bind="slotProps">
        <CheckIcon />
      </slot>
    </CheckboxIndicator>
  </CheckboxRoot>
</template>