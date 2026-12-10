<template>
  <div class="mb-6">
    <div class="mb-2 flex items-center justify-between">
      <div class="text-sm font-medium">
        条件分支（branches）
        <span class="ml-1 text-xs font-normal text-muted-foreground">
          命中即走分支链（替换主链）；未命中任何分支时走上方主审批链
        </span>
      </div>
      <Button
        variant="outline"
        size="sm"
        @click="addBranch"
      >
        + 添加条件分支
      </Button>
    </div>

    <div
      v-if="branches.length === 0"
      class="rounded-(--style-card-radius) border border-dashed p-6 text-center text-sm text-muted-foreground"
    >
      暂无条件分支。例如：请假天数 days > 1 时需区域主管复核，可在此配置条件分支。
    </div>

    <div
      v-for="(br, bi) in branches"
      :key="bi"
      class="mb-3 rounded-(--style-card-radius) border border-dashed bg-card/50 p-3"
    >
      <!-- 分支头：条件表达式 + 删除 -->
      <div class="flex items-start gap-2">
        <FlowConditionEditor
          :expr="br.condition"
          @change="emit('change')"
          @update:expr="(v) => onConditionChange(bi, v)"
        />
        <Button
          variant="ghost"
          size="sm"
          class="text-destructive"
          @click="removeBranch(bi)"
        >
          删除分支
        </Button>
      </div>

      <!-- 分支节点链（variant=branch 复用 FlowNodeCard） -->
      <div class="mt-3">
        <div class="mb-2 text-xs text-muted-foreground">
          <span class="mr-1 rounded bg-muted px-1.5 py-0.5 text-[10px]">命中</span>
          以上条件时，走以下审批链（替换主链）：
        </div>
        <div
          v-if="br.branch_nodes.length === 0"
          class="mb-3 rounded border border-dashed p-4 text-center text-xs text-muted-foreground"
        >
          该分支暂无审批节点，点击下方「+ 添加分支节点」
        </div>
        <template
          v-for="(n, ni) in br.branch_nodes"
          :key="ni"
        >
          <FlowNodeCard
            :node="n"
            :index="ni"
            variant="branch"
            :can-move-up="ni > 0"
            :can-move-down="ni < br.branch_nodes.length - 1"
            @change="emit('change')"
            @update:node="(v) => onNodeChange(bi, ni, v)"
            @remove="removeBranchNode(bi, ni)"
            @move="(dir) => moveBranchNode(bi, ni, dir)"
          />
          <div
            v-if="ni < br.branch_nodes.length - 1"
            class="ml-3 h-3 w-px bg-border"
          />
        </template>
        <Button
          variant="outline"
          size="sm"
          class="mt-2"
          @click="addBranchNode(bi)"
        >
          + 添加分支节点
        </Button>
      </div>
    </div>

    <!-- 说明条 -->
    <div
      v-if="branches.length"
      class="rounded bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
    >
      判断顺序：从上到下逐条匹配分支条件，命中即采用该分支链并停止。全部未命中则走上方主审批链。
      条件字段为申请单字段，如 leave: days / type，stock: transfer_out。
    </div>
  </div>
</template>

<script setup lang="ts">
import { Button } from '@/components/ui/button';
import FlowConditionEditor from './FlowConditionEditor.vue';
import FlowNodeCard from './FlowNodeCard.vue';
import type { BranchRule, ConditionExpr, FlowNode } from './types';

const props = defineProps<{ branches: BranchRule[] }>();
const emit = defineEmits<{
  (e: 'change'): void
  (e: 'update:branches', v: BranchRule[]): void
}>();

// 改为受控更新——整体产出新的 branches 数组交给父级替换。
// 直接 push/splice props.branches 会触发 vue/no-mutating-props（error 级）。
function setBranches(next: BranchRule[]): void {
  emit('update:branches', next);
  emit('change');
}

/** 替换第 bi 条分支（保留其余引用不变） */
function patchBranch(bi: number, patch: (b: BranchRule) => BranchRule): void {
  setBranches(props.branches.map((b, i) => (i === bi ? patch(b) : b)));
}

function onConditionChange(bi: number, v: ConditionExpr): void {
  patchBranch(bi, (b) => ({ ...b, condition: v }));
}

function onNodeChange(bi: number, ni: number, v: FlowNode): void {
  patchBranch(bi, (b) => ({
    ...b,
    branch_nodes: b.branch_nodes.map((n, j) => (j === ni ? v : n)),
  }));
}

function removeBranchNode(bi: number, ni: number): void {
  patchBranch(bi, (b) => ({
    ...b,
    branch_nodes: b.branch_nodes.filter((_, j) => j !== ni),
  }));
}

function addBranch(): void {
  setBranches([
    ...props.branches,
    { condition: { field: '', op: 'gt', value: '' }, branch_nodes: [] },
  ]);
}

function removeBranch(bi: number): void {
  setBranches(props.branches.filter((_, i) => i !== bi));
}

function addBranchNode(bi: number): void {
  patchBranch(bi, (b) => ({
    ...b,
    branch_nodes: [...b.branch_nodes, blankNode(b.branch_nodes.length)],
  }));
}

function moveBranchNode(bi: number, idx: number, dir: -1 | 1): void {
  const branch = props.branches[bi];
  if (!branch) return;
  const list = branch.branch_nodes;
  const newIdx = idx + dir;
  if (newIdx < 0 || newIdx >= list.length) return;
  const next = [...list];
  const [item] = next.splice(idx, 1);
  if (!item) return;
  next.splice(newIdx, 0, item);
  patchBranch(bi, (b) => ({ ...b, branch_nodes: next }));
}

function blankNode(seq: number): FlowNode {
  return {
    key: `branch_node_${Date.now()}_${seq}`,
    name: `分支节点 ${seq + 1}`,
    approver_type: 'role',
    approver_value: 'manager',
    fallback_chain: [],
  };
}
</script>
