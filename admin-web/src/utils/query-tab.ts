// query-tab.ts — 页面内 tab 与 URL query 的双向锚点（单一实现）
// 背景：后台多个页面的 Tabs 只在组件内存状态，切 tab 后刷新/分享/前进后退都会跳回默认 tab。
// 收口为可组合函数后，各页不再各写一份 watch + ref（框架/项目能力优先，R1）。
//
// 语义：
//   - 读：URL query 命中白名单即用；缺失或非法一律回落 default（脏直链不炸页面）。
//   - 写：router.replace（不污染浏览历史），保留其他 query 参数。
//   - 规范化：挂载时 query 缺失/非法即补写默认值，使 URL 成为唯一真相——
//     菜单子项（如 /tasks?tab=list）的高亮判定因此稳定，不会因 URL 缺 tab 而回落到分组头。
import { computed, watch, type WritableComputedRef } from 'vue';
import { useRoute, useRouter } from 'vue-router';

export interface QueryTabOptions {
  /** URL query 键名，默认 'tab'（同页多组切换器用不同键区分，如审批中心 kind / scope）。 */
  key?: string;
  /** 合法值白名单。 */
  valid: readonly string[];
  /** 默认值：URL 缺失或非法时的回落值。 */
  default: string;
}

/** 返回一个可写 computed：直接 `v-model` 到 Tabs 上即可，读写都自动同步 URL。 */
export function useQueryTab(options: QueryTabOptions): WritableComputedRef<string> {
  const route = useRoute();
  const router = useRouter();
  const key = options.key || 'tab';
  const { valid, default: fallback } = options;

  const normalize = (raw: unknown): string =>
    typeof raw === 'string' && valid.includes(raw) ? raw : fallback;

  const write = (value: string): void => {
    void router.replace({ query: { ...route.query, [key]: value } });
  };

  // 规范化：缺失/非法 → 立即补写默认值（写后再次触发本 watch 时已合法，不会形成循环）
  watch(
    () => route.query[key],
    (raw) => {
      if (normalize(raw) !== raw) write(fallback);
    },
    { immediate: true },
  );

  return computed({
    get: () => normalize(route.query[key]),
    set: (value: string) => {
      const next = normalize(value);
      if (next === normalize(route.query[key])) return; // 同值不导航，避免历史堆重复项
      write(next);
    },
  });
}
