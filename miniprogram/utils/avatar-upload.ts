// 头像上传单一出口：微信官方 chooseAvatar 选完的临时路径
//   → /api/upload（avatars 通道，utils/upload.ts 自带 Bearer token）
//   → auth.login 落库 avatar_url → 回写 app.globalData.user。
// 之所以收敛为单一出口：两处各写一遍「上传 + 落库 + 回写全局态」必然漂移；
// 鉴权 header、落库动作、全局态回写必须走同一条链。
const { showToast } = require('./toast');
const { callOrToast } = require('./request');
const { uploadFile } = require('./upload');
import type { ActionContract } from '@app/common';

// 出网形状单源 = 契约派生（ActionContract['auth.login']['out']），禁手抄 DTO 字段。
type AuthLoginOut = ActionContract['auth.login']['out'];
type AuthUser = AuthLoginOut['user'];

// 隐私兜底：open-type="chooseAvatar" 属微信隐私
// 接口，未同意《用户隐私保护指引》时原生选择器静默不弹、零回调零报错。tap 先于 chooseavatar 触发，
// 故按钮须同绑 bind:tap → 本函数：未同意即弹官方隐私弹窗，同意后再点即正常拉起选择器。
function ensureAvatarPrivacy(): void {
  if (typeof wx.requirePrivacyAuthorize !== 'function') return;
  wx.requirePrivacyAuthorize({});
}

/**
 * 把选到的头像传到后端并落库。
 * @param tempPath chooseAvatar 回调里的临时文件路径（e.detail.avatarUrl）
 * @returns 落库后的最新 user（形状＝auth.login 出参的 user）；失败返回 null（失败提示已在本函数内 toast 过一次）
 */
function uploadAndSaveAvatar(tempPath: string): Promise<AuthUser | null> {
  // fail-closed：空回调不静默 return —— 隐私拦截/取消都会走到这里，
  // 不给可感知反馈就等于线上「点头像没反应」缺陷本身。
  if (!tempPath) {
    showToast({ title: '未获取到头像，请重试', icon: 'none' });
    return Promise.resolve(null);
  }
  wx.showLoading({ title: '更新头像…' });
  return uploadFile(tempPath, 'avatars')
    .catch(() => '')
    .then((fileID: string) => {
      if (!fileID) {
        wx.hideLoading();
        showToast({ title: '头像上传失败', icon: 'none' });
        return null;
      }
      // auth.login 复用建档链路更新 avatar_url；nickname 不传 → 后端保持原值
      return callOrToast('auth.login', { avatar_url: fileID }, '头像更新失败')
        .then((raw: unknown) => {
          const r = raw as AuthLoginOut;
          wx.hideLoading();
          const user = (r && r.user) || null;
          if (user) {
            const app = getApp();
            if (app && app.globalData) app.globalData.user = user;
            showToast({ title: '头像已更新', icon: 'success' });
          }
          return user;
        })
        .catch(() => {
          // 失败文案已由 callOrToast 统一 toast，这里只收 loading，禁二次弹
          wx.hideLoading();
          return null;
        });
    });
}

module.exports = { uploadAndSaveAvatar, ensureAvatarPrivacy };
