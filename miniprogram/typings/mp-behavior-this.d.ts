// miniprogram `this` 类型基座（待办「TypeScript strict:false 渐进开启」子项③ P3 的地基落）
//
// 为什么长这样：`tsconfig.json` 的 `noImplicitThis` 一翻开，`Component()` 实例的 `this`
// 就被解析成 `Instance<TData, TProperty, TMethod, TCustomInstanceProperty>`，而 behavior 经
// `behaviors: [...]` 注入的成员**不在这只类型里**（微信 typings 的 `Instance` 是 type alias，
// 不能靠声明合并往里加参数；逐调用点写第 4 泛型要连 TData/TProperty/TMethod 一起手写＝108 处）。
// 唯一零调用点开销的落点＝给 `Component.InstanceProperties`（真 interface，被 `Instance` 交叉进去）
// 做声明合并，把 behavior 的公开成员挂上每个组件实例。
//
// 已知不精确（P3 翻开关前须知晓，别把它当成完整方案）：
//   合并是**全局**的——没 `behaviors: [navBehavior]` 的组件在类型上也能 `this.navTo()`，
//     漏挂 behavior 的运行时 `is not a function` 本基座拦不住（那要靠逐调用点第 4 泛型，代价另裁）；
//   只覆盖 behavior 的 **methods**；behavior 的 `data` 键仍走 `this.data.xxx` 且不在本基座内
//     （`data` 的类型由 `Instance` 自己算，重复声明会撞「Subsequent property declarations」）；
//   各组件自用的实例私有字段（`_seq`／`_rangeCache` 一类）不在此列，属 P3 逐文件面。
//
// 名册守卫 = tests/test_mp_this_base.py（behavior 公开成员 ↔ 本文件声明 双向对账，
// 加成员忘登基座即红）；参数形状与 utils/*-behavior.ts 的源签名同形，改一侧须同步另一侧。
declare namespace WechatMiniprogram {
  namespace Component {
    interface InstanceProperties {
      // utils/nav-behavior.ts（铁律 3.4 路由守卫唯一出口）
      navTo(url: string): void;
      navToTab(url: string): void;

      // utils/confirm-behavior.ts（s-dialog 通用确认弹窗）
      $confirm(opts: {
        title?: string;
        content?: string;
        okText?: string;
        cancelText?: string;
        showCancel?: boolean;
        showInput?: boolean;
        inputPlaceholder?: string;
        onOk?: (inputValue: string) => void;
        onCancel?: () => void;
        [k: string]: unknown;
      }): void;

      // utils/submit-guard.ts（提交锁：busy 期间静默复用同一 Promise）
      $guardRun(key: string, task: () => Promise<unknown>): Promise<boolean>;

      // utils/team-picker-behavior.ts（s-team-picker 页级复用）
      initTeamPicker(opts?: {
        showAll?: boolean;
        initialTeamId?: string | number;
      }): void;
      onTeamChange(e: { detail: { value: number } }): void;
      currentTeamId(): string;
      teamIdsArg(): 'all' | number[];


      // utils/preview-behavior.ts（图片预览统一出口）
      previewUrls(urls: string[], current?: string): void;
      previewImages(e: unknown): void;

      // utils/share-behavior.ts（转发兜底；页面自定义时以自身 methods 覆盖）
      onShareAppMessage(): { title: string; path: string };
      onShareTimeline(): { title: string };

      // utils/keyboard-behavior.ts（键盘避让抬升）
      kbShouldLift(): boolean;
      kbInit(opts?: {
        baseRpx?: number;
        deductRpx?: number;
        extraPx?: number;
      }): {
        w: number;
        basePx: number;
        deductPx: number;
        extraPx: number;
        lastPx: number;
      };
      kbOnInputFocus(e: unknown): void;
      kbOnInputBlur(): void;
      kbBindGlobal(): void;
      kbUnbindGlobal(): void;
      kbReset(): void;
    }
  }
}
