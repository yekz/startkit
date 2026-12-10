<template>
  <div class="rounded-(--style-card-radius) border bg-card">
    <!-- 卡片表头：序号圆点 + 节点名 + 概要 + 操作（点击切换折叠） -->
    <div
      class="flex cursor-pointer select-none items-center gap-2 px-(--card-p) py-2.5"
      @click="open = !open"
    >
      <span
        :class="circleClass"
        class="flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
      >{{ index + 1 }}</span>
      <span class="min-w-0 flex-1 truncate text-sm font-medium">{{ node.name || '未命名节点' }}</span>
      <span class="hidden shrink-0 rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground md:inline">
        {{ summaryText }}
      </span>
      <span
        v-if="variant === 'branch'"
        class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
      >分支节点</span>
      <span
        v-if="variant === 'cc'"
        class="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground"
      >📋 抄送</span>
      <!-- 操作按钮（stop 阻断折叠切换） -->
      <Button
        variant="ghost"
        size="icon-xs"
        :disabled="!canMoveUp"
        @click.stop="emit('move', -1)"
      >
        ↑
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        :disabled="!canMoveDown"
        @click.stop="emit('move', 1)"
      >
        ↓
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        class="text-destructive"
        @click.stop="emit('remove')"
      >
        ✕
      </Button>
      <ChevronDown
        v-if="open"
        class="h-4 w-4 shrink-0 text-muted-foreground"
      />
      <ChevronRight
        v-else
        class="h-4 w-4 shrink-0 text-muted-foreground"
      />
    </div>

    <!-- 展开：完整编辑表单（原 ApprovalFlowView 节点字段全集） -->
    <div
      v-show="open"
      class="border-t px-(--card-p) pb-(--card-p) pt-3"
    >
      <!-- key -->
      <div class="mb-3 grid gap-3 md:grid-cols-2">
        <div>
          <Label class="mb-1 block text-xs">节点 key（内部标识）</Label>
          <Input
            :model-value="node.key"
            placeholder="如 manager / supervisor"
            @update:model-value="(v) => patch({ key: String(v) })"
          />
        </div>
        <div class="flex items-end pb-1 text-xs text-muted-foreground">
          流程引擎按 key 记录审批进度；同一节点链内应唯一。
        </div>
      </div>

      <!-- approver_type + approver_value -->
      <div class="mb-3 grid gap-3 md:grid-cols-2">
        <div>
          <Label class="mb-1 block text-xs">审批人类型</Label>
          <Select
            :model-value="node.approver_type"
            @update:model-value="onApproverTypeChange"
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem
                v-for="t in APPROVER_TYPES"
                :key="t.value"
                :value="t.value"
              >
                {{ t.label }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div v-if="APPROVER_TYPES_WITH_VALUE.includes(node.approver_type)">
          <Label class="mb-1 block text-xs">{{ approverValueLabel(node.approver_type) }}</Label>
          <!-- role → 下拉 -->
          <Select
            v-if="node.approver_type === 'role'"
            :model-value="String(node.approver_value ?? '')"
            @update:model-value="(v) => patch({ approver_value: String(v) })"
          >
            <SelectTrigger><SelectValue placeholder="选择角色" /></SelectTrigger>
            <SelectContent>
              <SelectItem
                v-for="r in ROLE_OPTIONS"
                :key="r.value"
                :value="r.value"
              >
                {{ r.label }}
              </SelectItem>
            </SelectContent>
          </Select>
          <!-- env_config / form_field → Input -->
          <Input
            v-else-if="node.approver_type !== 'user'"
            :model-value="node.approver_value as string"
            :placeholder="approverValuePlaceholder(node.approver_type)"
            @update:model-value="(v) => patch({ approver_value: String(v) })"
          />
          <!-- user → 用户选择器（P2-4 ：由填数字 ID 升级为下拉搜索全量用户） -->
          <Select
            v-else
            :model-value="String(node.approver_value ?? '')"
            @update:model-value="(v) => patch({ approver_value: String(v) })"
          >
            <SelectTrigger>
              <SelectValue placeholder="选择用户">
                <template #default>
                  {{ approverUserLabel(String(node.approver_value ?? '')) || '选择用户' }}
                </template>
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem
                v-for="u in allUsers()"
                :key="String(u.user_id)"
                :value="String(u.user_id)"
              >
                {{ u.display_name || u.nickname || `用户 ${u.user_id}` }}（#{{ u.user_id }}）
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div
          v-else
          class="md:col-span-2 text-xs text-muted-foreground"
        >
          此类型无需审批人值，由系统动态解析。
        </div>
      </div>

      <!-- fallback_chain -->
      <div class="mb-3">
        <Label class="mb-1 block text-xs">回退链（fallback_chain，审批人解析失败时依次兜底）</Label>
        <div class="flex flex-wrap items-center gap-1.5">
          <span
            v-for="(fb, fi) in (node.fallback_chain || [])"
            :key="fi"
            class="inline-flex items-center gap-1 rounded bg-secondary px-2 py-0.5 text-xs"
          >
            {{ fb }}
            <button
              class="text-muted-foreground hover:text-destructive"
              @click="removeFallback(fi)"
            >×</button>
          </span>
          <Select @update:model-value="(v) => addFallback(String(v))">
            <SelectTrigger class="w-[160px] text-xs">
              <SelectValue placeholder="+ 添加回退" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem
                v-for="r in ROLE_OPTIONS"
                :key="r.value"
                :value="r.value"
              >
                {{ r.label }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <!-- auto_approve_when（抄送节点无审批流转语义，不暴露此配置） -->
      <div
        v-if="variant !== 'cc'"
        class="mb-3 rounded border bg-muted/30 p-3"
      >
        <Collapsible>
          <div class="flex items-center justify-between">
            <Label class="text-xs font-medium">自动通过规则（auto_approve_when）</Label>
            <CollapsibleTrigger as-child>
              <Button
                variant="ghost"
                size="sm"
              >
                {{ node.auto_approve_when ? '编辑 / 清除' : '添加' }}
              </Button>
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent class="mt-3">
            <div v-if="!node.auto_approve_when">
              <div class="text-xs text-muted-foreground">
                未配置。满足条件时当前节点自动通过（无需实际审批人操作）。
              </div>
              <Button
                variant="outline"
                size="sm"
                class="mt-2"
                @click="initAutoApprove"
              >
                + 配置自动通过
              </Button>
            </div>
            <div
              v-else
              class="grid gap-2 md:grid-cols-4"
            >
              <Input
                :model-value="node.auto_approve_when.field"
                class="md:col-span-1"
                placeholder="字段名"
                @update:model-value="(v) => patchAuto({ field: String(v) })"
              />
              <Select
                :model-value="node.auto_approve_when.op"
                @update:model-value="(v) => patchAuto({ op: String(v) as ConditionOp })"
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem
                    v-for="o in AUTO_OPS"
                    :key="o"
                    :value="o"
                  >
                    {{ o }}
                  </SelectItem>
                </SelectContent>
              </Select>
              <Input
                v-if="!node.auto_approve_when.value_from"
                :model-value="node.auto_approve_when.value as any"
                placeholder="值（支持数字/字符串）"
                @update:model-value="(v) => patchAuto({ value: v })"
              />
              <Input
                v-else
                :model-value="node.auto_approve_when.value_from"
                placeholder="从关联对象取（如 team.owner_id）"
                @update:model-value="(v) => patchAuto({ value_from: String(v) })"
              />
              <div class="flex items-center gap-2">
                <Checkbox
                  :checked="!!node.auto_approve_when.value_from"
                  @update:checked="onValueFromToggle"
                />
                <span class="text-xs">从关联对象取（value_from）</span>
                <Button
                  variant="ghost"
                  size="sm"
                  class="ml-auto text-destructive"
                  @click="clearAutoApprove"
                >
                  清除
                </Button>
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </div>

      <!-- skip_when_no_approver（抄送节点后端静默跳过，不暴露此开关） -->
      <div
        v-if="variant !== 'cc'"
        class="flex items-center gap-2"
      >
        <Switch
          :checked="!!node.skip_when_no_approver"
          @update:checked="(v) => patch({ skip_when_no_approver: v === true })"
        />
        <span class="text-xs text-muted-foreground">无审批人时自动跳过（skip_when_no_approver）</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { ChevronDown, ChevronRight } from '@lucide/vue';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import type { ApproverType, AutoApproveRule, ConditionOp, FlowNode } from './types';
import { APPROVER_TYPES_WITH_VALUE, CONDITION_OPS } from './types';
import { allUsers, loadUsers, userName } from '../../teams/users';

const props = defineProps<{
  node: FlowNode;
  index: number;
  /** main=主审批链（primary）；branch=分支链（muted）；cc=抄送节点（secondary, 无审批流转语义） */
  variant?: 'main' | 'branch' | 'cc';
  canMoveUp?: boolean;
  canMoveDown?: boolean;
}>();

const emit = defineEmits<{
  (e: 'change' | 'remove'): void;
  (e: 'move', dir: -1 | 1): void;
  (e: 'update:node', v: FlowNode): void;
}>();

// 改为受控更新——产出新的 node 对象交给父级替换，组件内不写 props.node。
// 直接赋值 prop 属性（如 props.node.key = …）会触发 vue/no-mutating-props（error 级）。
function patch(p: Partial<FlowNode>): void {
  emit('update:node', { ...props.node, ...p });
  emit('change');
}

/** auto_approve_when 子对象更新（调用方确保该对象已存在） */
function patchAuto(p: Partial<AutoApproveRule>): void {
  const cur = props.node.auto_approve_when;
  if (!cur) return;
  patch({ auto_approve_when: { ...cur, ...p } });
}

// P2-4：首次渲染且用户列表为空时加载（审批人选择器数据源）
if (!allUsers().length) loadUsers().catch(() => {});

/** user 类型审批人值的显示名（供 SelectValue 展示已选项） */
function approverUserLabel(uid: string): string {
  if (!uid) return '';
  const n = userName(uid);
  return n || `用户 ${uid}`;
}

const open = ref(true); // 默认展开（保留既有编辑效率；可折叠为流程图概要态）

const circleClass = computed(() => {
  if (props.variant === 'branch') return 'bg-muted text-muted-foreground'
  if (props.variant === 'cc') return 'bg-secondary text-secondary-foreground'
  return 'bg-primary/10 text-primary'
});

const APPROVER_TYPES: { value: ApproverType; label: string }[] = [
  { value: 'role', label: '角色（manager/owner/主管）' },
  { value: 'user', label: '指定用户（按 ID）' },
  { value: 'self_select', label: '发起人自选' },
  { value: 'supervisor', label: '区域主管（动态解析）' },
  { value: 'form_field', label: '表单字段取值' },
  { value: 'initiator', label: '发起人自己' },
  { value: 'env_config', label: '环境变量 / 全局配置' },
];

const ROLE_OPTIONS = [
  { value: 'manager', label: '店长（manager）' },
  { value: 'owner', label: '老板（owner）' },
];

/** auto_approve_when 操作符：与引擎 evaluateCondition 全量对齐（eq/ne/gt/lt/gte/lte/in/regex） */
const AUTO_OPS = CONDITION_OPS;

function approverValueLabel(type: string): string {
  switch (type) {
    case 'role': return '选择角色';
    case 'user': return '用户 ID';
    case 'form_field': return '表单字段名';
    case 'env_config': return '环境变量名';
    default: return '审批人值';
  }
}

function approverValuePlaceholder(type: string): string {
  switch (type) {
    case 'user': return '用户 ID';
    case 'form_field': return '如 to_user_id';
    case 'env_config': return '如 FINANCE_APPROVER_OPENID';
    default: return '';
  }
}

const summaryText = computed(() => {
  const n = props.node;
  const ccPrefix = props.variant === 'cc' ? '📋 ' : '';
  const typeLabel = APPROVER_TYPES.find((t) => t.value === n.approver_type)?.label || n.approver_type;
  const valueStr = n.approver_value != null ? `：${String(n.approver_value)}` : '';
  const fbs = n.fallback_chain?.length ? ` · 回退[${n.fallback_chain.join(',')}]` : '';
  const auto = n.auto_approve_when?.field && props.variant !== 'cc' ? ' · 自动通过' : '';
  return `${ccPrefix}${typeLabel}${valueStr}${fbs}${auto}`;
});

function onApproverTypeChange(v: unknown): void {
  const type = String(v) as ApproverType;
  // 无需 value 的类型：清空遗留 approver_value，避免脏数据
  const approver_value = APPROVER_TYPES_WITH_VALUE.includes(type) ? props.node.approver_value : null;
  patch({ approver_type: type, approver_value });
}

function initAutoApprove(): void {
  patch({ auto_approve_when: { field: '', op: 'eq' } });
}

function clearAutoApprove(): void {
  patch({ auto_approve_when: null });
}

/** 「从关联对象取」开关：开 → 清 value 并置空 value_from；关 → 清 value_from（回到手填 value） */
function onValueFromToggle(v: unknown): void {
  if (v === true) patchAuto({ value_from: '', value: undefined });
  else patchAuto({ value_from: undefined });
}

function addFallback(fb: string): void {
  const chain = props.node.fallback_chain || [];
  if (chain.includes(fb)) return;
  patch({ fallback_chain: [...chain, fb] });
}

function removeFallback(fi: number): void {
  patch({ fallback_chain: (props.node.fallback_chain || []).filter((_, i) => i !== fi) });
}
</script>
