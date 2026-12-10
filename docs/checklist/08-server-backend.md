# 检查清单 · server 新后端（AdonisJS v7 + Lucid）

> 面向 AI 的「改 `server/` 必同步」清单。
> 另见：修改联动清单总表 [`docs/checklist/`](/checklist/README)（按域路由定位）。
> 建立背景：2026-09-03 稳定性冻结条目已重指到 `server/` 新后端等价实现
> （见 `canon.d/stability.yaml`），而既有 01–07 清单零覆盖 server 域，
> 故按总表 §7.3「新增域 → 建新检查文件 + 本表登记」补本文件。

## 触发修改项

<!-- trigger: server/app/controllers/*.ts -->
<!-- trigger: server/app/services/*.ts -->
<!-- trigger: server/app/validators/*.ts -->
<!-- trigger: server/app/transformers/*.ts -->
<!-- trigger: server/app/models/*.ts -->
<!-- trigger: server/app/utils/*.ts -->
<!-- trigger: server/start/routes.ts -->
<!-- trigger: server/database/migrations/*.ts -->
<!-- trigger: server/database/factories/*.ts -->
<!-- trigger: server/database/seeders/*.ts -->
<!-- trigger: server/database/seeder_lib/*.ts -->
<!-- trigger: server/tests/*.spec.ts -->
<!-- trigger: docs/checklist/*.md -->
<!-- trigger: docs/checklist/* -->

改动上列任一位置：controller / service / validator / transformer / model / migration / factory / seeder / Japa spec。

## 需同步修改项

- [ ] **canon 统一归口**：改 `canon.d/data.collections.yaml` 或 `canon.d/data.relations.yaml` 后跑 `python tools/canon_orchestrator.py --all`（内部重编迁移整包 + 模型 + 字段户籍 + 关系户籍）
  <!-- link: id=S.canon kind=manual severity=BLOCK when="canon.d/data.collections|canon.d/data.relations" hint="python tools/canon_orchestrator.py --all（规则源：01-canon-ssot 铁律 §2.14）" -->
- [ ] **迁移禁手改**：`server/database/migrations/100_init_mysql_schema.ts` 由 `tools/gen_db_schema.py --init-bundle` 整包生成，改结构须先改 canon 再重编
  <!-- link: id=S.migration patterns="server/database/migrations/100_init_mysql_schema.ts" severity=BLOCK when="canon.d/data.collections|canon.d/data.relations|server/database/migrations/" hint="守卫 test_g2_mysql_init_bundle_is_fresh 逐字节比对 canon" -->
- [ ] **模型禁手改**：`server/app/models/*.ts` 由 `tools/gen_db_schema.py` 渲染，手改会被覆盖；新模型须 `extends AppBaseModel`（snake_case 契约）
  <!-- link: id=S.models patterns="server/app/models/" severity=BLOCK when="canon.d/data.collections|canon.d/data.relations|server/database/migrations/" hint="误用 BaseModel → 退化为 CamelCase，旧前端取值静默 undefined" -->
- [ ] **关系双向声明**：新增外键须在 `canon.d/data.relations.yaml` 同时声明子 `belongsTo` + 父 `hasMany`，同表多外键显式 `property`
  <!-- link: id=S.relations patterns="canon.d/data.relations.yaml,docs/data/RELATIONS.md" severity=BLOCK when="canon.d/data.collections|canon.d/data.relations|server/database/migrations/" -->
- [ ] **factory 同步**：新增字段/表须补 `server/database/factories/<collection>_factory.ts` 并覆盖全部 NOT NULL 列
  <!-- link: id=S.factory patterns="server/database/factories/" severity=BLOCK when="canon.d/data.collections|canon.d/data.relations|server/database/migrations/|server/database/factories/" hint="python tools/check_factory_sync.py --check" -->
  <!-- link: id=S.seeder patterns="server/database/seeders/,server/database/seeder_lib/" severity=WARN when="canon.d/data.collections|canon.d/data.relations|server/database/migrations/|server/database/seeders/|server/database/seeder_lib/" hint="owner 绝不为当事人" -->
- [ ] **测试基线合规**：新测试优先基于 factory/seeder 生成的基线数据；自造数据须符合产品语义，禁胡编乱造
  <!-- link: id=S.testbase kind=manual severity=WARN hint="factory=单条精确边界构造，seeder=场景化批量" -->
- [ ] **Japa spec 同步**：新增/改 service 或 controller 逻辑须补 `server/tests/*.spec.ts`
  <!-- link: id=S.japa patterns="server/tests/" severity=WARN hint="cd server && node ace test" -->
- [ ] **transformer 白名单**：新增字段须进 `server/app/transformers/`；乐观锁域（team / role / category）的 `version` 必须输出
  <!-- link: id=S.transformer patterns="server/app/transformers/" severity=WARN when="canon.d/data.collections|server/app/models/|server/app/transformers/" hint="version: src.version ?? 1，剔除会导致前端编辑保存全坏" -->
- [ ] **tsc Ratchet**：server 域类型错误只进不退，新增错误即拒
  <!-- link: id=S.tsc kind=manual severity=INFO when="server/" hint="bash scripts/git-hooks/server-tsc-gate.sh（pre-commit 已自动跑）；修好存量用 --update-baseline 收紧" -->
- [ ] **冻结层**：改 `server/app/services/lib/concurrent-write-guard.ts` / `server/app/auth/team-access.ts` / `server/database/schema.ts` / `server/start/routes.ts` / `server/app/services/util.ts` → 先跑 `--review-diff` AI 自动 QA 审查，报告落 `docs/方案/` 或 `outputs/`，老板批准后 commit 带 `[FROZEN-APPROVED:<理由>]` + 全量回归
  <!-- link: id=S.frozen kind=manual severity=BLOCK when="concurrent-write-guard|auth/team-access|database/schema|start/routes|services/util" -->
  <!-- 2026-09-16 名额转移（commit 116dd372）：原 guarded-update.ts / utils/team-scope.ts 实测为零调用死代码已删除，
       名额转真实实现（乐观锁 concurrent-write-guard.ts / 租户隔离 auth/team-access.ts）。事实源 = canon.d/stability.yaml -->
- [ ] **受控层**：分层真源＝`canon.d/stability.yaml` 的 `controlled.values` 名册（现查该名册含 `server/app/auth/`、`server/app/**/canon-*.generated.*`、`docs/system/工程纪律手册.md`、`canon.d/`，**不含** `docs/checklist/`）→ 改名册内的文件＝commit 带 `[STABLE-CORE]` + 全量回归（不走 pytest_scope 裁剪）；改 `docs/checklist/*.md` 走下面 S.selfcheck 那条自测。本条 `when` 锚点仍列 `docs/checklist/`＝联动呈报面不弱化，判层不以本条 prose 为准（2026-10-07·老板 AskUserQuestion 取回逐字「甲·以 stability.yaml 为准，改 prose（推荐）」）
  <!-- link: id=S.controlled kind=manual severity=BLOCK when="server/app/auth/|canon-.*\.generated|docs/checklist/|docs/system/工程纪律手册|canon.d/stability" -->
- [ ] **治理文档自身**：改 `docs/checklist/*.md` 时，联动检查脚本（解析这些文档）行为会变化，须自测 `python3 scripts/check_change_linkage.py --staged` 不崩溃
  <!-- link: id=S.selfcheck kind=manual severity=BLOCK when="docs/checklist/" hint="规则即文档，改文档即改规则，必须回归脚本" -->
- [ ] **关联加载用 preload**：禁 `whereIn + Map` 名称反查
  <!-- link: id=S.preload kind=manual severity=WARN hint="例外：范围过滤 / 权限解析 role_ids / timeline JSON 反查 / withTrashed 保留已删店名" -->
- [ ] **轮子优先**：校验走 `validateSchema()`、日期走 `@app/common` fmt（东八区）、日志走 logger、并发走 `@adonisjs/lock`、文件走 Drive、事务走 `lucidDb.transaction()`、错误码走 `app/services/util.ts`
  <!-- link: id=S.reuse kind=manual severity=WARN -->
- [ ] **语义变更 → 测试基座盘点**（铁律 §5.5 ③）：harness 默认前置、fixtures 样例、既有 400 负例是否需演进正例
  <!-- link: id=S.basesurvey kind=manual severity=WARN -->
- [ ] **新增数据库字段先改 `docs/data/字段口径.md`**（铁律 §4.1 结构变更先改字段口径）
  <!-- link: id=S.fieldsdoc patterns="docs/data/字段口径.md" severity=WARN when="server/database/migrations/|server/app/models/" hint="条件式条目：字段口径只随结构变更（migration／model）漂移；改 service 内部逻辑不加字段，禁按 services 触发面全量提示（守卫 tests/test_linkage_conditional_block_noise.py）" -->
- [ ] **列表默认序两档**（2026-09-30 老板裁定）：新增/改动**未专门指定排序**的列表查询，排序键一律落到两档之一——**店域表**（查询带 `team_id` 过滤）＝ `created_at desc, id desc`；**全局无店域表**（日志/系统表）＝ `id desc`。升序场景（卡内明细、时间线）随主键方向配 `id asc`。禁写只有时间键无 `id` 次键的翻页查询（同秒会重复/漏项）
  <!-- link: id=S.default-order patterns="server/app/services/" severity=WARN when="server/app/services/|server/app/controllers/" hint="有 (team_id, created_at) 索引的 12 张表：created_at desc, id desc 免 filesort（InnoDB 二级索引尾含主键）；写 id desc 反而用不上该索引。人工定序表（sort/sort_order/ordinal/node_seq）与业务时间序（due_at/expiry_date/date/未读优先）属「专门指定」，不受本条约束 -->

## 关键命令速记

```bash
python tools/canon_orchestrator.py --all             # canon 改后统一重编
python tools/gen_db_schema.py --init-bundle --check   # 迁移整包与 canon 零漂移校验
python tools/check_factory_sync.py --check            # factory NOT NULL 漂移
bash scripts/git-hooks/server-tsc-gate.sh             # tsc Ratchet
cd server && npx tsx ace.ts migration:fresh           # 重置并重建表结构
cd server && npx tsx ace.ts db:seed                   # 造业务数据（基线由 BaselineSeeder 灌）
cd server && node ace test                            # Japa 测试
```

## 失败表现（踩坑索引）

- `test_g2_mysql_init_bundle_is_fresh` FAIL：迁移整包与 canon 漂移，或手改了生成物
- `check_factory_sync --check` FAIL：NOT NULL 列在 factory 里缺失
- tsc gate 报「基线外新增错误」：未跑门禁就提交
- 前端编辑保存 400：`version: undefined`，transformer 漏了 version
- 异常静默吞掉：`catch {}` / `catch { /* 忽略 */ }` / `.catch(() => {})` 无留痕或 `catch-allow` 豁免（守卫 `test_no_silent_catch.py` 拦）
