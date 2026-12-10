<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader
      title="审批流程管理"
      subtitle="统一审批引擎 · 可视化编辑各业务类型的审批流程定义。全局默认作用于所有店铺；店铺自定义可覆盖。"
    />

    <!-- 类型候选单源＝approval.registry：注册表为空＝无可配置的业务类型，整页给空态陈述句 -->
    <div
      v-if="registryQuery.isLoading.value"
      class="py-12 text-center text-muted-foreground"
    >
      <AppLoading />
    </div>

    <div
      v-else-if="!kindList.length"
      class="py-12 text-center text-muted-foreground text-sm"
    >
      暂无可审单据类型
    </div>

    <template v-else>
      <!-- 顶部作用域选择 -->
      <div class="mb-4 flex flex-wrap items-center gap-(--gap-md)">
        <div class="flex items-center gap-2">
          <span class="text-sm text-muted-foreground">作用域：</span>
          <Select
            :model-value="scopeTeamId == null ? 'global' : String(scopeTeamId)"
            @update:model-value="(v) => onScopeChange(v as string)"
          >
            <SelectTrigger class="w-[220px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="global">
                🌐 全局默认
              </SelectItem>
              <SelectItem
                v-for="s in teams"
                :key="s.id"
                :value="String(s.id)"
              >
                {{ s.name }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div class="ml-auto flex items-center gap-(--gap-base)">
          <Button
            variant="outline"
            size="sm"
            :disabled="!currentFlow"
            @click="onRevertGlobal"
          >
            回退到全局默认
          </Button>
          <Button
            v-if="!isCustomFlow && !loadingFlow && currentFlow"
            variant="outline"
            size="sm"
            @click="onCreateCustom"
          >
            创建店铺自定义
          </Button>
        </div>
      </div>

      <div
        v-if="loadingFlow"
        class="py-12 text-center text-muted-foreground"
      >
        <AppLoading />
      </div>

      <div
        v-else-if="!currentFlow"
        class="py-12 text-center text-muted-foreground"
      >
        当前作用域暂无流程定义，先切到全局默认查看预置流程。
      </div>

      <template v-else>
        <!-- 业务类型 Tabs（候选＝approval.registry 注册表快照） -->
        <Tabs
          :model-value="currentTab"
          @update:model-value="(v) => selectedKind = String(v)"
        >
          <TabsList class="mb-4 flex-wrap">
            <TabsTrigger
              v-for="k in kindList"
              :key="k.kind"
              :value="k.kind"
            >
              {{ k.label }}
            </TabsTrigger>
          </TabsList>

          <TabsContent :value="currentTab">
            <!-- 流程头部信息 -->
            <div class="mb-4 flex flex-wrap items-center gap-(--gap-md) rounded-(--style-card-radius) border bg-card p-(--card-p)">
              <div class="flex-1">
                <div class="text-[15px] font-semibold">
                  {{ currentKindLabel }}
                  <Badge
                    v-if="isCustomFlow"
                    variant="secondary"
                    class="ml-2"
                  >
                    店铺自定义
                  </Badge>
                  <Badge
                    v-else
                    class="ml-2"
                  >
                    全局默认
                  </Badge>
                  <Badge
                    v-if="currentFlow && !currentFlow.is_active"
                    variant="destructive"
                    class="ml-2"
                  >
                    已停用
                  </Badge>
                </div>
                <div class="mt-0.5 text-xs text-muted-foreground">
                  版本 v{{ currentFlow?.version ?? 1 }} · {{ currentFlow?.team_id == null ? '全局' : (teams.find(s => s.id === currentFlow?.team_id)?.name || `店铺 ${currentFlow?.team_id}`) }}
                </div>
              </div>
              <Button
                :disabled="!dirty || saving"
                @click="onSave"
              >
                <span v-if="saving">保存中…</span>
                <span v-else>保存修改</span>
              </Button>
            </div>

            <!-- 主审批链 -->
            <div class="mb-6">
              <div class="mb-2 flex items-center justify-between">
                <div class="text-sm font-medium">
                  审批链（nodes）
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  @click="addNode"
                >
                  + 新增节点
                </Button>
              </div>

              <div
                v-if="definition.nodes.length === 0"
                class="rounded-(--style-card-radius) border border-dashed p-6 text-center text-sm text-muted-foreground"
              >
                暂无审批节点，点击上方「+ 新增节点」添加
              </div>

              <template
                v-for="(node, idx) in definition.nodes"
                :key="idx"
              >
                <FlowNodeCard
                  :node="node"
                  :index="idx"
                  variant="main"
                  :can-move-up="idx > 0"
                  :can-move-down="idx < definition.nodes.length - 1"
                  @change="markDirty"
                  @update:node="(v) => { definition.nodes[idx] = v; }"
                  @remove="removeNode(idx)"
                  @move="(dir) => moveNode(idx, dir)"
                />
                <div
                  v-if="idx < definition.nodes.length - 1"
                  class="ml-3.5 h-3 w-px bg-border"
                />
              </template>
            </div>

            <!-- 条件分支编辑区（P0-2）：命中分支即替换主链；全未命中走主链 -->
            <FlowBranchEditor
              :branches="definition.branches || []"
              @change="markDirty"
              @update:branches="(v) => { definition.branches = v; }"
            />

            <!-- P2-3 抄送节点编辑区 -->
            <div class="mb-6">
              <div class="mb-2 flex items-center justify-between">
                <div class="text-sm font-medium">
                  抄送节点（cc_nodes）
                  <span class="ml-1 text-xs font-normal text-muted-foreground">
                    · 审批单创建时自动通知抄送人；抄送人无审批权限、不阻塞流程
                  </span>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  @click="addCcNode"
                >
                  + 新增抄送
                </Button>
              </div>

              <div
                v-if="!definition.cc_nodes?.length"
                class="rounded-(--style-card-radius) border border-dashed p-6 text-center text-sm text-muted-foreground"
              >
                暂无抄送节点。审批单默认不抄送任何人。点击「+ 新增抄送」添加抄送人。
              </div>

              <template
                v-for="(node, idx) in (definition.cc_nodes || [])"
                :key="idx"
              >
                <FlowNodeCard
                  :node="node"
                  :index="idx"
                  variant="cc"
                  :can-move-up="idx > 0"
                  :can-move-down="idx < (definition.cc_nodes?.length || 1) - 1"
                  @change="markDirty"
                  @update:node="(v) => { if (definition.cc_nodes) definition.cc_nodes[idx] = v; }"
                  @remove="removeCcNode(idx)"
                  @move="(dir) => moveCcNode(idx, dir)"
                />
                <div
                  v-if="idx < (definition.cc_nodes?.length || 1) - 1"
                  class="ml-3.5 h-3 w-px bg-border"
                />
              </template>
            </div>

            <!-- 挂载表单（审批单创建时需填写的表单；slot = approval_<业务类型>） -->
            <div class="mb-6 rounded-(--style-card-radius) border bg-card p-(--card-p)">
              <div class="mb-2 text-sm font-medium">
                挂载表单
                <span class="ml-1 text-xs font-normal text-muted-foreground">
                  · 审批单创建时随单填写已挂载表单（待办表格、交接留痕等）
                </span>
              </div>

              <!-- 已挂载表单展示 -->
              <div class="mb-3 flex flex-wrap items-center gap-1.5 text-xs">
                <span class="text-muted-foreground">当前已挂载：</span>
                <template v-if="currentMounts.length">
                  <span
                    v-for="m in currentMounts"
                    :key="m.id"
                    class="inline-flex flex-wrap items-center gap-1.5 rounded border border-border bg-muted/20 px-2 py-1"
                  >
                    <span>{{ m.schema_name || ('#' + m.schema_id) }} · v{{ m.version }}</span>
                    <span :class="m.enabled ? 'text-success' : 'text-muted-foreground'">
                      {{ m.enabled ? '启用' : '停用' }}
                    </span>
                    <Select
                      :model-value="mountVersionsDraft[m.id] || m.version"
                      @update:model-value="(v: unknown) => { mountVersionsDraft[m.id] = String(v); }"
                    >
                      <SelectTrigger class="w-[78px] px-2 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem
                          v-for="ver in versionsFor(m.schema_id)"
                          :key="ver.version"
                          :value="ver.version"
                        >v{{ ver.version }}</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      size="xs"
                      variant="outline"
                      @click="updateMountVersion(m)"
                    >更新版本</Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      class="px-1 text-destructive"
                      @click="unmount(m)"
                    >取消挂载</Button>
                  </span>
                </template>
                <span
                  v-else
                  class="text-muted-foreground"
                >未挂载</span>
              </div>

              <!-- 挂表单控件 -->
              <div class="flex flex-wrap items-center gap-1.5 text-xs">
                <span class="text-muted-foreground">挂表单：</span>
                <Select
                  :model-value="mountDraft.schema_id"
                  @update:model-value="(v: unknown) => onSchemaChange(v)"
                >
                  <SelectTrigger class="w-[200px] text-xs">
                    <SelectValue placeholder="选表单" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem
                      v-for="s in publishedSchemas"
                      :key="s.id"
                      :value="s.id"
                    >
                      {{ s.name }}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <Select
                  :model-value="mountDraft.version"
                  :disabled="!mountDraft.schema_id"
                  @update:model-value="(v: unknown) => { mountDraft.version = Number(v); }"
                >
                  <SelectTrigger class="w-[92px] text-xs">
                    <SelectValue placeholder="版本" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem
                      v-for="ver in versionsFor(mountDraft.schema_id)"
                      :key="ver.version"
                      :value="ver.version"
                    >
                      v{{ ver.version }}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  variant="outline"
                  class="px-2"
                  :disabled="!mountDraft.schema_id || !mountDraft.version"
                  @click="mountForm"
                >
                  挂载
                </Button>
              </div>
            </div>

            <!-- defaults 开关 -->
            <div class="mb-6 rounded-(--style-card-radius) border bg-card p-(--card-p)">
              <div class="mb-2 text-sm font-medium">
                流程默认行为（defaults）
              </div>
              <div class="grid gap-3 md:grid-cols-2">
                <div class="flex items-center gap-2">
                  <Switch
                    :checked="!!definition.defaults?.allow_self_select"
                    @update:checked="(v) => { ensureDefaults(); definition.defaults!.allow_self_select = v === true; markDirty(); }"
                  />
                  <span class="text-xs">允许发起人自选审批人（allow_self_select）</span>
                </div>
                <div class="flex items-center gap-2">
                  <Switch
                    :checked="!!definition.defaults?.allow_withdraw_resubmit"
                    @update:checked="(v) => { ensureDefaults(); definition.defaults!.allow_withdraw_resubmit = v === true; markDirty(); }"
                  />
                  <span class="text-xs">允许撤回后重新提交（allow_withdraw_resubmit）</span>
                </div>
              </div>
            </div>

            <!-- 原始 JSON 预览 -->
            <Collapsible>
              <CollapsibleTrigger as-child>
                <Button
                  variant="ghost"
                  size="sm"
                  class="mb-2 text-xs"
                >
                  查看原始 FlowDefinition JSON
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <pre class="max-h-[300px] overflow-auto rounded border bg-muted p-3 text-xs">{{ JSON.stringify(definition, null, 2) }}</pre>
              </CollapsibleContent>
            </Collapsible>
          </TabsContent>
        </Tabs>
      </template>
    </template>

    <!-- 取消挂载二次确认（声明式 AlertDialog，禁 window.confirm 原生弹窗） -->
    <AlertDialog v-model:open="unmountConfirmOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>确认取消挂载</AlertDialogTitle>
          <AlertDialogDescription>
            确认取消挂载「{{ pendingMount?.schema_name || '#' + pendingMount?.schema_id }}」（v{{ pendingMount?.version }}）？
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction @click="doUnmountConfirm">
            确认取消挂载
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>

<script setup lang="ts">
import { parseJson } from '@/utils/json';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { toast } from 'vue-sonner';
import { useQuery } from '@tanstack/vue-query';
import { post } from '../api/client';
import type { ApprovalKindConfigDTO } from '@app/common';
import { logger } from '../utils/logger';
import { qk } from '../utils/query-key';
import AppLoading from '../components/AppLoading.vue';
import PageHeader from '../components/PageHeader.vue';
import FlowBranchEditor from '../components/approval/FlowBranchEditor.vue';
import FlowNodeCard from '../components/approval/FlowNodeCard.vue';
import type { FlowDef as ApprovalFlowDef, BranchRule } from '../components/approval/types';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

// ── 类型定义 ──────────────────────────────────────────
// 节点/定义/分支类型统一收口到 components/approval/types.ts（与后端 schema 白名单对齐），
// 页面仅做别名，避免编辑器与主链/分支三处类型漂移。

interface ApprovalFlowRow {
  id: number;
  team_id: number | null;
  business_type: string;
  name: string;
  version: number;
  is_active: number;
  definition: string;
  parsedDefinition?: ApprovalFlowDef;
}

interface TeamInfo { id: number; name: string; }

// ── 常量 ──────────────────────────────────────────────

// 业务类型候选单源＝approval.registry（canon 审批注册表快照）；页面不持有 kind 白名单副本。
const registryQuery = useQuery({
  queryKey: qk('approval.registry'),
  queryFn: () => post('approval.registry', {}),
  staleTime: 300_000,
  throwOnError: false,
});
const kindList = computed<ApprovalKindConfigDTO[]>(() => registryQuery.data.value || []);

// ── 状态 ──────────────────────────────────────────────

const teams = ref<TeamInfo[]>([]);
const flows = ref<ApprovalFlowRow[]>([]);
const loadingFlow = ref(false);
const saving = ref(false);
const dirty = ref(false);

const scopeTeamId = ref<number | null>(null); // null = 全局默认
const selectedKind = ref('');
const currentTab = computed(() => selectedKind.value || kindList.value[0]?.kind || '');
const currentKindLabel = computed(() =>
  kindList.value.find(k => k.kind === currentTab.value)?.label || currentTab.value,
);

// 当前正在编辑的 flow row
const currentFlow = computed<ApprovalFlowRow | undefined>(() => {
  return flows.value.find(
    f => f.business_type === currentTab.value &&
         f.team_id === scopeTeamId.value &&
         f.is_active,
  );
});

const isCustomFlow = computed(() => !!currentFlow.value && currentFlow.value.team_id != null);

// 编辑中的 definition（reactive，改动自动 markDirty）
const definition = reactive<ApprovalFlowDef>({
  nodes: [],
  branches: [],
  defaults: {},
  cc_nodes: [],
});

// ── 加载逻辑 ──────────────────────────────────────────

async function loadTeams(): Promise<void> {
  try {
    const r = await post<{ teams: TeamInfo[] }>('team.list', {});
    teams.value = r.teams;
  } catch (e) {
    logger.warn('team.list 失败', e);
    teams.value = [];
  }
}

async function loadFlows(): Promise<void> {
  loadingFlow.value = true;
  try {
    const data: Record<string, unknown> = {};
    if (scopeTeamId.value != null) data.team_id = scopeTeamId.value;
    const rows = await post<ApprovalFlowRow[]>('approval_flow.list', data);
    flows.value = rows;
  } catch (e) {
    logger.warn('approval_flow.list 失败', e);
    flows.value = [];
    toast.error((e instanceof Error ? e.message : String(e)) || '加载流程失败');
  } finally {
    loadingFlow.value = false;
  }
}

// 当 currentFlow 变化时，把 parsedDefinition 载入 definition reactive
watch(currentFlow, (row) => {
  if (!row) {
    definition.nodes = [];
    definition.branches = [];
    definition.defaults = {};
    definition.cc_nodes = [];
    dirty.value = false;
    return;
  }
  const parsed = row.parsedDefinition ?? safeParseDef(row.definition);
  definition.nodes = parsed.nodes.map(n => ({ ...n }));
  // branches 恒为数组（编辑器内为空数组也可操作；保存时过滤空分支）
  definition.branches = parsed.branches ? structuredClone(parsed.branches) : [];
  definition.defaults = parsed.defaults ? { ...parsed.defaults } : {};
  // cc_nodes 同主链：空数组也保持可编辑态（variant='cc' FlowNodeCard）
  definition.cc_nodes = parsed.cc_nodes ? (parsed.cc_nodes.map((n) => ({ ...n }))) : [];
  dirty.value = false;
}, { immediate: true });

function safeParseDef(raw: string | ApprovalFlowDef | null | undefined): ApprovalFlowDef {
  if (!raw) return { nodes: [] };
  if (typeof raw === 'object') return raw;
  return parseJson<ApprovalFlowDef>(raw, { nodes: [] });
}

// ── 作用域切换 ────────────────────────────────────────

function onScopeChange(val: string): void {
  scopeTeamId.value = val === 'global' ? null : Number(val);
  void loadFlows();
}

// ── 节点操作 ──────────────────────────────────────────

function markDirty(): void { dirty.value = true; }

function ensureDefaults(): void {
  if (!definition.defaults) definition.defaults = {};
}

function addNode(): void {
  definition.nodes.push({
    key: `node_${definition.nodes.length + 1}`,
    name: `审批节点 ${definition.nodes.length + 1}`,
    approver_type: 'role',
    approver_value: 'manager',
    fallback_chain: [],
  });
  markDirty();
}

function removeNode(idx: number): void {
  definition.nodes.splice(idx, 1);
  markDirty();
}

function moveNode(idx: number, dir: number): void {
  const newIdx = idx + dir;
  if (newIdx < 0 || newIdx >= definition.nodes.length) return;
  const item = definition.nodes[idx];
  if (!item) return;
  definition.nodes.splice(idx, 1);
  definition.nodes.splice(newIdx, 0, item);
  markDirty();
}

// ── P2-3 抄送节点（cc_nodes）操作 ────────────────────

function addCcNode(): void {
  if (!definition.cc_nodes) definition.cc_nodes = [];
  definition.cc_nodes.push({
    key: `cc_node_${definition.cc_nodes.length + 1}`,
    name: `抄送 ${definition.cc_nodes.length + 1}`,
    approver_type: 'role',
    approver_value: 'owner',
    fallback_chain: [],
  });
  markDirty();
}

function removeCcNode(idx: number): void {
  definition.cc_nodes?.splice(idx, 1);
  markDirty();
}

function moveCcNode(idx: number, dir: number): void {
  const list = definition.cc_nodes;
  if (!list) return;
  const newIdx = idx + dir;
  if (newIdx < 0 || newIdx >= list.length) return;
  const item = list[idx];
  if (!item) return;
  list.splice(idx, 1);
  list.splice(newIdx, 0, item);
  markDirty();
}

// ── 审批流挂载表单（form_mount，slot = approval_<business_type>） ──

interface ApprovalFlowMount {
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

const allMounts = ref<ApprovalFlowMount[]>([]);
const publishedSchemas = ref<Array<{ id: number; name: string; current_version: number }>>([]);
const versionsOf = reactive<Record<number, Array<{ version: number; created_at: string | null }>>>({});
// 「挂表单」草稿（slot 由当前 tab 固定，单份即可）
const mountDraft = reactive<{ schema_id: number | null; version: number | null }>({ schema_id: null, version: null });
// 每挂载「更新版本」选择（key=挂载 id）
const mountVersionsDraft = reactive<Record<number, string>>({});

const mountSlot = computed(() => 'approval_' + currentTab.value);

/** 当前流程已挂载（tab/作用域切换时随 currentFlow.id 自动重算展示） */
const currentMounts = computed<ApprovalFlowMount[]>(() => {
  const fid = currentFlow.value?.id;
  if (fid == null) return [];
  return allMounts.value.filter(
    m => m.ref_type === 'approval_flow' && String(m.ref_id) === String(fid),
  );
});

function versionsFor(schemaId: number | null | undefined): Array<{ version: number; created_at: string | null }> {
  return schemaId ? versionsOf[schemaId] || [] : [];
}

function resetMountDraft(): void {
  mountDraft.schema_id = null;
  mountDraft.version = null;
}

// tab/作用域切换：清空挂表单草稿并刷新挂载配置（非 immediate，规避定义前 TDZ）
watch([currentTab, scopeTeamId], () => {
  resetMountDraft();
  void loadMountConfig();
});

async function loadVersions(schemaId: number): Promise<void> {
  if (versionsOf[schemaId] && versionsOf[schemaId].length > 0) return;
  try {
    const rows = await post('form_schema.versions', { id: schemaId });
    versionsOf[schemaId] = Array.isArray(rows)
      ? rows.map(r => ({ version: r.version, created_at: r.created_at ?? null }))
      : [];
  } catch {
    versionsOf[schemaId] = [];
  }
}

/** 并行拉 挂载全量 + 已发布表单 + 各表单版本（owner 视角，与 team 无关） */
async function loadMountConfig(): Promise<void> {
  try {
    const [allT, schemas] = await Promise.all([
      post('form_mount.list', {}),
      post('form_schema.list', { status: 'published' }),
    ]);
    allMounts.value = Array.isArray(allT)
      ? allT.filter((m: unknown) => m && typeof (m as ApprovalFlowMount).id === 'number').map((m) => m as ApprovalFlowMount)
      : [];
    publishedSchemas.value = Array.isArray(schemas)
      ? schemas.map((s: { id: number; name: string; current_version: number | string }) => ({ id: s.id, name: s.name, current_version: Number(s.current_version) }))
      : [];
    await Promise.all(publishedSchemas.value.map(s => loadVersions(s.id)));
  } catch (e) {
    logger.warn('加载挂载表单配置失败', e);
  }
}

function onSchemaChange(v: unknown): void {
  const sid = Number(v);
  mountDraft.schema_id = Number.isInteger(sid) && sid > 0 ? sid : null;
  const vs = mountDraft.schema_id ? versionsOf[mountDraft.schema_id] || [] : [];
  mountDraft.version = vs.length ? vs[0]?.version ?? null : null;
  if (mountDraft.schema_id) void loadVersions(mountDraft.schema_id);
}

async function mountForm(): Promise<void> {
  const flow = currentFlow.value;
  if (!flow || !mountDraft.schema_id || !mountDraft.version) {
    toast.error('请先选表单和版本');
    return;
  }
  try {
    await post('form_mount.save', {
      slot: mountSlot.value,
      ref_type: 'approval_flow',
      ref_id: flow.id,
      schema_id: mountDraft.schema_id,
      version: mountDraft.version,
      enabled: true,
    });
    toast.success('已挂载');
    resetMountDraft();
    await loadMountConfig();
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)) || '挂载失败');
  }
}

async function updateMountVersion(m: ApprovalFlowMount): Promise<void> {
  const v = Number(mountVersionsDraft[m.id] ?? m.version);
  if (!Number.isInteger(v) || v < 1) return;
  try {
    await post('form_mount.save', {
      id: m.id,
      slot: m.slot,
      ref_type: 'approval_flow',
      ref_id: Number(m.ref_id),
      schema_id: m.schema_id,
      version: v,
      enabled: true,
    });
    toast.success('已更新版本');
    await loadMountConfig();
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)) || '更新版本失败');
  }
}

const unmountConfirmOpen = ref(false);
const pendingMount = ref<ApprovalFlowMount | null>(null);

function unmount(m: ApprovalFlowMount): void {
  pendingMount.value = m;
  unmountConfirmOpen.value = true;
}

async function doUnmountConfirm(): Promise<void> {
  unmountConfirmOpen.value = false;
  const m = pendingMount.value;
  if (!m) return;
  try {
    await post('form_mount.delete', { id: m.id });
    toast.success('已取消挂载');
    await loadMountConfig();
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)) || '取消挂载失败');
  }
}

// ── 保存 / 创建自定义 / 回退 ──────────────────────────

async function onSave(): Promise<void> {
  if (!currentFlow.value) return;
  saving.value = true;
  try {
    const toSave: ApprovalFlowDef = {
      nodes: definition.nodes.map(n => ({ ...n })),
    };
    // branches：过滤空条件/空节点链的分支 + in 值归一化为数组（P0-2）
    const branches = normalizeBranches(definition.branches || []);
    if (branches.length) toSave.branches = branches;
    else if (definition.branches?.length) toSave.branches = [];
    if (definition.defaults && Object.keys(definition.defaults).length) toSave.defaults = { ...definition.defaults };
    // cc_nodes：空数组不写入（后端兼容无 cc_nodes），非空时完整回写
    if (definition.cc_nodes?.length) toSave.cc_nodes = definition.cc_nodes.map(n => ({ ...n }));
    toSave.version = (currentFlow.value.parsedDefinition?.version ?? 1) + 1;

    await post('approval_flow.update', {
      id: currentFlow.value.id,
      definition: toSave,
    });

    toast.success('流程已保存');
    dirty.value = false;
    await loadFlows();
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)) || '保存失败');
  } finally {
    saving.value = false;
  }
}

/** 保存前归一化 branches：剔空分支 + op=in 的 value 文本转数组（非法 JSON 中断保存） */
function normalizeBranches(branches: BranchRule[]): BranchRule[] {
  const out: BranchRule[] = [];
  for (const br of branches) {
    const field = br.condition.field.trim();
    if (!field || !Array.isArray(br.branch_nodes) || br.branch_nodes.length === 0) continue;
    const c = { ...br.condition };
    if (c.op === 'in' && typeof c.value === 'string' && c.value.trim()) {
      try {
        const arr = parseJson<unknown>(c.value, null);
        if (!Array.isArray(arr)) throw new Error('需为数组');
        c.value = arr;
      } catch {
        toast.error(`分支「${field}」in 的值必须是 JSON 数组，如 ["a","b"]`);
        throw new Error('in 值非法');
      }
    }
    out.push({ condition: c, branch_nodes: br.branch_nodes.map(n => ({ ...n })) });
  }
  return out;
}

async function onCreateCustom(): Promise<void> {
  if (scopeTeamId.value == null) {
    toast.error('请先选择一个店铺作用域');
    return;
  }
  try {
    await post('approval_flow.create_custom', {
      team_id: scopeTeamId.value,
      business_type: currentTab.value,
    });
    toast.success('已创建店铺自定义流程');
    await loadFlows();
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)) || '创建自定义失败');
  }
}

async function onRevertGlobal(): Promise<void> {
  if (!currentFlow.value || !isCustomFlow.value) {
    toast.info('当前已是全局默认流程');
    return;
  }
  if (!confirm('确定将此店铺自定义流程回退到全局默认？当前自定义配置将失效。')) return;
  try {
    await post('approval_flow.reset_to_global', { id: currentFlow.value.id });
    toast.success('已回退到全局默认');
    await loadFlows();
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)) || '回退失败');
  }
}

// ── 初始化 ────────────────────────────────────────────

onMounted(async () => {
  await loadTeams();
  await Promise.all([loadFlows(), loadMountConfig()]);
});
</script>
