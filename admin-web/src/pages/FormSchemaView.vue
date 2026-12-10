<template>
  <div class="p-(--page-p) md:p-(--page-p-lg)">
    <template v-if="viewMode === 'schema'">
      <PageHeader
        title="表单库"
        subtitle="老板专属：编辑表单字段并发布版本"
      >
        <template #action>
          <Button
            variant="outline"
            @click="viewMode = 'mount'"
          >
            挂载配置
          </Button>
          <Button
            variant="outline"
            @click="openData()"
          >
            数据
          </Button>
          <Button @click="openCreate">
            ＋ 新建表单
          </Button>
        </template>
      </PageHeader>

      <div class="border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>名称</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>当前版本</TableHead>
              <TableHead>字段数</TableHead>
              <TableHead class="w-[360px] text-right">
                操作
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow
              v-for="s in schemas"
              :key="s.id"
            >
              <TableCell class="font-medium">
                <span class="flex flex-wrap items-center gap-1.5">
                  {{ s.name }}
                  <Badge
                    v-if="s.has_unpublished_changes"
                    variant="warning"
                  >未发布改动</Badge>
                </span>
              </TableCell>
              <TableCell>
                <Badge :variant="statusVariant(s.status)">
                  {{ statusText(s.status) }}
                </Badge>
              </TableCell>
              <TableCell class="text-muted-foreground">
                v{{ s.current_version || 0 }}
              </TableCell>
              <TableCell class="text-muted-foreground">
                {{ fieldCount(s.form_rules) }}
              </TableCell>
              <TableCell>
                <span class="flex flex-wrap justify-end gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    @click="openData(s)"
                  >看数据</Button>
                  <Button
                    v-if="s.status !== 'disabled'"
                    size="sm"
                    variant="outline"
                    @click="openEdit(s)"
                  >编辑</Button>
                  <Button
                    v-if="s.status !== 'disabled'"
                    size="sm"
                    variant="outline"
                    @click="publish(s)"
                  >发布</Button>
                  <Button
                    v-if="s.status === 'published'"
                    size="sm"
                    variant="outline"
                    @click="disable(s)"
                  >停用</Button>
                  <Button
                    v-if="s.status === 'disabled'"
                    size="sm"
                    variant="outline"
                    @click="revertDraft(s)"
                  >恢复草稿</Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    class="text-destructive"
                    @click="del(s)"
                  >删除</Button>
                </span>
              </TableCell>
            </TableRow>
            <TableRow v-if="!schemas.length">
              <TableCell
                colspan="5"
                class="h-24 text-center text-muted-foreground"
              >
                暂无表单
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>

      <!-- 新建/编辑弹窗 -->
      <Dialog
        v-model:open="editVisible"
        :close-on-overlay-click="false"
      >
        <DialogContent class="sm:max-w-[820px] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{{ editMode === 'add' ? '新建表单' : '编辑表单' }}</DialogTitle>
            <DialogDescription class="sr-only">
              编辑表单名称、字段与选项，实时预览小程序端渲染效果
            </DialogDescription>
          </DialogHeader>

          <div class="grid gap-4 py-2">
            <!-- 基础信息 -->
            <div class="grid gap-1.5">
              <Label>表单名称</Label>
              <Input
                v-model="editForm.name"
                placeholder="如：交接班检查单"
                maxlength="60"
              />
            </div>
            <div class="grid gap-1.5">
              <Label>描述（选填）</Label>
              <Textarea
                v-model="editForm.description"
                placeholder="表单用途说明"
                maxlength="300"
              />
            </div>

            <Separator />

            <!-- 字段列表编辑器 -->
            <div class="grid gap-2">
              <div class="flex items-center justify-between">
                <Label class="text-sm">字段列表</Label>
                <Button
                  size="sm"
                  variant="outline"
                  @click="addField"
                >
                  ＋ 添加字段
                </Button>
              </div>

              <div class="grid gap-2">
                <div
                  v-for="(r, i) in editForm.rules"
                  :key="i"
                  class="grid gap-2 rounded border border-border bg-muted/20 p-2 text-xs"
                >
                  <div class="flex items-center gap-2">
                    <Input
                      v-model="r.title"
                      placeholder="显示名"
                      class="w-[180px] text-xs"
                    />
                    <Select
                      :model-value="r.type"
                      @update:model-value="(v: unknown) => setFieldType(r, v)"
                    >
                      <SelectTrigger class="w-[120px] text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem
                          v-for="t in FIELD_TYPE_OPTIONS"
                          :key="t.value"
                          :value="t.value"
                        >
                          {{ t.label }}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                    <label class="flex items-center gap-1">
                      <Checkbox
                        :checked="!!r.required"
                        @update:checked="(v: unknown) => (r.required = v === true)"
                      />
                      必填
                    </label>
                    <Input
                      :model-value="r.export_key || ''"
                      placeholder="导出列(选填)"
                      class="w-[120px] text-xs"
                      @update:model-value="(v: string | number) => { r.export_key = String(v || '').trim() || undefined }"
                    />
                    <label
                      v-if="r.type === 'checklist'"
                      class="flex items-center gap-1"
                    >
                      <Checkbox
                        :checked="!!r.allRequired"
                        @update:checked="(v: unknown) => (r.allRequired = v === true)"
                      />
                      全部必勾
                    </label>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      :disabled="i === 0"
                      @click="moveField(i, -1)"
                    >
                      ↑
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      :disabled="i === editForm.rules.length - 1"
                      @click="moveField(i, 1)"
                    >
                      ↓
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      class="text-destructive"
                      @click="removeField(i)"
                    >
                      ×
                    </Button>
                  </div>

                  <!-- single_select / multi_select：编辑 options -->
                  <div
                    v-if="r.type === 'single_select' || r.type === 'multi_select'"
                    class="flex flex-wrap gap-1.5"
                  >
                    <div
                      v-for="(o, oi) in (r.options || [])"
                      :key="oi"
                      class="flex items-center gap-1"
                    >
                      <Input
                        v-model="o.value"
                        placeholder="value"
                        class="w-[80px] text-xs"
                      />
                      <Input
                        v-model="o.label"
                        placeholder="label"
                        class="w-[100px] text-xs"
                      />
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        class="text-destructive"
                        @click="removeOption(i, oi)"
                      >
                        ×
                      </Button>
                    </div>
                    <Button
                      size="xs"
                      variant="outline"
                      @click="addOption(i)"
                    >
                      ＋ 选项
                    </Button>
                  </div>

                  <!-- checklist：编辑 items（key 后端自动生成） -->
                  <div
                    v-if="r.type === 'checklist'"
                    class="flex flex-wrap gap-1.5"
                  >
                    <div
                      v-for="(it, itj) in (r.items || [])"
                      :key="itj"
                      class="flex items-center gap-1"
                    >
                      <Input
                        v-model="it.title"
                        placeholder="勾选项显示名"
                        class="w-[160px] text-xs"
                      />
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        class="text-destructive"
                        @click="removeItem(i, itj)"
                      >
                        ×
                      </Button>
                    </div>
                    <Button
                      size="xs"
                      variant="outline"
                      @click="addItem(i)"
                    >
                      ＋ 勾选项
                    </Button>
                  </div>

                  <!-- image：maxCount + aiCheck -->
                  <div
                    v-if="r.type === 'image'"
                    class="flex flex-wrap items-center gap-2 text-xs"
                  >
                    <span class="text-muted-foreground">最多张数：</span>
                    <Input
                      v-model.number="r.maxCount"
                      type="number"
                      min="1"
                      max="9"
                      class="w-[60px] text-xs"
                    />
                    <label class="flex items-center gap-1">
                      <Checkbox
                        :checked="!!r.aiCheck?.enabled"
                        @update:checked="(v: unknown) => toggleAiCheck(i, v === true)"
                      />
                      AI 审核
                    </label>
                    <Input
                      v-if="r.aiCheck?.enabled"
                      v-model="r.aiCheck.ruleText"
                      placeholder="审核规则描述"
                      class="w-[200px] text-xs"
                    />
                  </div>
                </div>
                <div
                  v-if="!editForm.rules.length"
                  class="text-center text-xs text-muted-foreground py-4"
                >
                  暂无字段，点「＋ 添加字段」开始
                </div>
              </div>
            </div>

            <Separator />

            <!-- 实时预览 -->
            <div class="grid gap-2">
              <Label class="text-sm">实时预览</Label>
              <div class="rounded border border-border bg-muted/10 p-3">
                <SchemaForm
                  :rules="editForm.rules"
                  :model-value="previewData"
                  @update:model-value="(v: unknown) => { previewData = v as typeof previewData }"
                />
              </div>
            </div>

            <!-- JSON 预览 -->
            <details class="rounded border border-border bg-muted/5 text-xs">
              <summary class="cursor-pointer px-2 py-1 text-muted-foreground">
                查看 JSON
              </summary>
              <pre class="px-2 py-1 text-[10px] text-muted-foreground overflow-x-auto">{{ JSON.stringify(editForm.rules, null, 2) }}</pre>
            </details>
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              @click="editVisible = false"
            >
              取消
            </Button>
            <Button
              :disabled="saving"
              @click="save"
            >
              保存草稿
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <!-- 删除表单二次确认（声明式 AlertDialog，禁 window.confirm 原生弹窗） -->
      <AlertDialog v-model:open="delConfirmOpen">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除表单</AlertDialogTitle>
            <AlertDialogDescription>
              确认删除表单「{{ pendingSchema?.name }}」？（已被挂载引用的表单无法删除）
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction @click="doDelConfirm">
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </template>

    <FormMountView
      v-else-if="viewMode === 'mount'"
      :embedded="true"
      @back="viewMode = 'schema'"
    />

    <FormSubmissionListView
      v-else
      :key="`data-${dataSchemaId ?? 'all'}`"
      :embedded="true"
      :schemas="schemas"
      :initial-schema-id="dataSchemaId"
      @back="viewMode = 'schema'"
    />
  </div>
</template>

<script setup lang="ts">
import { parseJson } from '@/utils/json';
import { onMounted, reactive, ref } from 'vue';
import { toast } from 'vue-sonner';
import { post } from '../api/client';
import PageHeader from '../components/PageHeader.vue';
import SchemaForm from '../components/SchemaForm.vue';
import FormMountView from './FormMountView.vue';
import FormSubmissionListView from './FormSubmissionListView.vue';
import type { FormRule } from '../components/schema-form-types';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';

const FIELD_TYPE_OPTIONS = [
  { value: 'text', label: '文本 text' },
  { value: 'textarea', label: '长文本 textarea' },
  { value: 'number', label: '数字 number' },
  { value: 'single_select', label: '单选 single_select' },
  { value: 'multi_select', label: '多选 multi_select' },
  { value: 'datetime', label: '时间 datetime' },
  { value: 'image', label: '图片 image' },
  { value: 'checklist', label: '勾选集 checklist' },
  { value: 'person_select', label: '人员单选 person_select' },
];
function setFieldType(r: { type: string }, v: unknown): void {
  const val = String(v);
  if (FIELD_TYPE_OPTIONS.some((o) => o.value === val)) {
    r.type = val;
  }
}

interface SchemaRow {
  id: number;
  name: string;
  description: string | null;
  status: 'draft' | 'published' | 'disabled';
  current_version: number;
  form_rules: string;
  /** 草稿字段与最新发布版本快照不一致（form_schema.list 注真值，其余通路 false） */
  has_unpublished_changes: boolean;
}

const schemas = ref<SchemaRow[]>([]);
/** 视图切换：'schema' = 表单库，'mount' = 挂载配置，'data' = 数据（后两者嵌入式复用同级页面组件，owner 护栏在后端 handler 不变） */
const viewMode = ref<'schema' | 'mount' | 'data'>('schema');
/** 数据视图的表单过滤初值：列表行「看数据」带入，页头「数据」按钮不带（= 全量） */
const dataSchemaId = ref<number | null>(null);
const editVisible = ref(false);
const editMode = ref<'add' | 'edit'>('add');
const saving = ref(false);
const editForm = reactive({
  id: undefined as number | undefined,
  name: '',
  description: '',
  rules: [] as FormRule[],
});
const previewData = ref<Record<string, unknown>>({});

function statusText(s: string) {
  return { draft: '草稿', published: '已发布', disabled: '已停用' }[s as SchemaRow['status']] || s;
}
function statusVariant(s: string) {
  return s === 'published' ? 'default' : s === 'disabled' ? 'secondary' : 'outline';
}
function fieldCount(rulesOrStr: unknown): number {
  if (!rulesOrStr) return 0;
  try {
    const arr = typeof rulesOrStr === 'string' ? parseJson<unknown>(rulesOrStr, null) : rulesOrStr;
    return Array.isArray(arr) ? arr.length : 0;
  } catch { return 0; }
}

function openData(s?: SchemaRow): void {
  dataSchemaId.value = s ? s.id : null;
  viewMode.value = 'data';
}

function openCreate(): void {
  editMode.value = 'add';
  editForm.id = undefined;
  editForm.name = '';
  editForm.description = '';
  editForm.rules = [];
  previewData.value = {};
  editVisible.value = true;
}

function openEdit(s: SchemaRow): void {
  editMode.value = 'edit';
  editForm.id = s.id;
  editForm.name = s.name;
  editForm.description = s.description || '';
  try {
    editForm.rules = parseJson<FormRule[]>(s.form_rules, []);
  } catch {
    editForm.rules = [];
  }
  previewData.value = {};
  editVisible.value = true;
}

function addField(): void {
  editForm.rules.push({ field: '', title: '新字段', type: 'text' });
}
function removeField(i: number): void { editForm.rules.splice(i, 1); }
function moveField(i: number, dir: number): void {
  const ni = i + dir;
  if (ni < 0 || ni >= editForm.rules.length) return;
  const [m] = editForm.rules.splice(i, 1);
  if (!m) return;
  editForm.rules.splice(ni, 0, m);
}
function addOption(i: number): void {
  const rule = editForm.rules[i];
  if (!rule) return;
  rule.options = [...(rule.options || []), { label: '', value: '' }];
}
function removeOption(i: number, oi: number): void {
  const rule = editForm.rules[i];
  if (!rule) return;
  rule.options?.splice(oi, 1);
}
function addItem(i: number): void {
  const rule = editForm.rules[i];
  if (!rule) return;
  const cur = rule.items || [];
  // key 留空串＝交后端 FormSchemaValidator 生成 slug（`^[A-Za-z][A-Za-z0-9_]{0,49}$` 不匹配即补自动生成）。
  rule.items = [...cur, { key: '', title: '' }];
}
function removeItem(i: number, itj: number): void {
  const rule = editForm.rules[i];
  if (!rule) return;
  rule.items?.splice(itj, 1);
}
function toggleAiCheck(i: number, enabled: boolean): void {
  const rule = editForm.rules[i];
  if (!rule) return;
  if (enabled) {
    if (!rule.aiCheck) rule.aiCheck = { enabled: true };
    rule.aiCheck.enabled = true;
  } else {
    rule.aiCheck = undefined;
  }
}

async function save(): Promise<void> {
  if (!editForm.name.trim()) { toast.error('请输入表单名称'); return; }
  if (!editForm.rules.length) { toast.error('至少添加一个字段'); return; }
  saving.value = true;
  try {
    await post('form_schema.save', {
      id: editForm.id,
      name: editForm.name,
      description: editForm.description || null,
      form_rules: editForm.rules,
    });
    toast.success('已保存草稿');
    editVisible.value = false;
    await load();
  } catch (e) {
    toast.error((e instanceof Error ? e.message : String(e)));
  } finally { saving.value = false; }
}

async function publish(s: SchemaRow): Promise<void> {
  try {
    await post('form_schema.publish', { id: s.id });
    toast.success('已发布，新版本号 +1');
    await load();
  } catch (e) { toast.error((e instanceof Error ? e.message : String(e))); }
}

async function disable(s: SchemaRow): Promise<void> {
  try {
    await post('form_schema.disable', { id: s.id });
    toast.success('已停用');
    await load();
  } catch (e) { toast.error((e instanceof Error ? e.message : String(e))); }
}

async function revertDraft(s: SchemaRow): Promise<void> {
  try {
    await post('form_schema.revertDraft', { id: s.id });
    toast.success('已恢复为草稿');
    await load();
  } catch (e) { toast.error((e instanceof Error ? e.message : String(e))); }
}

const delConfirmOpen = ref(false);
const pendingSchema = ref<SchemaRow | null>(null);

function del(s: SchemaRow): void {
  pendingSchema.value = s;
  delConfirmOpen.value = true;
}

async function doDelConfirm(): Promise<void> {
  delConfirmOpen.value = false;
  const s = pendingSchema.value;
  if (!s) return;
  try {
    await post('form_schema.del', { id: s.id });
    toast.success('已删除');
    await load();
  } catch (e) { toast.error((e instanceof Error ? e.message : String(e))); }
}

async function load(): Promise<void> {
  try {
    const r = await post<SchemaRow[]>('form_schema.list', {});
    schemas.value = Array.isArray(r) ? r : [];
  } catch (e) { toast.error((e instanceof Error ? e.message : String(e))); }
}

onMounted(load);
</script>
