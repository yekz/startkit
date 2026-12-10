// Toast 唯一入口。
// 页面层/组件层禁直调 wx.showToast（守卫：tools/validate_design.py toast 硬零）。
// 路由：当前页挂载 <s-toast id="s-toast"> 且实例可取 → 主题气泡；取不到（工具层、
// 启动期、tab-bar 回调等）→ 原样回退 wx.showToast，参数与语义零漂移。
type ToastOpts = {
  title: string;
  icon?: 'success' | 'error' | 'loading' | 'none';
  duration?: number;
};

function mapIcon(icon?: string): string {
  if (icon === undefined || icon === 'none' || icon === '') return '';
  if (icon === 'success') return '✅';
  if (icon === 'error') return '❌';
  return icon; // 其余（emoji 等，若未来引入）原样透传给 s-toast 字形位
}

/** s-toast 组件实例的消费面（页面未挂 <s-toast id="s-toast"> 时取不到 → 回退原生）。 */
type ToastTarget = { show?: (opts: { message: string; icon?: string; duration?: number }) => void };
/** 栈顶页面实例的消费面：selectComponent 取页内自定义组件实例。 */
type ToastHost = { selectComponent?: (selector: string) => ToastTarget | null };

function showToast(opts: ToastOpts) {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
  const page = (pages.length ? pages[pages.length - 1] : null) as ToastHost | null;
  const inst = page && typeof page.selectComponent === 'function' ? page.selectComponent('#s-toast') : null;
  if (inst && typeof inst.show === 'function') {
    inst.show({ message: opts.title, icon: mapIcon(opts.icon), duration: opts.duration });
  } else {
    wx.showToast(opts);
  }
}

module.exports = { showToast };
