<script setup lang="ts">
// 阶段3 /platform 最小集 · 租户列表：只组合既有组件与 design token，不新增组件/样式/依赖。
// 数据：platform.tenant.list（server/app/api/registry.ts 已注册；
//       server/app/controllers/PlatformController.ts::tenantList 显式白名单投影出参）。
// 注：packages/common/action-contract.d.ts 为生成物，尚未归口重编该族契约条目，
//     故按真实 handler 投影声明本地类型，不引用未生成的 ActionContract 条目，不编造接口名。
import { onMounted, ref } from 'vue';
import { post } from '@/api/client';
import PageHeader from '@/components/PageHeader.vue';
import SectionTitle from '@/components/SectionTitle.vue';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useRouter } from 'vue-router';

/** tenantList 出参行：id/name/status/plan/created_at，字段类型取自 server/app/models/Teams.ts。 */
interface TenantRow {
  id: number;
  name: string;
  status: string;
  plan: string | null;
  created_at: string;
}
interface TenantListResult {
  tenants: TenantRow[];
  total: number;
}

const router = useRouter();
const rows = ref<TenantRow[]>([]);
const loading = ref(false);
const loadError = ref('');

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    const res = await post<TenantListResult>('platform.tenant.list', {});
    rows.value = res.tenants;
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

function onRefresh(): void {
  void load();
}

function openDetail(id: number): void {
  void router.push(`/platform/tenants/${id}`);
}

onMounted(() => { void load(); });
</script>

<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader
      title="租户管理"
      subtitle="SaaS 平台视角：跨租户统一管理（platform.tenant.list）。"
    >
      <template #badge>
        <Badge variant="secondary">
          {{ rows.length }} 个租户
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

    <SectionTitle text="全部租户" />
    <div class="rounded-(--style-card-radius) border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>租户</TableHead>
            <TableHead>状态</TableHead>
            <TableHead>套餐</TableHead>
            <TableHead>创建时间</TableHead>
            <TableHead class="text-right">
              操作
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableEmpty
            v-if="loadError"
            :colspan="5"
          >
            {{ loadError }}
          </TableEmpty>
          <TableEmpty
            v-else-if="!loading && rows.length === 0"
            :colspan="5"
          >
            暂无租户数据
          </TableEmpty>
          <TableRow
            v-for="r in rows"
            :key="r.id"
          >
            <TableCell>{{ r.name }}</TableCell>
            <TableCell>{{ r.status }}</TableCell>
            <TableCell>{{ r.plan ?? '—' }}</TableCell>
            <TableCell>{{ r.created_at }}</TableCell>
            <TableCell class="text-right">
              <Button
                size="sm"
                variant="outline"
                @click="openDetail(r.id)"
              >
                查看详情
              </Button>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
  </div>
</template>
