// 用工关系「已订阅但服务端尚未确认」的**待补报队列**（页面层禁直读该 storage 键）。
//
// 定位：本模块是「待补报队列」，不是订阅判据。
// 订阅真值在服务端 `wx_employee_subscriptions` 表
// （来源：服务端真发 errcode + 本模块补报的上报记录），授权条显隐与发起集合一律问
// `notification.wechat_auth` 的 `pending_tpl_ids`。
//
// 为什么还留一份本机记录：上报是一次网络请求，弱网/杀进程会丢。丢了不致命（下次真发拿 50001
// 会证伪），但会让用户被多弹一次订阅。故本机只作待补报队列：
// **它只能往服务端写真值，永远不参与「要不要发起订阅」的判断** ——
// 若让它同时充当判据与入参，记错一条即「永不再发起 + 授权条永不消失」。
//
// 存储形态：待补报的模板 ID 数组。读侧兼容两种形态（逐条 map → 取 keys；逗号整串 → split），
// 首次进通知中心即把本机接受记录补报给服务端，无需清缓存。
const KEY = 'app_wx_notify_subscribed';

/** 读队列（兼容旧形态：逐条 map 取键、逗号整串切分；异常形态按空处理） */
function takeQueued(): string[] {
  const raw = wx.getStorageSync(KEY);
  if (!raw) return [];
  const clean = (list: unknown[]): string[] => list.map((v) => String(v).trim()).filter((v) => !!v);
  if (Array.isArray(raw)) return clean(raw);
  if (typeof raw === 'object') return clean(Object.keys(raw));
  return clean(String(raw).split(','));
}

/** 订阅/绑定 success 后把本次发起的集合压进队列，返回合并后全集（上报集合必须＝全集，否则清空即丢条目） */
function queueAccepted(tplIds: string[]): string[] {
  const merged = takeQueued();
  (tplIds || []).forEach((id) => {
    const v = String(id || '').trim();
    if (v && merged.indexOf(v) < 0) merged.push(v);
  });
  if (merged.length) wx.setStorageSync(KEY, merged);
  return merged;
}

/** 上报被服务端接受 → 队列使命完成（失败则留着，下次进页面再试） */
function clearQueued(): void {
  wx.removeStorageSync(KEY);
}

module.exports = { takeQueued, queueAccepted, clearQueued };
