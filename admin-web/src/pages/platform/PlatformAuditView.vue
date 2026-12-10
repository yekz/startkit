<script setup lang="ts">
// 平台域 · 全局审计：只组合既有组件与 design token，不新增组件/样式/依赖。
// 数据：platform.audit.list（server/app/api/registry.ts 已注册；
//       server/app/services/platform.ts::listGlobalAuditLogs 按 id 倒序取最近 100 条，跨租户）。
// 出网口径：before/after 明细不进列表出参，页面只展示元信息。
import { onMounted, ref } from 'vue';
import { post } from '@/api/client';
import PageHeader from '@/components/PageHeader.vue';
import SectionTitle from '@/components/SectionTitle.vue';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow } from '@/components/ui/table';

/** auditList 出参行：审计元信息，不含明细。 */
interface AuditRow {
  id: number;
  team_id: number | null;
  user_id: number | null;
  action: string;
  target_type: string | null;
  target_id: number | null;
  created_at: string;
}
interface AuditListResult {
  logs: AuditRow[];
  total: number;
}

const rows = ref<AuditRow[]>([]);
const loading = ref(false);
const loadError = ref('');

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    const res = await post<AuditListResult>('platform.audit.list', {});
    rows.value = res.logs;
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

function onRefresh(): void {
  void load();
}

/** 目标列按 target_type / target_id 拼装，两者皆空时落占位符。 */
function targetTextOf(r: AuditRow): string {
  if (!r.target_type && r.target_id == null) return '—';
  return `${r.target_type ?? '—'} #${r.target_id ?? '—'}`;
}

onMounted(() => { void load(); });
</script>

<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader
      title="全局审计"
      subtitle="跨租户审计日志（platform.audit.list），最近 100 条；明细不进列表出参。"
    >
      <template #badge>
        <Badge variant="secondary">
          {{ rows.length }} 条
        </Badge>
      </template>
      <template #action>
        <Button
          size="sm"
          variant="outline"
          :disabled="loading"
          @click="onRefresh"
        >
          刷新
        </Button>
      </template>
    </PageHeader>

    <SectionTitle text="全部审计记录" />
    <div class="rounded-(--style-card-radius) border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>ID</TableHead>
            <TableHead>租户</TableHead>
            <TableHead>操作人</TableHead>
            <TableHead>动作</TableHead>
            <TableHead>目标</TableHead>
            <TableHead>时间</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableEmpty
            v-if="loadError"
            :colspan="6"
          >
            {{ loadError }}
          </TableEmpty>
          <TableEmpty
            v-else-if="!loading && rows.length === 0"
            :colspan="6"
          >
            暂无审计记录
          </TableEmpty>
          <TableRow
            v-for="r in rows"
            :key="r.id"
          >
            <TableCell>{{ r.id }}</TableCell>
            <TableCell>{{ r.team_id ?? '—' }}</TableCell>
            <TableCell>{{ r.user_id ?? '—' }}</TableCell>
            <TableCell>{{ r.action }}</TableCell>
            <TableCell>{{ targetTextOf(r) }}</TableCell>
            <TableCell>{{ r.created_at }}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
  </div>
</template>
