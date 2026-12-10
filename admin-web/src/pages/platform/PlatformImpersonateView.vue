<script setup lang="ts">
import { stringValue } from '@/utils/string-value';
// 平台域 · 进入租户：只组合既有组件与 design token，不新增组件/样式/依赖。
// 数据：platform.tenant.list → platform.member.list → platform.impersonate.start。
// 会话：重签 token 落地后重载页面，清掉平台域缓存；路由守卫按 auth.scope 弹回 /app 域。
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { post } from '@/api/client';
import { applyReissuedToken, refreshSession } from '@/teams/auth';
import PageHeader from '@/components/PageHeader.vue';
import SectionTitle from '@/components/SectionTitle.vue';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

interface TenantRow {
  id: number;
  name: string;
  status: string;
}
interface TenantListResult {
  tenants: TenantRow[];
  total: number;
}
/** memberList 出参行：成员主键与展示名，敏感列不回显。 */
interface MemberRow {
  id: number;
  team_id: number | null;
  nickname: string | null;
  display_name: string | null;
  role_id: number | null;
  status: string | null;
}
interface MemberListResult {
  members: MemberRow[];
  total: number;
}
interface ImpersonateResult {
  token: string;
  impersonation_session_id: number;
  team_id: number;
  member_id: number;
  readonly: true;
  expires_at: string;
}

const router = useRouter();
const tenants = ref<TenantRow[]>([]);
const members = ref<MemberRow[]>([]);
const selectedTeamId = ref('');
const selectedMemberId = ref('');
const loadingTenants = ref(false);
const loadingMembers = ref(false);
const submitting = ref(false);
const loadError = ref('');
const actionError = ref('');

async function loadTenants(): Promise<void> {
  loadingTenants.value = true;
  loadError.value = '';
  try {
    const res = await post<TenantListResult>('platform.tenant.list', {});
    tenants.value = res.tenants;
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  } finally {
    loadingTenants.value = false;
  }
}

async function loadMembers(teamId: number): Promise<void> {
  loadingMembers.value = true;
  actionError.value = '';
  try {
    const res = await post<MemberListResult>('platform.member.list', { team_id: teamId });
    members.value = res.members;
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : String(e);
  } finally {
    loadingMembers.value = false;
  }
}

/** 换租户即作废已选成员，避免拿上一租户的 member_id 提交。 */
function onTeamChange(value: unknown): void {
  selectedTeamId.value = value == null ? '' : stringValue(value);
  selectedMemberId.value = '';
  members.value = [];
  actionError.value = '';
  if (selectedTeamId.value) void loadMembers(Number(selectedTeamId.value));
}

function onMemberChange(value: unknown): void {
  selectedMemberId.value = value == null ? '' : stringValue(value);
}

function memberLabelOf(m: MemberRow): string {
  const name = m.display_name || m.nickname || `成员 #${m.id}`;
  return `${name} · 角色 ${m.role_id ?? '—'}`;
}

const canEnter = computed(() =>
  !!selectedTeamId.value && !!selectedMemberId.value && !submitting.value);

async function onEnter(): Promise<void> {
  if (!canEnter.value) return;
  submitting.value = true;
  actionError.value = '';
  try {
    const res = await post<ImpersonateResult>('platform.impersonate.start', {
      team_id: Number(selectedTeamId.value),
      member_id: Number(selectedMemberId.value),
    });
    applyReissuedToken({ token: res.token, scope: 'tenant', team_id: res.team_id });
    await refreshSession();
    await router.replace('/app/audit-monthly');
    window.location.reload();
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : String(e);
  } finally {
    submitting.value = false;
  }
}

onMounted(() => { void loadTenants(); });
</script>

<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader
      title="进入租户"
      subtitle="以目标租户成员身份只读进入（platform.impersonate.start）。写类操作由服务层拒绝。"
    >
      <template #badge>
        <Badge variant="outline">
          只读 · 12 h
        </Badge>
      </template>
    </PageHeader>

    <SectionTitle text="选择目标" />
    <div class="flex flex-wrap items-center gap-(--gap-md) rounded-(--style-card-radius) border bg-card p-4">
      <Select
        :model-value="selectedTeamId"
        @update:model-value="onTeamChange"
      >
        <SelectTrigger class="w-[220px]">
          <SelectValue placeholder="选择租户" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem
            v-for="t in tenants"
            :key="String(t.id)"
            :value="String(t.id)"
          >
            {{ t.name }}
          </SelectItem>
        </SelectContent>
      </Select>

      <Select
        :model-value="selectedMemberId"
        :disabled="!selectedTeamId || loadingMembers"
        @update:model-value="onMemberChange"
      >
        <SelectTrigger class="w-[240px]">
          <SelectValue placeholder="选择成员" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem
            v-for="m in members"
            :key="String(m.id)"
            :value="String(m.id)"
          >
            {{ memberLabelOf(m) }}
          </SelectItem>
        </SelectContent>
      </Select>

      <Button
        size="sm"
        :disabled="!canEnter || loadingTenants"
        @click="onEnter"
      >
        只读进入
      </Button>
    </div>

    <p
      v-if="loadError || actionError"
      class="mt-2 text-[13px] text-destructive"
    >
      {{ loadError || actionError }}
    </p>
    <p
      v-else-if="selectedTeamId && !loadingMembers && members.length === 0"
      class="mt-2 text-[13px] text-muted-foreground"
    >
      该租户暂无可用成员
    </p>
  </div>
</template>
