# 检查清单 · 数据库集合 Schema 变更 / 迁移

> 面向 AI 的「改集合结构必同步」清单。触发修改项 → 需同步修改项 → 失败表现。

## 触发修改项

<!-- trigger: canon.d/data.collections.yaml -->
<!-- trigger: canon.d/data.relations.yaml -->
<!-- trigger: server/database/migrations/*.ts -->
<!-- trigger: scripts/migrate-*-live.js -->

> 注：`server/database/factories/*.ts` / `tests/helpers/*.js` / `canon-schema.generated.json`
> 已挪至 checklist/08-server-backend 触发（改 factory 业务 state 属于活跃层、severity=WARN，
> 不属 schema 变更入口，避免 BLOCK 级误报）。

- 增删集合字段 / 集合改名 / 加唯一索引
- 线上数据迁移（建集合/改字段/清数据）

## 需同步修改项

- [ ] `canon.d/data.collections.yaml` 登记（SSOT，漏了 G-2/G-10 拦截）
- [ ] `docs/data/COLLECTION_FIELDS.md` 的 GEN:BLOCK 区间回写（`python tools/gen_field_docs.py --stdout`）
- [ ] 线上数据变更：一律走 AdonisJS migration（`npm run make:migration` + `migration:run`，生产由 `scripts/deploy-ecs.sh` 在发布内执行，`--skip-migration` 仅纯前端改动时用）；线上**不存在**独立的 `*-live.js` 数据变更脚本，勿再新增此类落点
- [ ] 测试侧字段契约：`test_seed_canon_contract.py`（裸 `db.seed` 字面量必须命中 canon 字段）+ `test_phantom_columns.py` / `test_fixture_literal_guard.py`；~~`tests/helpers` MockDb schema 契约 / `test_mockdb_canon_contract.py`~~ 已随 MockDb 整簇退役删除（2026-10-02 裁定 §5·1 甲，沿革见 git log），改列**不再需要**同步 Mock 层
- [ ] seed 白名单/幂等：现役播种链 `server/database/seeders/`（KEEP 名单与基准表清单单源 `server/database/seeder_lib/baseline_tables.ts`，由 `tests/test_seeder_factory_sync.py` 对账；线上备份手段 = `scripts/deploy-ecs.sh backup_db`）
- [ ] `server/database/schema.ts` 重生成——**它不在 `canon_orchestrator --all` 归口内**，只能靠 `cd server && npm run migration:run`（读活库）；漏跑即留下「模型声明与 canon 不符」的陈旧文件
  <!-- link: id=S.schema-ts kind=file severity=WARN patterns="server/database/schema.ts" hint="cd server && npm run migration:run；对账守卫 = tests/test_schema_ts_freshness.py" -->
  - ⚠️ 共享 dev 库 `app` 被多会话并用时，对端 worktree 未合并的加列会被一并带进产物＝**串味列**，`test_schema_ts_freshness.py` 当场判红。
    此时**不要**手改生成物、也不要对 `app` 做 DDL 清理，走净库再生：`bash scripts/schema-gen-clean.sh --strip <表.列> [--strip …]`
    （四步＝结构克隆到 `test_*` scratch → 剔串味列 → 只对 scratch 出产物 → 打印 `git diff --numstat` 判据后 drop 复核；
    安全闸＝拒写/建/删 `app` 与任何非 `test_*`/scratch 命名域库，产物**永不**自动提交）。形态守卫 = `tests/test_schema_gen_clean.py`。

## 迁移目录的分层与执法点（2026-10-02 口径澄清，勿按「迁移＝冻结层」施工）

- **分层现查**：`server/database/migrations/**` 经 `scripts/lib/stability_common.classify` 判为 **`active`**
  （`canon.d/stability.yaml` 的 frozen 名单里只有生成物 `server/database/schema.ts`，**不含迁移目录**）。
  ⇒ 冻结闸**不**执法迁移文件的新增／改名／删除，跨该目录的提交不需要 `[FROZEN-APPROVED]` 才过得去分层判定。
- **真正的执法点** = `tools/check_migration_history.py` 两闸：
  **B1** 已应用迁移内容禁改（唯一例外 `100_init_mysql_schema.ts`＝canon 驱动整包再生的 fresh 基线；
  改它必须同批带一枚编号大于 100 的新增量迁移）、
  **B2** 已应用迁移改名／删除即红（改号旧名台账 `SANCTIONED_RENUMBERS` 现为空集 ⇒ 现无豁免）。
  原 **B3**（`001–099` SQLite 方言时代迁移的归档专闸）随 186 枚增量迁移退场退役——链内已无小于基线号
  的件，该闸结构上不再可能命中，沿革见 `git log`。
- **唯一会真命中冻结层的动作**：改列后重生成 `server/database/schema.ts`（它是 frozen 条目）。
  细节与审批口径见 [`docs/architecture/稳定性分层治理.md`](/architecture/稳定性分层治理) §A.3 冻结层注记。

## 新增一支迁移的硬约束（2026-10-03 批 F 落地，五道闸都是常跑 pytest 面）

1. **编号**：取现查链内最大号 +1，同号双文件即红（`tests/test_migration_number_guard.py`）。
2. **锁语义（OD-11-A）**：迁移在软链切换**之前**对 live 库执行 ⇒ 旧版本仍在线。
   凡编号 **> 100**（`tools/check_online_ddl.py` 的 `ONLINE_DDL_BASELINE`）的迁移，每条
   `ALTER TABLE`／`CREATE INDEX`／`DROP INDEX` 语句必须显式带
   `ALGORITHM=INPLACE, LOCK=NONE`（写 `ALTER TABLE t ADD COLUMN c int NULL, ALGORITHM=INPLACE, LOCK=NONE`、
   `CREATE INDEX i ON t (c) ALGORITHM=INPLACE LOCK=NONE`）。
   闸＝`tools/check_online_ddl.py` ＋ 自测 `tests/test_online_ddl_guard.py`。
   - **不支持的组合让 MySQL 当场报错**，这正是目的（好过静默锁表）；确实要锁的语句（如加外键）
     只能进该 tool 的 `ONLINE_DDL_EXEMPT` 台账，按「文件名＋语句识别片段＋理由」逐条登记，
     片段须在该文件里**唯一命中**——整包放行红、登记了却对不上语句也红。
   - **「一条语句」按表达式计，不按字面量计**（2026-10-09 批 J-2）：`"ALTER TABLE \`" + T +
     "\` ADD …"` 这类 `+` 拼接（现查 211 的列名册）＝同一条语句，clause 写在后半段也算声明；
     隔开符不是 `+` 的两枚字面量仍是两条（fail-closed＝宁把一条切两条开判，不把两条并一条放行）。
   - **Lucid 的 deferred builder**（`this.schema.table(...)`／`alterTable`／`dropColumn`）语法上写不出
     这两个选项，新迁移里出现即红 ⇒ DDL 一律 `rawQuery`（167/168 同形，且能保住「列→索引→外键」执行序）。
     建表形另有一句：`CREATE TABLE` 在 MySQL **根本没有** `ALGORITHM/LOCK` 可写，所以 builder 建表被判红时，
     正解是 `rawQuery('CREATE TABLE IF NOT EXISTS …')`（自带幂等、又不落进「双执行」那枚），不是补 clause。
     builder 那一枚也有逐枚认领台账 `ONLINE_DDL_BUILDER_EXEMPT`（文件名 → 理由，2026-10-09 才补上；
     此前判据文案写着「或按 R2 点名登记」却没有登记口＝闸自承诺一条走不通的路），口径与 R2 同宽＝
     **只登已在生产落号、B1 禁改史的历史件**，不在册的新迁移同形态照红；登记与它只免「缺 clause」这一枚，
     **不免**同段第二枚 awaited builder 双执行判据。两本台账的键名册由自测里 `R2_REGISTERED`／
     `R3_REGISTERED` 等式钉死，扩一枚＝同批改自测。
3. **内容台账（OD-05-D）**：新迁移落库后跑 `python tools/gen_migration_ledger.py`，把 sha256 写进
   `tests/migration_content_ledger.txt`。守卫 `tests/test_migration_content_ledger.py` 走**常跑 pytest**，
   与 pre-commit 的 B1 是同一判据的两个观测面——B1 会被一次 `--no-verify` 整闸绕过，台账不会。
   台账里某行哈希变了＝已应用迁移被就地改写，正确动作是**另起编号更大的增量迁移**，不是重跑生成器。
4. **发布链在位检查（OD-06-A → 编译产物出 git 后降级，2026-12-10）**：`scripts/deploy-ecs.sh` 第 5.5 步在 migration 之后、切流之前显式跑 `schema:generate`，按刚迁完的活库重生 `server/database/schema.ts`，再做在位检查——文件存在且非空即过。不再取 `git show HEAD:server/database/schema.ts`（产物已出 git，该命令必失败⇒闸恒红），也不再比 `$columns` 结构漂移；结构漂移的唯一真值点收敛到本地 `tests/test_schema_ts_freshness.py`，靠 agent 自觉回归。文件缺失或为空即中止切流（此时 **DDL 已执行**，旧版本继续服务）；本批确实不涉及结构时须老板授权 `SCHEMA_TS_SKIP=1` 放行，与 `NGINX_AUDIT_SKIP` 同族口径。
5. **链完成度对账（戊，2026-10-07 老板裁「解决」）**：runner **非 fail-closed**（在册逐字取证见待办
   2026-10-04 P1 行＝某支报错后 runner 照跑后面的支，末尾才统一抛错）⇒「这趟跑过 `migration:run`」
   不能证明整链落完，半途崩的库看起来像成品。落点＝不改 runner（候选甲动的是框架侧执行体，且在生产
   「首错即停」＝中断发布），改由对账闸把被跳过的支逐枚点名：
   `python3 tools/check_migration_chain.py --rows-tsv -`（把 `adonis_schema.name` 列导出喂进来，零库）
   或 `--from-dsn "$READ_DSN"`（显式只读连库，**禁进门禁**）、fresh 建库验收加 `--expect-full`。
   四道判定＝链内支数 ≡ 台账中属链内的行数（重复登记单独判红）／未应用清单逐枚点名／
   孤儿只认两条在册通道（改号旧名台账 ＋ `001–099` 旧方言归档段；单枚基线下两条现均为空集）／
   读数退化判红。
   守卫＝`tests/test_migration_chain_guard.py`（与 `tests/test_migration_history_guard.py` 同一条纪律＝
   门禁不绑本地数据库；本闸的 SQL 常量只许 SELECT，由该档逐条扫死）。

## 加索引与基线不可回滚（2026-10-03 批 E 落地）

1. **索引的唯一 SSOT 是 canon `indexes:`**：`canon_orchestrator --all` 只把它带进 `100_init`（fresh 库），
   **存量库要另起一支增量迁移**——两份产物、一个判据源，禁手改 `100_init`。
2. **取号不只数链内最大值**：`tests/test_migration_number_guard.py` 判「同一目录内同号双文件」，
   跨分支撞号它看不见。本机实见过一例：主干最大号 193，而未入主干的会话分支已把
   `194_task_lists_global_scope` 打在共享 dev 库的 `adonis_schema`（batch 46）上。
   ⇒ 新支落笔前现查 `SELECT name FROM adonis_schema ORDER BY id DESC LIMIT 5`，号位让给已在库里的那支。
3. **`schema.ts` 不承载索引**（现查该文件 `idx_`／`index` 命中 0 处，只声明列）⇒ 纯加索引的批次**不动**这个
   冻结件。如果 `migration:run` 从共享库把它再生成出与 canon 无关的列漂移（库里有别的会话未入库的列），
   **退回**它：把别人未经裁的 canon 改动夹进本头，既过不了 `tests/test_schema_ts_freshness.py`，也是替人背书。
4. **OD-05-B：`100_init.down()` 一律抛错＝整包基线不可回滚**。需要空库＝重建数据库
   （drop schema 后 `migration:run`）；需要撤某次变更＝只对那一支增量 `migration:rollback`。
5. **OD-05-A：破坏性整包重建要显式点名**。`100_init` 检测到 001-099 旧表（SQLite 方言）那段
   「DROP 全部业务表再重建」现在缺 `ALLOW_LEGACY_REBUILD=1` 即 `throw`（fail-closed、且抛错前零副作用），
   生产环境请勿设置该变量。
6. **online-DDL 的实形（本机 MySQL 8.0.46 实测，非文档推断）**：
   `CREATE INDEX i ON t (c) ALGORITHM=INPLACE LOCK=NONE` 与
   `ALTER TABLE t DROP INDEX i, ALGORITHM=INPLACE, LOCK=NONE` 都能执行；MySQL **没有**
   `CREATE INDEX IF NOT EXISTS` ⇒ 幂等靠探 `INFORMATION_SCHEMA.STATISTICS` 的同名索引（191 的列探测同姿势）。

## 生成链分工（改列后「哪条命令管哪个产物」）

| 产物 | 由谁重生成 | 在 `canon_orchestrator --all` 内？ |
|---|---|---|
| `server/database/migrations/100_init_mysql_schema.ts` | `tools/gen_db_schema.py --init-bundle`（经 orchestrator 的 `db_schema_check`） | 是 |
| `server/app/models/*.ts` | 同上 | 是 |
| `server/app/**/canon-*.generated.*` | `canon_js` 动作 | 是 |
| `docs/data/COLLECTION_FIELDS.md` | `field_docs` 动作 | 是 |
| **`server/database/schema.ts`** | **`node ace migration:run`（AdonisJS 读活库生成）** | **否** |

> `schema.ts` 头部自述 `Run "node ace migration:run" command to re-generate this file`。
> 它是**活库快照**，不是 canon 派生，故铁律 §2.14「改 canon.d/*.yaml 后只跑
> `canon_orchestrator --all`，禁逐项查生成表」对该文件不成立。对账由
> `tests/test_schema_ts_freshness.py` 兜底（列名集合 / 可空性 / 装饰器三项）。


- **`update/set/add` 直接收字段对象**，包 `{data:{...}}` 静默不生效（updated:1 但写入的是 `{data:{...}}`）
- **`add` 不自动建集合**（ResourceNotFound）→ `db.createCollection(...).catch(()=>{})`
- 破坏性迁移：先备份再写，`doc().get()` 读回 verify，绝不信更新返回值

## 失败表现（踩坑索引）

- 迁移脚本幂等破坏（数组不解包 → 永远走新建分支）
- 写操作看似成功实际落库垃圾数据
- G-10 拦「代码在用但未在盘点白名单表态」/ seed 污染 KEEP 集合（身份/授权被重灌）
- `schema.ts` 陈旧（canon 改了列、orchestrator 也跑了，但漏 `migration:run`）→ Lucid 模型基座与库结构不符，且**旧版全套守卫全绿也发现不了**（2026-09-16 实测）；
  2026-09-17 起由 `tests/test_schema_ts_freshness.py` 拦截
