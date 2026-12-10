/**
 * 单行描述支持两种元素：
 *   - rect：矩形条（默认，宽度自适应）
 *   - avatar：圆形头像占位（固定尺寸，默认 64rpx）
 *
 * 行级配置：
 *   avatar?: boolean  — 是否左侧放头像
 *   avatarSize?: number — 头像尺寸（rpx），默认 64
 *   gap?: number — 头像与文字区水平间距（rpx），默认 20
 *   rows?: { width: string; height: number; radius: number }[] — 右侧矩形条数组
 *
 * 向后兼容：旧用法直接传 rows 数组仍可用（无 avatar 时退化为纯矩形行）。
 */
const __sDebugBehavior_SSkeleton = require('../_s-debug-behavior/index');
interface SkeletonTextRow {
  width: string;
  height: number;
  radius: number;
}

interface SkeletonLine {
  avatar?: boolean;
  avatarSize?: number;
  gap?: number;
  rows?: SkeletonTextRow[];
}

/** 兼容：顶层 rows = 纯矩形条（无 avatar） */
type SkeletonProps =
  | { rows: SkeletonTextRow[] }
  | { lines: SkeletonLine[] };

Component({
  behaviors: [__sDebugBehavior_SSkeleton],
  properties: {
    /** 新版：结构化行（支持头像+文字混合布局） */
    lines: {
      type: Array,
      value: [] as SkeletonLine[]
    },
    /** 兼容：纯矩形行（type=Array 无子类型，运行时兼容） */
    rows: {
      type: Array,
      value: [] as SkeletonTextRow[]
    }
  },
  data: {
    /** 合并后的统一 lines 结构 */
    normalizedLines: [] as SkeletonLine[]
  },
  observers: {
    'lines, rows'() {
      this._normalize();
    }
  },
  lifetimes: {
    attached() {
      this._normalize();
    }
  },
  methods: {
    _normalize() {
      const lines = this.data.lines as SkeletonLine[];
      const rows = this.data.rows as SkeletonTextRow[];
      let normalized: SkeletonLine[];
      if (lines && lines.length > 0) {
        normalized = lines.map((ln) => ({
          avatar: ln.avatar || false,
          avatarSize: ln.avatarSize || 64,
          gap: ln.gap ?? 20,
          rows: ln.rows && ln.rows.length > 0
            ? ln.rows
            : [{ width: '100%', height: 24, radius: 8 }]
        }));
      } else if (rows && rows.length > 0) {
        // 兼容：每行一个矩形条，无 avatar
        normalized = rows.map((row) => ({
          avatar: false,
          rows: [row]
        }));
      } else {
        // 默认：3 行矩形（向后兼容原默认值）
        normalized = [{
          avatar: false,
          rows: [
            { width: '60%', height: 32, radius: 8 },
            { width: '100%', height: 24, radius: 8 },
            { width: '80%', height: 24, radius: 8 }
          ]
        }];
      }
      this.setData({ normalizedLines: normalized });
    }
  }
});