<template>
  <div class="space-y-4">
    <div
      v-if="loading"
      class="py-8 text-center text-muted-foreground text-sm"
    >
      加载中…
    </div>
    <div
      v-else-if="errorMsg"
      class="py-8 text-center text-sm text-destructive"
    >
      {{ errorMsg }}
    </div>

    <template v-else-if="cards.length > 0">
      <div
        v-for="card in cards"
        :key="card.id"
        class="rounded-lg border border-border bg-card p-4"
      >
        <div class="mb-3 flex items-center justify-between border-b border-border pb-2">
          <div class="text-base font-semibold text-foreground">
            {{ slotLabel(card.slot) }}
          </div>
          <span
            v-if="card.aiStatus"
            :class="aiBadgeClass(card.aiStatus)"
          >{{ aiText(card.aiStatus) }}</span>
        </div>

        <!-- AI 转人工的原因段（仅 skipped 非空）：与小程序端 form-submission-view 同口径 -->
        <div
          v-if="card.aiNote"
          class="mb-3 rounded-md bg-warning/10 px-2 py-1 text-xs text-warning"
        >
          {{ card.aiNote }}
        </div>

        <div
          v-for="field in card.fields"
          :key="field.key"
          class="py-2"
        >
          <div class="mb-1 text-xs text-muted-foreground">
            {{ field.label }}
          </div>

          <template v-if="field.kind === 'text'">
            <div class="text-sm text-foreground">
              {{ field.text }}
            </div>
          </template>

          <template v-else-if="field.kind === 'image'">
            <div class="flex flex-wrap gap-2">
              <!-- 展示位 80px 小图 → sm 档缩略图；点击预览仍用原图 url（display / preview 分离） -->
              <img
                v-for="url in field.imageUrls"
                :key="url"
                :src="thumbSrc(url, 'sm')"
                class="h-20 w-20 cursor-pointer rounded-md border border-border object-cover hover:opacity-80"
                @error="onThumbError($event, url)"
                @click="previewImage(url, field.imageUrls!)"
              >
            </div>
          </template>

          <template v-else-if="field.kind === 'checklist'">
            <div class="space-y-1">
              <div
                v-for="it in field.items"
                :key="it.key"
                class="flex items-start gap-2 text-sm"
              >
                <span :class="it.checked ? 'text-success' : 'text-muted-foreground'">{{ it.checked ? '✓' : '○' }}</span>
                <span :class="it.checked ? 'text-foreground' : 'text-muted-foreground'">{{ it.title }}</span>
              </div>
              <div
                v-if="field.note"
                class="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground"
              >
                备注：{{ field.note }}
              </div>
            </div>
          </template>

          <template v-else>
            <pre class="overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs text-muted-foreground">{{ field.text }}</pre>
          </template>
        </div>

        <div
          v-if="card.submittedAt"
          class="mt-3 text-right text-xs text-muted-foreground"
        >
          {{ card.submittedAt }}
        </div>
      </div>
    </template>

    <div
      v-else
      class="py-8 text-center text-muted-foreground text-sm"
    >
      暂无表单填写记录
    </div>
  </div>
</template>

<script setup lang="ts">
import { parseJson } from '@/utils/json';
import { ref, watch } from 'vue';
import { post } from '@/api/client';
import { thumbSrc, onThumbError } from '@/utils/url';
import { dictText } from '@/utils/dict';
import { DESC } from '@/api/canon-enums.generated';
import { loadUsers, userName } from '@/teams/users';

interface SubmissionRow {
  id: number;
  slot: string;
  content: string;
  schema_id: number;
  schema_version: number;
  ai_status: string | null;
  /** 核验结果 JSON 串（降级时的可判别原因段在顶层 summary） */
  ai_result: string | null;
  submitted_at: string | null;
}

/**
 * 版本快照里的一条字段规则（`form_schema.versions.form_rules` 元素的服务端形状，
 * 单源＝server/app/services/FormSchemaValidator.ts::FormRule）。
 * 只声明本页消费的字段面；未声明键（required/export_key/aiCheck/threshold）不参与渲染。
 */
interface RuleField {
  field: string;
  title?: string;
  type?: string;
  options?: Array<{ label?: string; value?: unknown }>;
  items?: Array<{ key?: string; title?: string }>;
}

type FieldKind = 'text' | 'image' | 'checklist' | 'json';

interface DisplayField {
  key: string;
  label: string;
  kind: FieldKind;
  text?: string;
  imageUrls?: string[];
  items?: Array<{ key: string; title: string; checked: boolean }>;
  note?: string;
}

interface SubmissionCard {
  id: number;
  slot: string;
  aiStatus: string | null;
  /** AI 降级（skipped）时的原因说明；其余状态恒空串（不占位） */
  aiNote: string;
  submittedAt: string | null;
  fields: DisplayField[];
}

const props = defineProps<{
  teamId: number;
  refType: string;
  refId: number;
  slot?: string;
}>();

const loading = ref(false);
const cards = ref<SubmissionCard[]>([]);
const errorMsg = ref('');

function slotLabel(slot: string): string {
  return slot ? dictText(DESC.form_mount_slot ?? {}, slot) : '';
}

function aiText(status: string | null): string {
  return status ? dictText(DESC.form_ai_status ?? {}, status) : '';
}

/**
 * 取某表单某版本的字段规则（历史数据按当时版本重现，禁读当前草稿）。
 * 缓存键＝`schemaId#version`；同版本多条提交共用一趟请求。
 */
const rulesCache = new Map<string, RuleField[]>();

async function rulesFor(schemaId: number, version: number): Promise<RuleField[]> {
  if (!schemaId) return [];
  const ck = `${schemaId}#${version}`;
  const hit = rulesCache.get(ck);
  if (hit) return hit;
  let rules: RuleField[];
  try {
    const rows = await post<Array<{ version?: number; form_rules?: unknown }>>('form_schema.versions', { id: schemaId });
    const snap = rows.find((r) => Number(r.version) === version);
    rules = snap ? parseRules(snap.form_rules) : [];
  } catch {
    rules = [];
  }
  rulesCache.set(ck, rules);
  return rules;
}

function parseRules(raw: unknown): RuleField[] {
  let arr: unknown = raw;
  if (typeof arr === 'string') {
    try {
      arr = JSON.parse(arr);
    } catch {
      return [];
    }
  }
  return Array.isArray(arr) ? (arr as RuleField[]) : [];
}

function optionLabel(options: RuleField['options'], v: unknown): string {
  const hit = (options || []).find((o) => String(o.value) === String(v));
  return hit?.label || String(v);
}

function isEmptyValue(v: unknown): boolean {
  if (v === null || v === undefined || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(v).length === 0;
  return false;
}

/** 单条规则 → 展示字段；规则外形态一律出可读文本，禁把裸 JSON 当正文 */
function renderRuleField(r: RuleField, v: unknown): DisplayField {
  const label = r.title || r.field;
  const base = { key: r.field, label };

  if (r.type === 'image' && Array.isArray(v)) {
    return { ...base, kind: 'image', imageUrls: v.map((u) => String(u)) };
  }

  if (r.type === 'checklist') {
    const vv = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
    const items = (r.items || [])
      .filter((it) => typeof it.key === 'string')
      .map((it) => ({ key: String(it.key), title: it.title || String(it.key), checked: vv[String(it.key)] === true }));
    const note = typeof vv._note === 'string' ? vv._note : '';
    return { ...base, kind: 'checklist', items, note };
  }

  if (r.type === 'single_select') {
    return { ...base, kind: 'text', text: optionLabel(r.options, v) };
  }

  if (r.type === 'multi_select' && Array.isArray(v)) {
    return { ...base, kind: 'text', text: v.map((x) => optionLabel(r.options, x)).join('、') };
  }

  if (r.type === 'person_select') {
    const one = (x: unknown) => userName(typeof x === 'number' || typeof x === 'string' ? x : null);
    return { ...base, kind: 'text', text: Array.isArray(v) ? v.map(one).join('、') : one(v) };
  }

  if (r.type === 'number') {
    return { ...base, kind: 'text', text: String(v) };
  }

  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
    return { ...base, kind: 'text', text: typeof v === 'boolean' ? (v ? '是' : '否') : String(v) };
  }

  return { ...base, kind: 'json', text: safeStringify(v) };
}

function safeStringify(v: unknown): string {
  try {
    if (v === undefined) return String(v);
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

/**
 * 按规则顺序出字段；规则未覆盖的 content 键补在后面（快照与数据不同源时禁静默丢内容）。
 * 无规则（快照缺失／版本行丢失）时全部按裸键兜底出，仍不丢数据。
 */
function buildFields(content: Record<string, unknown>, rules: RuleField[]): DisplayField[] {
  const out: DisplayField[] = [];
  const used = new Set<string>();
  for (const r of rules) {
    if (typeof r.field !== 'string') continue;
    used.add(r.field);
    const v = content[r.field];
    if (isEmptyValue(v)) continue;
    out.push(renderRuleField(r, v));
  }
  for (const key of Object.keys(content)) {
    if (used.has(key)) continue;
    const v = content[key];
    if (isEmptyValue(v)) continue;
    if (typeof v === 'string' || typeof v === 'number') {
      out.push({ key, label: key, kind: 'text', text: String(v) });
    } else if (Array.isArray(v) && v.every((u) => typeof u === 'string' && /\.(png|jpe?g|gif|webp|bmp|svg)(\?.*)?$/i.test(u))) {
      out.push({ key, label: key, kind: 'image', imageUrls: v as string[] });
    } else {
      out.push({ key, label: key, kind: 'json', text: safeStringify(v) });
    }
  }
  return out;
}

/**
 * 从 `ai_result` 取「为什么转人工」的一段原因（顶层 summary 在降级时即原因段 join）。
 * 只在 `ai_status==='skipped'` 时展示——与小程序端 `form-submission-view` 同口径，禁两端读法分叉。
 */
function buildAiNote(aiResult: string | null, aiStatus: string | null): string {
  if (aiStatus !== 'skipped' || !aiResult) return '';
  try {
    const parsed = JSON.parse(aiResult) as Record<string, unknown>;
    const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
    return summary.slice(0, 120);
  } catch {
    return '';
  }
}

function normalizeContent(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const p = parseJson<unknown>(raw, null);
      return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function aiBadgeClass(status: string): string {
  const base = 'inline-block rounded-full px-2 py-0.5 text-xs font-medium';
  switch (status) {
    case 'passed':
      return `${base} bg-green-100 text-green-700`;
    case 'rejected':
      return `${base} bg-red-100 text-red-700`;
    case 'skipped':
      return `${base} bg-yellow-100 text-yellow-700`;
    default:
      return `${base} bg-muted text-muted-foreground`;
  }
}

function previewImage(_current: string, _urls: string[]): void {
  // admin-web 暂不集成图片预览库，点击可扩展为 window.open(_current) 或 lightbox
  window.open(_current, '_blank');
}

async function load(): Promise<void> {
  if (!props.teamId || !props.refType || !props.refId) {
    cards.value = [];
    errorMsg.value = '';
    return;
  }

  loading.value = true;
  errorMsg.value = '';
  try {
    // 姓名解析走成员目录（幂等）；未就位时 person_select 会落成裸 id
    await loadUsers();
    const params: Record<string, unknown> = {
      team_id: props.teamId,
      ref_type: props.refType,
      ref_ids: [props.refId],
    };
    if (props.slot) params.slot = props.slot;

    const rows = await post<SubmissionRow[]>('form_submission.listForRef', params);
    // 规则与行一并取（同版本共用缓存）；person_select 需要成员目录才出姓名
    const rulesList = await Promise.all(rows.map((r) => rulesFor(r.schema_id, r.schema_version)));
    const built: SubmissionCard[] = [];
    rows.forEach((r, i) => {
      const content = normalizeContent(r.content);
      built.push({
        id: r.id,
        slot: r.slot,
        aiStatus: r.ai_status,
        aiNote: buildAiNote(r.ai_result ?? null, r.ai_status ?? null),
        submittedAt: r.submitted_at,
        fields: buildFields(content, rulesList[i] ?? []),
      });
    });
    cards.value = built;
  } catch (e) {
    errorMsg.value = (e instanceof Error ? e.message : String(e)) || '加载失败';
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.teamId, props.refType, props.refId, props.slot],
  () => {
    void load();
  },
  { immediate: true },
);
</script>
