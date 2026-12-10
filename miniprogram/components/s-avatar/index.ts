const __sDebugBehavior_SAvatar = require('../_s-debug-behavior/index');
const { resolveUploadUrl, resolveThumbUrl } = require('../../config');
const COLORS = ['blue', 'lavender', 'mint', 'butter'];

Component({
  behaviors: [__sDebugBehavior_SAvatar],
  properties: {
    size: { type: Number, value: 34 },       // px 值，内部 ×2 转 rpx
    text: { type: String, value: '' },
    src: { type: String, value: '' },
    colorIndex: { type: Number, value: 0 }   // 0-3 四色轮转
  },
  data: {
    sizeRpx: 68,
    fontSizeRpx: 24,
    displayText: '',
    displaySrc: '',   // 显示位：sm 缩略图（头像位恒 ≤68rpx ⇒ 小图档）
    originSrc: ''     // 回退位：原图（缩略图未回填 / 生成失败时 error 回退，不裂图）
  },
  observers: {
    // 注意：不得 setData 本 observer 正在观察的字段（colorIndex），否则无限回环 → 模拟器无响应
    'size, text, colorIndex': function(size: number, text: string, colorIndex: number) {
      this.update(size, text, colorIndex);
    },
    // src 变化 → 重新解析（sm 档缩略图；原图留作 error 回退）
    'src': function(src: string) {
      this.applySrc(src);
    }
  },
  lifetimes: {
    attached() {
      this.update(this.data.size, this.data.text, this.data.colorIndex);
      this.applySrc(this.data.src);
    }
  },
  methods: {
    applySrc(src: string) {
      this.setData({ displaySrc: resolveThumbUrl(src, 'sm'), originSrc: resolveUploadUrl(src) });
    },
    /** 缩略图加载失败 → 切原图；原图也失败则不再重试（防回环）。 */
    onImgError() {
      const orig = this.data.originSrc;
      if (orig && this.data.displaySrc !== orig) this.setData({ displaySrc: orig });
    },
    update(size: number, text: string, colorIndex: number) {
      const norm = ((colorIndex % 4) + 4) % 4;
      const patch: Record<string, unknown> = {
        sizeRpx: size * 2,
        fontSizeRpx: Math.round(size * 0.35) * 2,
        displayText: text ? text.charAt(0).toUpperCase() : '?'
      };
      // 仅在 colorIndex 越界/非法时回写（已规范值不再触发 observer）
      if (norm !== colorIndex) patch.colorIndex = norm;
      this.setData(patch);
    }
  }
});
