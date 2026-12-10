# 检查清单 · 小程序内部联动（页面 ↔ utils ↔ 类型 + 版本号）

> 面向 AI 的「小程序改页面/组件必同步」清单。触发修改项 → 需同步修改项 → 失败表现。

## 触发修改项

<!-- trigger: miniprogram/pages/* -->
<!-- trigger: miniprogram/components/* -->
<!-- trigger: miniprogram/utils/*.ts -->
<!-- trigger: miniprogram/app.json -->
<!-- trigger: miniprogram/utils/version.ts -->

- 新增页面 / 组件
- 改 `s-navbar` / `s-team-picker` / `matrix-render` 等共享组件
- 改 `utils/` 工具库（holidays / nav-behavior / theme）
- 升版本号

## 需同步修改项

- [ ] `app.json` 的 `pages` 数组注册（漏了真机跳转白屏）
  <!-- link: id=S.newcomp patterns="canon.d/design.yaml scripts/gen_component_demo.py" severity=WARN kind=manual hint="新组件登记面 = canon 三处 + 生成器两处；只登记 canon 会让 orchestrator 断言失败" -->
- [ ] **字段/词汇退役**（组件属性或样例文案被删/改名）→ 回扫三个活在面：`canon.d/design.yaml` 该组件契约描述、`scripts/gen_component_demo.py` 样例常量与文案、`miniprogram/pages/demo` 示例数据；漏扫不报红，但契约与生成 demo 会持续向 AI/开发传播旧词（2026-09-28 s-item-card「到货号」退役旧词散存三处实证——守卫只验登记键集、不验语义）
  <!-- link: id=S.fieldretire patterns="canon.d/design.yaml,scripts/gen_component_demo.py,miniprogram/pages/demo" severity=WARN kind=manual hint="字段/词汇退役三面回扫 = canon 契约描述 + 生成器样例 + pages/demo；漏扫无异响（守卫不验语义）" -->
- [ ] 导航一律 `this.navTo(url)`（`utils/nav-behavior`，禁裸 wx.navigateTo，ESLint 强制）
- [ ] `nav-behavior.ts` 页面映射（若跳转路由受控）
- [ ] 改 `s-navbar` 必查所有用它页面（模拟条 slot / `extraHeight` 占位高度契约：padding + line-height = extraHeight）
- [ ] 改弹层底座 `s-modal` / 新增弹层 → **主题自持三件套不可拆**（混 `theme-behavior` ＋ 根节点挂 `{{themeClass}}` ＋ `options.styleIsolation: 'apply-shared'`），守卫 `tests/test_themes.py::test_modal_component_self_hosts_theme` 与 `test_popup_shells_delegate_to_modal` fail-closed；新增弹层一律挂 `s-modal` 底座，禁自带遮罩/面板另起炉灶（深色主题白底/遮罩浅档根因，2026-09-27；详见 §7.5 同日期条）
- [ ] 时间轴双端同构（attendance + matrix_landscape）：默认视图/样式必须双端同步
- [ ] 选择器复用 `s-team-picker`（allLabel「全部店铺」/ subLabel 弹层副文案契约）
- [ ] 改 `goEntity`（qa / workbench）→ 实体 id 锚定 `teamId::id` 拆分协议（前后端契约）
- [ ] 改 `utils/holidays.ts` → 后端 `holidays.js holidayName` 本地兜底双端一致
- [ ] 新增业务枚举消费 → `canon-business.generated.ts`（生成物禁手写）
- [ ] 升版本号 → `version.ts` + `canon.d/deploy.yaml currentExperienceVersion`（deploy.sh 自动回写；部署历史 = git log）

## 内部联动表

| 触发修改 | 需同步修改 | 失败表现 |
|---|---|---|
| 改 qa/workbench `goEntity` | 实体 id 锚定 `teamId::id` 拆分协议 | 跨店跳错店/白屏 |
| 改 `utils/holidays.ts` | 后端 holidayName 双端一致 | 假期名缺失 |
| 改 `s-navbar` | 所有用它的页面 + 高度契约 | 遮挡/重叠 |
| 改 `matrix-render.ts` | 页面引用走 `@/utils/matrix-render`（禁裸相对路径） | 测试 require 失败 |
| 新增业务枚举消费 | canon-business.generated.ts | 新鲜度闸门 FAIL |
| 升版本号 | version.ts + deploy.yaml + 部署记录 | canon 漂移 FAIL |

## 失败表现（踩坑索引）

- 跳转无反应（白屏/静默失败）/ 横屏与主视图不一致 / 模拟条遮挡