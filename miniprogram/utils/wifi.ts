// 考勤 WiFi 公共能力：获取当前连接的 WiFi（SSID/BSSID），含位置权限授权引导。
// wx.getConnectedWifi 需要位置权限 scope.userLocation（iOS 13+ 需先授权定位）；
// 未授权 / 系统定位服务关闭时调用失败。此处统一封装授权流程，失败原因结构化返回——
// 授权引导弹窗统一走当前页 confirm-behavior 的 s-dialog，禁用原生 wx.showModal（取页姿势同 toast.ts）。

type WifiInfo = { SSID?: string; BSSID?: string };
type WifiResult = { ok: true; wifi: WifiInfo } | { ok: false; message: string };
type ResolveWifi = (r: WifiResult) => void;
/** 权限未就绪（含用户取消引导）的终态文案：可行动（指向设置页）。 */
const MSG_NO_PERMISSION = '未获取位置权限，请在设置中开启';

/**
 * 获取当前连接的 WiFi 信息。
 * 流程：检查位置权限 → 未授权则主动请求 → 已拒绝则引导去设置 → 已授权则 wx.getConnectedWifi。
 * @returns {Promise<WifiResult>} 失败返回 {ok:false, message}（不抛错，message 由调用方展示）
 */
function getCurrentWifi(): Promise<WifiResult> {
  return new Promise((resolve) => {
    wx.getSetting({
      success: (res) => {
        const granted = res.authSetting['scope.userLocation'];
        if (granted === false) {
          // 用户拒绝过授权，需引导去设置页手动开启
          showOpenSetting(resolve);
        } else if (granted === true) {
          fetchWifi(resolve);
        } else {
          // 未授权过，主动请求授权
          wx.authorize({
            scope: 'scope.userLocation',
            success: () => fetchWifi(resolve),
            fail: () => showOpenSetting(resolve),
          });
        }
      },
      fail: () => fetchWifi(resolve), // getSetting 异常时直接尝试
    });
  });
}

/** 当前页 confirm-behavior 的确认弹窗入口（键形同 utils/confirm-behavior.ts 的 ConfirmOptions，
 *  只取本处用到的四枚；页面未挂该 behavior 时取不到 → 降级不弹）。 */
type ConfirmHost = {
  $confirm?: (opts: {
    title?: string;
    content?: string;
    okText?: string;
    onOk?: (inputValue: string) => void;
    onCancel?: () => void;
  }) => void;
};

/** 弹「去设置」确认框：走当前页 confirm-behavior 的 s-dialog（禁用原生 wx.showModal；
 *  取页姿势同 utils/toast.ts 的 getCurrentPages）。页面未挂该 behavior 时降级 resolve(false)，
 *  调用方按 MSG_NO_PERMISSION 终态提示收尾——宁可少一次引导，不退回原生弹窗。 */
function askOpenSetting(): Promise<boolean> {
  const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
  const page = (pages.length ? pages[pages.length - 1] : null) as ConfirmHost | null;
  if (!page || typeof page.$confirm !== 'function') return Promise.resolve(false);
  // 绑定后成局部常量：闭包里属性收窄会失效，直接 page.$confirm(...) 判不确定可调用
  const ask = page.$confirm.bind(page);
  return new Promise((resolve) => {
    ask({
      title: '需要位置权限',
      content: '获取店内 WiFi 用于打卡需要位置权限，请在设置中开启',
      okText: '去设置',
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}

/** 引导用户去设置页开启位置权限。 */
function showOpenSetting(resolve: ResolveWifi) {
  askOpenSetting().then((go) => {
    if (!go) return resolve({ ok: false, message: MSG_NO_PERMISSION });
    // ：openSetting 返回后若位置权限已开启，立即重新拉取 WiFi（否则用户需手动重试）
    wx.openSetting({
      success: (res) => {
        if (res.authSetting && res.authSetting['scope.userLocation']) {
          fetchWifi(resolve);
        } else {
          resolve({ ok: false, message: MSG_NO_PERMISSION });
        }
      },
      fail: () => resolve({ ok: false, message: MSG_NO_PERMISSION }),
    });
  });
}

/** getConnectedWifi 失败 errCode → 用户可行动文案。 */
function wifiFailMessage(err: WechatMiniprogram.WifiError): string {
  const code = err && (err.errCode || (err as WechatMiniprogram.IAnyObject).errno);
  if (code === 12006) return '请开启手机定位服务(GPS)';
  if (code === 12005) return '请先打开手机 WiFi 开关';
  if (code === 12010 || code === 1505004) return MSG_NO_PERMISSION;
  if (code === 12000) return 'WiFi 模块未初始化';
  if (code === 12001) return '系统不支持 WiFi 功能';
  return '获取 WiFi 信息失败';
}

/** 调用 wx.getConnectedWifi，失败原因结构化返回（文案见 wifiFailMessage）。 */
function fetchWifi(resolve: ResolveWifi) {
  // 微信官方要求：getConnectedWifi 前必须先 startWifi 初始化 WiFi 模块，
  wx.startWifi({
    success: () => {
      wx.getConnectedWifi({
        success: (res) => {
          const wifi = (res && res.wifi) || {};
          if (!wifi.SSID && !wifi.BSSID) {
            return resolve({ ok: false, message: '未读取到 WiFi 信息，请确认已连接店铺 WiFi' });
          }
          resolve({ ok: true, wifi });
        },
        fail: (err) => resolve({ ok: false, message: wifiFailMessage(err) }),
      });
    },
    fail: (err) => {
      const code = err && (err.errCode || (err as WechatMiniprogram.IAnyObject).errno);
      resolve({ ok: false, message: code === 12001 ? '系统不支持 WiFi 功能' : 'WiFi 模块初始化失败' });
    },
  });
}

module.exports = { getCurrentWifi };
