<template>
  <div :class="props.embedded ? '' : 'p-(--page-p) md:p-(--page-p-lg)'">
    <PageHeader
      v-if="!props.embedded"
      title="审计日志"
    >
      <template #subtitle>
        <template v-if="allTeamMode">
          已选择「全部店铺」——展示全部店铺审计日志；
        </template>操作留痕、仅供老板，含服务端异常 / 越权 / 前端 JS 错误 / 告警
      </template>
    </PageHeader>

    <div class="mb-4 flex flex-wrap items-center gap-(--gap-base)">
      <Input
        v-model="action"
        placeholder="操作类型"
        class="w-[160px]"
      />
      <Input
        v-model="userId"
        placeholder="操作人"
        class="w-[160px]"
      />
      <Input
        v-model="dateFrom"
        placeholder="起始日期"
        class="w-[140px]"
      />
      <Input
        v-model="dateTo"
        placeholder="结束日期"
        class="w-[140px]"
      />
      <Select v-model="result">
        <SelectTrigger class="w-[120px]">
          <SelectValue placeholder="结果" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem
            v-for="opt in resultOptions"
            :key="opt.value"
            :value="opt.value"
          >
            {{ opt.label }}
          </SelectItem>
        </SelectContent>
      </Select>
      <Button
        @click="page = 1"
      >
        筛选
      </Button>
      <Button
        variant="outline"
        @click="exportCsv"
      >
        导出 CSV
      </Button>
    </div>

    <div
      v-if="auditQuery.isLoading.value"
      class="py-12 text-center text-muted-foreground"
    >
      <AppLoading />
    </div>
    <template v-else>
      <div class="border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead
                v-for="c in columns"
                :key="c.colKey"
                class="whitespace-nowrap"
              >
                {{ c.title }}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow
              v-for="row in logs"
              :key="row.id"
            >
              <TableCell class="whitespace-nowrap">
                <RelativeTime :time="row.created_at" />
              </TableCell>
              <TableCell>
                <UserBadge :user-id="row.user_id || ''" />
              </TableCell>
              <TableCell class="whitespace-nowrap">
                {{ auditActionText(row.action) }}
              </TableCell>
              <TableCell>{{ teamName(row.team_id) }}</TableCell>
              <TableCell>{{ dictText(TARGET_TYPE_MAP, row.target_type) }}</TableCell>
              <TableCell class="font-mono">
                {{ row.target_id }}
              </TableCell>
            </TableRow>
            <TableRow v-if="!logs.length">
              <TableCell
                colspan="6"
                class="h-24 text-center text-muted-foreground"
              >
                暂无日志
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
      <div
        v-if="total > 0"
        class="mt-3 flex items-center justify-between gap-(--gap-base) text-sm text-muted-foreground"
      >
        <span class="shrink-0 whitespace-nowrap">共 {{ total }} 条 · 仅展示最近 12 个月</span>
        <Pagination
          :total="total"
          :page="page"
          :items-per-page="pageSize"
          @update:page="page = $event"
        >
          <template #default="{ page: cur, pageCount }">
            <PaginationList class="flex items-center gap-1">
              <PaginationFirst
                :disabled="cur <= 1"
                @click="page = 1"
              />
              <PaginationPrevious
                :disabled="cur <= 1"
                @click="page = Math.max(1, cur - 1)"
              />
              <template
                v-for="(item, i) in pageItems(cur)"
                :key="i"
              >
                <PaginationItem
                  v-if="item.type === 'page'"
                  :value="item.value"
                  :is-active="item.isActive"
                  @click="page = item.value"
                >
                  {{ item.value }}
                </PaginationItem>
                <PaginationEllipsis
                  v-else
                  :index="i"
                />
              </template>
              <PaginationNext
                :disabled="cur >= pageCount"
                @click="page = Math.min(pageCount, cur + 1)"
              />
              <PaginationLast
                :disabled="cur >= pageCount"
                @click="page = pageCount"
              />
            </PaginationList>
          </template>
        </Pagination>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ embedded?: boolean }>();
import { computed, onMounted, ref } from 'vue';
import { useQuery } from '@tanstack/vue-query';
import { post } from '../api/client';
import type { AuditLogInfo, TeamInfo } from '../api/types';
import { auth, isAllTeamsScope, toApiTeamScope } from '../teams/auth';
import { dictText, auditActionText, TARGET_TYPE_MAP } from '../utils/dict';
import RelativeTime from '../components/RelativeTime.vue';
import UserBadge from '../components/UserBadge.vue';
import { loadUsers } from '../teams/users';
import { logger } from '../utils/logger';
import { qk } from '../utils/query-key';
import AppLoading from '../components/AppLoading.vue';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Pagination, PaginationEllipsis, PaginationFirst, PaginationItem, PaginationLast, PaginationNext, PaginationPrevious } from '@/components/ui/pagination';
import { PaginationList } from 'reka-ui';

const allTeamMode = computed(() => isAllTeamsScope(auth.currentTeamId));

const page = ref(1);
const pageSize = ref(20);

const action = ref('');
const userId = ref('');
const dateFrom = ref('');
const dateTo = ref('');
const result = ref('');

const resultOptions = [
  { label: '已通过', value: 'approved' },
  { label: '已驳回', value: 'rejected' },
  { label: '新增', value: 'created' },
  { label: '更新', value: 'updated' },
  { label: '删除', value: 'deleted' },
];

const teams = ref<TeamInfo[]>([]);

interface AuditListResult {
  logs: AuditLogInfo[];
  total: number;
}

const auditQuery = useQuery<AuditListResult>({
  queryKey: computed(() => qk('audit.list', {
    team_id: toApiTeamScope(auth.currentTeamId),
    page: page.value,
    page_size: pageSize.value,
    action: action.value || undefined,
    user_id: userId.value || undefined,
    date_from: dateFrom.value || undefined,
    date_to: dateTo.value || undefined,
    result: result.value || undefined,
  })),
  queryFn: async () => {
    const params: Record<string, unknown> = {
      team_id: toApiTeamScope(auth.currentTeamId),
      page: page.value,
      page_size: pageSize.value,
    };
    if (action.value) params.action = action.value;
    if (userId.value) params.user_id = userId.value;
    if (dateFrom.value) params.date_from = dateFrom.value;
    if (dateTo.value) params.date_to = dateTo.value;
    if (result.value) params.result = result.value;
    return await post<AuditListResult>('audit.list', params);
  },
  throwOnError: false,
});

const logs = computed<AuditLogInfo[]>(() => auditQuery.data.value?.logs || []);
const total = computed<number>(() => auditQuery.data.value?.total || 0);

const columns = [
  { colKey: 'created_at', title: '时间' },
  { colKey: 'user_id', title: '操作人' },
  { colKey: 'action', title: '操作' },
  { colKey: 'team_id', title: '店铺' },
  { colKey: 'target_type', title: '对象类型' },
  { colKey: 'target_id', title: '对象 ID' },
];

function teamName(id: string | number): string {
  const sid = String(id);
  return teams.value.find((s) => String(s.id) === sid)?.name || sid;
}

async function loadTeams(): Promise<void> {
  try {
    const r = await post<{ teams: TeamInfo[] }>('team.list', {});
    teams.value = r.teams;
  } catch (e) {
    logger.warn(e);
  }
}

function pageItems(cur: number): Array<{ type: 'page'; value: number; isActive: boolean } | { type: 'ellipsis' }> {
  const pages = Math.max(1, Math.ceil(total.value / pageSize.value));
  const set = new Set<number>([1, pages]);
  for (let p = cur - 2; p <= cur + 2; p++) if (p >= 1 && p <= pages) set.add(p);
  const sorted = [...set].sort((a, b) => a - b);
  const items: Array<{ type: 'page'; value: number; isActive: boolean } | { type: 'ellipsis' }> = [];
  let prev = 0;
  for (const p of sorted) {
    if (prev && p - prev > 1) items.push({ type: 'ellipsis' });
    items.push({ type: 'page', value: p, isActive: p === cur });
    prev = p;
  }
  return items;
}

async function exportCsv(): Promise<void> {
  try {
    // 批L-11 乙裁：导出腿带上与列表同一组筛选键（服务端 `applyAuditFilters` 真读，
    // 旧态＝这三枚键服务端从不读 ⇒ 选了时间范围导出的仍是全量）。
    const params: Record<string, unknown> = { team_id: auth.currentTeamId || undefined };
    if (action.value) params.action = action.value;
    if (userId.value) params.user_id = userId.value;
    if (dateFrom.value) params.date_from = dateFrom.value;
    if (dateTo.value) params.date_to = dateTo.value;
    if (result.value) params.result = result.value;
    const r = await post<{ csv: string }>('audit.export', params);
    download(r.csv, 'audit.csv');
  } catch (e) {
    logger.warn(e);
  }
}

function download(text: string, name: string): void {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

onMounted(() => { void loadTeams(); void loadUsers(); });
</script>
