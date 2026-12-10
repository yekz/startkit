<script setup lang="ts">
import { stringValue } from '@/utils/string-value';
// 平台域 · 全局配置：平台层（global_config）可编辑配置中心。
// 数据：admin.configList / admin.configUpdate / admin.configDelete（平台会话写平台层，
//       租户会话写 tenant_configs；本页恒为平台会话）。
// 口径：平台级键只有一份值；租户级键此处改的是「平台默认值」，各租户仍可覆盖。
//       敏感项读取时脱敏，只允许整值覆盖写入。
import { computed, onMounted, ref } from 'vue';
import { toast } from 'vue-sonner';
import { post } from '@/api/client';
import PageHeader from '@/components/PageHeader.vue';
import SectionTitle from '@/components/SectionTitle.vue';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';

/** admin.configList 出参行（平台层视角：无租户覆盖态） */
interface ConfigItem {
  key: string;
  default: unknown;
  current: unknown;
  type: string;
  description: string;
  category: string;
  is_custom: boolean;
  source: 'tenant' | 'db' | 'env' | 'default';
  scope: 'platform' | 'tenant';
  platform_value: unknown;
  tenant_value: unknown;
  tenant_overridden: boolean;
  tenant_overrides: number;
  min?: number;
  max?: number;
  multiple_of?: number;
  sensitive?: boolean;
}
interface ConfigListResult {
  configs: ConfigItem[];
  total: number;
  categories?: Record<string, string>;
}

const items = ref<ConfigItem[]>([]);
const categories = ref<Record<string, string>>({});
const loading = ref(false);
const failing = ref('');
const saving = ref<string | null>(null);
const edits = ref<Record<string, unknown>>({});

const totalCount = computed(() => items.value.length);
const tenantScopedCount = computed(() => items.value.filter(c => c.scope === 'tenant').length);
const overriddenCount = computed(() => items.value.filter(c => c.is_custom).length);
const tenantOverrideSum = computed(() => items.value.reduce((acc, c) => acc + c.tenant_overrides, 0));

const grouped = computed(() => {
  const groups = new Map<string, ConfigItem[]>();
  for (const c of items.value) {
    const group = groups.get(c.category);
    if (group) group.push(c);
    else groups.set(c.category, [c]);
  }
  return Object.fromEntries(groups);
});

/** 数值输入桥：保留空串与非法输入，交给后端判；与租户页同口径 */
function toNum(v: string | number): string | number {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isNaN(n) ? n : v;
}

function editValue(key: string): string | number | undefined {
  const v = edits.value[key];
  return typeof v === 'string' || typeof v === 'number' ? v : undefined;
}

function formatDefault(v: unknown): string {
  return typeof v === 'string' ? v : JSON.stringify(v);
}

function constraintHint(cfg: ConfigItem): string {
  const parts: string[] = [];
  if (cfg.min !== undefined && cfg.max !== undefined) parts.push(`${cfg.min} ~ ${cfg.max}`);
  else if (cfg.min !== undefined) parts.push(`≥ ${cfg.min}`);
  else if (cfg.max !== undefined) parts.push(`≤ ${cfg.max}`);
  if (cfg.multiple_of) parts.push(`${cfg.multiple_of} 的整数倍`);
  return parts.join(' · ');
}

function changed(cfg: ConfigItem): boolean {
  const edit = edits.value[cfg.key];
  if (edit === undefined) return false;
  // 敏感项现值是脱敏串，不能与明文比对：只有用户输入了新值才可保存
  if (cfg.sensitive && stringValue(edit) === '') return false;
  if (cfg.type === 'boolean') return !!edit !== !!cfg.current;
  if (cfg.type === 'number') return Number(edit) !== Number(cfg.current);
  return stringValue(edit) !== String(cfg.current);
}

async function load(): Promise<void> {
  loading.value = true;
  failing.value = '';
  try {
    const res = await post<ConfigListResult>('admin.configList', {});
    items.value = res.configs;
    categories.value = res.categories ?? {};
    edits.value = {};
    for (const c of items.value) {
      // 敏感项不回填：读取值已脱敏，回填会让「保存」把掩码写回库
      if (c.sensitive) {
        edits.value[c.key] = '';
      } else {
        edits.value[c.key] = c.type === 'json' ? JSON.stringify(c.current, null, 2) : c.current;
      }
    }
  } catch (e) {
    failing.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

async function save(cfg: ConfigItem): Promise<void> {
  saving.value = cfg.key;
  try {
    let valueStr: string;
    const edit = edits.value[cfg.key];
    if (cfg.type === 'json') {
      JSON.parse(String(edit));
      valueStr = String(edit);
    } else if (cfg.type === 'number') {
      const n = Number(edit);
      if (!Number.isFinite(n)) throw new Error('必须是数字');
      const outOfRange = (cfg.min !== undefined && n < cfg.min)
        || (cfg.max !== undefined && n > cfg.max)
        || (!!cfg.multiple_of && Math.abs(n / cfg.multiple_of - Math.round(n / cfg.multiple_of)) > 1e-9);
      if (outOfRange) throw new Error(`取值须满足 ${constraintHint(cfg)}`);
      valueStr = String(n);
    } else if (cfg.type === 'boolean') {
      valueStr = edit ? 'true' : 'false';
    } else {
      valueStr = String(edit);
    }
    await post('admin.configUpdate', { key: cfg.key, value: valueStr });
    toast.success(`已保存 ${cfg.key}`);
    await load();
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)) || '保存失败');
  } finally {
    saving.value = null;
  }
}

async function reset(cfg: ConfigItem): Promise<void> {
  saving.value = cfg.key;
  try {
    await post('admin.configDelete', { key: cfg.key });
    toast.success(`${cfg.key} 已恢复默认值`);
    await load();
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)) || '重置失败');
  } finally {
    saving.value = null;
  }
}

onMounted(() => { void load(); });
</script>

<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <PageHeader
      title="全局配置"
      subtitle="平台层配置中心（admin.configList）。平台级键只有一份值；租户级键此处是平台默认值，各租户仍可覆盖。"
    >
      <template #badge>
        <Badge variant="secondary">
          {{ totalCount }} 项配置
        </Badge>
      </template>
      <template #action>
        <Button
          size="sm"
          variant="outline"
          :disabled="loading"
          @click="load"
        >
          刷新
        </Button>
      </template>
    </PageHeader>

    <div class="mb-3 text-xs text-muted-foreground">
      共 {{ totalCount }} 项 · {{ tenantScopedCount }} 项租户级可覆盖 · {{ overriddenCount }} 项平台值非默认 ·
      {{ tenantOverrideSum }} 处租户覆盖 · 敏感项读取脱敏，只接受新值覆盖
    </div>

    <div
      v-if="failing"
      class="mb-3 rounded-(--style-card-radius) border border-destructive/40 p-3 text-sm text-destructive"
    >
      {{ failing }}
    </div>

    <SectionTitle text="全部配置项" />

    <div
      v-for="(group, cat) in grouped"
      :key="cat"
      class="mb-4 overflow-hidden rounded-(--style-card-radius) border bg-card"
    >
      <div class="border-b bg-muted/40 px-3 py-2 text-sm font-medium">
        {{ categories[cat] || cat }}
        <span class="ml-2 text-xs text-muted-foreground">
          （{{ group.length }} 项 · {{ group.filter(c => c.is_custom).length }} 项已改）
        </span>
      </div>
      <div class="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead class="w-52 font-mono text-xs">
                Key
              </TableHead>
              <TableHead class="w-1/3">
                说明
              </TableHead>
              <TableHead>值</TableHead>
              <TableHead class="w-40 text-right">
                操作
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableEmpty
              v-if="!loading && group.length === 0"
              :colspan="4"
            >
              暂无配置项
            </TableEmpty>
            <TableRow
              v-for="cfg in group"
              :key="cfg.key"
            >
              <TableCell class="align-top">
                <div class="font-mono text-xs font-medium">
                  {{ cfg.key }}
                </div>
                <div class="mt-1 flex flex-wrap items-center gap-1">
                  <span
                    v-if="cfg.sensitive"
                    class="rounded bg-warning/15 px-1.5 py-0.5 text-[10px] text-warning"
                  >🔒敏感</span>
                  <span
                    class="rounded px-1.5 py-0.5 text-[10px]"
                    :class="cfg.scope === 'tenant'
                      ? 'bg-blue-500/15 text-blue-600'
                      : 'bg-muted text-muted-foreground'"
                  >{{ cfg.scope === 'tenant' ? '租户级' : '平台级' }}</span>
                  <span
                    v-if="cfg.source === 'db'"
                    class="rounded bg-green-500/15 px-1.5 py-0.5 text-[10px] text-green-600"
                  >🟢平台值</span>
                  <span
                    v-else-if="cfg.source === 'env'"
                    class="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-600"
                  >🟡环境变量</span>
                  <span
                    v-else
                    class="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                  >⚪默认</span>
                  <span
                    v-if="cfg.scope === 'tenant'"
                    class="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                  >{{ cfg.tenant_overrides }} 个租户覆盖</span>
                </div>
              </TableCell>
              <TableCell
                class="align-top text-xs break-words text-muted-foreground"
                style="word-break: break-word; white-space: normal;"
              >
                {{ cfg.description }}
              </TableCell>
              <TableCell class="align-top">
                <!-- string：敏感项不显示现值，只接受新值覆盖 -->
                <Input
                  v-if="cfg.type === 'string'"
                  :model-value="String(edits[cfg.key] ?? '')"
                  class="font-mono"
                  :placeholder="cfg.sensitive ? '已配置（不回显），输入新值覆盖' : formatDefault(cfg.default)"
                  @update:model-value="(v: string | number) => (edits[cfg.key] = v)"
                />
                <div
                  v-else-if="cfg.type === 'number'"
                  class="grid gap-0.5"
                >
                  <Input
                    :model-value="editValue(cfg.key)"
                    type="number"
                    :min="cfg.min"
                    :max="cfg.max"
                    :step="cfg.multiple_of"
                    class="w-40 font-mono"
                    :placeholder="String(cfg.default)"
                    @update:model-value="(v: string | number) => (edits[cfg.key] = toNum(v))"
                  />
                  <span
                    v-if="constraintHint(cfg)"
                    class="font-mono text-[10px] text-muted-foreground"
                  >{{ constraintHint(cfg) }}</span>
                </div>
                <div
                  v-else-if="cfg.type === 'boolean'"
                  class="py-1"
                >
                  <Switch
                    :model-value="!!edits[cfg.key]"
                    @update:model-value="(v: boolean) => (edits[cfg.key] = v)"
                  />
                </div>
                <Textarea
                  v-else-if="cfg.type === 'json'"
                  :model-value="String(edits[cfg.key] ?? '')"
                  rows="2"
                  class="font-mono"
                  :placeholder="formatDefault(cfg.default)"
                  @update:model-value="(v: string | number) => (edits[cfg.key] = v)"
                />
              </TableCell>
              <TableCell class="text-right align-top">
                <div class="flex justify-end gap-1">
                  <Button
                    size="sm"
                    :disabled="!changed(cfg) || saving === cfg.key"
                    @click="save(cfg)"
                  >
                    {{ saving === cfg.key ? '保存中…' : '保存' }}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    :disabled="saving === cfg.key || cfg.source === 'default'"
                    @click="reset(cfg)"
                  >
                    重置
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </div>
  </div>
</template>
