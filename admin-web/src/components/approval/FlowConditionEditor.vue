<template>
  <div class="flex flex-wrap items-center gap-1.5 rounded border bg-muted/30 px-2 py-1.5 text-sm">
    <span class="text-xs text-muted-foreground">当</span>
    <Input
      :model-value="expr.field"
      class="w-[128px] text-xs"
      placeholder="字段名（如 days/type）"
      @update:model-value="onFieldChange"
    />
    <Select
      :model-value="expr.op"
      @update:model-value="onOpChange"
    >
      <SelectTrigger class="w-[84px] text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem
          v-for="o in CONDITION_OPS"
          :key="o"
          :value="o"
        >
          {{ o }}
        </SelectItem>
      </SelectContent>
    </Select>
    <!-- value：显示为文本；in/regex 有格式提示；数组序列化在保存前统一 normalize（见父级 onSave） -->
    <Input
      v-model="valueText"
      class="w-[150px] text-xs"
      :placeholder="valuePlaceholder"
      @input="emit('change')"
    />
    <span class="text-xs text-muted-foreground">时</span>
  </div>
</template>

<script setup lang="ts">
import { stringValue } from '@/utils/string-value';
import { computed } from 'vue';
import type { ConditionExpr, ConditionOp } from './types';
import { CONDITION_OPS } from './types';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

const props = defineProps<{ expr: ConditionExpr }>();
const emit = defineEmits<{
  (e: 'change'): void
  (e: 'update:expr', v: ConditionExpr): void
}>();

// 改为受控更新——产出新的 expr 对象交给父级替换，组件内不写 props.expr。
// 直接赋值 prop 属性（如 props.expr.value = s）会触发 vue/no-mutating-props（error 级）。
function patch(p: Partial<ConditionExpr>): void {
  emit('update:expr', { ...props.expr, ...p });
  emit('change');
}

function onFieldChange(v: string | number): void {
  patch({ field: String(v) });
}

/** value 序列化为可编辑文本（数组 → JSON 字符串） */
const valueText = computed({
  get: () => {
    const v = props.expr.value;
    if (v == null) return '';
    return Array.isArray(v) ? JSON.stringify(v) : stringValue(v);
  },
  set: (s: string) => {
    patch({ value: s });
  },
});

const valuePlaceholder = computed(() => {
  if (props.expr.op === 'in') return '数组 JSON，如 ["a","b"]';
  if (props.expr.op === 'regex') return '正则，如 ^\\d+$';
  return '比较值';
});

function onOpChange(v: unknown): void {
  patch({ op: String(v) as ConditionOp });
}
</script>
