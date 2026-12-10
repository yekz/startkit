<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader
      title="通知中心"
      subtitle="配置系统各通知点的启停与外发，并审核发送记录。关闭 = 该通知完全不产生；仅站内 = 只在系统通知中心，不外发；抄送人 = 每次触发都额外给一份完整副本。"
    >
      <template #action>
        <!--  需求：设置中心「通知通道」入口（通道级 webhook 配置） -->
        <Button
          variant="outline"
          @click="goChannels"
        >
          通知通道配置
        </Button>
      </template>
    </PageHeader>

    <!--  需求：发送记录审核 tab（时间/通知点/接收人/成败/内容/已读） -->
    <Tabs v-model:model-value="activeTab">
      <TabsList>
        <TabsTrigger value="config">
          通知点配置
        </TabsTrigger>
        <TabsTrigger value="records">
          发送记录
        </TabsTrigger>
      </TabsList>

      <!-- ── tab 1：通知点配置（原内容平移） ── -->
      <TabsContent value="config">
        <div
          v-if="listQuery.isLoading.value"
          class="py-12 text-center text-muted-foreground"
        >
          <AppLoading />
        </div>

        <template v-else>
          <div
            v-for="row in rows"
            :key="row.notify_type"
            class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)"
          >
            <div class="flex flex-wrap items-center gap-(--gap-md)">
              <!-- 左：通知点标识 -->
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2">
                  <span class="font-semibold">{{ row.label }}</span>
                  <span class="font-mono text-xs text-muted-foreground">{{ row.notify_type }}</span>
                </div>
              </div>
              <!-- 右：三组配置 -->
              <div class="flex flex-wrap items-center gap-x-(--gap-lg) gap-y-(--gap-base)">
                <div class="flex items-center gap-2">
                  <Switch
                    :checked="edits[row.notify_type]?.enabled ?? true"
                    @update:checked="(v) => setEnabled(row.notify_type, v)"
                  />
                  <span class="text-sm">{{ edits[row.notify_type]?.enabled ?? true ? '启用' : '已关闭' }}</span>
                </div>
                <div class="flex items-center gap-2">
                  <Switch
                    :checked="edits[row.notify_type]?.external ?? true"
                    :disabled="!edits[row.notify_type]?.enabled"
                    @update:checked="(v) => setExternal(row.notify_type, v)"
                  />
                  <span class="text-sm">
                    {{ edits[row.notify_type]?.external ?? true ? '外发' : '仅站内' }}
                  </span>
                </div>
                <div class="flex items-center gap-2">
                  <!-- ：微信用工关系通道限流窗口（秒，0 = 不限流），同一「收件人 × 通知点」窗口内只发 1 条微信 -->
                  <span class="whitespace-nowrap text-sm text-muted-foreground">微信限流(秒)</span>
                  <Input
                    :model-value="edits[row.notify_type]?.wechat_rate_limit_seconds ?? 180"
                    type="number"
                    min="0"
                    class="w-[88px]"
                    :disabled="!edits[row.notify_type]?.enabled || !edits[row.notify_type]?.external"
                    @update:model-value="(v) => setRateLimit(row.notify_type, v)"
                  />
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  :disabled="!edits[row.notify_type]?.enabled"
                  @click="openCc(row.notify_type)"
                >
                  抄送人{{ (edits[row.notify_type]?.cc_user_ids ?? []).length ? `（${(edits[row.notify_type]?.cc_user_ids ?? []).length}）` : '' }}
                </Button>
                <Button
                  size="sm"
                  @click="saveRow(row.notify_type)"
                >
                  保存
                </Button>
              </div>
            </div>
            <!-- 已选抄送人 chips -->
            <div
              v-if="(edits[row.notify_type]?.cc_user_ids ?? []).length"
              class="mt-2 flex flex-wrap items-center gap-(--gap-base)"
            >
              <span class="text-xs text-muted-foreground">抄送：</span>
              <Badge
                v-for="uid in edits[row.notify_type]?.cc_user_ids ?? []"
                :key="uid"
                variant="secondary"
              >
                {{ userName(uid) }}
              </Badge>
            </div>
          </div>
        </template>
      </TabsContent>

      <!-- ── tab 2：发送记录（老板审核） ── -->
      <TabsContent value="records">
        <!-- 筛选行 -->
        <div class="mb-4 flex flex-wrap items-center gap-(--gap-base)">
          <Select
            :model-value="recStatus"
            @update:model-value="(v: unknown) => { recStatus = v == null ? REC_ALL : String(v); recPage = 1; }"
          >
            <SelectTrigger class="w-[120px]">
              <SelectValue placeholder="状态" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem
                v-for="opt in statusOptions"
                :key="opt.value"
                :value="opt.value"
              >
                {{ opt.label }}
              </SelectItem>
            </SelectContent>
          </Select>
          <Select
            :model-value="recType"
            @update:model-value="(v: unknown) => { recType = v == null ? REC_ALL : String(v); recPage = 1; }"
          >
            <SelectTrigger class="w-[180px]">
              <SelectValue placeholder="通知点" />
            </SelectTrigger>
            <SelectContent>
              <!-- reka-ui SelectItem 禁止空字符串 value（空串=清空选择语义），「全部」用哨兵 all -->
              <SelectItem value="all">
                全部通知点
              </SelectItem>
              <SelectItem
                v-for="p in rows"
                :key="p.notify_type"
                :value="p.notify_type"
              >
                {{ p.label }}
              </SelectItem>
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            @click="recQuery.refetch()"
          >
            刷新
          </Button>
        </div>

        <div
          v-if="recQuery.isLoading.value"
          class="py-12 text-center text-muted-foreground"
        >
          <AppLoading />
        </div>
        <template v-else>
          <div class="border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead class="whitespace-nowrap">
                    时间
                  </TableHead>
                  <TableHead class="whitespace-nowrap">
                    通知点
                  </TableHead>
                  <TableHead class="whitespace-nowrap">
                    接收人
                  </TableHead>
                  <TableHead class="whitespace-nowrap">
                    状态
                  </TableHead>
                  <TableHead>内容</TableHead>
                  <TableHead class="whitespace-nowrap">
                    已读
                  </TableHead>
                  <TableHead class="whitespace-nowrap text-right">
                    操作
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow
                  v-for="row in recItems"
                  :key="row.id"
                >
                  <TableCell class="whitespace-nowrap">
                    <RelativeTime :time="row.created_at" />
                  </TableCell>
                  <TableCell class="whitespace-nowrap">
                    {{ row.label }}
                  </TableCell>
                  <TableCell class="whitespace-nowrap">
                    {{ userName(Number(row.user_id)) }}
                  </TableCell>
                  <TableCell class="whitespace-nowrap">
                    <Badge
                      :variant="statusVariant(row.dispatch_status)"
                      :title="row.dispatch_status === 'failed' ? (row.last_error || '') : undefined"
                    >
                      {{ statusText(row.dispatch_status) }}
                    </Badge>
                  </TableCell>
                  <TableCell class="max-w-[320px]">
                    <div class="truncate">
                      {{ row.title }}
                    </div>
                    <div class="truncate text-xs text-muted-foreground">
                      {{ row.content }}
                    </div>
                  </TableCell>
                  <TableCell class="whitespace-nowrap">
                    <Badge :variant="row.read_at ? 'default' : 'secondary'">
                      {{ row.read_at ? '已读' : '未读' }}
                    </Badge>
                  </TableCell>
                  <TableCell class="whitespace-nowrap text-right">
                    <Button
                      variant="link"
                      size="sm"
                      class="ms-auto block h-auto p-0"
                      @click="showRecDetail(row)"
                    >
                      详情
                    </Button>
                  </TableCell>
                </TableRow>
                <TableRow v-if="!recItems.length">
                  <TableCell
                    colspan="7"
                    class="h-24 text-center text-muted-foreground"
                  >
                    暂无发送记录
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
          <!-- 分页 -->
          <div
            v-if="recTotal > 0"
            class="mt-3 flex items-center justify-between gap-(--gap-base) text-sm text-muted-foreground"
          >
            <span class="shrink-0 whitespace-nowrap">共 {{ recTotal }} 条</span>
            <Pagination
              :total="recTotal"
              :page="recPage"
              :items-per-page="recPageSize"
              @update:page="recPage = $event"
            >
              <template #default="{ page: cur, pageCount }">
                <PaginationList class="flex items-center gap-1">
                  <PaginationPrevious
                    :disabled="cur <= 1"
                    @click="recPage = Math.max(1, cur - 1)"
                  />
                  <template
                    v-for="(item, i) in pageItems(cur, pageCount)"
                    :key="i"
                  >
                    <PaginationItem
                      v-if="item.type === 'page'"
                      :value="item.value"
                      :is-active="item.isActive"
                      @click="recPage = item.value"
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
                    @click="recPage = Math.min(pageCount, cur + 1)"
                  />
                </PaginationList>
              </template>
            </Pagination>
          </div>
        </template>
      </TabsContent>
    </Tabs>

    <!-- 抄送人选择 Dialog -->
    <Dialog v-model:open="ccDialog.open">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>选择抄送人</DialogTitle>
          <DialogDescription class="sr-only">
            该通知点每次触发时，额外给所选成员发一份完整副本
          </DialogDescription>
        </DialogHeader>
        <div
          v-if="!ccUsers.length"
          class="py-6 text-center text-sm text-muted-foreground"
        >
          <AppLoading />
        </div>
        <div
          v-else
          class="max-h-[50vh] space-y-1 overflow-y-auto"
        >
          <label
            v-for="u in ccUsers"
            :key="u.user_id"
            class="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-muted/60"
          >
            <Checkbox
              :checked="ccSelected.includes(Number(u.user_id))"
              @update:checked="(v) => toggleCc(Number(u.user_id), v)"
            />
            <span class="min-w-0 truncate text-sm">{{ displayName(u) }}</span>
            <span
              v-if="u.primary_team_id"
              class="ml-auto shrink-0 text-xs text-muted-foreground"
            >
              主店 #{{ u.primary_team_id }}
            </span>
          </label>
        </div>
        <DialogFooter class="mt-4">
          <Button
            variant="outline"
            @click="ccDialog.open = false"
          >
            取消
          </Button>
          <Button @click="confirmCc">
            确定
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- 发送记录详情 Dialog -->
    <Dialog v-model:open="recDetailVisible">
      <DialogContent class="sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle>{{ recDetail ? recDetail.title : '' }}</DialogTitle>
          <DialogDescription class="sr-only">
            通知发送记录详情
          </DialogDescription>
        </DialogHeader>
        <div v-if="recDetail">
          <div class="mb-2 flex flex-wrap gap-(--gap-md) text-xs text-muted-foreground">
            <span>{{ recDetail.created_at }}</span>
            <span>{{ recDetail.label }}（{{ recDetail.notify_type }}）</span>
            <span>接收人：{{ userName(Number(recDetail.user_id)) }}（#{{ recDetail.user_id }}）</span>
            <span>{{ statusText(recDetail.dispatch_status) }}</span>
            <span v-if="recDetail.sent_at">外发时间：{{ recDetail.sent_at }}</span>
            <span v-if="recDetail.read_at">已读：{{ recDetail.read_at }}</span>
          </div>
          <div class="mb-2 whitespace-pre-wrap break-all rounded-md border border-border bg-muted p-2.5 text-sm">
            {{ recDetail.content }}
          </div>
          <div class="flex flex-wrap gap-(--gap-md) text-xs text-muted-foreground">
            <span>外发通道：{{ recDetail.channels.length ? recDetail.channels.join('、') : '仅站内' }}</span>
            <span v-if="recDetail.page">页码：{{ recDetail.page }}</span>
            <span v-if="recDetail.retry_count">重试 {{ recDetail.retry_count }} 次</span>
          </div>
          <pre
            v-if="recDetail.last_error"
            class="mt-2 max-h-[200px] overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-muted p-2.5 text-xs text-foreground"
          >失败原因：{{ recDetail.last_error }}</pre>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { post } from '../api/client';
import { logger } from '../utils/logger';
import { qk, qkPrefix } from '../utils/query-key';
import AppLoading from '../components/AppLoading.vue';
import PageHeader from '../components/PageHeader.vue';
import RelativeTime from '../components/RelativeTime.vue';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Pagination, PaginationEllipsis, PaginationItem, PaginationNext, PaginationPrevious } from '@/components/ui/pagination';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from 'vue-sonner';
import { PaginationList } from 'reka-ui';
import { loadUsers, allUsers, userName, type UserEntry } from '../teams/users';

const router = useRouter();
const queryClient = useQueryClient();

// ── tab 切换（：通知点配置 / 发送记录） ──────────────
const activeTab = ref('config');

//  通知中心配置（老板专属：handler 内 assertOwner；页面无 RBAC 权限点，同表单库先例）
const listQuery = useQuery({
  queryKey: qk('notify_point.list'),
  queryFn: async () => {
    const data = await post<PointRow[] | { data?: PointRow[] }>('notify_point.list', {});
    if (Array.isArray(data)) return data;
    return Array.isArray(data.data) ? data.data : [];
  },
  staleTime: 30_000,
  throwOnError: false,
});
const rows = computed<PointRow[]>(() => listQuery.data.value || []);

// 行内编辑态（以 notify_type 为键，随查询结果初始化）
const edits = reactive<Record<string, RowEdit>>({});
function ensureEdit(type: string): RowEdit {
  if (!edits[type]) edits[type] = { enabled: true, external: true, cc_user_ids: [], wechat_rate_limit_seconds: 180 };
  return edits[type];
}
function syncEdits() {
  for (const r of rows.value) {
    const e = ensureEdit(r.notify_type);
    e.enabled = r.enabled;
    e.external = r.external;
    e.cc_user_ids = [...r.cc_user_ids];
    e.wechat_rate_limit_seconds = r.wechat_rate_limit_seconds;
  }
}
watch(() => listQuery.data.value, syncEdits, { immediate: true });

function setEnabled(type: string, v: boolean | string | undefined): void {
  ensureEdit(type).enabled = Boolean(v);
}
function setExternal(type: string, v: boolean | string | undefined): void {
  ensureEdit(type).external = Boolean(v);
}
/** 限流输入：非数字/负数一律归 0（不限流） */
function setRateLimit(type: string, v: string | number): void {
  const n = Math.floor(Number(v));
  ensureEdit(type).wechat_rate_limit_seconds = Number.isFinite(n) && n > 0 ? n : 0;
}

// 抄送人多选 Dialog
const ccDialog = reactive<{ open: boolean; forType: string | null }>({ open: false, forType: null });
const ccSelected = ref<number[]>([]);

async function openCc(type: string): Promise<void> {
  ccSelected.value = [...ensureEdit(type).cc_user_ids];
  ccDialog.forType = type;
  ccDialog.open = true;
  // 拉取成员目录（loadUsers 幂等，已加载不重复请求）
  await loadUsers().catch(() => undefined);
}

function toggleCc(uid: number, checked: boolean | string | undefined): void {
  if (checked) {
    if (!ccSelected.value.includes(uid)) ccSelected.value.push(uid);
  } else {
    ccSelected.value = ccSelected.value.filter((x) => x !== uid);
  }
}

function confirmCc(): void {
  const type = ccDialog.forType;
  const edit = type ? edits[type] : undefined;
  if (edit) {
    edit.cc_user_ids = [...ccSelected.value];
  }
  ccDialog.open = false;
}

const ccUsers = computed<UserEntry[]>(() => allUsers());

function displayName(u: UserEntry): string {
  return u.display_name || u.nickname || `#${u.user_id}`;
}

// 保存单点配置
async function saveRow(type: string): Promise<void> {
  const e = ensureEdit(type);
  try {
    await post('notify_point.save', {
      notify_type: type,
      enabled: e.enabled,
      external: e.external,
      cc_user_ids: e.cc_user_ids,
      wechat_rate_limit_seconds: e.wechat_rate_limit_seconds,
    });
    await queryClient.invalidateQueries(qkPrefix('notify_point'));
    toast.success(`${rows.value.find((r) => r.notify_type === type)?.label || type} 已保存`);
  } catch (err) {
    logger.warn('notify_point.save 失败', err);
    toast.error(err instanceof Error ? err.message : String(err));
  }
}

function goChannels(): void {
  void router.push('/app/settings?tab=notify');
}

// ── 发送记录（，老板审核视角） ──────────────

interface NotifyRecordRow {
  id: number;
  created_at: string;
  notify_type: string;
  label: string;
  user_id: number;
  dispatch_status: string;
  sent_at: string | null;
  retry_count: number;
  last_error: string | null;
  title: string;
  content: string;
  read_at: string | null;
  channels: string[];
  page: string | null;
}

interface NotifyRecordListResult {
  items: NotifyRecordRow[];
  total: number;
  page: number;
  page_size: number;
}

const recPage = ref(1);
const recPageSize = ref(20);
// 「全部」哨兵值（reka-ui SelectItem 禁空串 value），查询时映射回 undefined
const REC_ALL = 'all';
const recStatus = ref(REC_ALL);
const recType = ref(REC_ALL);

const statusOptions = [
  { label: '全部状态', value: REC_ALL },
  { label: '成功', value: 'sent' },
  { label: '失败', value: 'failed' },
  { label: '待发', value: 'pending' },
  { label: '外发中', value: 'sending' },
  { label: '仅站内', value: 'skipped' },
];

function statusText(s: string): string {
  return statusOptions.find((o) => o.value === s)?.label || s;
}
function statusVariant(s: string): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (s === 'sent') return 'default';
  if (s === 'failed') return 'destructive';
  // 外发中＝某一轮已认领、正在发，是瞬时态，用描边与「待发」的灰底区分开
  if (s === 'sending') return 'outline';
  return 'secondary';
}

const recQuery = useQuery<NotifyRecordListResult>({
  queryKey: computed(() => qk('notify_record.list', {
    page: recPage.value,
    page_size: recPageSize.value,
    status: recStatus.value === REC_ALL ? undefined : recStatus.value,
    notify_type: recType.value === REC_ALL ? undefined : recType.value,
  })),
  queryFn: async () => {
    try {
      return (await post<NotifyRecordListResult>('notify_record.list', {
        page: recPage.value,
        page_size: recPageSize.value,
        status: recStatus.value === REC_ALL ? undefined : recStatus.value,
        notify_type: recType.value === REC_ALL ? undefined : recType.value,
      }));
    } catch (e) {
      logger.warn('notify_record.list 失败', e);
      return { items: [], total: 0, page: 1, page_size: recPageSize.value };
    }
  },
  throwOnError: false,
});

const recItems = computed<NotifyRecordRow[]>(() => recQuery.data.value?.items || []);
const recTotal = computed<number>(() => recQuery.data.value?.total || 0);

// 接收人姓名/抄送人 chips 的姓名反查需要成员目录：进页即拉（loadUsers 幂等），
// 否则首次进入时 cc chips 与记录表会显示裸 uid 数字（修复）
watch(activeTab, () => { loadUsers().catch(() => undefined); }, { immediate: true });

const recDetailVisible = ref(false);
const recDetail = ref<NotifyRecordRow | null>(null);
function showRecDetail(row: NotifyRecordRow): void {
  recDetail.value = row;
  recDetailVisible.value = true;
}

function pageItems(cur: number, pageCount: number): Array<{ type: 'page'; value: number; isActive: boolean } | { type: 'ellipsis' }> {
  const pages = Math.max(1, pageCount);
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

interface PointRow {
  notify_type: string;
  label: string;
  enabled: boolean;
  external: boolean;
  cc_user_ids: number[];
  /** 微信用工关系通道限流窗口（秒）；0 = 不限流。未配置点后端返回懒默认 180 */
  wechat_rate_limit_seconds: number;
}

interface RowEdit {
  enabled: boolean;
  external: boolean;
  cc_user_ids: number[];
  wechat_rate_limit_seconds: number;
}
</script>
