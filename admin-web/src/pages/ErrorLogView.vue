<template>
  <div :class="props.embedded ? '' : 'p-(--page-p) md:p-(--page-p-lg)'">
    <PageHeader
      v-if="!props.embedded"
      title="错误日志"
      subtitle="全局运维数据（含服务端异常 / 越权 / 前端 JS 错误 / 告警），仅老板可见"
    />

    <div class="mb-4 flex flex-wrap items-center gap-(--gap-base)">
      <Select
        :model-value="source"
        @update:model-value="(v: unknown) => { source = v == null ? '' : String(v); }"
      >
        <SelectTrigger class="w-[120px]">
          <SelectValue placeholder="来源" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem
            v-for="opt in sourceOptions"
            :key="opt.value"
            :value="opt.value"
          >
            {{ opt.label }}
          </SelectItem>
        </SelectContent>
      </Select>
      <Select
        :model-value="kind"
        @update:model-value="(v: unknown) => { kind = v == null ? '' : String(v); }"
      >
        <SelectTrigger class="w-[140px]">
          <SelectValue placeholder="类型" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem
            v-for="opt in kindOptions"
            :key="opt.value"
            :value="opt.value"
          >
            {{ opt.label }}
          </SelectItem>
        </SelectContent>
      </Select>
      <Input
        v-model="action"
        placeholder="action 前缀，如 admin."
        class="w-[180px]"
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
      <Button
        @click="page = 1"
      >
        筛选
      </Button>
      <Button
        variant="outline"
        @click="errorLogQuery.refetch()"
      >
        刷新
      </Button>
      <div class="ml-auto flex items-center gap-1.5">
        <span class="text-muted-foreground">
          自动刷新
        </span>
        <Switch
          :checked="polling"
          @update:checked="(v: boolean) => setPolling(v)"
        />
        <span class="text-muted-foreground">
          {{ polling ? '5s' : '关闭' }}
        </span>
      </div>
    </div>

    <div
      v-if="errorLogQuery.isLoading.value"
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
                :class="['whitespace-nowrap', c.colKey === '_op' ? 'text-right' : '']"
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
              <TableCell>{{ sourceText(row.source) }}</TableCell>
              <TableCell>{{ kindText(row.kind) }}</TableCell>
              <TableCell class="font-mono">
                {{ row.action }}
              </TableCell>
              <TableCell>{{ row.team_name || row.team_id || '-' }}</TableCell>
              <TableCell class="max-w-[300px] truncate">
                {{ row.message }}
              </TableCell>
              <TableCell>
                <Button
                  variant="link"
                  size="sm"
                  class="ms-auto block h-auto p-0"
                  @click="showDetail(row)"
                >
                  详情
                </Button>
              </TableCell>
            </TableRow>
            <TableRow v-if="!logs.length">
              <TableCell
                colspan="7"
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
        <span class="shrink-0 whitespace-nowrap">共 {{ total }} 条</span>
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

    <Dialog v-model:open="detailVisible">
      <DialogContent class="sm:max-w-[720px]">
        <DialogHeader>
          <DialogTitle>{{ detail ? `${kindText(detail.kind)} · ${detail.action}` : '' }}</DialogTitle>
          <DialogDescription class="sr-only">
            错误日志详情
          </DialogDescription>
        </DialogHeader>
        <div
          v-if="detail"
          class="detail"
        >
          <div class="mb-2 flex flex-wrap gap-(--gap-md) text-xs text-muted-foreground">
            <span>{{ detail.created_at }}</span>
            <span v-if="detail.team_id">
              店铺：{{ detail.team_name || detail.team_id }}
            </span>
            <span v-if="detail.openid">
              openid：{{ detail.openid }}
            </span>
            <span v-if="detail.client_source">
              端：{{ detail.client_source }}
            </span>
            <span v-if="detail.code">
              错误码：{{ detail.code }}
            </span>
          </div>
          <div class="mb-2 break-all">
            {{ detail.message }}
          </div>
          <pre
            v-if="detail.stack"
            class="max-h-[420px] overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-muted p-2.5 text-xs text-foreground"
          >{{ detail.stack }}</pre>
          <div
            v-else-if="detail.msg"
            class="mb-2 break-all"
          >
            {{ detail.msg }}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ embedded?: boolean }>();
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { post } from '../api/client';
import type { ErrorLogInfo } from '../api/types';
import RelativeTime from '../components/RelativeTime.vue';
import { logger } from '../utils/logger';
import { qk } from '../utils/query-key';
import AppLoading from '../components/AppLoading.vue';
import PageHeader from '../components/PageHeader.vue';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Pagination, PaginationEllipsis, PaginationFirst, PaginationItem, PaginationLast, PaginationNext, PaginationPrevious } from '@/components/ui/pagination';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { PaginationList } from 'reka-ui';
import { DESC, ERROR_LOG_KIND, ERROR_LOG_SOURCE } from '../api/canon-enums.generated';

const queryClient = useQueryClient();

const page = ref(1);
const pageSize = ref(20);

const source = ref('');
const kind = ref('');
const action = ref('');
const dateFrom = ref('');
const dateTo = ref('');

const detailVisible = ref(false);
const detail = ref<ErrorLogInfo | null>(null);

// 筛选下拉与「来源／类型」列中文＝canon 生成枚举驱动，不再手抄词表
// （OD-04-A，；单一事实源 canon.d/data.enums.yaml 的 error_log_kind／error_log_source）。
function sourceLabel(value: string): string {
  if (!DESC.error_log_source) return value;
  return DESC.error_log_source[value] ?? value;
}
function kindLabel(value: string): string {
  if (!DESC.error_log_kind) return value;
  return DESC.error_log_kind[value] ?? value;
}
const sourceOptions = ERROR_LOG_SOURCE.map((value) => ({ label: sourceLabel(value), value }));
const kindOptions = ERROR_LOG_KIND.map((value) => ({ label: kindLabel(value), value }));

function kindText(k: string): string {
  if (!DESC.error_log_kind) return k || '-';
  return DESC.error_log_kind[k] || k || '-';
}
function sourceText(s: string): string {
  // 未命中回退「后端」是历史形态（source 可空，旧行按后端展示），生成枚举后语义不变。
  if (!DESC.error_log_source) return '后端';
  return DESC.error_log_source[s] || DESC.error_log_source.server || '后端';
}

const columns = [
  { colKey: 'created_at', title: '时间' },
  { colKey: 'source', title: '来源' },
  { colKey: 'kind', title: '类型' },
  { colKey: 'action', title: 'action' },
  { colKey: 'team_id', title: '店铺' },
  { colKey: 'message', title: '消息' },
  { colKey: '_op', title: '操作' },
];

function showDetail(row: ErrorLogInfo): void {
  detail.value = row;
  detailVisible.value = true;
}

interface ErrorLogListResult {
  logs: ErrorLogInfo[];
  total: number;
}

const errorLogQuery = useQuery<ErrorLogListResult>({
  queryKey: computed(() => qk('admin.errorLogList', {
    page: page.value,
    page_size: pageSize.value,
    source: source.value || undefined,
    kind: kind.value || undefined,
    action: action.value || undefined,
    date_from: dateFrom.value || undefined,
    date_to: dateTo.value || undefined,
  })),
  queryFn: async () => {
    try {
      return (await post<ErrorLogListResult>('admin.errorLogList', {
        page: page.value,
        page_size: pageSize.value,
        source: source.value || undefined,
        kind: kind.value || undefined,
        action: action.value || undefined,
        date_from: dateFrom.value || undefined,
        date_to: dateTo.value || undefined,
      }));
    } catch (e) {
      logger.warn('加载错误日志失败', e);
      return { logs: [], total: 0 };
    }
  },
  throwOnError: false,
});

const logs = computed<ErrorLogInfo[]>(() => errorLogQuery.data.value?.logs || []);
const total = computed<number>(() => errorLogQuery.data.value?.total || 0);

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

let timer: ReturnType<typeof setInterval> | null = null;
const polling = ref(true);
const POLL_INTERVAL = 5000;
function setPolling(v: boolean): void {
  polling.value = v;
  if (v) startTimer();
  else stopTimer();
}
function startTimer(): void {
  stopTimer();
  timer = setInterval(() => {
    void queryClient.invalidateQueries({ queryKey: ['admin.errorLogList'] });
  }, POLL_INTERVAL);
}
function stopTimer(): void {
  if (timer) { clearInterval(timer); timer = null; }
}

onMounted(() => {
  startTimer();
});
onUnmounted(() => {
  stopTimer();
});
</script>
