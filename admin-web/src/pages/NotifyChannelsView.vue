<template>
  <div :class="props.embedded ? '' : 'p-(--page-p) md:p-(--page-p-lg)'">
    <PageHeader
      v-if="!props.embedded"
      title="飞书通知通道"
      subtitle="配置飞书 Webhook 通道。老板专属：全局通道用于给没配飞书 open_id 的用户发通知时 fallback 到群；用户通道是该用户自己的飞书配置。新增通道后立即生效，通知网关自动拉取。"
    >
      <template #action>
        <Button @click="openCreate">
          新增通道
        </Button>
      </template>
    </PageHeader>

    <div
      v-if="listQuery.isLoading.value"
      class="py-12 text-center text-muted-foreground"
    >
      <AppLoading />
    </div>

    <template v-else>
      <div
        v-for="row in rows"
        :key="row.id"
        class="mb-3 flex items-center gap-(--gap-md) rounded-(--style-card-radius) border bg-card p-(--card-p)"
      >
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <span class="font-semibold">{{ channelLabel(row.channel_type) }}</span>
            <Badge
              v-if="row.is_primary"
              variant="default"
            >
              主通道
            </Badge>
            <Badge :variant="row.status === 'active' ? 'default' : 'secondary'">
              {{ row.status === 'active' ? '启用中' : '已禁用' }}
            </Badge>
          </div>
          <div class="mt-1 text-xs text-muted-foreground">
            user_id={{ row.user_id }} · {{ row.user_display_name || '未知用户' }} · scope={{ row.scope || '全部' }}
          </div>
          <div class="mt-1 text-xs text-muted-foreground">
            webhook_url: {{ mask(row.webhook_url) }}
            <span v-if="row.last_sent_at"> · 最近发送: {{ row.last_sent_at }}</span>
          </div>
        </div>
        <div class="flex shrink-0 gap-(--gap-base)">
          <Button
            size="sm"
            variant="outline"
            :disabled="sendingId === row.id"
            @click="testSend(row)"
          >
            {{ sendingId === row.id ? '发送中...' : '测试' }}
          </Button>
          <Button
            size="sm"
            variant="outline"
            @click="openEdit(row)"
          >
            编辑
          </Button>
          <Button
            size="sm"
            @click="toggle(row)"
          >
            {{ row.status === 'active' ? '禁用' : '启用' }}
          </Button>
          <Button
            size="sm"
            variant="destructive"
            @click="del(row)"
          >
            删除
          </Button>
        </div>
      </div>
      <div
        v-if="!listQuery.isLoading.value && !rows.length"
        class="py-12 text-center text-muted-foreground"
      >
        <div>暂无通道</div>
        <div class="mt-3">
          <Button @click="openCreate">
            新增通道
          </Button>
        </div>
      </div>
    </template>

    <!-- 新增/编辑 Dialog -->
    <Dialog v-model:open="dialogVisible">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ editing ? '编辑通道' : '新增通道' }}</DialogTitle>
          <DialogDescription class="sr-only">
            配置通知推送通道的目标用户与开关
          </DialogDescription>
        </DialogHeader>
        <div class="space-y-3">
          <div>
            <label class="mb-1 block text-sm font-medium">user_id</label>
            <Input
              v-model.number="form.user_id"
              type="number"
              placeholder="关联 users.id（全局通道用 0）"
            />
          </div>
          <div>
            <label class="mb-1 block text-sm font-medium">通道类型</label>
            <Select v-model="form.channel_type">
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="feishu">
                  飞书 Webhook
                </SelectItem>
                <SelectItem value="wechat">
                  微信（预留）
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <label class="mb-1 block text-sm font-medium">Webhook URL</label>
            <Input
              v-model="form.webhook_url"
              placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/xxx"
            />
          </div>
          <div class="flex items-center gap-2">
            <Switch v-model="form.is_primary" />
            <span class="text-sm">主通道（用户首选）</span>
          </div>
          <div class="flex items-center gap-2">
            <Switch v-model="form.statusActive" />
            <span class="text-sm">启用</span>
          </div>
        </div>
        <DialogFooter class="mt-4">
          <Button
            variant="outline"
            @click="dialogVisible = false"
          >
            取消
          </Button>
          <Button @click="save">
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { post } from '../api/client';
import { logger } from '../utils/logger';
import { qk, qkPrefix } from '../utils/query-key';
import AppLoading from '../components/AppLoading.vue';
import PageHeader from '../components/PageHeader.vue';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { toast } from 'vue-sonner';

// 合入设置页 tab（/settings?tab=notify）——embedded 时不渲染自身页头与页面级留白
// （与 AuditView / WifiView / ErrorLogView 同口径）
const props = defineProps<{ embedded?: boolean }>();

interface Channel {
  id: number;
  user_id: number;
  channel_type: string;
  webhook_url: string;
  is_primary: boolean;
  scope: string | null;
  status: string;
  last_sent_at: string | null;
  /** 收件人展示名（服务端 list 平铺单键，兜底链 display_name→nickname→phone；皆空为 null，文案「未知用户」在本端兜） */
  user_display_name?: string | null;
}

const queryClient = useQueryClient();
const listQuery = useQuery({
  queryKey: qk('notify_channel.list'),
  queryFn: async () => {
    const data = await post<{ channels?: Channel[] } | Channel[]>('notify_channel.list', {});
    if (Array.isArray(data)) return data;
    return Array.isArray(data.channels) ? data.channels : [];
  },
  staleTime: 30_000,
  throwOnError: false,
});
const rows = computed<Channel[]>(() => listQuery.data.value || []);
watch(() => listQuery.error.value, (err) => {
  if (err) logger.warn('notify_channel.list 失败', err);
});

const dialogVisible = ref(false);
const editing = ref<Channel | null>(null);
const sendingId = ref<number | null>(null);
const form = ref<{
  user_id: number;
  channel_type: string;
  webhook_url: string;
  is_primary: boolean;
  statusActive: boolean;
}>({
  user_id: 0,
  channel_type: 'feishu',
  webhook_url: '',
  is_primary: false,
  statusActive: true,
});

function openCreate(): void {
  editing.value = null;
  form.value = { user_id: 0, channel_type: 'feishu', webhook_url: '', is_primary: false, statusActive: true };
  dialogVisible.value = true;
}

function openEdit(row: Channel): void {
  editing.value = row;
  form.value = {
    user_id: row.user_id,
    channel_type: row.channel_type,
    webhook_url: row.webhook_url,
    is_primary: row.is_primary,
    statusActive: row.status === 'active',
  };
  dialogVisible.value = true;
}

async function save(): Promise<void> {
  if (!form.value.webhook_url.trim()) {
    toast.error('webhook_url 必填');
    return;
  }
  if (!form.value.user_id) {
    toast.error('user_id 必填');
    return;
  }
  try {
    await post('notify_channel.save', {
      id: editing.value?.id,
      user_id: form.value.user_id,
      channel_type: form.value.channel_type,
      webhook_url: form.value.webhook_url.trim(),
      is_primary: form.value.is_primary,
      status: form.value.statusActive ? 'active' : 'disabled',
    });
    dialogVisible.value = false;
    await queryClient.invalidateQueries(qkPrefix('notify_channel'));
    toast.success('保存成功');
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)));
  }
}

async function toggle(row: Channel): Promise<void> {
  try {
    const r = await post<{ status: string }>('notify_channel.toggle', { id: row.id });
    await queryClient.invalidateQueries(qkPrefix('notify_channel'));
    toast.success(r.status === 'active' ? '已启用' : '已禁用');
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)));
  }
}

async function del(row: Channel): Promise<void> {
  if (!confirm(`确定删除通道 #${row.id}？`)) return;
  try {
    await post('notify_channel.del', { id: row.id });
    await queryClient.invalidateQueries(qkPrefix('notify_channel'));
    toast.success('已删除');
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)));
  }
}

async function testSend(row: Channel): Promise<void> {
  sendingId.value = row.id;
  try {
    const r = await post<{ sent?: boolean; msg?: string }>('notify_channel.testSend', { id: row.id });
    if (r.sent) toast.success('测试消息已发送，请查收');
    else toast.error(r.msg || '发送失败');
    await queryClient.invalidateQueries(qkPrefix('notify_channel'));
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)));
  } finally {
    sendingId.value = null;
  }
}

function mask(url: string): string {
  const idx = url.lastIndexOf('/');
  return idx < 0 ? '***redacted***' : url.slice(0, idx + 1) + '***redacted***';
}

function channelLabel(t: string): string {
  if (t === 'feishu') return '飞书';
  if (t === 'wechat') return '微信';
  return t;
}
</script>
