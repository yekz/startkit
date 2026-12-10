<script setup lang="ts">
// 阶段3 /platform 最小集 · 租户详情：只组合既有组件与 design token，不新增组件/样式/依赖。
// 数据：复用 platform.tenant.list（后端无独立详情 action），按路由 :id 从列表投影单行。
// 注：action-contract.d.ts 生成物尚未归口重编该族契约，按真实 handler 投影声明本地类型，不编造接口名。
import { computed, onMounted, ref } from 'vue';
import { post } from '@/api/client';
import PageHeader from '@/components/PageHeader.vue';
import SectionTitle from '@/components/SectionTitle.vue';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useRoute, useRouter } from 'vue-router';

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

const route = useRoute();
const router = useRouter();
const tenantId = computed(() => String(route.params.id ?? ''));
const row = ref<TenantRow | null>(null);
const loading = ref(false);
const loadError = ref('');

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    const res = await post<TenantListResult>('platform.tenant.list', {});
    row.value = res.tenants.find((t) => String(t.id) === tenantId.value) ?? null;
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

function backToList(): void {
  void router.push('/platform/tenants');
}

onMounted(() => { void load(); });
</script>

<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader
      title="租户详情"
      subtitle="跨租户只读视图；复用 platform.tenant.list 按租户 ID 投影（后端无独立详情 action）。"
    >
      <template #badge>
        <Badge variant="secondary">
          租户 #{{ tenantId }}
        </Badge>
      </template>
      <template #action>
        <Button
          size="sm"
          variant="outline"
          @click="backToList"
        >
          返回租户列表
        </Button>
      </template>
    </PageHeader>

    <SectionTitle text="基本信息" />
    <div class="rounded-(--style-card-radius) border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>字段</TableHead>
            <TableHead>值</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableEmpty
            v-if="loadError"
            :colspan="2"
          >
            {{ loadError }}
          </TableEmpty>
          <TableEmpty
            v-else-if="!loading && !row"
            :colspan="2"
          >
            未找到该租户
          </TableEmpty>
          <template v-else-if="row">
            <TableRow>
              <TableCell>租户 ID</TableCell>
              <TableCell>{{ row?.id }}</TableCell>
            </TableRow>
            <TableRow>
              <TableCell>名称</TableCell>
              <TableCell>{{ row?.name }}</TableCell>
            </TableRow>
            <TableRow>
              <TableCell>状态</TableCell>
              <TableCell>{{ row?.status }}</TableCell>
            </TableRow>
            <TableRow>
              <TableCell>套餐</TableCell>
              <TableCell>{{ row?.plan ?? '—' }}</TableCell>
            </TableRow>
            <TableRow>
              <TableCell>创建时间</TableCell>
              <TableCell>{{ row?.created_at }}</TableCell>
            </TableRow>
          </template>
        </TableBody>
      </Table>
    </div>
  </div>
</template>
