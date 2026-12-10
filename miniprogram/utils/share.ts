import { withProjectName } from './project-name'
// 分享卡片工具（纯函数，无 Behavior）。
// 与 utils/share-behavior.ts 分离的原因：Behavior() 在小程序运行时返回**字符串 id**，
// 往 module.exports 上挂工具函数等于给字符串加属性 → 真机抛
// "Cannot create property 'shareTitle' on string '/4/xxx'"。故工具单独成模块。

/** 默认落点：入口页。深度页直链缺参数会白屏，统一回入口由登录/选店流程接管。 */
const FALLBACK_PATH = '/pages/splash/splash';

function teamName() {
  const app = getApp();
  return (app.globalData && app.globalData.teamName) || '';
}

/** 基础标题：店名 · 项目名（无店名时只出品牌名）。
 * @returns {string}
 */
function baseTitle() {
  const name = teamName();
  return withProjectName('', name);
}

/** 拼分享标题：业务前缀 + 店名（teamName 为空时退回品牌名）。
 * @returns {string}
 */
function shareTitle(prefix: string) {
  const name = teamName();
  return withProjectName(prefix, name);
}

/** 默认分享卡片：标题带店名，落入口页（详情页参数缺失时兜底）。
 * @returns {{title: string, path: string}}
 */
function defaultShare() {
  return { title: baseTitle(), path: FALLBACK_PATH };
}

module.exports = { shareTitle, defaultShare, baseTitle, FALLBACK_PATH };
