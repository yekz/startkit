// s-ai-fab：液态发光球 AI 入口（Siri 质感 · 球心亮边缘深的品牌色发光球）
// 用 canvas 2d 逐帧绘制 12 个绕圈摆动点 → 二次贝塞尔连成有机闭合曲线，
// 三层径向渐变（品牌色球心 → 边缘深档）以 'lighter' 加色混合，叠加左上白色高光，
// 形成持续「呼吸/流动」的液态光球。
// 色彩取自 ThemeDef.brand（构建期派生自主题 wxss --brand/--brand-strong/--brand-ink，
// 见 docs/design/小程序端/主题系统.md §4.4），主题切换时重初始化 canvas 重绘。
// 中心「问」为 AI 入口字（DOM 覆盖层，见 index.wxml）。
// active=true 时由 .ai-scale 的 CSS 类做坍缩淡出，与提问卡片升起形成 morph。

const __sDebugBehavior_SAiFab = require('../_s-debug-behavior/index');
const themeTeam = require('../../utils/theme');
const PI = Math.PI;
const POINTS = 12;
const RANGE_MIN = 4;
const RANGE_MAX = 16;

/** 本组件实例私有暂存（指针／主题句柄／卸载与初始化序列号）：不进 `data`（每帧读用、不参与渲染）。
 *  收型姿势＝方法内 `this as typeof this & Scratch`（交叠加宽＝零 `any`、零全局基座污染），
 *   */
type Scratch = {
  _pointer: number;
  _onTheme?: () => void;
  _destroyed?: boolean;
  _stop?: boolean;
  _initSeq: number;
};

/** 球面摆动点（三层 × POINTS 个）：x/y/radian 每帧重算，range/phase 是初始化抖动量。 */
type SwingPoint = { x: number; y: number; radian: number; range: number; phase: number };

/** fields({node:true,size:true}) 的 exec 回包行：画布节点取官方 `Canvas` 型——本文件消费面
 *  （getContext('2d')／width／height／requestAnimationFrame）全在其覆盖内，无需自造形状。 */
type CanvasQueryRow = {
  node?: WechatMiniprogram.Canvas;
  width: number;
  height: number;
};

Component({
  behaviors: [__sDebugBehavior_SAiFab],
  properties: {
    size: { type: Number, value: 132 },          // 直径 rpx
    bottom: { type: Number, value: 140 },        // 距屏底 rpx（不含安全区，会叠加 env(safe-area-inset-bottom)）
    active: { type: Boolean, value: false },     // 是否展开态（接管提问卡片时为真 → 球坍缩）
  },
  lifetimes: {
    ready() {
      const inst = this as typeof this & Scratch;
      inst._onTheme = () => this.reinitCanvas();
      themeTeam.onThemeChange(inst._onTheme);
      this.initCanvas();
    },
    detached() {
      const inst = this as typeof this & Scratch;
      inst._destroyed = true;
      inst._stop = true;
      if (inst._onTheme) themeTeam.offThemeChange(inst._onTheme);
    },
  },
  methods: {
    onTap() {
      this.triggerEvent('tap');
    },
    // 触摸上下滑动 → 光球起伏（指针互动）
    onTouch(e: WechatMiniprogram.TouchEvent) {
      const inst = this as typeof this & Scratch;
      const t = e.touches && e.touches[0];
      if (!t) return;
      const sys = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const screenH = sys.screenHeight || sys.windowHeight;
      const rpx2px = sys.screenWidth / 750;
      const bottomPx = this.data.bottom * rpx2px;
      const sizePx = this.data.size * rpx2px;
      const fabCenterY = screenH - bottomPx - sizePx / 2;
      let v = (t.clientY - fabCenterY) / sizePx;
      inst._pointer = Math.max(-1.5, Math.min(1.5, v * 2));
    },
    // 主题切换后重初始化：initCanvas 递增序列号使上一帧循环自然失效
    reinitCanvas() {
      this.initCanvas();
    },
    initCanvas() {
      const inst = this as typeof this & Scratch;
      inst._initSeq = (inst._initSeq || 0) + 1;
      const seq = inst._initSeq;
      const q = wx.createSelectorQuery().in(this);
      q.select('#aiCanvas')
        .fields({ node: true, size: true })
        .exec((res: CanvasQueryRow[] | null) => {
          if (inst._destroyed || inst._initSeq !== seq) return; // 已卸载 / 被更新一次初始化覆盖 → 丢弃
          const info = res && res[0];
          if (!info || !info.node) return;
          const canvas = info.node;
          const ctx = canvas.getContext('2d');
          const sys = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
          const dpr = Math.max(1, Math.min(sys.pixelRatio || 2, 3));

          const S = info.width;                 // 实际渲染 px
          canvas.width = S * dpr;
          canvas.height = S * dpr;

          const radius = S * 0.37 * dpr;
          const center = { x: (S * dpr) / 2, y: (S * dpr) / 2 };
          const ampScale = radius / 200;
          const circles: SwingPoint[][] = [];
          let pointer = 0;
          let tick = 0;
          inst._stop = false;

          // 品牌色径向渐变（球心品牌色 → 边缘深档，多组叠出液态内部色彩变化）
          // brand = ThemeDef.brand：[base, strong, ink]（构建期派生自当前主题 wxss --brand* token）
          const mkGrad = (c0: string, c1: string) => {
            const g = ctx.createRadialGradient(center.x, center.y, radius * 0.15, center.x, center.y, radius);
            g.addColorStop(0, c0);
            g.addColorStop(1, c1);
            return g;
          };
          const [brandBase, brandStrong, brandInk] = themeTeam.getThemeDef(themeTeam.getTheme()).brand;
          // 主题生成器恒定产出 [base, strong, ink] 三档；缺档时本帧不绘制，避免把 undefined 交给渐变色标。
          if (!brandBase || !brandStrong || !brandInk) return;
          const gradients = [
            mkGrad(brandBase, brandStrong),   // 球心品牌色 → 边缘 strong 深档（体积层）
            mkGrad(brandBase, brandInk),   // 球心品牌色 → 边缘 ink（层次层）
            mkGrad(brandBase, brandBase),   // 纯品牌色（加色提亮球心，不引入白相）
          ];

          const random = (a: number, b: number) => {
            const max = Math.max(a, b), min = Math.min(a, b);
            return Math.floor(Math.random() * (max - min + 1)) + min;
          };
          const cycle = (n: number, m: number) => ((n % m) + m) % m;

          for (let k = 0; k < gradients.length; k++) {
            const swing: SwingPoint[] = [];
            for (let i = 0; i < POINTS; i++) {
              const radian = (PI * 2 / POINTS) * i;
              swing.push({
                x: center.x + radius * Math.cos(radian),
                y: center.y + radius * Math.sin(radian),
                radian,
                range: random(RANGE_MIN, RANGE_MAX) * ampScale,
                phase: Math.random() * PI * 2,
              });
            }
            circles.push(swing);
          }

          const drawCurve = (
            pts: Array<{ x: number; y: number }>,
            fill: string | WechatMiniprogram.CanvasRenderingContext.CanvasGradient
          ) => {
            ctx.fillStyle = fill;
            ctx.beginPath();
            const first = pts[0];
            const last = pts[cycle(-1, POINTS)];
            if (!first || !last) return;
            ctx.moveTo(
              (last.x + first.x) / 2,
              (last.y + first.y) / 2
            );
            for (let i = 0; i < pts.length; i++) {
              const cur = pts[i];
              const next = pts[cycle(i + 1, POINTS)];
              if (!cur || !next) continue;
              ctx.quadraticCurveTo(
                cur.x, cur.y,
                (cur.x + next.x) / 2,
                (cur.y + next.y) / 2
              );
            }
            ctx.closePath();
            ctx.fill();
          };

          const loop = () => {
            if (inst._stop || inst._initSeq !== seq) return; // 卸载或已被新一帧循环取代 → 停止
            ctx.clearRect(0, 0, S * dpr, S * dpr);
            ctx.globalCompositeOperation = 'source-over';
            ctx.globalAlpha = 1;

            pointer = inst._pointer || 0;
            const base = 3.4 + 1.6 * Math.sin(tick / 190);
            const phase = base + pointer * 1.4;

            // 1. 液态球三层（lighter 加色混合，逐帧摆动发光）
            ctx.globalCompositeOperation = 'lighter';
            const alphas = [0.5, 0.38, 0.34];
            for (let k = 0; k < circles.length; k++) {
              const swing = circles[k];
              const grad = gradients[k];
              if (!swing || !grad) continue;
              for (let i = 0; i < swing.length; i++) {
                const p = swing[i];
                if (!p) continue;
                p.phase += random(1, 10) * -0.004;
                const r = radius + (p.range * phase * Math.sin(p.phase)) - RANGE_MAX * ampScale;
                p.radian += PI / 760;
                p.x = center.x + r * Math.cos(p.radian);
                p.y = center.y + r * Math.sin(p.radian);
              }
              ctx.globalAlpha = alphas[k] ?? 0;
              drawCurve(swing, grad);
            }

            // 2. 左上白色高光（小光斑点缀，弱于球心亮红）
            ctx.globalCompositeOperation = 'source-over';
            ctx.globalAlpha = 0.42;
            const hx = center.x - radius * 0.36;
            const hy = center.y - radius * 0.42;
            const hl = ctx.createRadialGradient(hx, hy, 0, hx, hy, radius * 0.28);
            hl.addColorStop(0, 'rgba(255, 255, 255, 0.7)');
            hl.addColorStop(1, 'rgba(255, 255, 255, 0)');
            ctx.fillStyle = hl;
            ctx.beginPath();
            ctx.arc(hx, hy, radius * 0.28, 0, PI * 2);
            ctx.fill();
            ctx.globalAlpha = 1;

            tick++;
            canvas.requestAnimationFrame(loop);
          };
          canvas.requestAnimationFrame(loop);
        });
    },
  },
});
