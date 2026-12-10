<template>
  <div class="space-y-6">
    <div
      v-for="entry in entries"
      :key="entry.mountKey"
      class="rounded border border-border bg-card p-4"
    >
      <div
        v-if="entry.label"
        class="mb-3 text-sm font-medium text-muted-foreground"
      >
        {{ entry.label }}
      </div>
      <SchemaForm
        :ref="(el: unknown) => setFormRef(entry.mountKey, el as HTMLElement | null)"
        :rules="entry.formRules"
        :model-value="entry.formData"
        @update:model-value="(v: Record<string, unknown>) => onEntryChange(entry, v)"
        @validate="(errs: Record<string, string>) => onEntryValidate(entry, errs)"
      />
    </div>

    <div
      v-if="loading"
      class="py-8 text-center text-muted-foreground text-sm"
    >
      加载表单中…
    </div>
    <div
      v-else-if="entries.length === 0"
      class="py-8 text-center text-muted-foreground text-sm"
    >
      该 slot 未挂载任何表单
    </div>
  </div>
</template>

<script setup lang="ts">
import { parseJson } from '@/utils/json';
import { computed, reactive, ref, watch } from 'vue';
import { post } from '@/api/client';
import SchemaForm from './SchemaForm.vue';
import type { FormRule } from './schema-form-types';

interface MountInfo {
  id: number;
  slot: string;
  ref_type: string;
  ref_id: number | null;
  schema_id: number;
  version: number;
  enabled: boolean;
  ordinal: number;
  /** 挂载表单展示名（服务端 resolveForRef 平铺单键；关系缺失为 null） */
  schema_name?: string | null;
}

interface SubmissionInfo {
  id: number;
  team_id: number;
  slot: string;
  ref_type: string;
  ref_id: number;
  schema_id: number;
  schema_version: number;
  content: string;
  ai_status: string | null;
}

interface ResolvedMountWithRules {
  mount: MountInfo;
  formRules: FormRule[];
}

interface ResolveForRefResult {
  mounts: ResolvedMountWithRules[];
  submissions: SubmissionInfo[];
}

interface FormEntry {
  mountKey: string;
  slot: string;
  mount: MountInfo;
  formRules: FormRule[];
  formData: Record<string, unknown>;
  errors: Record<string, string>;
  label?: string;
}

const props = defineProps<{
  slots: string | string[];
  teamId: number;
  refType?: string;
  refId?: number;
}>();

const emit = defineEmits<{
  (e: 'change'): void;
  (e: 'valid', payload: boolean): void;
}>();

const slotsList = computed<string[]>(() =>
  Array.isArray(props.slots) ? props.slots : [props.slots],
);

const entries = ref<FormEntry[]>([]);
const loading = ref(false);
/** 子表单实例：本面板只用到 runValidate 一枚口 */
interface FormInstanceRef {
  runValidate?: () => unknown;
}
const formRefs = reactive<Record<string, FormInstanceRef | undefined>>({});

function setFormRef(key: string, el: unknown): void {
  // 模板 ref 回调给的是 Element | 组件实例 | null，按上面用到的口取
  if (el) formRefs[key] = el;
  else formRefs[key] = undefined;
}

function buildMountKey(slot: string, mount: MountInfo): string {
  return `${slot}__${mount.schema_id}__v${mount.version}`;
}

/** 通过 submission.content（JSON 字符串）或 schema 关联初始化 formData */
function findInitialData(
  slot: string,
  mount: MountInfo,
  submissions: SubmissionInfo[],
): Record<string, unknown> {
  const match = submissions.find(
    (s) => s.slot === slot && s.schema_id === mount.schema_id && s.schema_version === mount.version,
  );
  if (!match || !match.content) return {};
  try {
    const parsed = parseJson<unknown>(match.content, null);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function onEntryChange(entry: FormEntry, value: Record<string, unknown>): void {
  entry.formData = value;
  emit('change');
  emit('valid', aggregateValid());
}

function onEntryValidate(entry: FormEntry, errs: Record<string, string>): void {
  entry.errors = errs;
  emit('valid', aggregateValid());
}

function aggregateValid(): boolean {
  for (const e of entries.value) {
    if (Object.keys(e.errors).length > 0) return false;
  }
  return true;
}

/** 逐个 slot 调 resolveForRef，聚合所有 mounts + submissions */
async function resolve(): Promise<void> {
  loading.value = true;
  const allEntries: FormEntry[] = [];

  try {
    for (const slot of slotsList.value) {
      const result = await post<ResolveForRefResult>('form_submission.resolveForRef', {
        team_id: props.teamId,
        slot,
        ref_type: props.refType,
        ref_id: props.refId,
      });

      const mounts = result.mounts;
      const submissions = result.submissions;

      for (const { mount, formRules } of mounts) {
        const key = buildMountKey(slot, mount);
        const formData = findInitialData(slot, mount, submissions);
        allEntries.push({
          mountKey: key,
          slot,
          mount,
          formRules,
          formData,
          errors: {},
          label: mount.schema_name || undefined,
        });
      }
    }

    entries.value = allEntries;
    emit('valid', aggregateValid());
  } finally {
    loading.value = false;
  }
}

/** 聚合所有子表单 runValidate；返回是否全部通过 */
function validate(): boolean {
  let allOk = true;
  for (const e of entries.value) {
    const ref = formRefs[e.mountKey];
    if (ref && typeof ref.runValidate === 'function') {
      const errs = ref.runValidate() as Record<string, string>;
      e.errors = errs;
      if (Object.keys(errs).length > 0) allOk = false;
    }
  }
  emit('valid', allOk);
  return allOk;
}

function getPayload(): Array<{ slot: string; content: Record<string, unknown> }> {
  return entries.value.map((e) => ({
    slot: e.slot,
    content: { ...e.formData },
  }));
}

defineExpose({ resolve, validate, getPayload });

/** props.teamId 变化时自动 resolve（team 切换场景）；slots 变化也重新 resolve */
watch(
  () => [props.teamId, props.refType, props.refId, props.slots],
  () => {
    if (props.teamId) void resolve();
  },
  { flush: 'post' },
);
</script>
