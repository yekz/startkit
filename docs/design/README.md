# 设计体系

本板块描述当前设计 canon、主题系统与组件库。

| 文件 | 内容 |
|---|---|
| `DESIGN_CANON.md` | 设计事实源（编译期注入） |
| `小程序端/主题系统.md`、`组件库设计-V3.1.md`、`视觉规范.md` | 小程序设计能力 |
| `管理后台/视觉规范.md` | 后台设计规范 |

设计值的唯一事实源＝`canon.d/design.yaml`；生成物由 `canon_orchestrator --all` 重编。

## 品牌标识

`logo.png` / `logo.jpg` 是同一枚图形标记：品牌红 `#EF3340`（`canon.d/design.yaml` 的 `coreTokens.brand.brand`）绘成的硬边几何 S，取 `SAMPLE APP` 首字母。折线端点为直角切边，无渐变、无描边、无文字；品牌名与 `SAMPLE APP` 副标由各端页面另行渲染。图形为透明底，在深浅主题下均可直接使用。

落点四份同源同形，仅尺寸与底不同：`admin-web/public/logo.png`（256²，透明）、`miniprogram/assets/logo.png`（256²，透明）、`docs/assets/logo.png`（600²，透明）、`docs/assets/logo.jpg`（1920²，白底）。
