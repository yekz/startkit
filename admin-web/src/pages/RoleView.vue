<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader
      :title="pageTitle"
      :subtitle="pageSubtitle"
    >
      <template #action>
        <Button @click="openCreate">
          新建角色
        </Button>
      </template>
    </PageHeader>

    <div
      v-if="roleListQuery.isLoading.value"
      class="py-12 text-center text-muted-foreground"
    >
      <AppLoading />
    </div>

    <div
      v-for="r in roles"
      :key="r.id"
      class="mb-3 rounded-(--style-card-radius) border bg-card p-(--card-p)"
    >
      <div class="mb-2 flex items-center gap-(--gap-md)">
        <span class="text-[15px] font-semibold">{{ r.name }}</span>
        <Badge
          v-if="r.builtin"
          variant="secondary"
        >
          预置
        </Badge>
        <span class="text-muted-foreground">{{ r.permissions?.length || 0 }} 项权限 · 授权 {{ r.grant_count || 0 }} 人</span>
      </div>
      <div class="flex flex-wrap gap-1.5">
        <span
          v-for="p in r.permissions || []"
          :key="p"
          class="rounded bg-primary/10 px-2 py-0.5 text-xs text-primary"
        >{{ permLabel(p) }}</span>
        <span
          v-if="!r.permissions?.length"
          class="text-muted-foreground"
        >未配置权限（纯标记角色）</span>
      </div>
      <div class="mt-2.5 flex gap-(--gap-base)">
        <Button
          size="sm"
          variant="outline"
          @click="openEdit(r)"
        >
          编辑
        </Button>
        <Button
          v-if="!r.builtin"
          size="sm"
          variant="outline"
          class="text-destructive"
          @click="onDelete(r)"
        >
          删除
        </Button>
      </div>
    </div>
    <div
      v-if="!roleListQuery.isLoading.value && !roles.length"
      class="py-12 text-center text-muted-foreground"
    >
      暂无角色
    </div>

    <!-- 新建/编辑角色 -->
    <Dialog v-model:open="dialogVisible">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ editing ? '编辑角色' : '新建角色' }}</DialogTitle>
          <DialogDescription class="sr-only">
            配置角色名称与权限点
          </DialogDescription>
        </DialogHeader>
        <Input
          v-model="form.name"
          placeholder="角色名（≤20 字）"
          maxlength="20"
          class="mb-3"
        />
        <div class="my-2 font-medium">
          权限点
        </div>
        <div
          v-for="g in permGroups"
          :key="g.name"
          class="mb-2"
        >
          <div class="my-1.5 text-xs text-muted-foreground">
            {{ g.name }}
          </div>
          <div class="grid grid-cols-2 gap-1.5">
            <label
              v-for="p in g.items"
              :key="p.key"
              class="flex items-center gap-1.5 text-[13px]"
            >
              <Checkbox
                :checked="form.permissions.includes(p.key)"
                @update:checked="(v: unknown) => togglePerm(p.key, v === true)"
              />
              <span>{{ p.label }}</span>
            </label>
          </div>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            @click="dialogVisible = false"
          >
            取消
          </Button>
          <Button @click="onSave">
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- 删除角色确认（声明式 AlertDialog） -->
    <AlertDialog v-model:open="deleteConfirmOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>确认删除角色</AlertDialogTitle>
          <AlertDialogDescription>
            确认删除角色「{{ pendingDelete?.name }}」？相关授权一并清理。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            class="bg-destructive text-white hover:bg-destructive/90"
            @click="confirmDelete"
          >
            确认删除
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { post } from '../api/client';
// 权限点清单与分组顺序来自 canon 派生生成物（AUD-P2）：全量 28 项，覆盖所有可授予权限点。
import { PERM_ITEMS, PERM_GROUP_ORDER } from '../api/rbac-perms.generated';
import { logger } from '../utils/logger';
import { qk } from '../utils/query-key';
import AppLoading from '../components/AppLoading.vue';
import PageHeader from '../components/PageHeader.vue';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { toast } from 'vue-sonner';
interface RoleInfo {
  id?: number | string;
  name: string;
  permissions: string[];
  builtin: boolean;
  desc?: string;
  grant_count?: number;
  /** L-01：乐观锁版本号（role.update 提交用）。 */
  version?: number;
}

// 平台域与租户域共用本页：标题与可授予权限点按 route.meta.scope 分离。
const route = useRoute();
const isPlatform = computed(() => route.meta.scope === 'platform');
const pageTitle = computed(() => (isPlatform.value ? '平台角色' : '角色管理'));
const pageSubtitle = computed(() =>
  isPlatform.value
    ? '平台角色决定平台账号能做什么：租户管理、平台账号、全局配置、全局审计、进入租户。只列 platform.* 权限。'
    : '角色模板库按登录模式隔离：租户模式只看本租户可授权的模板（老板／店长／店员）。预置角色可改名改权限、不可删除。'
);

// PERM_GROUP_ORDER 决定分组渲染顺序，PERM_ITEMS 提供各项元数据。
// 作用域过滤：平台页只列 platform.*，租户页只列非 platform.*，与后端 assertPermScope 同口径。
const scopedPerms = computed(() =>
  PERM_ITEMS.filter((p) => (isPlatform.value ? p.key.startsWith('platform.') : !p.key.startsWith('platform.')))
);
const permGroups = computed(() =>
  PERM_GROUP_ORDER.map((name) => ({ name, items: scopedPerms.value.filter((p) => p.group === name) })).filter(
    (g) => g.items.length > 0
  )
);

const queryClient = useQueryClient();
const roleListQuery = useQuery({
  queryKey: qk('role.list'),
  queryFn: async () => {
    const r = await post<{ roles: RoleInfo[] }>('role.list', {});
    return r.roles;
  },
  staleTime: 30_000,
  throwOnError: false,
});
const roles = computed<RoleInfo[]>(() => roleListQuery.data.value || []);
watch(() => roleListQuery.error.value, (err) => {
  if (err) logger.warn('role.list 失败', err);
});

const dialogVisible = ref(false);
const editing = ref<RoleInfo | null>(null);
const form = ref<{ name: string; permissions: string[] }>({ name: '', permissions: [] });

function permLabel(key: string): string {
  return PERM_ITEMS.find((p) => p.key === key)?.label || key;
}

function openCreate(): void {
  editing.value = null;
  form.value = { name: '', permissions: [] };
  dialogVisible.value = true;
}

function openEdit(r: RoleInfo): void {
  editing.value = r;
  form.value = {
    name: r.name,
    permissions: [...r.permissions],
  };
  dialogVisible.value = true;
}

function togglePerm(key: string, on: boolean): void {
  form.value.permissions = on
    ? [...form.value.permissions, key]
    : form.value.permissions.filter((p) => p !== key);
}

async function onSave(): Promise<void> {
  const name = form.value.name.trim();
  if (!name) {
    toast.error('角色名必填');
    return;
  }
  try {
    if (editing.value) {
      await post('role.update', { role_id: editing.value.id, version: editing.value.version, name, permissions: form.value.permissions });
    } else {
      await post('role.create', { name, permissions: form.value.permissions });
    }
    dialogVisible.value = false;
    void queryClient.invalidateQueries({ queryKey: ['role.list'] });
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)));
  }
}

const deleteConfirmOpen = ref(false);
const pendingDelete = ref<RoleInfo | null>(null);
function onDelete(r: RoleInfo): void {
  pendingDelete.value = r;
  deleteConfirmOpen.value = true;
}
async function confirmDelete(): Promise<void> {
  const r = pendingDelete.value;
  deleteConfirmOpen.value = false;
  if (!r) return;
  try {
    await post('role.delete', { role_id: r.id });
    void queryClient.invalidateQueries({ queryKey: ['role.list'] });
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)));
  }
}
</script>
