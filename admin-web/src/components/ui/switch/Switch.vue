<script setup lang="ts">
import type { SwitchRootEmits, SwitchRootProps } from 'reka-ui'
import type { HTMLAttributes } from 'vue'
import { computed, getCurrentInstance } from 'vue'
import { reactiveOmit } from '@vueuse/core'
import {
  SwitchRoot,
  SwitchThumb,
  useForwardProps,
} from 'reka-ui'
import { cn } from '@/lib/utils'

const props = withDefaults(defineProps<SwitchRootProps & {
  /**
   * 受控勾选态桥接：reka SwitchRoot 仅认 modelValue（emits 只有 update:modelValue），
   * checked 未声明时作为 attrs 落到 DOM，显示态恒由 modelValue=undefined 决定 → 恒显关闭。
   * 组件层映射：传 checked 时以其为准（转为 modelValue 传给根组件），点击回写 update:checked。
   * 未传 checked 时保持 modelValue 原生语义。
   *
   * ⚠️ 判断「是否传了 checked」绝不能用 `props.checked !== undefined`：
   * checked 是 Boolean 类型 prop，Vue 在未传时兜底为 false（而非 undefined），
   * 该判断恒成立 → rootModelValue 恒取 checked=false，:model-value/v-model 被吞，
   * 开关恒显关闭、点击无效（系统配置中心 boolean 全部失灵的根因）。
   */
  checked?: boolean
  class?: HTMLAttributes['class']
  size?: 'sm' | 'default'
}>(), {
  size: 'default',
})

const emit = defineEmits<SwitchRootEmits & {
  'update:checked': [value: boolean]
}>()

// checked/modelValue 由组件层接管映射，其余 props 转发根组件
const delegatedProps = reactiveOmit(props, 'class', 'size', 'checked', 'modelValue')

const forwarded = useForwardProps(delegatedProps)

/**
 * 父组件是否显式传入了 checked（v-model:checked / :checked）。
 * 以 vnode.props 存在性判定，规避 Boolean prop 缺省值 false 造成的误判。
 * 在 setup 顶层同步计算一次（同一模板位置的协议用法固定，不会中途切换）；
 * 不能放事件回调里取（getCurrentInstance 在回调上下文不可靠）。
 */
const hasCheckedProp = (() => {
  const vnodeProps = getCurrentInstance()?.vnode.props
  return vnodeProps ? Object.prototype.hasOwnProperty.call(vnodeProps, 'checked') : false
})()

const rootModelValue = computed(() => hasCheckedProp ? props.checked : props.modelValue)

function defaultTrue(v: boolean | undefined): boolean {
  return v ?? true;
}

function onModelValue(v: boolean): void {
  emit('update:modelValue', v)
  // props.trueValue 在本组件无默认（reka 默认在根组件内），未传时为 undefined，
  // 须以 ?? true 兜底，否则 update:checked 恒发 false。
  if (hasCheckedProp) emit('update:checked', v === defaultTrue(props.trueValue))
}
</script>

<template>
  <SwitchRoot
    v-slot="slotProps"
    data-slot="switch"
    :data-size="size"
    v-bind="forwarded"
    :model-value="rootModelValue"
    :class="cn(
      'data-checked:bg-primary data-unchecked:bg-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 dark:data-unchecked:bg-input/80 shrink-0 rounded-full border border-transparent focus-visible:ring-1 aria-invalid:ring-1 data-[size=default]:h-[18.4px] data-[size=default]:w-8 data-[size=sm]:h-3.5 data-[size=sm]:w-6 peer group/switch relative inline-flex items-center transition-all outline-none after:absolute after:-inset-x-3 after:-inset-y-2 data-disabled:cursor-not-allowed data-disabled:opacity-50',
      props.class,
    )"
    @update:model-value="onModelValue"
  >
    <SwitchThumb
      data-slot="switch-thumb"
      class="bg-background dark:data-unchecked:bg-foreground dark:data-checked:bg-primary-foreground rounded-full group-data-[size=default]/switch:size-4 group-data-[size=sm]/switch:size-3 group-data-[size=default]/switch:data-checked:translate-x-[calc(100%-2px)] group-data-[size=sm]/switch:data-checked:translate-x-[calc(100%-2px)] group-data-[size=default]/switch:data-unchecked:translate-x-0 group-data-[size=sm]/switch:data-unchecked:translate-x-0 pointer-events-none block ring-0 transition-transform"
    >
      <slot
        name="thumb"
        v-bind="slotProps"
      />
    </SwitchThumb>
  </SwitchRoot>
</template>