/**
 * 表单渲染层的共享类型。
 * 单源从 SchemaForm.vue 的 <script setup> 抽出：SFC 的命名类型导出经 vue-tsc 透传给调用方时会退化为 any，
 * 造成 FormSchemaView / TaskDetailPanel / FormMountPanel 大面积 unsafe-* 告警。此处落为纯 .ts 模块后类型可精确解析。
 */

/**
 * 渲染层选项过滤：reka-ui SelectItem 禁止空字符串 value（空串保留给「清空选择」语义），
 * 表单编辑器「＋ 选项」会先产出 { label:'', value:'' } 占位行，实时预览原样透传会崩掉整个弹窗。
 * 服务端 validateRules 已在保存时拦截空 value，此处只兜编辑中间态与历史脏数据的渲染。
 */
export interface RenderableOption { label: string; value: string | number }
export interface RenderableOptionInput { label: string; value: string | number | null | undefined }

export function renderableOptions(rule: { options?: Array<RenderableOptionInput | null | undefined> }): RenderableOption[] {
  return (rule.options || []).filter(
    (o): o is RenderableOption => !!o && o.value != null && String(o.value) !== '',
  );
}

/** form-create rule 子集类型（与 server FormSchemaValidator.FIELD_TYPES 一致） */
export interface FormRule {
  field: string;
  title: string;
  type: 'text' | 'textarea' | 'number' | 'single_select' | 'multi_select' | 'datetime' | 'image' | 'checklist' | 'person_select';
  required?: boolean;
  allRequired?: boolean;
  placeholder?: string;
  options?: Array<{ label: string; value: string | number }>;
  items?: Array<{ key: string; title: string }>;
  maxCount?: number;
  /** 导出列映射：挂载业务域按此把表单值冗余落业务表列（如售后 sales_user_id），留空 = 仅存表单内容 */
  export_key?: string;
  aiCheck?: { enabled: boolean; ruleText?: string; threshold?: number };
}