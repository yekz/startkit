<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader
      title="挂载情况审计"
      subtitle="只读审计 + 全局/店铺挂载管理"
    >
      <template #action>
        <Button
          v-if="embedded"
          variant="ghost"
          @click="emit('back')"
        >
          返回表单库
        </Button>
        <Button
          variant="outline"
          @click="load"
        >
          刷新
        </Button>
      </template>
    </PageHeader>

    <div class="mb-4 rounded border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
      本页可审计并直接管理<strong>全局默认挂载</strong>与<strong>店铺覆盖挂载</strong>（启停 / 换绑表单版本 / 删覆盖回退全局 / 新建店铺覆盖）；
      任务模板挂载在「任务中心 → 任务模板 → 挂表单」配置，审批流程挂载在其流程编辑页配置。
      全局默认挂载标「停用」且附「已被模板级挂载取代」= 机制性退役（改按任务模板变体挂载），属正常状态，请勿在库中手动启用。
    </div>

    <div class="space-y-4">
      <template
        v-for="grp in GROUP_DEFS"
        :key="grp.key"
      >
        <div
          v-if="grouped[grp.key]?.length ?? 0"
          class="rounded border border-border bg-card"
        >
          <div class="flex items-center gap-2 border-b border-border px-4 py-2">
            <span class="text-sm font-medium">{{ grp.label }}</span>
            <Badge variant="outline">
              {{ grouped[grp.key]?.length ?? 0 }}
            </Badge>
            <div class="ml-auto flex items-center gap-2">
              <Button
                v-if="grp.key === 'global'"
                variant="outline"
                size="sm"
                @click="openCreateGlobal"
              >
                新建全局挂载
              </Button>
              <Button
                v-else-if="grp.key === 'store'"
                variant="outline"
                size="sm"
                @click="openCreateTeam"
              >
                新建店铺覆盖
              </Button>
            </div>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b border-border text-left text-xs text-muted-foreground">
                  <th class="px-4 py-2">
                    源实体
                  </th>
                  <th class="px-4 py-2">
                    槽位
                  </th>
                  <th class="px-4 py-2">
                    表单
                  </th>
                  <th class="px-4 py-2">
                    版本
                  </th>
                  <th class="px-4 py-2">
                    启用
                  </th>
                  <th class="px-4 py-2">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="m in grouped[grp.key]"
                  :key="m.id"
                  class="border-b border-border last:border-none"
                >
                  <td class="px-4 py-2">
                    {{ sourceName(m) }}
                  </td>
                  <td class="px-4 py-2">
                    {{ slotLabel(m.slot) }}
                  </td>
                  <td class="px-4 py-2">
                    {{ m.schema_name || ('表单#' + m.schema_id) }}
                  </td>
                  <td class="px-4 py-2">
                    v{{ m.version }}
                  </td>
                  <td class="px-4 py-2">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <Switch
                        v-if="m.ref_type === 'global' || m.ref_type === 'store'"
                        :checked="m.enabled"
                        @update:checked="(v: boolean) => toggleEnabled(m, v)"
                      />
                      <Badge
                        v-else
                        :variant="m.enabled ? 'default' : 'secondary'"
                      >
                        {{ m.enabled ? '启用' : '停用' }}
                      </Badge>
                      <Badge
                        v-if="supersededGlobalIds.has(m.id)"
                        variant="outline"
                        class="text-muted-foreground"
                      >
                        已被模板级挂载取代
                      </Badge>
                    </div>
                  </td>
                  <td class="px-4 py-2">
                    <div
                      v-if="m.ref_type === 'global' || m.ref_type === 'store'"
                      class="flex items-center gap-2"
                    >
                      <Button
                        variant="ghost"
                        size="sm"
                        @click="openEdit(m)"
                      >
                        编辑
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        class="text-destructive"
                        @click="deleteMount(m)"
                      >
                        删除
                      </Button>
                    </div>
                    <span
                      v-else
                      class="text-xs text-muted-foreground"
                    >—</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>

      <div
        v-if="mounts.length === 0"
        class="py-12 text-center text-muted-foreground"
      >
        暂无任何挂载记录
      </div>
    </div>

    <!-- 新建 / 编辑 对话框 -->
    <Dialog v-model:open="dialogOpen">
      <DialogContent class="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{{ dialogTitle }}</DialogTitle>
          <DialogDescription class="sr-only">
            {{ dialogTitle }}
          </DialogDescription>
        </DialogHeader>

        <div class="space-y-3 py-2">
          <div class="flex items-center gap-3">
            <Label class="w-20 shrink-0 text-right">槽位</Label>
            <Select
              :model-value="form.slot"
              :disabled="dialogMode === 'edit'"
              @update:model-value="(v: unknown) => onSlotChange(String(v))"
            >
              <SelectTrigger class="flex-1">
                <SelectValue :placeholder="dialogMode === 'edit' ? form.slot : '选择挂载槽位'" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem
                  v-for="s in slotOptions"
                  :key="s"
                  :value="s"
                >
                  {{ slotLabel(s) }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div
            v-if="dialogMode === 'create-team'"
            class="flex items-center gap-3"
          >
            <Label class="w-20 shrink-0 text-right">店铺</Label>
            <Select
              :model-value="form.ref_id ? String(form.ref_id) : ''"
              @update:model-value="(v: unknown) => { form.ref_id = v == null ? null : Number(v) }"
            >
              <SelectTrigger class="flex-1">
                <SelectValue placeholder="选择店铺" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem
                  v-for="s in teamOptions"
                  :key="s.id"
                  :value="String(s.id)"
                >
                  {{ s.name }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div class="flex items-center gap-3">
            <Label class="w-20 shrink-0 text-right">表单</Label>
            <Select
              :model-value="form.schema_id ? String(form.schema_id) : ''"
              @update:model-value="(v: unknown) => onSchemaChange(v == null ? null : Number(v))"
            >
              <SelectTrigger class="flex-1">
                <SelectValue placeholder="选择已发布表单" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem
                  v-for="s in publishedSchemas"
                  :key="s.id"
                  :value="String(s.id)"
                >
                  {{ s.name }}（v{{ s.current_version }}）
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div class="flex items-center gap-3">
            <Label class="w-20 shrink-0 text-right">版本</Label>
            <Select
              :model-value="form.version ? String(form.version) : ''"
              :disabled="!form.schema_id"
              @update:model-value="(v: unknown) => { form.version = v == null ? null : Number(v) }"
            >
              <SelectTrigger class="flex-1">
                <SelectValue :placeholder="form.schema_id ? '选择版本' : '先选表单'" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem
                  v-for="ver in (form.schema_id ? (versionsOf[form.schema_id] || []) : [])"
                  :key="ver.version"
                  :value="String(ver.version)"
                >
                  v{{ ver.version }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div class="flex items-center gap-3">
            <Label class="w-20 shrink-0 text-right">启用</Label>
            <Switch
              :checked="form.enabled"
              @update:checked="(v: boolean) => { form.enabled = v }"
            />
            <span class="text-xs text-muted-foreground">{{ form.enabled ? '启用' : '停用' }}</span>
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="ghost"
            @click="dialogOpen = false"
          >
            取消
          </Button>
          <Button
            :disabled="!canSave"
            @click="saveMount"
          >
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- 删除挂载二次确认（声明式 AlertDialog，禁 window.confirm 原生弹窗） -->
    <AlertDialog v-model:open="deleteMountConfirmOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>确认删除挂载</AlertDialogTitle>
          <AlertDialogDescription>
            确认删除该挂载（{{ pendingMount ? slotLabel(pendingMount.slot) : '' }} / {{ pendingMount?.schema_name || ('#' + pendingMount?.schema_id) }}）？店铺覆盖删除后该店回退全局默认。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction @click="doDeleteMountConfirm">
            确认删除
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';

/** embedded=true 时由父页（表单库）承载，提供「返回表单库」按钮 */
defineProps<{ embedded?: boolean }>();
const emit = defineEmits<{ back: [] }>();

import { toast } from 'vue-sonner';
import { post } from '../api/client';
import PageHeader from '../components/PageHeader.vue';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

/** slot 展示名（canon form_mount_slot 枚举派生） */
const SLOT_LABELS: Record<string, string> = {
  task_complete: '任务完成表单',
  approval_stock: '库存调整审批',
};
function slotLabel(slot: string): string {
  return SLOT_LABELS[slot] || slot;
}

/** 展示分组顺序（canon form_mount_ref_type 派生；approval_form = 全局审批表单挂载，库中真实 ref_type） */
const GROUP_DEFS: Array<{ key: string; label: string }> = [
  { key: 'task_template', label: '任务模板挂载' },
  { key: 'approval_flow', label: '审批流程挂载' },
  { key: 'approval_form', label: '审批表单挂载' },
  { key: 'global', label: '全局默认挂载' },
  { key: 'store', label: '店铺覆盖挂载' },
];

interface MountRow {
  id: number;
  slot: string;
  ref_type: string;
  ref_id: number | null;
  schema_id: number;
  version: number;
  enabled: boolean;
  ordinal: number;
  /** 挂载表单展示名（服务端 list 平铺单键；关系缺失为 null） */
  schema_name?: string | null;
}

const mounts = ref<MountRow[]>([]);
const teamNameMap = ref<Record<string, string>>({});
const templateNameMap = ref<Record<string, string>>({});
const flowNameMap = ref<Record<string, string>>({});
const teamOptions = ref<Array<{ id: number; name: string }>>([]);

const grouped = computed<Record<string, MountRow[]>>(() => {
  const map: Record<string, MountRow[]> = {
    task_template: [],
    approval_flow: [],
    approval_form: [],
    global: [],
    team: [],
  };
  for (const m of mounts.value) {
    const arr = map[m.ref_type] || [];
    arr.push(m);
    map[m.ref_type] = arr;
  }
  return map;
});

/**
 * 由全局默认改为按任务模板变体挂载，旧全局挂载被 seed 有意置停用。
 * 判据：ref_type='global' 且 enabled=false，且同槽位存在任一启用挂载。
 */
const supersededGlobalIds = computed<Set<number>>(() => {
  const set = new Set<number>();
  for (const m of mounts.value) {
    if (m.ref_type !== 'global' || m.enabled) continue;
    if (mounts.value.some((o) => o.slot === m.slot && o.enabled)) set.add(m.id);
  }
  return set;
});

function sourceName(m: MountRow): string {
  const id = m.ref_id == null ? '' : String(m.ref_id);
  if (m.ref_type === 'global') return '全局默认';
  if (m.ref_type === 'store') return teamNameMap.value[id] || `店铺#${id}`;
  if (m.ref_type === 'task_template') return templateNameMap.value[id] || `模板#${id}`;
  if (m.ref_type === 'approval_flow') return flowNameMap.value[id] || `流程#${id}`;
  return id || m.ref_type;
}

// ── 表单 / 版本数据源（global/team 挂载管理用） ──
const publishedSchemas = ref<Array<{ id: number; name: string; current_version: number }>>([]);
const versionsOf = reactive<Record<number, Array<{ version: number; created_at: string | null }>>>({});

const slotOptions = computed(() => Object.keys(SLOT_LABELS));

async function loadVersions(schemaId: number): Promise<void> {
  if (versionsOf[schemaId] && versionsOf[schemaId].length > 0) return;
  try {
    const rows = await post('form_schema.versions', { id: schemaId });
    versionsOf[schemaId] = Array.isArray(rows)
      ? rows.map((r) => ({ version: r.version, created_at: r.created_at ?? null }))
      : [];
  } catch {
    versionsOf[schemaId] = [];
  }
}

async function loadTemplateNames(): Promise<void> {
  const map: Record<string, string> = {};
  // 全局视图（无 team_id，owner 视角） + 各店视图 并集，尽量补齐模板名
  // task.template.list 契约出参为宽袋（Record<string, unknown>[]），此处按本页读取的两键收窄
  const calls: Array<Promise<{ templates?: Array<{ id: number; name: string }> }>> = [
    post<{ templates?: Array<{ id: number; name: string }> }>('task.template.list', {}).catch(() => ({ templates: [] })),
  ];
  for (const sid of Object.keys(teamNameMap.value)) {
    calls.push(post<{ templates?: Array<{ id: number; name: string }> }>('task.template.list', { team_id: Number(sid) }).catch(() => ({ templates: [] })));
  }
  const results = await Promise.all(calls);
  for (const r of results) {
    for (const t of (r.templates || [])) map[String(t.id)] = t.name;
  }
  templateNameMap.value = map;
}

async function load(): Promise<void> {
  try {
    const [mountsRaw, teamsResp, flowsResp, schemasResp] = await Promise.all([
      post('form_mount.list', {}),
      post('team.list', {}).catch(() => ({ teams: [] })),
      post('approval_flow.list', {}).catch(() => []),
      post('form_schema.list', { status: 'published' }).catch(() => []),
    ]);
    mounts.value = Array.isArray(mountsRaw)
      ? mountsRaw.filter((m: unknown) => m && typeof (m as MountRow).id === 'number').map((m) => m as MountRow)
      : [];

    const sMap: Record<string, string> = {};
    const sOpts: Array<{ id: number; name: string }> = [];
    for (const s of teamsResp.teams) {
      sMap[String(s.id)] = s.name;
      sOpts.push({ id: s.id, name: s.name });
    }
    teamNameMap.value = sMap;
    teamOptions.value = sOpts;

    const fMap: Record<string, string> = {};
    for (const f of (Array.isArray(flowsResp) ? flowsResp : [])) fMap[String(f.id)] = f.name;
    flowNameMap.value = fMap;

    publishedSchemas.value = Array.isArray(schemasResp)
      ? schemasResp.map((s: { id: number; name: string; current_version: number | string }) => ({ id: s.id, name: s.name, current_version: Number(s.current_version) }))
      : [];
    await Promise.all(publishedSchemas.value.map((s) => loadVersions(s.id)));

    await loadTemplateNames();
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)));
  }
}

// ── 内联启停（global/team 行） ──
async function toggleEnabled(m: MountRow, v: boolean): Promise<void> {
  try {
    await post('form_mount.save', {
      id: m.id,
      slot: m.slot,
      ref_type: m.ref_type,
      ref_id: m.ref_id,
      schema_id: m.schema_id,
      version: m.version,
      enabled: v,
    });
    m.enabled = v;
    toast.success(v ? '已启用' : '已停用');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
  }
}

// ── 新建 / 编辑 对话框 ──
type DialogMode = 'create-global' | 'create-team' | 'edit';
const dialogOpen = ref(false);
const dialogMode = ref<DialogMode>('create-global');
const editing = ref<MountRow | null>(null);
const form = reactive<{ slot: string; ref_type: string; ref_id: number | null; schema_id: number | null; version: number | null; enabled: boolean }>({
  slot: '',
  ref_type: 'global',
  ref_id: null,
  schema_id: null,
  version: null,
  enabled: true,
});

const dialogTitle = computed(() => {
  if (dialogMode.value === 'edit') return '编辑挂载';
  if (dialogMode.value === 'create-team') return '新建店铺覆盖挂载';
  return '新建全局默认挂载';
});

const canSave = computed(() => {
  if (!form.slot) return false;
  if (!form.schema_id || !form.version) return false;
  if (dialogMode.value === 'create-team' && !form.ref_id) return false;
  return true;
});

function openCreateGlobal(): void {
  dialogMode.value = 'create-global';
  editing.value = null;
  form.slot = '';
  form.ref_type = 'global';
  form.ref_id = null;
  form.schema_id = null;
  form.version = null;
  form.enabled = true;
  dialogOpen.value = true;
}

function openCreateTeam(): void {
  dialogMode.value = 'create-team';
  editing.value = null;
  form.slot = '';
  form.ref_type = 'store';
  form.ref_id = null;
  form.schema_id = null;
  form.version = null;
  form.enabled = true;
  dialogOpen.value = true;
}

function openEdit(m: MountRow): void {
  dialogMode.value = 'edit';
  editing.value = m;
  form.slot = m.slot;
  form.ref_type = m.ref_type;
  form.ref_id = m.ref_id;
  form.schema_id = m.schema_id;
  form.version = m.version;
  form.enabled = m.enabled;
  void loadVersions(m.schema_id);
  dialogOpen.value = true;
}

function onSlotChange(slot: string): void {
  form.slot = slot;
}

async function onSchemaChange(schemaId: number | null): Promise<void> {
  form.schema_id = schemaId;
  form.version = null;
  if (schemaId) {
    await loadVersions(schemaId);
    const vs = versionsOf[schemaId] || [];
    form.version = vs.length ? vs[0]?.version ?? null : null;
  }
}

async function saveMount(): Promise<void> {
  if (!canSave.value) { toast.error('请完整填写槽位 / 表单 / 版本'); return; }
  try {
    const payload: Record<string, unknown> = {
      slot: form.slot,
      ref_type: form.ref_type,
      ref_id: form.ref_type === 'global' ? null : form.ref_id,
      schema_id: form.schema_id,
      version: form.version,
      enabled: form.enabled,
    };
    if (dialogMode.value === 'edit' && editing.value) payload.id = editing.value.id;
    await post('form_mount.save', payload);
    toast.success('已保存');
    dialogOpen.value = false;
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
  }
}

const deleteMountConfirmOpen = ref(false);
const pendingMount = ref<MountRow | null>(null);

function deleteMount(m: MountRow): void {
  pendingMount.value = m;
  deleteMountConfirmOpen.value = true;
}

async function doDeleteMountConfirm(): Promise<void> {
  deleteMountConfirmOpen.value = false;
  const m = pendingMount.value;
  if (!m) return;
  try {
    await post('form_mount.delete', { id: m.id });
    toast.success('已删除');
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
  }
}

onMounted(load);
</script>
