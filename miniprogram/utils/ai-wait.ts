// 表单提交等待期的分档提示（文案与档位单源；消费方＝s-button 的 waitStage 档、以及自带按钮的页面）
// 为什么要分档：带 AI 核验图片字段的表单提交是同步 await，最坏等待＝服务端整请求上限
//   （`ai.qwen_timeout_ms` 单条外呼超时；起各字段并发外呼，最坏不再×核验字段数，
//   后台还可用 `ai.inspect_request_budget_ms` 把整请求预算调得更小）。
//   按钮在等待期内毫无变化时，员工只会以为「没点上」，
//   于是连点（重复提交）或退出页面（单据丢在半路）——等待可见性是防这两件事，不是装饰。
// 口径：只写员工懂的话（禁「模型侧／推理／大模型」这类工程词）；禁各页面再抄一份文案（三端单源纪律）。
// 用法：`const stop = startAiWaitHint((text) => this.setData({ hint: text }))`，请求收尾一律 `stop()`；
//       s-button 侧只需 `wait-stage`（组件内部已接本文件，页面禁自造第二套定时器）。

/** 分档表（afterMs 升序；首档恒 0＝进入等待即有反馈，禁空白按钮）。 */
const AI_WAIT_STAGES = [
  { afterMs: 0, text: '提交中…' },
  { afterMs: 2000, text: 'AI 核验中，请稍候…' },
  { afterMs: 10000, text: '核验较慢，请耐心等候，勿退出页面…' },
  { afterMs: 25000, text: '即将完成，请勿重复提交…' },
];

/** 已等待毫秒 → 当前档文案；负值/非法值归 0（落回首档，禁空串让按钮失字）。 */
function aiWaitStageText(elapsedMs: unknown) {
  const ms = Number(elapsedMs);
  const safe = Number.isFinite(ms) && ms > 0 ? ms : 0;
  let text = AI_WAIT_STAGES[0]?.text ?? '';
  for (let i = 0; i < AI_WAIT_STAGES.length; i++) {
    const stage = AI_WAIT_STAGES[i];
    if (stage && safe >= stage.afterMs) text = stage.text;
  }
  return text;
}

/**
 * 起一条等待提示：立即落首档，之后只在跨档时刻各回调一次（按阈值排程，不做轮询）。
 * 每次回调都按「当下真实耗时」重算档位——页面被系统挂起后恢复时不会停在旧档。
 * @param setText 文案落点（页面 setData／组件 setData）
 * @returns stop()：停排程并置终态；重复调用安全。返回的函数**必须**在请求 finally 里调用，
 *          否则页面卸载后仍有一次 setTimeout 回调打到已销毁实例上。
 */
function startAiWaitHint(setText: (text: string) => void) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null; // 句柄型取自全局声明，宿主差异（node 桥／真机）由 ReturnType 承接
  const startAt = Date.now();
  const apply = () => {
    if (!stopped) setText(aiWaitStageText(Date.now() - startAt));
  };
  const schedule = () => {
    if (stopped) return;
    const elapsed = Date.now() - startAt;
    for (let i = 0; i < AI_WAIT_STAGES.length; i++) {
      const stage = AI_WAIT_STAGES[i];
      if (!stage) continue;
      const wait = stage.afterMs - elapsed;
      if (wait > 0) {
        timer = setTimeout(() => { apply(); schedule(); }, wait);
        return;
      }
    }
    // 末档已过（长耗时／后台挂起）：文案按真实耗时补一次，之后不再排程
    apply();
  };
  apply();
  schedule();
  return () => {
    stopped = true;
    if (timer) { clearTimeout(timer); timer = null; }
  };
}

module.exports = { AI_WAIT_STAGES, aiWaitStageText, startAiWaitHint };
