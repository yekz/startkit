<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader
      title="月度审计看板"
      subtitle="按自然月审计人效与合规：任务 / 运营。任务归属月 = 应完成时间（due_at）所在月。"
    >
      <template #action>
        <div class="flex flex-wrap items-center gap-(--gap-base)">
          <Select v-model="teamId">
            <SelectTrigger class="w-[180px]">
              <SelectValue placeholder="选择店铺" />
            </SelectTrigger>
            <SelectContent>
              <!-- 默认选中「全部店铺」：后端 audit.monthly all=true 按可见店聚合。 -->
              <SelectItem :value="ALL_TEAMS">
                全部店铺
              </SelectItem>
              <SelectItem
                v-for="s in auth.teams"
                :key="String(s.id)"
                :value="String(s.id)"
              >
                {{ s.name }}
              </SelectItem>
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="sm"
            @click="stepMonth(-1)"
          >
            ◀ 上月
          </Button>
          <Input
            v-model="month"
            class="w-[140px]"
            placeholder="YYYY-MM"
          />
          <Button
            variant="outline"
            size="sm"
            @click="stepMonth(1)"
          >
            下月 ▶
          </Button>
        </div>
      </template>
    </PageHeader>

    <!-- 告警条：对账异常 / 扫描截断（不静默吞数据缺口） -->
    <div
      v-for="w in report?.warnings || []"
      :key="w"
      class="mb-3 rounded-(--style-card-radius) border border-destructive bg-destructive/5 p-(--card-p) text-sm text-destructive"
    >
      {{ w }}
    </div>

    <div
      v-if="auditMonthlyQuery.isLoading.value"
      class="py-12 text-center text-muted-foreground"
    >
      <AppLoading />
    </div>

    <template v-else-if="report">
      <!-- KPI 卡片（operations 段恒返回） -->
      <div class="mb-4 grid grid-cols-2 gap-(--gap-md) md:grid-cols-5">
        <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
          <div class="text-[26px] font-bold leading-tight">
            {{ ops.member_count }}
          </div>
          <div class="mt-1 text-[13px] text-muted-foreground">
            在职成员
          </div>
        </div>
        <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
          <div class="text-[26px] font-bold leading-tight">
            {{ pct(tasks?.team.completion_rate) }}
          </div>
          <div class="mt-1 text-[13px] text-muted-foreground">
            任务完成率
          </div>
        </div>
        <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
          <div class="text-[26px] font-bold leading-tight text-destructive">
            {{ ops.task_rejected_count }}
          </div>
          <div class="mt-1 text-[13px] text-muted-foreground">
            任务驳回次数
          </div>
        </div>
        <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
          <div class="text-[26px] font-bold leading-tight text-destructive">
            {{ ops.task_escalated_count }}
          </div>
          <div class="mt-1 text-[13px] text-muted-foreground">
            升级任务数
          </div>
        </div>
        <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
          <div
            class="text-[26px] font-bold leading-tight"
            :class="ops.anomaly_total ? 'text-destructive' : ''"
          >
            {{ ops.anomaly_total }}
          </div>
          <div class="mt-1 text-[13px] text-muted-foreground">
            异常合计
          </div>
        </div>
      </div>

      <Tabs v-model="tab">
        <TabsList>
          <TabsTrigger value="taskUser">
            任务·个人
          </TabsTrigger>
          <TabsTrigger value="taskTeam">
            任务·店铺
          </TabsTrigger>
          <TabsTrigger value="ops">
            运营
          </TabsTrigger>
        </TabsList>

        <!-- ── 任务·个人 ── -->
        <TabsContent value="taskUser">
          <SectionTitle
            text="个人完成情况"
            tip="按 assignee_ids 展开：多责任人任务每人各计一次。超时率 = 超时完成数 / 完成数。"
          />
          <div class="overflow-x-auto rounded-(--style-card-radius) border bg-card">
            <table class="w-full text-sm">
              <thead class="border-b text-muted-foreground">
                <tr>
                  <th class="p-2 text-left">
                    姓名
                  </th>
                  <th class="p-2 text-right">
                    分配
                  </th>
                  <th class="p-2 text-right">
                    完成
                  </th>
                  <th class="p-2 text-right">
                    完成率
                  </th>
                  <th class="p-2 text-right">
                    待核验
                  </th>
                  <th class="p-2 text-right">
                    超时
                  </th>
                  <th class="p-2 text-right">
                    超时率
                  </th>
                  <th class="p-2 text-right">
                    驳回
                  </th>
                  <th class="p-2 text-right">
                    提前完成
                  </th>
                  <th class="p-2 text-right">
                    会签
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="r in tasks?.by_user || []"
                  :key="r.user_id"
                  class="border-b last:border-0"
                >
                  <td class="p-2">
                    {{ r.user_name }}
                  </td>
                  <td class="p-2 text-right">
                    {{ r.assigned }}
                  </td>
                  <td class="p-2 text-right">
                    {{ r.completed }}
                  </td>
                  <td class="p-2 text-right">
                    {{ pct(r.completion_rate) }}
                  </td>
                  <td class="p-2 text-right">
                    {{ r.pending_verify }}
                  </td>
                  <td class="p-2 text-right">
                    {{ r.overdue_completed }}
                  </td>
                  <td
                    class="p-2 text-right"
                    :class="(r.overdue_rate ?? 0) > 0 ? 'text-destructive' : ''"
                  >
                    {{ pct(r.overdue_rate) }}
                  </td>
                  <td
                    class="p-2 text-right"
                    :class="r.rejected_times ? 'text-destructive' : ''"
                  >
                    {{ r.rejected_times }}
                  </td>
                  <td class="p-2 text-right">
                    {{ r.early_completed }}
                  </td>
                  <td class="p-2 text-right">
                    {{ r.countersign_assigned }}
                  </td>
                </tr>
                <tr v-if="!(tasks?.by_user || []).length">
                  <td
                    colspan="10"
                    class="p-6 text-center text-muted-foreground"
                  >
                    本月暂无任务数据
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </TabsContent>

        <!-- ── 任务·店铺 ── -->
        <TabsContent value="taskTeam">
          <div class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)">
            <SectionTitle
              text="会签 vs 或签"
              tip="会签需全部负责人签署方计完成；或签任一人完成即计。"
            />
            <div
              ref="modeChartRef"
              class="h-[240px] w-full"
            />
          </div>
          <SectionTitle
            text="店铺汇总"
            tip="归属月 = due_at 所在月。无截止时间的任务单列，不进完成率。"
          />
          <div class="overflow-x-auto rounded-(--style-card-radius) border bg-card">
            <table class="w-full text-sm">
              <thead class="border-b text-muted-foreground">
                <tr>
                  <th class="p-2 text-left">
                    模式
                  </th>
                  <th class="p-2 text-right">
                    总数
                  </th>
                  <th class="p-2 text-right">
                    完成
                  </th>
                  <th class="p-2 text-right">
                    完成率
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="m in tasks?.team.by_mode || []"
                  :key="m.mode"
                  class="border-b last:border-0"
                >
                  <td class="p-2">
                    {{ m.mode_label }}
                  </td>
                  <td class="p-2 text-right">
                    {{ m.total }}
                  </td>
                  <td class="p-2 text-right">
                    {{ m.completed }}
                  </td>
                  <td class="p-2 text-right">
                    {{ pct(m.completion_rate) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div class="mt-4 grid grid-cols-2 gap-(--gap-md) md:grid-cols-6">
            <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
              <div class="text-[22px] font-bold leading-tight">
                {{ tasks?.team.total ?? 0 }}
              </div>
              <div class="mt-1 text-[13px] text-muted-foreground">
                任务总数
              </div>
            </div>
            <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
              <div class="text-[22px] font-bold leading-tight">
                {{ tasks?.team.pending_verify ?? 0 }}
              </div>
              <div class="mt-1 text-[13px] text-muted-foreground">
                待核验
              </div>
            </div>
            <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
              <div class="text-[22px] font-bold leading-tight text-destructive">
                {{ tasks?.team.escalated ?? 0 }}
              </div>
              <div class="mt-1 text-[13px] text-muted-foreground">
                已升级
              </div>
            </div>
            <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
              <div class="text-[22px] font-bold leading-tight text-destructive">
                {{ tasks?.team.rejected_tasks ?? 0 }}
              </div>
              <div class="mt-1 text-[13px] text-muted-foreground">
                驳回过的任务
              </div>
            </div>
            <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
              <div class="text-[22px] font-bold leading-tight">
                {{ tasks?.team.early_completed ?? 0 }}
              </div>
              <div class="mt-1 text-[13px] text-muted-foreground">
                提前完成
              </div>
            </div>
            <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
              <div class="text-[22px] font-bold leading-tight">
                {{ tasks?.team.no_due_at ?? 0 }}
              </div>
              <div class="mt-1 text-[13px] text-muted-foreground">
                无截止时间
              </div>
            </div>
          </div>
          <div class="mt-2 text-xs text-muted-foreground">
            平均超时时长：{{ tasks?.team.avg_overdue_hours == null ? '—' : `${tasks.team.avg_overdue_hours} 小时` }}
          </div>

          <div class="mt-4" />
          <SectionTitle
            text="优先级分布"
            tip="按优先级分组，观察任务结构是否合理。"
          />
          <div class="overflow-x-auto rounded-(--style-card-radius) border bg-card">
            <table class="w-full text-sm">
              <thead class="border-b text-muted-foreground">
                <tr>
                  <th class="p-2 text-left">
                    优先级
                  </th>
                  <th class="p-2 text-right">
                    总数
                  </th>
                  <th class="p-2 text-right">
                    完成
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="p in tasks?.team.by_priority || []"
                  :key="p.priority"
                  class="border-b last:border-0"
                >
                  <td class="p-2">
                    {{ p.priority }}
                  </td>
                  <td class="p-2 text-right">
                    {{ p.total }}
                  </td>
                  <td class="p-2 text-right">
                    {{ p.completed }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </TabsContent>

        <!-- ── 运营 ── -->
        <TabsContent value="ops">
          <div class="mb-4 grid grid-cols-2 gap-(--gap-md) md:grid-cols-4">
            <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
              <div class="text-[22px] font-bold leading-tight">
                {{ ops.member_count }}
              </div>
              <div class="mt-1 text-[13px] text-muted-foreground">
                在职成员
              </div>
            </div>
            <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
              <div
                class="text-[22px] font-bold leading-tight"
                :class="ops.anomaly_total ? 'text-destructive' : ''"
              >
                {{ ops.anomaly_total }}
              </div>
              <div class="mt-1 text-[13px] text-muted-foreground">
                异常合计（升级任务）
              </div>
            </div>
            <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
              <div class="text-[22px] font-bold leading-tight text-destructive">
                {{ ops.task_rejected_count }}
              </div>
              <div class="mt-1 text-[13px] text-muted-foreground">
                任务驳回次数
              </div>
            </div>
            <div class="rounded-(--style-card-radius) border bg-card p-[18px]">
              <div class="text-[22px] font-bold leading-tight text-destructive">
                {{ ops.task_escalated_count }}
              </div>
              <div class="mt-1 text-[13px] text-muted-foreground">
                升级任务数
              </div>
            </div>
          </div>

          <div class="mt-3 text-xs text-muted-foreground">
            数据生成于 {{ report.generated_at }}（东八区）· 实时聚合，未缓存
          </div>
        </TabsContent>
      </Tabs>
    </template>

    <div
      v-else
      class="py-12 text-center text-muted-foreground"
    >
      暂无数据
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useQuery } from '@tanstack/vue-query';
import { post } from '../api/client';
import { auth, isAllTeamsScope, ALL_TEAMS } from '../teams/auth';
import { logger } from '../utils/logger';
import { qk } from '../utils/query-key';
import { useQueryTab } from '../utils/query-tab';
import AppLoading from '../components/AppLoading.vue';
import PageHeader from '../components/PageHeader.vue';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import SectionTitle from '../components/SectionTitle.vue';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

echarts.use([BarChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer]);

/** 行结构（与服务端 AuditMonthlyService 契约一一对应） */
interface TaskUserRow {
  user_id: number; user_name: string; assigned: number; completed: number;
  completion_rate: number | null; pending_verify: number; overdue_completed: number;
  overdue_rate: number | null; rejected_times: number; early_completed: number;
  countersign_assigned: number;
}
interface MonthlyReport {
  month: string; team_id: number; team_scope?: 'single' | 'all'; generated_at: string; truncated: boolean; warnings: string[];
  operations: {
    member_count: number; anomaly_total: number;
    task_rejected_count: number; task_escalated_count: number; truncated: boolean;
  } | null;
  tasks: {
    month: string;
    by_user: TaskUserRow[];
    team: {
      total: number; completed: number; completion_rate: number | null; pending_verify: number;
      escalated: number; early_completed: number; rejected_tasks: number; avg_overdue_hours: number | null;
      no_due_at: number;
      by_mode: Array<{ mode: number; mode_label: string; total: number; completed: number; completion_rate: number | null }>;
      by_priority: Array<{ priority: string; total: number; completed: number }>;
    };
    cross_check: { completed_in_month: number };
    truncated: boolean;
  } | null;
}

// tab ↔ URL 双向锚点（切 tab 写回 ?tab=xxx，刷新停留原 tab）
const AUDIT_TABS = ['taskUser', 'taskTeam', 'ops'] as const;
const tab = useQueryTab({ valid: AUDIT_TABS, default: 'taskUser' });
// 默认「全部店铺」
const teamId = ref<string>(ALL_TEAMS);
const month = ref(currentMonth());

const modeChartRef = ref<HTMLElement | null>(null);
const charts: echarts.ECharts[] = [];

const auditMonthlyQuery = useQuery<MonthlyReport | null>({
  queryKey: computed(() => qk('audit.monthly', {
    team_id: isAllTeamsScope(teamId.value) ? 'all' : Number(teamId.value),
    month: month.value,
  })),
  queryFn: async () => {
    // 全部店铺 → all=true（后端按可见店白名单聚合）；单店 → team_id
    if (isAllTeamsScope(teamId.value)) {
      return post<MonthlyReport>('audit.monthly', { all: true, month: month.value });
    }
    if (!teamId.value) return null;
    return post<MonthlyReport>('audit.monthly', {
      team_id: Number(teamId.value),
      month: month.value,
    });
  },
  throwOnError: false,
});

const report = computed<MonthlyReport | null>(() => auditMonthlyQuery.data.value ?? null);

const tasks = computed(() => report.value?.tasks ?? null);
const ops = computed(() => report.value?.operations ?? {
  member_count: 0, anomaly_total: 0, task_rejected_count: 0, task_escalated_count: 0, truncated: false,
});

function currentMonth(): string {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 7);
}

/** 比率渲染：null → —（区分"无数据"与"零异常"，禁渲染 0%） */
function pct(v: number | null | undefined): string {
  return v == null ? '—' : `${v}%`;
}

function stepMonth(delta: number): void {
  const [y, m] = month.value.split('-').map(Number);
  if (y === undefined || m === undefined) return;
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  month.value = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

watch(report, () => { void nextTick(() => { renderCharts(); }); });
watch(() => auditMonthlyQuery.error.value, (err) => {
  if (err) logger.warn('audit.monthly 失败', err);
});

/** C1-10 修复范式：图表色读 CSS token（var() 惰性解析），禁硬编码品牌红 */
function themeTokens(): Record<string, string> {
  const css = getComputedStyle(document.documentElement);
  const t = (name: string, fallback: string): string => css.getPropertyValue(name).trim() || fallback;
  return {
    text: t('--text-secondary', '#5c6474'),
    line: t('--border', '#dde3ec'),
    brand: t('--brand', '#3b82f6'),
  };
}

function mountChart(el: HTMLElement | null, option: Record<string, unknown>): void {
  if (!el) return;
  const chart = echarts.init(el);
  charts.push(chart);
  chart.setOption(option);
}

function renderCharts(): void {
  charts.forEach((c) => { c.dispose(); });
  charts.length = 0;
  const theme = themeTokens();

  // 会签 vs 或签完成率
  const modes = tasks.value?.team.by_mode ?? [];
  if (modes.length) {
    mountChart(modeChartRef.value, {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: { bottom: 0, textStyle: { color: theme.text } },
      grid: { left: 48, right: 24, top: 12, bottom: 40 },
      xAxis: { type: 'category', data: modes.map((m) => m.mode_label), axisLine: { lineStyle: { color: theme.line } } },
      yAxis: { type: 'value', max: 100, splitLine: { lineStyle: { color: theme.line } } },
      series: [
        { name: '总数', type: 'bar', data: modes.map((m) => m.total), itemStyle: { color: theme.line } },
        { name: '完成率%', type: 'bar', data: modes.map((m) => m.completion_rate ?? 0), itemStyle: { color: theme.brand } },
      ],
    });
  }
}

watch(tab, () => { void nextTick(() => { renderCharts(); }); });

onBeforeUnmount(() => { charts.forEach((c) => { c.dispose(); }); });
</script>
