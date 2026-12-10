// 表单数据（老板「在小程序 更多页 增加 表单数据，仅老板可见」）：
// 数据腿＝form_submission.list（服务端 assertAnyTeamOwner 护栏，非老板 403）；
// 填写内容按「当时版本快照」的字段规则渲染（form_schema.versions），禁拿当前草稿重新解释历史数据。
// 表单筛选＝多选（老板「有的默认不需要看」）：选中集落本机 storage，进页即生效。
const { callOrToast } = require('../../utils/request');
const navBehavior = require('../../utils/nav-behavior');
const themeBehavior = require('../../utils/theme-behavior');
const shareBehavior = require('../../utils/share-behavior');
import type { ActionContract } from '@app/common';

type SubmissionRow = ActionContract['form_submission.list']['out']['records'][number];
type ListOut = ActionContract['form_submission.list']['out'];
type SchemaRow = ActionContract['form_schema.list']['out'][number];
type VersionRow = ActionContract['form_schema.versions']['out'][number];
type ListParams = ActionContract['form_submission.list']['in'];

/** 展示行＝契约行 + 本页面装饰（表单名／店名／提交人／该提交当时版本的规则快照） */
type DataRow = {
  key: string;
  row: SubmissionRow;
  rules: unknown[];
  schemaName: string;
  teamName: string;
  submitterId: string;
  submitterName: string;
  refTitle: string;
};

/** 弹层行＝表单项 + 勾选态（WXML 表达式不支持 Array.includes，选中态须在数据侧算好） */
type SchemaOption = { id: number; name: string; checked: boolean };

// 选中集 storage 键：只在当前设备生效（换机/清缓存回到「不限表单」）
const SCHEMA_FILTER_KEY = 'form_data.schema_ids';

/** 读回上次的多选：非数组/脏值一律当「未选过」，禁让旧格式把页面卡死 */
function readTeamdIds(): number[] {
  let raw: unknown = [];
  try {
    raw = wx.getStorageSync(SCHEMA_FILTER_KEY);
  } catch {
    return [];
  }
  return sanitizeIds(raw);
}

/** 正整数去重；空数组＝不限表单 */
function sanitizeIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0))];
}

function persistIds(ids: number[]) {
  try {
    wx.setStorageSync(SCHEMA_FILTER_KEY, ids);
  } catch {
    /* storage 满/不可用时降级为本次会话内生效 */
  }
}

/** 版本快照 form_rules 是 JSON 串；解析失败出空数组＝退回值形态兜底渲染，不丢数据 */
function parseRules(raw: unknown): unknown[] {
  let arr: unknown = raw;
  if (typeof arr === 'string') {
    try {
      arr = JSON.parse(arr);
    } catch {
      return [];
    }
  }
  return Array.isArray(arr) ? arr : [];
}

// 规则缓存：schema#version 快照落库后不可变 ⇒ 模块级跨页复用，同版本多条提交共用一趟请求
const rulesBySchema: Record<number, Record<number, unknown[]>> = {};

async function rulesFor(schemaId: number, version: number): Promise<unknown[]> {
  if (!schemaId) return [];
  const byVer = rulesBySchema[schemaId];
  if (byVer && byVer[version]) return byVer[version];
  try {
    const rows = (await callOrToast('form_schema.versions', { id: schemaId }, '表单规则读取失败')) as VersionRow[];
    const map: Record<number, unknown[]> = {};
    for (const v of rows || []) map[Number(v.version)] = parseRules(v.form_rules);
    rulesBySchema[schemaId] = map;
    return map[version] || [];
  } catch {
    return [];
  }
}

Component({
  behaviors: [shareBehavior, navBehavior, themeBehavior],
  data: {
    schemas: [] as SchemaRow[],
    // 生效中的多选集（空＝不限表单）；draftIds/draftOptions＝弹层草稿，取消即丢弃
    selectedIds: [] as number[],
    filterText: '表单：全部',
    sheetOpen: false,
    draftIds: [] as number[],
    draftOptions: [] as SchemaOption[],
    rows: [] as DataRow[],
    total: 0,
    page: 1,
    pageSize: 20,
    loading: true,
    loadingMore: false,
  },
  methods: {
    onLoad() {
      this.setData({ selectedIds: readTeamdIds() });
      this.syncFilterText();
      this.loadSchemas();
    },

    onShow() {
      this.load(true);
    },

    onPullDownRefresh() {
      this.load(true);
      wx.stopPullDownRefresh();
    },

    onReachBottom() {
      const d = this.data;
      if (d.loading || d.loadingMore || d.page * d.pageSize >= d.total) return;
      this.load(false);
    },

    /** 触发器文案：未选＝全部，已选＝计数（表单个数小，不在触发器铺名字） */
    syncFilterText() {
      const { selectedIds, schemas } = this.data;
      const text = selectedIds.length
        ? `表单：已选 ${selectedIds.length}/${schemas.length}`
        : `表单：全部（${schemas.length}）`;
      this.setData({ filterText: text });
    },

    /** 弹层数据源：全量表单个数小（一次拉满，不分页） */
    loadSchemas() {
      callOrToast('form_schema.list', {}, '表单列表读取失败')
        .then((rows: SchemaRow[]) => {
          const schemas = rows || [];
          this.setData({ schemas });
          const known = new Set(schemas.map((s) => Number(s.id)));
          const kept = this.data.selectedIds.filter((id) => known.has(id));
          if (kept.length !== this.data.selectedIds.length) {
            persistIds(kept);
            this.setData({ selectedIds: kept });
            this.syncFilterText();
            this.load(true);
            return;
          }
          this.syncFilterText();
        })
        .catch(() => { /* 失败已 toast，筛选条降级为「不限表单」 */ });
    },

    openSchemaSheet() {
      const draft = [...this.data.selectedIds];
      const options: SchemaOption[] = this.data.schemas.map((s) => ({
        id: Number(s.id),
        name: s.name,
        checked: draft.includes(Number(s.id)),
      }));
      this.setData({ sheetOpen: true, draftIds: draft, draftOptions: options });
    },

    onSheetClose() {
      this.setData({ sheetOpen: false });
    },

    onDraftToggle(e: WechatMiniprogram.BaseEvent) {
      const id = Number((e.currentTarget as { dataset?: { id?: string } }).dataset?.id || 0);
      if (!id) return;
      const draft = [...this.data.draftIds];
      const idx = draft.indexOf(id);
      if (idx >= 0) draft.splice(idx, 1);
      else draft.push(id);
      this.setData({ draftIds: draft, draftOptions: this.buildOptions(draft) });
    },

    onDraftSelectAll() {
      const all = this.data.draftOptions.map((o) => o.id);
      this.setData({ draftIds: all, draftOptions: this.buildOptions(all) });
    },

    onDraftClearAll() {
      this.setData({ draftIds: [], draftOptions: this.buildOptions([]) });
    },

    buildOptions(draft: number[]): SchemaOption[] {
      return this.data.draftOptions.map((o) => ({ ...o, checked: draft.includes(o.id) }));
    },

    confirmSheet() {
      const ids = [...this.data.draftIds];
      persistIds(ids);
      this.setData({
        selectedIds: ids,
        sheetOpen: false,
        rows: [],
        total: 0,
        page: 1,
      });
      this.syncFilterText();
      this.load(true);
    },

    load(reset: boolean) {
      const page = reset ? 1 : this.data.page + 1;
      this.setData({ loading: reset, loadingMore: !reset });
      const params: ListParams = { page, page_size: this.data.pageSize };
      if (this.data.selectedIds.length) params.schema_ids = this.data.selectedIds;

      callOrToast('form_submission.list', params, '表单数据读取失败')
        .then(async (res: ListOut) => {
          const records = res.records || [];
          // 规则按 schema#version 去重后并发取（本页 20 行通常只涉 1-3 个版本）
          const uniq: SubmissionRow[] = [];
          const seen = new Set<string>();
          for (const r of records) {
            const ck = `${r.schema_id}#${r.schema_version}`;
            if (seen.has(ck)) continue;
            seen.add(ck);
            uniq.push(r);
          }
          const fetched = await Promise.all(uniq.map((r) => rulesFor(Number(r.schema_id), Number(r.schema_version))));
          const ruleByKey: Record<string, unknown[]> = {};
          uniq.forEach((r, i) => { ruleByKey[`${r.schema_id}#${r.schema_version}`] = fetched[i] ?? []; });

          const rows: DataRow[] = records.map((r) => ({
            key: String(r.id),
            row: r,
            rules: ruleByKey[`${r.schema_id}#${r.schema_version}`] || [],
            schemaName: r.schema_name || `表单#${r.schema_id}`,
            teamName: r.team_name || '',
            submitterId: r.submitted_by ? String(r.submitted_by) : '',
            submitterName: r.submitter_name || '',
            refTitle: r.ref_title || '',
          }));
          this.setData({
            rows: reset ? rows : this.data.rows.concat(rows),
            total: Number(res.total) || 0,
            page: Number(res.page) || page,
            loading: false,
            loadingMore: false,
          });
        })
        .catch(() => {
          this.setData({ loading: false, loadingMore: false });
        });
    },
  },
});
