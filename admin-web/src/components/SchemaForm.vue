<template>
  <div class="space-y-4">
    <div
      v-for="rule in normalizedRules"
      :key="rule.field"
      class="grid gap-1.5"
    >
      <Label class="flex items-center gap-1">
        {{ rule.title }}
        <span
          v-if="rule.required"
          class="text-destructive"
        >*</span>
      </Label>

      <!-- text -->
      <Input
        v-if="rule.type === 'text'"
        :model-value="stringOf(formData[rule.field])"
        :placeholder="rule.placeholder || ''"
        maxlength="200"
        :aria-invalid="!!errors[rule.field]"
        @update:model-value="(v: string | number) => updateField(rule.field, v)"
      />

      <!-- textarea -->
      <Textarea
        v-else-if="rule.type === 'textarea'"
        :model-value="stringOf(formData[rule.field])"
        :placeholder="rule.placeholder || ''"
        maxlength="2000"
        :aria-invalid="!!errors[rule.field]"
        @update:model-value="(v: string | number) => updateField(rule.field, v)"
      />

      <!-- number -->
      <NumberField
        v-else-if="rule.type === 'number'"
        :model-value="numOf(formData[rule.field])"
      >
        <NumberFieldContent>
          <NumberFieldDecrement />
          <NumberFieldInput
            :placeholder="rule.placeholder || ''"
            :aria-invalid="!!errors[rule.field]"
          />
          <NumberFieldIncrement />
        </NumberFieldContent>
      </NumberField>

      <!-- single_select -->
      <Select
        v-else-if="rule.type === 'single_select'"
        :model-value="formData[rule.field] as any"
        @update:model-value="(v: unknown) => updateField(rule.field, v)"
      >
        <SelectTrigger :aria-invalid="!!errors[rule.field]">
          <SelectValue :placeholder="rule.placeholder || '请选择'" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem
            v-for="o in renderableOptions(rule)"
            :key="String(o.value)"
            :value="o.value"
          >
            {{ o.label }}
          </SelectItem>
        </SelectContent>
      </Select>

      <!-- person_select：小程序端按店注入成员选项，admin 预览仅展示占位说明 -->
      <div
        v-else-if="rule.type === 'person_select'"
        class="grid gap-1"
      >
        <Input
          :model-value="stringOf(formData[rule.field])"
          placeholder="（小程序端运行时按店注入团队成员下拉）"
          disabled
        />
      </div>

      <!-- multi_select -->
      <div
        v-else-if="rule.type === 'multi_select'"
        class="flex flex-wrap gap-2"
      >
        <label
          v-for="o in renderableOptions(rule)"
          :key="String(o.value)"
          class="flex items-center gap-1.5"
        >
          <Checkbox
            :checked="arrOf(formData[rule.field]).includes(o.value)"
            @update:checked="(v: unknown) => toggleArr(rule.field, o.value, v === true)"
          />
          <span class="text-xs">{{ o.label }}</span>
        </label>
      </div>

      <!-- datetime -->
      <Input
        v-else-if="rule.type === 'datetime'"
        type="datetime-local"
        :model-value="datetimeOf(formData[rule.field])"
        :aria-invalid="!!errors[rule.field]"
        @update:model-value="(v: string | number) => updateField(rule.field, toIsoLocal(v))"
      />

      <!-- image（admin 暂用 URL 输入，上传留 Phase 3 业务接入） -->
      <div
        v-else-if="rule.type === 'image'"
        class="grid gap-1.5"
      >
        <div class="text-xs text-muted-foreground">
          图片数组（每行一个路径，最多 {{ rule.maxCount || 9 }} 张）
        </div>
        <Textarea
          :model-value="imageListOf(formData[rule.field])"
          rows="3"
          :aria-invalid="!!errors[rule.field]"
          @update:model-value="(v: string | number) => updateField(rule.field, parseImageList(String(v)))"
        />
      </div>

      <!-- checklist -->
      <div
        v-else-if="rule.type === 'checklist'"
        class="grid gap-1.5 rounded border border-border bg-muted/20 p-2"
      >
        <label
          v-for="it in rule.items"
          :key="it.key"
          class="flex items-center gap-2"
        >
          <Checkbox
            :checked="!!(objOf(formData[rule.field])[it.key])"
            @update:checked="(v: unknown) => setChecklist(rule.field, it.key, v === true)"
          />
          <span class="text-xs">{{ it.title }}</span>
        </label>
      </div>

      <!-- error -->
      <p
        v-if="errors[rule.field]"
        class="text-xs text-destructive"
      >
        {{ errors[rule.field] }}
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { stringValue } from '@/utils/string-value';
import { computed, reactive } from 'vue';
import type { FormRule } from './schema-form-types';
import { renderableOptions } from './schema-form-types';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  NumberField, NumberFieldContent, NumberFieldDecrement, NumberFieldIncrement, NumberFieldInput,
} from '@/components/ui/number-field';

const props = defineProps<{
  rules: FormRule[];
  modelValue?: Record<string, unknown>;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', payload: Record<string, unknown>): void;
  (e: 'validate', payload: Record<string, string>): void;
}>();

const normalizedRules = computed<FormRule[]>(() => props.rules);

const formData = reactive<Record<string, unknown>>({ ...(props.modelValue || {}) });
const errors = reactive<Record<string, string>>({});

/** 类型归一 helpers */
function stringOf(v: unknown): string {
  if (v === undefined || v === null) return '';
  return typeof v === 'string' ? v : stringValue(v);
}
function numOf(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}
function arrOf(v: unknown): unknown[] {
  return Array.isArray(v) ? (v as unknown[]).slice() : [];
}
function objOf(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function datetimeOf(v: unknown): string {
  if (typeof v !== 'string' || !v) return '';
  // 后端 YYYY-MM-DD HH:mm 或 ISO → HTML datetime-local 需要 T 分隔 + 分秒
  const m = v.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(:\d{2})?$/);
  if (m) return `${m[1]}T${m[2]}`;
  if (v.includes('T')) return v.slice(0, 16);
  return v;
}
function toIsoLocal(v: string | number): string {
  const s = String(v || '').trim();
  if (!s) return '';
  // HTML datetime-local YYYY-MM-DDTHH:mm → 后端 YYYY-MM-DD HH:mm
  return s.replace('T', ' ').slice(0, 16);
}
function imageListOf(v: unknown): string {
  return arrOf(v).map((p) => String(p)).join('\n');
}
function parseImageList(s: string): string[] {
  return s.split('\n').map((l) => l.trim()).filter(Boolean);
}

function updateField(field: string, value: unknown): void {
  formData[field] = value;
  if (errors[field]) errors[field] = '';
  emit('update:modelValue', { ...formData });
}

function toggleArr(field: string, value: unknown, checked: boolean): void {
  const arr = arrOf(formData[field]);
  if (checked && !arr.some((x) => String(x) === String(value))) arr.push(value);
  if (!checked) {
    const i = arr.findIndex((x) => String(x) === String(value));
    if (i >= 0) arr.splice(i, 1);
  }
  updateField(field, arr);
}

function setChecklist(field: string, key: string, checked: boolean): void {
  const o = { ...objOf(formData[field]) };
  o[key] = checked;
  updateField(field, o);
}

/** 校验（对当前 rules + formData） */
function runValidate(): Record<string, string> {
  const errs: Record<string, string> = {};
  for (const r of normalizedRules.value) {
    const v = formData[r.field];
    if (r.required && isEmpty(v)) {
      errs[r.field] = `${r.title}必填`;
      continue;
    }
    if (isEmpty(v)) continue;
    if (r.type === 'number' && !Number.isFinite(Number(v))) errs[r.field] = `${r.title}须为数字`;
    if (r.type === 'datetime' && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(String(v))) errs[r.field] = `${r.title}时间格式非法`;
    if (r.type === 'single_select') {
      const allowed = new Set((r.options || []).map((o) => String(o.value)));
      if (!allowed.has(String(v))) errs[r.field] = `${r.title}选项非法`;
    }
    if (r.type === 'multi_select') {
      if (!Array.isArray(v)) errs[r.field] = `${r.title}须为数组`;
    }
    if (r.type === 'image') {
      if (!Array.isArray(v)) errs[r.field] = `${r.title}须为图片数组`;
      else if ((r.maxCount || 9) > 0 && v.length > (r.maxCount || 9)) errs[r.field] = `${r.title}最多 ${r.maxCount || 9} 张`;
    }
  }
  Object.assign(errors, {});
  Object.assign(errors, errs);
  emit('validate', errs);
  return errs;
}

function isEmpty(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string' && !v.trim()) return true;
  if (Array.isArray(v) && v.length === 0) return true;
  if (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) return true;
  return false;
}

defineExpose({ runValidate });
</script>
