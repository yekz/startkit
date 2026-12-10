// pages/notification/relay/index.ts — 通知转发层（起仅服务外部入口）
// 
//
// 外部跳转入口（飞书外发卡片按钮 / 外链 schema）→ 本页 → ①notification.read {id} 标记已读
// → ②跳转 redirect 携带的目标页（URL 编码，decode 兜底）。
// 站内点击已改「就地异步标已读 + navTo 直达」（方案A：过 relay 两次切页
// 夹网络等待体感卡顿），不再进本页。
// 无 redirect（如目标页已失效）→ 尽量 navigateBack，无栈则 reLaunch 首页，绝不白屏卡住。
//
// 注意：本页生命周期用顶层 onLoad（页面级 Component 的标准用法）；跳转用 wx.redirectTo
// 替换自身，避免返回键回到中转页重播（铁律 3.4 只禁裸 wx.navigateTo，redirectTo 有先例
// pages/swap/index、pages/expense/submit、pages/leave/apply）。
const { call } = require('../../../utils/request');
const themeBehavior = require('../../../utils/theme-behavior');

/** URL query 值已是微信端一次 decode 后的形态，这里再解一层（encodeURIComponent 包裹的值） */
function safeDecode(s: string | undefined): string {
  if (!s) return '';
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

Component({
  behaviors: [themeBehavior],
  data: {
    opaque: true, // 页面一闪而过，不留内容；跳转失败时兜底展示
  },
  methods: {
    // 生命周期 onLoad 放 methods（本项目 Component 页面既有约定，同 pages/notification/index.ts onShow）
    onLoad(options: Record<string, string | undefined>) {
      const o = options || {};
      const rawRedirect = safeDecode(o.redirect || '');
      // 路径归一：后端 notifications.page 为 `pages/x?...` 无前导斜杠形态，redirectTo 按相对路径解析直接
      // fail → 误走 fallback 弹回/回首页（线上事故：站内点击一闪而回、飞书卡片点进跳首页）。
      const redirect = rawRedirect && rawRedirect.charAt(0) !== '/' ? '/' + rawRedirect : rawRedirect;
      const id = o.notif_id != null ? Number(o.notif_id) : NaN;
      const go = () => {
        if (redirect) {
          wx.redirectTo({ url: redirect, fail: () => this.fallback() });
        } else {
          this.fallback();
        }
      };
      if (Number.isFinite(id) && id > 0) {
        // 标记已读是尽力而为（点击即已读，读失败也要继续跳转目标）
        call('notification.read', { id })
          .catch(() => {})
          .finally(() => go());
      } else {
        go();
      }
    },
    fallback() {
      // 拿不到目标页 → 回退列表（栈里通常就是通知中心）；无栈回退失败 → reLaunch 首页
      wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/splash/splash' }) });
    },
  },
});