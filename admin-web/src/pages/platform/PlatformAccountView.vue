<script setup lang="ts">
// 阶段3 /platform 最小集 · 平台账号：只组合既有组件与 design token，不新增组件/样式/依赖。
// 数据：platform.account.list（server/app/api/registry.ts 已注册；
//       server/app/controllers/PlatformController.ts::accountList 显式白名单投影出参）。
// 注：action-contract.d.ts 生成物尚未归口重编该族契约，按真实 handler 投影声明本地类型，不编造接口名。
import { onMounted, ref } from 'vue';
import { post } from '@/api/client';
import PageHeader from '@/components/PageHeader.vue';
import SectionTitle from '@/components/SectionTitle.vue';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow } from '@/components/ui/table';

/** accountList 出参行：id/openid/role_id/nickname/status，字段类型取自 server/app/models/PlatformAdmins.ts。 */
interface AccountRow {
  id: number;
  openid: string | null;
  role_id: number | null;
  nickname: string | null;
  status: string | null;
}
interface AccountListResult {
  accounts: AccountRow[];
  total: number;
}

const rows = ref<AccountRow[]>([]);
const loading = ref(false);
const loadError = ref('');

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    const res = await post<AccountListResult>('platform.account.list', {});
    rows.value = res.accounts;
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

function onRefresh(): void {
  void load();
}

onMounted(() => { void load(); });
</script>

<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader
      title="平台账号"
      subtitle="平台管理员不隶属任何租户，权限来自平台角色（方案 §一／§三）；platform.account.list。"
    >
      <template #badge>
        <Badge variant="secondary">
          {{ rows.length }} 个账号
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

    <SectionTitle text="全部平台账号" />
    <div class="rounded-(--style-card-radius) border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>账号</TableHead>
            <TableHead>OpenID</TableHead>
            <TableHead>角色 ID</TableHead>
            <TableHead>状态</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableEmpty
            v-if="loadError"
            :colspan="4"
          >
            {{ loadError }}
          </TableEmpty>
          <TableEmpty
            v-else-if="!loading && rows.length === 0"
            :colspan="4"
          >
            暂无平台账号数据
          </TableEmpty>
          <TableRow
            v-for="r in rows"
            :key="r.id"
          >
            <TableCell>{{ r.nickname ?? '—' }}</TableCell>
            <TableCell>{{ r.openid ?? '—' }}</TableCell>
            <TableCell>{{ r.role_id ?? '—' }}</TableCell>
            <TableCell>{{ r.status ?? '—' }}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
  </div>
</template>
