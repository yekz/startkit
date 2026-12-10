<template>
  <div
    v-if="!instanceId"
    class="flex h-full min-h-[320px] items-center justify-center rounded-(--style-card-radius) border bg-card text-sm text-muted-foreground"
  >
    点击左侧任务行查看详情
  </div>
  <div
    v-else-if="loading"
    class="flex h-full min-h-[320px] items-center justify-center rounded-(--style-card-radius) border bg-card"
  >
    <AppLoading />
  </div>
  <div
    v-else-if="!inst"
    class="flex h-full min-h-[320px] items-center justify-center rounded-(--style-card-radius) border bg-card text-sm text-muted-foreground"
  >
    任务不存在或已删除
  </div>
  <div
    v-else
    class="flex max-h-[calc(100vh-140px)] flex-col gap-3 overflow-auto rounded-(--style-card-radius) border bg-card p-(--card-p)"
  >
    <!-- ① 标题行：任务名 + 优先级/状态徽章（对齐小程序主卡四段式） -->
    <div class="border-b border-border pb-2.5">
      <div class="mb-1.5 flex flex-wrap items-center gap-1.5">
        <span class="text-[15px] font-semibold">{{ inst.name }}</span>
        <Badge
          v-if="inst.priority"
          variant="outline"
        >
          {{ priorityText(inst.priority) }}
        </Badge>
        <Badge :variant="statusBadgeVariant(inst)">
          {{ statusTextOf(inst) }}
        </Badge>
        <Badge
          v-if="inst.overdue"
          variant="destructive"
        >
          已逾期
        </Badge>
        <Badge
          v-if="inst.completion_nature === 'overdue'"
          variant="destructive"
        >
          超时完成
        </Badge>
        <Badge
          v-else-if="inst.completion_nature === 'early'"
          variant="outline"
          class="border-orange-300 bg-orange-100 text-orange-700"
        >
          提前完成
        </Badge>
        <Badge
          v-else-if="inst.completion_nature === 'normal' && inst.completed_at"
          variant="outline"
          class="border-green-300 bg-green-100 text-green-700"
        >
          正常完成
        </Badge>
        <Badge
          v-if="inst.mode === 1 || inst.mode === 2"
          variant="outline"
        >
          {{ inst.mode === 1 ? '会签' : '或签' }}
        </Badge>
      </div>
      <!-- ② 协作区：负责人 chips（✓/○）+ 完成进度 -->
      <div
        v-if="assigneeChips.length"
        class="mt-1.5"
      >
        <div class="mb-1 flex items-center justify-between text-xs text-muted-foreground">
          <span>{{ assigneeChips.length }} 名负责人</span>
          <span>{{ doneCount }}/{{ assigneeChips.length }}</span>
        </div>
        <div class="mb-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            class="h-full rounded-full bg-primary transition-all"
            :style="{ width: progressPct + '%' }"
          />
        </div>
        <div class="flex flex-wrap gap-1.5">
          <span
            v-for="(a, idx) in assigneeChips"
            :key="idx"
            class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs"
            :class="a.done ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'"
          >{{ a.done ? '✓' : '○' }} {{ a.name }}</span>
        </div>
      </div>
      <!-- ③ 关键时间/溯源 -->
      <div class="mt-1.5 space-y-0.5 text-xs text-muted-foreground">
        <div>
          截止：{{ formatDateTime(inst.due_at) }}<template v-if="inst.completed_at">
            · 完成于 {{ formatDateTime(inst.completed_at) }}
          </template>
        </div>
        <!-- 〔 平台化删关注（follow）域·乙案〕原行尾还有「· 关注 {{ inst._follower_names.join('、') }}」，
             读的是 `task.list`／`task.detail` 的 `_follower_names` 派生键。关注产品面整域下线后该键
             不再发射（服务端派生腿读的 entity_follows 已 DROP）⇒ 渲染同步摘除，不留半截 UI。 -->
        <div>{{ inst._creator_name || '—' }} 创建于 {{ formatDateTime(inst.created_at) }}</div>
        <div
          v-if="inst.reject_count > 0"
          class="text-destructive"
        >
          已驳回 {{ inst.reject_count }} 次
        </div>
      </div>
    </div>

    <!-- 检查标准 / 备注：rule_text 为实例快照列（模板侧同名列已于  退役），
         仅历史实例有值，新实例恒空 → 区块自动不渲染 -->
    <section v-if="inst.rule_text || inst.note">
      <div class="mb-1 text-sm font-semibold">
        检查标准
      </div>
      <div
        v-if="inst.rule_text"
        class="whitespace-pre-wrap rounded border border-border bg-muted/20 p-2 text-sm"
      >
        {{ inst.rule_text }}
      </div>
      <!-- closed 时 note 已被写成关闭原因（下方「关闭提示」块展示），此处不重复渲染 -->
      <div
        v-if="inst.note && inst.status !== 'closed'"
        class="mt-1 text-xs text-muted-foreground"
      >
        备注：{{ inst.note }}
      </div>
    </section>

    <!-- 升级提示 -->
    <div
      v-if="inst.status === 'escalated'"
      class="rounded border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive"
    >
      该任务已升级超时，需管理端确认完成或打回重做。
    </div>

    <!-- 关闭提示（方案 §3.5）：closed 是业务终态，置此块后不再给提交/核验入口 -->
    <div
      v-if="inst.status === 'closed'"
      class="rounded border border-border bg-muted/40 p-2 text-sm text-muted-foreground"
    >
      <div>该任务已被关闭，无需再提交或核验。</div>
      <div
        v-if="closedInfoText(inst)"
        class="mt-1 text-xs"
      >
        {{ closedInfoText(inst) }}
      </div>
      <div
        v-if="inst.note"
        class="mt-1 text-xs"
      >
        原因：{{ inst.note }}
      </div>
    </div>

    <!-- 〔 平台化删团队组＋排班组〕原「交接内容」只读回显块随交接班域退役删除 -->

    <!-- 完成情况：每位提交人的 task_complete 表单只读回显 -->
    <section v-if="completionGroups.length">
      <div class="mb-1 text-sm font-semibold">
        完成情况
        <span class="ml-1 text-xs font-normal text-muted-foreground">{{ completionGroups.length }} 份已提交</span>
      </div>
      <div
        v-for="g in completionGroups"
        :key="g.key"
        class="mb-2 rounded border border-border bg-muted/10 p-2"
      >
        <div class="mb-1 text-xs font-medium">
          {{ g.submitterName }}<span
            v-if="g.submittedAt"
            class="ml-1.5 font-normal text-muted-foreground"
          >{{ formatDateTime(g.submittedAt) }}</span>
          <span
            v-if="g.aiStatus"
            class="ml-1.5 font-normal"
            :class="g.aiStatus === 'passed' ? 'text-green-600' : (g.aiStatus === 'rejected' ? 'text-destructive' : 'text-muted-foreground')"
          >AI：{{ g.aiStatus === 'passed' ? '通过' : (g.aiStatus === 'rejected' ? '不通过' : g.aiStatus) }}</span>
        </div>
        <div
          v-for="row in g.rows"
          :key="row.field"
          class="flex gap-2 py-0.5 text-sm"
        >
          <span class="w-24 shrink-0 text-xs leading-5 text-muted-foreground">{{ row.title }}</span>
          <span class="min-w-0 flex-1 whitespace-pre-wrap">{{ row.text }}</span>
        </div>
        <div
          v-for="imgGroup in g.imageGroups"
          :key="'imgs-' + imgGroup.field"
          class="mt-1 flex flex-wrap gap-1.5"
        >
          <img
            v-for="(u, ui) in imgGroup.urls"
            :key="ui"
            :src="u"
            class="h-14 w-14 rounded border border-border object-cover"
            alt=""
            @error="onThumbError($event, imgGroup.origUrls[ui])"
          >
        </div>
      </div>
    </section>

    <!-- 核验历史 -->
    <section v-if="verifyHistory.length">
      <div class="mb-1 text-sm font-semibold">
        核验历史
        <span class="ml-1 text-xs font-normal text-muted-foreground">{{ verifyHistory.length }} 次</span>
      </div>
      <div class="space-y-1.5">
        <div
          v-for="(h, hi) in verifyHistory"
          :key="hi"
          class="rounded border border-border p-2 text-sm"
        >
          <div class="flex items-center justify-between">
            <span
              class="text-xs font-medium"
              :class="h.status === 'verified' ? 'text-green-600' : (h.status === 'submitted' ? 'text-orange-600' : 'text-destructive')"
            >{{ (h.manual ? '人工' : '') + verifyStatusText(h) }}</span>
            <span class="text-xs text-muted-foreground">{{ formatDateTime(h.at) }}</span>
          </div>
          <div
            v-if="h.summary"
            class="mt-0.5 text-xs text-muted-foreground"
          >
            {{ h.summary }}
          </div>
          <div
            v-for="(iss, ii) in flattenVerifyIssues(h)"
            :key="ii"
            class="mt-0.5 text-xs"
          >
            <span class="text-destructive">{{ iss.desc }}</span>
            <span
              v-if="iss.suggestion"
              class="ml-1 text-muted-foreground"
            >建议：{{ iss.suggestion }}</span>
          </div>
        </div>
      </div>
    </section>

    <!-- 评论 -->
    <section>
      <div class="mb-1 text-sm font-semibold">
        评论
        <span
          v-if="comments.length"
          class="ml-1 text-xs font-normal text-muted-foreground"
        >{{ comments.length }} 条</span>
      </div>
      <div class="space-y-1.5">
        <div
          v-for="c in comments"
          :key="c.id"
          class="rounded border border-border bg-muted/10 p-2"
        >
          <div class="mb-0.5 flex items-center justify-between text-xs text-muted-foreground">
            <span class="font-medium text-foreground">{{ c.user_name || ('#' + c.user_id) }}</span>
            <span>{{ formatDateTime(c.created_at) }}</span>
          </div>
          <div class="whitespace-pre-wrap text-sm">
            {{ c.content }}
          </div>
        </div>
        <div
          v-if="!comments.length"
          class="text-xs text-muted-foreground"
        >
          暂无评论
        </div>
      </div>
      <div class="mt-2 flex items-center gap-2">
        <Input
          v-model="commentDraft"
          placeholder="写评论，回车发送"
          class="flex-1"
          :disabled="sendingComment"
          @keydown.enter="submitComment"
        />
        <Button
          size="sm"
          variant="outline"
          :disabled="sendingComment || !commentDraft.trim()"
          @click="submitComment"
        >
          发送
        </Button>
      </div>
    </section>

    <!-- 升级处理：task_complete 表单 + 确认完成 / 打回重做 -->
    <section
      v-if="inst.status === 'escalated'"
      class="rounded border border-border p-3"
    >
      <div class="mb-2 text-sm font-semibold">
        完成确认表单（task_complete）
      </div>
      <FormMountPanel
        ref="formPanelRef"
        slots="task_complete"
        :team-id="Number(teamId)"
        ref-type="task_instance"
        :ref-id="Number(instanceId)"
      />
      <div class="mt-3 flex justify-end gap-2">
        <Button
          size="sm"
          variant="outline"
          @click="handleEscalate('reopen')"
        >
          打回重做
        </Button>
        <Button
          size="sm"
          @click="forceDone"
        >
          确认完成
        </Button>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { parseJson } from '@/utils/json';
import { stringValue } from '@/utils/string-value';
// 任务中心右侧详情栏：点击实例行 → task.detail 全量 + 完成情况只读回显。
// 信息集对齐小程序 pages/task-detail（主卡四段 / 检查标准 / 交接内容 / 完成情况 / 核验历史 / 评论）；
// 管理端不渲染提交入口（task_complete 表单提交唯一在小程序端），escalated 处理吸收原 Dialog。
import { nextTick, ref, watch } from 'vue';
import { post } from '@/api/client';
import type { CommentDTO, TaskInstanceWireDTO } from '@app/common';
import { toast } from 'vue-sonner';
import AppLoading from '@/components/AppLoading.vue';
import FormMountPanel from '@/components/FormMountPanel.vue';
import { thumbSrc, onThumbError, resolveAssetUrl } from '@/utils/url';
import type { FormRule } from '@/components/schema-form-types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const props = defineProps<{
  instanceId: number | string | null;
  teamId: number | string | null;
}>();

const emit = defineEmits<{
  /** 详情内发生写操作（escalated 处理/评论）后请求父级刷新列表 */
  (e: 'changed'): void;
}>();

const loading = ref(false);
const inst = ref<TaskInstanceWireDTO | null>(null);
const comments = ref<CommentDTO[]>([]);

const completionGroups = ref<Array<{
  key: string;
  submitterName: string;
  submittedAt: string | null;
  aiStatus: string | null;
  rows: Array<{ field: string; title: string; text: string }>;
  imageGroups: Array<{ field: string; urls: string[]; origUrls: string[] }>;
}>>([]);
/** 核验留痕条目：实例 verify_history 为 JSON 留痕列（契约侧 unknown[]），按本组件真实读取键声明 */
interface VerifyIssue { desc: string; suggestion?: string }
interface VerifyHistoryEntry {
  status?: string;
  manual?: boolean;
  at?: string | null;
  summary?: string | null;
  issues?: VerifyIssue[];
  checkpoint_results?: Array<{ name?: string; passed?: boolean; issues?: VerifyIssue[] } | null>;
}
const verifyHistory = ref<VerifyHistoryEntry[]>([]);
const commentDraft = ref('');
const sendingComment = ref(false);
const formPanelRef = ref<InstanceType<typeof FormMountPanel> | null>(null);

function formatDateTime(t?: string | null): string {
  if (!t) return '—';
  return t.slice(0, 16).replace('T', ' ');
}
const PRIORITY_TEXT: Record<string, string> = { P0: 'P0 紧急', P1: 'P1 高', P2: 'P2 中', P3: 'P3 低' };
function priorityText(p?: string): string {
  return p ? (PRIORITY_TEXT[p] || p) : '';
}
const STATUS_TEXT: Record<string, string> = {
  pending: '待完成', submitted: '待核验', verified: '已完成', completed: '已完成',
  rejected: '已驳回', escalated: '已升级',
  // 已关闭（方案 §3.5）
  closed: '已关闭',
};
function statusTextOf(i: TaskInstanceWireDTO): string {
  return STATUS_TEXT[i.status] || i.status;
}
function statusBadgeVariant(i: TaskInstanceWireDTO): 'success' | 'destructive' | 'secondary' {
  if (i.status === 'verified' || i.status === 'completed') return 'success';
  if (i.status === 'escalated' || i.status === 'rejected') return 'destructive';
  // closed 走 secondary：是「已停」而非失败，不套 destructive
  return 'secondary';
}
/** 关闭提示块的「关闭人 · 关闭时间」行（方案 §3.5；姓名走服务端 _closer_name 派生，缺则降级为 ID） */
function closedInfoText(i: TaskInstanceWireDTO | null): string {
  if (!i || i.status !== 'closed') return '';
  const who = i._closer_name || (i.closed_by != null ? `用户#${i.closed_by}` : '');
  const at = i.closed_at ? i.closed_at.slice(0, 16).replace('T', ' ') : '';
  return [who ? `关闭人 ${who}` : '', at ? `关闭时间 ${at}` : ''].filter(Boolean).join(' · ');
}

// —— 负责人 chips：优先后端派生名（跨店唯一可靠来源），本地兜底仅防灰度期旧响应 ——
const assigneeChips = ref<Array<{ name: string; done: boolean }>>([]);
const doneCount = ref(0);
const progressPct = ref(0);
function buildChips(i: TaskInstanceWireDTO): void {
  const ids: Array<number | string> = Array.isArray(i.assignee_ids) ? i.assignee_ids : [];
  const names: string[] = Array.isArray(i._assignee_names) ? i._assignee_names : [];
  const doneSet = new Set((Array.isArray(i.completed_by) ? i.completed_by : []).map((x: unknown) => String(x)));
  assigneeChips.value = ids.map((id, idx) => ({
    name: names[idx] ?? String(id),
    done: doneSet.has(String(id)),
  }));
  doneCount.value = assigneeChips.value.filter((c) => c.done).length;
  progressPct.value = ids.length ? Math.round((doneCount.value / ids.length) * 100) : 0;
}

function verifyStatusText(h: VerifyHistoryEntry): string {
  if (h.status === 'verified') return '核验通过';
  if (h.status === 'submitted') return '转人工';
  if (h.status === 'escalated') return '升级';
  return '不通过';
}
function flattenVerifyIssues(h: VerifyHistoryEntry): Array<{ desc: string; suggestion?: string }> {
  const out: Array<{ desc: string; suggestion?: string }> = [];
  if (Array.isArray(h.issues)) out.push(...h.issues);
  if (Array.isArray(h.checkpoint_results)) {
    for (const cp of h.checkpoint_results) {
      if (cp && cp.passed === false && Array.isArray(cp.issues)) {
        for (const iss of cp.issues) {
          out.push({ desc: `「${cp.name || ''}」${iss.desc || ''}`, suggestion: iss.suggestion });
        }
      }
    }
  }
  return out.filter((x) => x.desc);
}

// —— 完成情况：task_complete 挂载 rules + 各提交人 submission 只读回显 ——
interface MountWithRules {
  mount: { id: number; slot: string; schema_id: number; version: number; schema_name?: string | null };
  formRules: FormRule[];
}
interface SubmissionRow {
  id: number; slot: string; schema_id: number; schema_version: number;
  content: string; ai_status: string | null; submitted_by: number | null; submitted_at: string | null;
}
function optionLabel(rule: FormRule, v: unknown): string {
  const hit = (rule.options || []).find((o) => String(o.value) === String(v));
  return hit ? hit.label : String(v);
}
/** 表单值 → 可读文本（image 单独走图组；person_select 存 user_id 按提交人映射补名）。 */
function formValueText(rule: FormRule, value: unknown, nameMap: Record<string, string>): { text: string; images: string[] } {
  if (value === null || value === undefined || value === '') return { text: '', images: [] };
  if (rule.type === 'image') {
    const raw = Array.isArray(value) ? value : stringValue(value).split('\n');
    const imgs = raw.map((p) => String(p).trim()).filter(Boolean);
    return { text: '', images: imgs };
  }
  if (Array.isArray(value)) {
    if (rule.type === 'multi_select') return { text: value.map((v) => optionLabel(rule, v)).join('、'), images: [] };
    return { text: value.map((v) => String(v)).join('、'), images: [] };
  }
  if (rule.type === 'single_select') return { text: optionLabel(rule, value), images: [] };
  if (rule.type === 'checklist') {
    const obj = typeof value === 'object' ? value as Record<string, unknown> : {};
    const picked = (rule.items || []).filter((it) => !!obj[it.key]).map((it) => it.title);
    return { text: picked.length ? '✓ ' + picked.join('、') : '', images: [] };
  }
  if (rule.type === 'person_select') {
    const s = stringValue(value);
    return { text: nameMap[s] || s, images: [] };
  }
  return { text: stringValue(value), images: [] };
}

async function loadCompletions(teamId: number, rulesBySchema: Record<number, FormRule[]>): Promise<void> {
  // resolveForRef(task_complete @ task_instance)：服务端已按实例 template_id 回退解析模板级挂载
  const r = await post<{ mounts: MountWithRules[]; submissions: SubmissionRow[] }>(
    'form_submission.resolveForRef',
    { team_id: teamId, slot: 'task_complete', ref_type: 'task_instance', ref_id: props.instanceId },
  ).catch(() => null);
  if (!r || !Array.isArray(r.mounts)) { completionGroups.value = []; return; }
  // 提交人姓名映射：completed_by/_assignee_names 与 id 数组同序（后端 enrich 派生）
  const nameMap: Record<string, string> = {};
  const ids: Array<number | string> = Array.isArray(inst.value?.assignee_ids) ? inst.value.assignee_ids : [];
  const ns: string[] = Array.isArray(inst.value?._assignee_names) ? inst.value._assignee_names : [];
  ids.forEach((id, idx) => { if (ns[idx]) nameMap[String(id)] = ns[idx]; });
  const cids: Array<number | string> = Array.isArray(inst.value?.completed_by) ? inst.value.completed_by : [];
  const cns: string[] = Array.isArray(inst.value?._completed_by_names) ? inst.value._completed_by_names : [];
  cids.forEach((id, idx) => { if (cns[idx]) nameMap[String(id)] = cns[idx]; });

  const groups: typeof completionGroups.value = [];
  for (const s of r.submissions) {
    const mount = r.mounts.find((m) => m.mount.schema_id === s.schema_id && m.mount.version === s.schema_version)
      || r.mounts.find((m) => m.mount.schema_id === s.schema_id);
    const rules = mount?.formRules || rulesBySchema[s.schema_id] || [];
    let content: Record<string, unknown> = {};
    try {
      const parsed = parseJson<unknown>(s.content || '{}', null);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) content = parsed as Record<string, unknown>;
    } catch { /* 脏数据不阻塞回显 */ }
    const rows: Array<{ field: string; title: string; text: string }> = [];
    const imageGroups: Array<{ field: string; urls: string[]; origUrls: string[] }> = [];
    for (const rule of rules) {
      const { text, images } = formValueText(rule, content[rule.field], nameMap);
      if (text) rows.push({ field: rule.field, title: rule.title || rule.field, text });
      // 完成情况图片 = 56px 小图 → sm 档缩略图（thumbSrc 内部含 resolveAssetUrl）；
      // origUrls 供展示位 error 回退切原图（缩略图批兜底链）
      if (images.length) imageGroups.push({
        field: rule.field,
        urls: images.map((u) => thumbSrc(u, 'sm')),
        origUrls: images.map((u) => resolveAssetUrl(u)),
      });
    }
    const keyBy = String(s.submitted_by ?? 'sys');
    groups.push({
      key: `${s.id}`,
      submitterName: nameMap[keyBy] || (s.submitted_by != null ? `#${s.submitted_by}` : '系统'),
      submittedAt: s.submitted_at ?? null,
      aiStatus: s.ai_status ?? null,
      rows,
      imageGroups,
    });
  }
  completionGroups.value = groups;
}

async function loadDetail(): Promise<void> {
  if (!props.instanceId || !props.teamId) { inst.value = null; return; }
  loading.value = true;
  try {
    const d = await post('task.detail', {
      team_id: props.teamId,
      instance_id: props.instanceId,
    });
    inst.value = d.instance;
    comments.value = d.comments;
    verifyHistory.value = Array.isArray(inst.value.verify_history) ? (inst.value.verify_history as VerifyHistoryEntry[]) : [];
    buildChips(inst.value);
    commentDraft.value = '';
    // 完成情况回显（简单任务无挂载 → 空组，不渲染）
    completionGroups.value = [];
    if (inst.value.status !== 'pending' && inst.value.status !== 'rejected') {
      await loadCompletions(Number(props.teamId), {});
    }
    // escalated 表单区在渲染后 resolve
    if (inst.value.status === 'escalated') {
      void nextTick(() => { void formPanelRef.value?.resolve?.(); });
    }
  } catch (e) {
    inst.value = null;
    toast.error(e instanceof Error ? e.message : String(e));
  } finally {
    loading.value = false;
  }
}

async function submitComment(): Promise<void> {
  const content = commentDraft.value.trim();
  if (!content || !props.teamId || !props.instanceId || sendingComment.value) return;
  sendingComment.value = true;
  try {
    await post('task.comment.add', { team_id: props.teamId, instance_id: props.instanceId, content });
    commentDraft.value = '';
    const d = await post('task.detail', { team_id: props.teamId, instance_id: props.instanceId });
    comments.value = d.comments;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
  } finally {
    sendingComment.value = false;
  }
}

async function handleEscalate(action: string): Promise<void> {
  try {
    await post('task.escalate.handle', {
      team_id: Number(inst.value?.team_id ?? props.teamId),
      instance_id: props.instanceId,
      action,
    });
    toast.success(action === 'reopen' ? '已打回重做' : '已确认完成');
    emit('changed');
    await loadDetail();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
  }
}

async function forceDone(): Promise<void> {
  let formContent: Record<string, unknown> | null = null;
  const panel = formPanelRef.value;
  if (panel) {
    if (!panel.validate()) {
      toast.error('请先完成必填表单');
      return;
    }
    const pl = panel.getPayload() as Array<{ slot: string; content: Record<string, unknown> }>;
    if (pl.length > 0) {
      const hasContent = pl.some((p: { content: Record<string, unknown> }) =>
        Object.values(p.content).some((v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0)));
      if (hasContent) formContent = pl[0]?.content ?? null;
    }
  }
  try {
    await post('task.escalate.handle', {
      team_id: Number(inst.value?.team_id ?? props.teamId),
      instance_id: props.instanceId,
      action: 'forceDone',
      form_content: formContent,
    });
    toast.success('已确认完成');
    emit('changed');
    await loadDetail();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
  }
}

watch(
  () => [props.instanceId, props.teamId],
  () => { void loadDetail(); },
  { immediate: true },
);
</script>
