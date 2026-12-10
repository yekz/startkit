# tests · 测试体系

> 本目录的说明已统一收敛到 **`docs/testing/测试体系全貌.md`**（测试体系架构、分层、运行方式、已知坑的**唯一权威源**）。本文档仅作指针，不重复系统级说明。

各运行器入口：

| 运行器 | 说明 | 详见 |
|---|---|---|
| pytest（机器守卫） | 架构基线 / 主题 token / 组件采用率 / 作用域 / E2E 契约 / 结构治理 | 汇总文档 §2 |
| node:test（小程序逻辑 E2E） | `tests/miniprogram/*.test.js` + `harness.js` + `_e2e_brief.md`（编写规范） | 汇总文档 §3.2 |
| Playwright（后台五页 UI 冒烟） | `tests/e2e/README.md`（运行细节） | 汇总文档 §4 |
| Vitest（前端单测） | `admin-web/src/**/*.test.ts` | 汇总文档 §5 |

产品侧「用户故事 ↔ 用例」映射见 `docs/testing/E2E-用户故事映射.md`（唯一映射权威）。
