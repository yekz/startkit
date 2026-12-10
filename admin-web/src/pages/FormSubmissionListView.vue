<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader
      title="表单数据"
      subtitle="各业务域收集的表单填写记录，集中查看"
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
          @click="() => listQuery.refetch()"
        >
          刷新
        </Button>
      </template>
    </PageHeader>

    <div class="mb-4 flex flex-wrap items-center gap-(--gap-base)">
      <Select v-model="schemaFilter">
        <SelectTrigger class="w-[200px]">
          <SelectValue placeholder="全部表单" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">
            全部表单
          </SelectItem>
          <SelectItem
            v-for="s in schemas"
            :key="s.id"
            :value="String(s.id)"
          >
            {{ s.name }}
          </SelectItem>
        </SelectContent>
      </Select>

      <Select v-model="teamId">
        <SelectTrigger class="w-[180px]">
          <SelectValue placeholder="全部店铺" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem :value="ALL_TEAMS">
            全部店铺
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

      <Select v-model="refTypeFilter">
        <SelectTrigger class="w-[160px]">
          <SelectValue placeholder="全部业务类型" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">
            全部业务类型
          </SelectItem>
          <SelectItem
            v-for="v in Object.keys(REF_TYPE_DESC)"
            :key="v"
            :value="v"
          >
            {{ shortText(REF_TYPE_DESC, v) }}
          </SelectItem>
        </SelectContent>
      </Select>

      <Select v-model="slotFilter">
        <SelectTrigger class="w-[170px]">
          <SelectValue placeholder="全部挂载点" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">
            全部挂载点
          </SelectItem>
          <SelectItem
            v-for="v in Object.keys(MOUNT_SLOT_DESC)"
            :key="v"
            :value="v"
          >
            {{ shortText(MOUNT_SLOT_DESC, v) }}
          </SelectItem>
        </SelectContent>
      </Select>

      <Input
        v-model="dateFrom"
        type="date"
        class="w-[150px]"
      />
      <Input
        v-model="dateTo"
        type="date"
        class="w-[150px]"
      />

      <Button @click="page = 1">
        筛选
      </Button>
      <Button
        variant="outline"
        @click="resetFilters"
      >
        重置
      </Button>
    </div>

    <div class="border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>表单</TableHead>
            <TableHead>店铺</TableHead>
            <TableHead>关联业务</TableHead>
            <TableHead>挂载点</TableHead>
            <TableHead>提交人</TableHead>
            <TableHead>提交时间</TableHead>
            <TableHead>AI 状态</TableHead>
            <TableHead class="w-[120px] text-right">
              操作
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow
            v-for="row in records"
            :key="row.id"
          >
            <TableCell class="font-medium">
              {{ row.schema_name || `表单#${row.schema_id}` }}
              <span class="ml-1 font-mono text-xs text-muted-foreground">v{{ row.schema_version }}</span>
            </TableCell>
            <TableCell>{{ row.team_name || row.team_id }}</TableCell>
            <TableCell>
              <div class="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline">
                  {{ shortText(REF_TYPE_DESC, row.ref_type) }}
                </Badge>
                <span class="text-muted-foreground">{{ row.ref_title || `#${row.ref_id}` }}</span>
              </div>
            </TableCell>
            <TableCell class="text-muted-foreground">
              {{ shortText(MOUNT_SLOT_DESC, row.slot) }}
            </TableCell>
            <TableCell>{{ row.submitter_name || '未记录' }}</TableCell>
            <TableCell class="whitespace-nowrap text-muted-foreground">
              {{ row.submitted_at || '' }}
            </TableCell>
            <TableCell>
              <Badge :variant="aiVariant(row.ai_status)">
                {{ aiText(row.ai_status) }}
              </Badge>
            </TableCell>
            <TableCell>
              <Button
                size="sm"
                variant="outline"
                class="float-right"
                @click="openDetail(row)"
              >
                查看内容
              </Button>
            </TableCell>
          </TableRow>
          <TableRow v-if="listQuery.isLoading.value">
            <TableCell
              v-for="n in 8"
              :key="n"
              class="py-3"
            >
              <Skeleton class="h-4 w-full" />
            </TableCell>
          </TableRow>
          <TableRow v-if="!listQuery.isLoading.value && !records.length">
            <TableCell
              colspan="8"
              class="h-24 text-center text-muted-foreground"
            >
              暂无表单填写记录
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

    <Dialog v-model:open="detailVisible">
      <DialogContent class="sm:max-w-[680px] max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>填写内容 · #{{ detail?.id }}</DialogTitle>
          <DialogDescription>
            {{ detail?.schema_name || `表单#${detail?.schema_id}` }} ·
            {{ detail?.team_name || detail?.team_id }} ·
            {{ shortText(REF_TYPE_DESC, detail?.ref_type || '') }}
            {{ detail?.ref_title }} ·
            {{ detail?.submitted_at || '' }}
          </DialogDescription>
        </DialogHeader>

        <!-- FormSubmissionView 的 prop 名就叫 slot（vue 保留字），模板直写 :slot 会命中 vue/no-deprecated-slot-attribute ⇒ 经 v-bind 对象传 -->
        <FormSubmissionView
          v-if="detail"
          :team-id="Number(detail.team_id)"
          :ref-type="detail.ref_type"
          :ref-id="Number(detail.ref_id)"
          v-bind="{ slot: detail.slot }"
        />

        <DialogFooter>
          <Button
            variant="outline"
            @click="detailVisible = false"
          >
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useQuery } from '@tanstack/vue-query';
import { post } from '../api/client';
import type { TeamInfo } from '../api/types';
import type { FormSubmissionRowDTO } from '@app/common';
import { DESC } from '../api/canon-enums.generated';
import { ALL_TEAMS, toApiTeamScope } from '../teams/auth';
import PageHeader from '../components/PageHeader.vue';
import FormSubmissionView from '../components/FormSubmissionView.vue';
import { qk } from '../utils/query-key';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Pagination, PaginationEllipsis, PaginationFirst, PaginationItem, PaginationLast, PaginationNext, PaginationPrevious } from '@/components/ui/pagination';
import { PaginationList } from 'reka-ui';
import { toast } from 'vue-sonner';
import { logger } from '../utils/logger';

const REF_TYPE_DESC: Record<string, string> = DESC.form_ref_type ?? {};
const MOUNT_SLOT_DESC: Record<string, string> = DESC.form_mount_slot ?? {};
const AI_STATUS_DESC: Record<string, string> = DESC.form_ai_status ?? {};

/** 表单库行（只消费 id/name，整表由父组件 FormSchemaView 已拉取的 form_schema.list 结果传入，禁本页重拉） */
interface SchemaOption {
  id: number;
  name: string;
}

const props = defineProps<{
  embedded?: boolean;
  schemas: SchemaOption[];
  /** 从表单库列表行「看数据」带入的表单过滤；'all' 或不传＝不带表单过滤 */
  initialSchemaId?: number | null;
}>();

const emit = defineEmits<{ back: [] }>();

const teams = ref<TeamInfo[]>([]);
const page = ref(1);
const pageSize = ref(20);

const schemaFilter = ref(
  props.initialSchemaId != null ? String(props.initialSchemaId) : 'all',
);
const teamId = ref(ALL_TEAMS);
const refTypeFilter = ref('all');
const slotFilter = ref('all');
const dateFrom = ref('');
const dateTo = ref('');

interface SubmissionListResult {
  records: FormSubmissionRowDTO[];
  total: number;
  page: number;
  page_size: number;
}

const EMPTY_RESULT: SubmissionListResult = { records: [], total: 0, page: 1, page_size: 20 };

const listQuery = useQuery<SubmissionListResult>({
  queryKey: computed(() => qk('form_submission.list', {
    page: page.value,
    page_size: pageSize.value,
    team_id: toApiTeamScope(teamId.value),
    schema_id: schemaFilter.value === 'all' ? undefined : Number(schemaFilter.value),
    ref_type: refTypeFilter.value === 'all' ? undefined : refTypeFilter.value,
    slot: slotFilter.value === 'all' ? undefined : slotFilter.value,
    submitted_from: dateFrom.value || undefined,
    submitted_to: dateTo.value || undefined,
  })),
  queryFn: async () => {
    const params: Record<string, unknown> = {
      page: page.value,
      page_size: pageSize.value,
    };
    const sid = toApiTeamScope(teamId.value);
    if (sid) params.team_id = sid;
    if (schemaFilter.value !== 'all') params.schema_id = Number(schemaFilter.value);
    if (refTypeFilter.value !== 'all') params.ref_type = refTypeFilter.value;
    if (slotFilter.value !== 'all') params.slot = slotFilter.value;
    if (dateFrom.value) params.submitted_from = dateFrom.value;
    if (dateTo.value) params.submitted_to = dateTo.value;
    try {
      return await post<SubmissionListResult>('form_submission.list', params);
    } catch (e) {
      logger.warn(e);
      toast.error((e instanceof Error ? e.message : String(e)));
      return EMPTY_RESULT;
    }
  },
  throwOnError: false,
});

const records = computed<FormSubmissionRowDTO[]>(() => listQuery.data.value?.records || []);
const total = computed<number>(() => listQuery.data.value?.total || 0);

function resetFilters(): void {
  schemaFilter.value = 'all';
  teamId.value = ALL_TEAMS;
  refTypeFilter.value = 'all';
  slotFilter.value = 'all';
  dateFrom.value = '';
  dateTo.value = '';
  page.value = 1;
}

/** canon 中文注解带括号补充段（如「任务实例（完成任务时提交的表单）」）；列表徽标与下拉只取括号前短标签，
 *  全段中文仍在单源 `DESC` 里，禁在此抄第二份枚举中文。 */
function shortText(map: Record<string, string>, key: string): string {
  return (map[key] || key).split('（')[0] ?? '';
}

function aiText(status: string | null): string {
  if (!status) return '未核验';
  return shortText(AI_STATUS_DESC, status);
}
function aiVariant(status: string | null): 'success' | 'destructive' | 'warning' | 'secondary' | 'outline' {
  switch (status) {
    case 'passed': return 'success';
    case 'rejected': return 'destructive';
    case 'skipped': return 'warning';
    case 'pending': return 'secondary';
    default: return 'outline';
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

const detailVisible = ref(false);
const detail = ref<FormSubmissionRowDTO | null>(null);

function openDetail(row: FormSubmissionRowDTO): void {
  detail.value = row;
  detailVisible.value = true;
}

onMounted(async () => {
  try {
    const r = await post<{ teams: TeamInfo[] }>('team.list', {});
    teams.value = r.teams;
  } catch (e) {
    logger.warn(e);
  }
});
</script>
