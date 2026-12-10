// 统一提交锁 Behavior：根治「提交类按钮连点重复请求」+「无视觉反馈」
// 用法：
//   1) 页面 js：const submitGuard = require('../../utils/submit-guard'); behaviors: [submitGuard]
//   2) 提交入口：this.$guardRun('approve', () => call('approval.approve', {...}).then(...).catch(...))
//   3) wxml 按钮：disabled="{{_submitBusy.approve}}" loading="{{_submitBusy.approve}}"
//      文案可随状态切换：text="{{_submitBusy.approve ? '处理中…' : '通过'}}"
// 机制：
//   - s-button 在 disabled || loading 时 onTap 直接 return（组件层防连点）
//   - $guardRun 在 TS 层再拦截（busy 期间静默返回 resolved Promise，双保险）
//   - finally 自动解锁：无论成功/失败都复位，杜绝「锁死按钮」残留
interface SubmitTask {
  (): Promise<unknown>;
}

module.exports = Behavior({
  data: {
    _submitBusy: {} as Record<string, boolean>,
  },
  methods: {
    /**
     * 以 key 为互斥键执行一次提交任务。
     * @returns Promise<boolean> - resolved(true)=已受理并执行；pending=同 key 任务进行中（静默拒绝，弹窗保持打开）
     * 返回 Promise 以兼容 $confirm 的 onOk 异步检测机制
     */
    $guardRun(key: string, task: SubmitTask): Promise<boolean> {
      const busy = (this.data && this.data._submitBusy) || {};
      if (busy[key]) {
        // 返回永不 resolve 的 Promise，让 confirm-behavior 保持弹窗打开
        return new Promise<boolean>(() => {});
      }
      this.setData({ [`_submitBusy.${key}`]: true });
      // 不用 Promise.finally（老基础库兼容），显式双路解锁
      const unlock = (): boolean => {
        this.setData({ [`_submitBusy.${key}`]: false });
        return true;
      };
      return Promise.resolve()
        .then(() => task())
        .then(unlock, unlock);
    },
  },
});