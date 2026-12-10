# 检查清单 · canon SSOT → 生成物 → 消费方

> 面向 AI 的「改动 canon 必同步」清单。触发修改项 → 需同步修改项 → 失败表现。
> 另见：修改联动清单 [`docs/checklist/`](/checklist/README)（按域路由定位）。

## 触发修改项

<!-- trigger: canon.d/data.enums.yaml -->
<!-- trigger: canon.d/data.collections.yaml -->
<!-- trigger: canon.d/data.relations.yaml -->
<!-- trigger: canon.d/data.rules.yaml -->
<!-- trigger: canon.d/data.rbac.yaml -->
<!-- trigger: canon.d/data.error_codes.yaml -->
<!-- trigger: canon.d/data.business.yaml -->
<!-- trigger: canon.d/data.holidays.yaml -->
<!-- trigger: canon.d/data.notify_types.yaml -->
<!-- trigger: canon.d/data.coverage.yaml -->
<!-- trigger: canon.d/env.yaml -->

改动 `canon.d/data.enums.yaml` / `data.collections.yaml` / `data.rules.yaml` / `data.rbac.yaml` / `data.error_codes.yaml` / `data.business.yaml` / `data.holidays.yaml` / `data.notify_types.yaml` / `env.yaml`

## 需同步修改项

- [ ] **统一归口（铁律 §2.14）**：跑 `python tools/canon_orchestrator.py --all`——内部覆盖下表全部生成器 + `COLLECTION_FIELDS.md` 户籍回写 + coverage + 文档编译 + 主题域。**日常不逐项查看下表**，下表仅作「生成物与消费方」对照
- [ ] 若新增业务集合：`tests/test_structural_governance.py` 的 BACKUP_COLLECTIONS（G-10，漏了判「业务态未表态」。**该清单是盘点白名单，不是备份覆盖清单**——线上备份腿＝整库 mysqldump）<!-- link: when="canon\.d/data\.collections\.yaml" -->
- [ ] 若本批新增/改名 action（判据＝改动集触及 `server/app/api/registry.ts`）：末段动词显式归类——非写（只读/聚合/校验）登记 `tests/test_architecture.py` 的 `A7_NONWRITE_VERBS`，写登记 `tests/fixtures/write-verbs.js`；A7 归类闸自身即执法面，正式联动见 02 节同名词条（本节的触发面是 canon.d，判不了「是否新增 action」，故只作提示不作阻断）<!-- link: severity=INFO kind=manual -->
- [ ] 枚举引用禁内联整副本，必须 `require('canon-enums.generated')` + `fallback || []`（G-2 内联副本守卫）
- [ ] **标识符/字段名改名（表/列/枚举名）后按「旧标识符全仓扫描」收口**：`grep -rn "<旧标识符>" docs/ canon.d/ tests/ server/database/` 逐处定性——命中清零、或登记为「过渡引用」注明确属批次与时限才算完。假绿高危面＝字段白名单（守卫判定清单须随改名同步令牌）/ 枚举默认兜底第二副本 / docs+canon desc 版本漂移（详 PITFALLS §7.1 2026-09-25 条）
- [ ] 消费方 grep 复核：`grep -rl "canon-enums" server/app --include="*.ts" | grep -v node_modules`（当前消费方：server/app/services/*.ts、controllers/*.ts 等经由 server/app/canon-enums.generated.ts 引用）
- [ ] 小程序侧 `grep -rn "canon-" miniprogram/utils/format.ts miniprogram/pages/workbench/workbench.ts`（业务枚举消费面）

## 生成物与消费方映射

| canon 域 yaml | 生成脚本 | 生成物（仓库相对路径，闸门 `tests/test_generator_path_truth.py` 逐条验存在） | 已知消费方 |
|---|---|---|---|
| data.enums | tools/gen_enums_js.py | server/app/canon-enums.generated.ts + admin-web/src/api/canon-enums.generated.ts + miniprogram/utils/canon-enums.generated.ts + packages/common/canon-enums.types.ts | server 各 Controller `../canon-enums.generated.js`（VALUES/DESC）；admin-web `utils/dict.ts`；小程序 |
| data.collections | tools/gen_collections_js.py | server/app/utils/canon-collections.generated.cjs | server/app/services/admin-backup.ts（BUSINESS_COLLECTIONS＝导出/导入白名单）；BACKUP_COLLECTIONS＝业务态盘点白名单，无代码消费方，消费方＝守卫与文档（线上备份腿＝整库 mysqldump） |
| data.collections+enums | tools/gen_schema_js.py | server/app/services/lib/canon-schema.generated.json | server/app/services/lib/canon-enums.ts；测试 fixture 工厂 tests/miniprogram/fixtures/canon-fixture.js + test_seed_canon_contract |
| data.rules | tools/gen_rules_js.py | 不落盘（`--stdout` 供 canon_orchestrator 比对；盘点文档由 build_docs 编译为 docs_dist/architecture/RULES.md） | 规则登记册盘点 + tests/test_rules_registry.py（G-R1..G-R7） |
| data.rbac | tools/gen_rbac_js.py | server/app/utils/canon-rbac.ts | server/app/auth/rbac.ts、server/app/auth/team-access.ts |
| data.rbac（后台权限点） | tools/gen_rbac_perms_js.py | admin-web/src/api/rbac-perms.generated.ts | admin-web/src/pages/RoleView.vue |
| data.error_codes | tools/gen_error_codes_js.py | server/app/services/lib/canon-error-codes.generated.ts + admin-web/src/api/canon-error-codes.generated.ts + miniprogram/utils/canon-error-codes.generated.ts | server/app/services/util.ts（err 工厂默认文案）；admin-web `api/client.ts`；小程序 `utils/request.ts` |
| data.holidays | tools/gen_holidays_js.py | server/app/services/lib/canon-holidays.generated.ts + miniprogram/utils/canon-holidays.generated.ts | server/app/services/holidays.ts；小程序 `utils/holidays.ts`（isHoliday/isMakeup/holidayName 的查表数据源，端内禁内联日期副本）。新鲜度＝`tests/test_structural_governance.py` G2_GEN_DOMAINS「节假日-server／节假日-小程序」两行逐字节比对 |
| data.wx_employee_templates | tools/gen_notify_js.py | server/app/services/lib/canon-notify.generated.js | server/app/services/wechat.ts、server/app/services/wxSubscription.ts（WX_EMPLOYEE_TEMPLATES）。**NOTIFY_TYPES 导出 2026-10-16 退役**（无运行期消费方） |
| data.notify_types | 不落盘（文档块 `tools/build_docs.py::_block_notify_templates` 直读 canon） | — | 文档块 + 守卫 `tests/test_structural_governance.py`（G-2② 防回潮、G-2③ 键集 ≡ `data.enums.yaml` 的 `notification_type`） |
| config | tools/gen_config_js.py | server/app/services/lib/canon-config.generated.ts | server/app/services/ConfigService.ts、BizHoursService.ts、RequestService.ts |
| display_names | tools/gen_display_names.py | server/app/services/lib/display-names.generated.ts + miniprogram/utils/display-names.generated.ts + docs/data/展示名.md | 两端读侧产物在位；业务代码仍内联（存量按文件记在 `tools/check_display_names.py` 的 `INLINE_BASELINE`，收编即压），校验 `tests/test_display_names_guard.py` |
| design.themeRegistry | tools/gen_theme_code.py | miniprogram/utils/theme.generated.ts + server/app/controllers/AuthController.ts 的 `theme-whitelist` 标记块 + tests/test_themes.py 的 `theme-expected` 标记块 + miniprogram/styles/themes/index.wxss 的 `theme-imports` 标记块 | 小程序 `utils/theme.ts`；server 登录/切主题校验取 THEME_WHITELIST |

| design.statusColor | tools/gen_status_color_js.py | miniprogram/utils/canon-status-color.generated.ts | 小程序端按业务状态取色的唯一来源（`STATUS_SLOT` / `slotOf`）；现消费方＝`pages/approval/index.ts`、`pages/swap/index/index.ts`、`pages/wifi/index.ts`、`components/s-box-card/index.ts`。契约对账＝`tests/test_ui_status_color_single_source.py`（G-USC-1..7），新鲜度＝G2_GEN_DOMAINS「状态色档」行 |

## 失败表现（踩坑索引）

- pre-commit 新鲜度闸门 FAIL（generated 落后于 yaml）
- G-2 判漂移 / A7 判违规 / G-10 拦「核心集合未在盘点白名单表态」/ G-2③ 拦「通知点登记表与枚举键集不等」
- `test_coverage_family.py` / `test_coverage_matrix_fresh.py` FAIL（coverage.yaml 需重跑 `python tools/gen_coverage_yaml.py`）