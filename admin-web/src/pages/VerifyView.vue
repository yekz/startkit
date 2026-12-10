<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader
      title="核验中心"
      subtitle="AI 识别失败或存疑的任务在此人工复核；升级任务在此处理"
    />

    <div class="mb-4 rounded-(--style-card-radius) border bg-card p-(--card-p)">
      <div class="mb-3 font-bold">
        待人工核验（AI 失败转人工）
      </div>
      <div
        v-if="!canVerify"
        class="mb-3 text-sm text-muted-foreground"
      >
        人工核验与升级处置需「任务与运营处置」权限（task.manage），当前账号仅可查看。
      </div>
      <div
        v-if="manualList.length === 0"
        class="py-12 text-center text-muted-foreground"
      >
        暂无待核验
      </div>
      <div
        v-for="i in manualList"
        :key="i.id"
        class="flex items-center gap-2.5 border-b border-border py-2.5"
      >
        <div class="grow">
          <b>{{ i.name }}</b>
          <Badge variant="warning">
            待核验
          </Badge>
          <div class="text-muted-foreground">
            责任人 {{ memberName(i.assignee_id) }} · {{ i.due_at }}
          </div>
          <!-- AI 转人工原因在此不渲染：`task.list` 出网白名单（TaskInstanceWireDTO 50 键）不含
               `ai_result`，那列是含 `checkpoint_results` 的 JSON 串、属服务端判定证据。
               要看逐点位原因走 `form_submission.listForRef`（FormSubmissionView 的 buildAiNote）。 -->
        </div>
        <Button
          size="sm"
          variant="outline"
          class="text-success"
          :disabled="!canVerify"
          :title="canVerify ? '' : '需 task.manage 权限'"
          @click="manualVerify(i, true)"
        >
          通过
        </Button>
        <Button
          size="sm"
          variant="outline"
          :disabled="!canVerify"
          :title="canVerify ? '' : '需 task.manage 权限'"
          @click="manualVerify(i, false)"
        >
          驳回
        </Button>
      </div>
    </div>

    <div class="mb-4 rounded-(--style-card-radius) border bg-card p-(--card-p)">
      <div class="mb-3 font-bold">
        升级任务（超时 / 多次驳回）
      </div>
      <div
        v-if="escalatedList.length === 0"
        class="py-12 text-center text-muted-foreground"
      >
        暂无升级
      </div>
      <div
        v-for="i in escalatedList"
        :key="i.id"
        class="flex items-center gap-2.5 border-b border-border py-2.5"
      >
        <div class="grow">
          <b>{{ i.name }}</b>
          <Badge variant="destructive">
            已升级
          </Badge>
          <div class="text-muted-foreground">
            责任人 {{ memberName(i.assignee_id) }} · {{ i.note || '超时未完成' }}
          </div>
        </div>
        <Button
          size="sm"
          :disabled="!canVerify"
          :title="canVerify ? '' : '需 task.manage 权限'"
          @click="handleEscalate(i, 'forceDone')"
        >
          确认完成
        </Button>
        <Button
          size="sm"
          variant="outline"
          :disabled="!canVerify"
          :title="canVerify ? '' : '需 task.manage 权限'"
          @click="handleEscalate(i, 'reopen')"
        >
          打回重做
        </Button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { post } from '../api/client';
import { refreshBadges } from '../teams/badges';
import { auth, toApiTeamScope } from '../teams/auth';
import PageHeader from '../components/PageHeader.vue';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { toast } from 'vue-sonner';
import { fetchByStatus } from '../utils/verify-fetch';
import type { TeamMemberListRowDTO, TaskInstanceWireDTO } from '@app/common';
// 核验权 = task.manage，与后端 task.manualVerify／task.escalate.handle 的 ACTION_META perms 同键
//（见 server/app/api/registry.ts 与 canon.d/data.rbac.yaml：task.manage＝任务与运营处置）。
// 前端判定只管按钮可用性，鉴权仍以后端 requirePerm 为准（utils/perm.ts 约定）。
import { can } from '../utils/perm';

// 核验行＝契约 `task.list` 出网 DTO（批⑳ 收口：原 `VerifyRow extends VerifyInstance`
// 的「宽松骨架＋as 收窄」已随骨架一并撤除，本页读面就是 DTO 的必填键面）。
const manualList = ref<TaskInstanceWireDTO[]>([]);
const escalatedList = ref<TaskInstanceWireDTO[]>([]);
// 成员行单源＝契约 `member.list` 出网 members[]（memberName 按 user_id 反查展示名）
const members = ref<TeamMemberListRowDTO[]>([]);

const canVerify = computed(() => can('task.manage'));

function memberName(id: number | string | null): string | number | null {
  const m = members.value.find((x) => x.user_id === id);
  return m ? m.display_name || m.nickname || id : id;
}

async function load(): Promise<void> {
  if (!auth.currentTeamId) return;
  try {
    // N-11（审计）：核验列表必须服务端按 status 过滤 + verify-fetch 分页拉全
    // ——缺省请求只有 20 条窗口，本地 filter 会漏掉第 21 条起的核验积压。
    // 全店视角（'__all__'）不传 team_id：task.list 是跨店接口（聚合所有可见店）；
    // member.list 走 all:true 聚合——单店分支收到 '__all__' 会 400「无效店铺 ID」
    const [submitted, escalated, mem] = await Promise.all([
      fetchByStatus('submitted'),
      fetchByStatus('escalated'),
      post('member.list', { all: true }),
    ]);
    manualList.value = submitted;
    escalatedList.value = escalated;
    members.value = mem.members;
  } catch (e) {
    console.warn(e);
  }
}

async function manualVerify(i: { id: number | string; status: string; team_id?: number | string }, passed: boolean): Promise<void> {
  if (!canVerify.value) {
    toast.error('当前账号无核验权限（需 task.manage）');
    return;
  }
  try {
    // 全店视角下实例行必带 team_id，优先取行级值（后端按该店 requirePerm）
    await post('task.manualVerify', { team_id: Number(i.team_id) || toApiTeamScope(auth.currentTeamId), instance_id: i.id, passed, note: passed ? '人工核验通过' : '人工核验驳回' });
    await load();
    void refreshBadges();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
  }
}

async function handleEscalate(i: { id: number | string; status: string; team_id?: number | string }, action: string): Promise<void> {
  try {
    await post('task.escalate.handle', { team_id: Number(i.team_id) || toApiTeamScope(auth.currentTeamId), instance_id: i.id, action });
    await load();
    void refreshBadges();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
  }
}

onMounted(load);
</script>
