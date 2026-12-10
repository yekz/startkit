# 流水线详解 · 阶段 0–9 的判据与高频误判

> 本文件是 `feature-dev` SKILL.md 流水线的逐条展开，只收**判据、命令与实测误判**。
> 规则正文仍以 `docs/` 与 `canon.d/` 为单一真相。本文件不复制铁律条文。

## 阶段 0 · 定位影响面

- 联动清单入口：`docs/checklist/README.md`。八份域清单是 `scripts/check_change_linkage.py` 的唯一规则源。改清单即改检查行为，须自测脚本不崩溃。
- 分层判定实调：`scripts/lib/stability_common.py` 的 `classify(path, cfg)`。冻结层 5 条、受控层名册以 `canon.d/stability.yaml` 当次读数为准，禁抄计数。
- 冻结层改动：用户批准 + commit 带 `[FROZEN-APPROVED:<理由>]` + 全量回归。
- 受控层改动：`[STABLE-CORE]` + 全量回归（不走域裁剪）。

## 阶段 1 · 方案文档

- 命名 `docs/方案/YYYY-MM-DD-标题.md`。登记 `docs/方案/INDEX.md`，挂 `docs/_sidebar.md`（漏挂即孤儿）。
- 快检：`python3 scripts/check_docs_quick.py docs/方案/<文件>.md`（docs_lint --files + validate_canon --files + 内联术语守卫）。
- `docs_lint.py --files` 只接受 `docs/` 下的 `.md`。根目录 `AGENTS.md` 不在其扫描面。

## 阶段 2 · canon 契约层

- 唯一入口：`python tools/canon_orchestrator.py --all`。它重编 100 迁移整包、Lucid 模型、字段/关系户籍、各端 `canon-*.generated.*`、派生文档。
- **`server/database/schema.ts` 不在归口内**。它是活库快照，只能由 `cd server && npm run migration:run` 生成。漏跑即陈旧，对账守卫 `tests/test_schema_ts_freshness.py`。
- **合并后第三面**：合并里对端也动过生成物或其输入时，「文本零冲突」不等于「产物与生成器一致」。合并树上必再跑一次 `--all`，判据＝工作树零新改动。
- 生成物被并发会话带进「串味列」时，禁手改、禁对共享库做 DDL 清理。走 `bash scripts/schema-gen-clean.sh --strip <表.列>` 净库再生。

## 阶段 3 · 数据层

- 本地重置顺序：`migration:fresh` → `db:seed`。seeders 按目录文件序执行（`01_BaselineSeeder` → `04_database_seeder`）。`--files` 不支持逗号分隔。
- `check_factory_sync.py --check` 的 FK 占位 warning 不阻断；NOT NULL 缺列才红。
- 新增外键漏父侧 `hasMany` → 关系户籍与 G-2 freshness 判红。
- 造数必须服从 `canon.d/data.rules.yaml`。违反产品语义（如把 owner 放进当事人集）不算完成。

## 阶段 4 · 测试先行

- 四套测试面：Japa（`server/tests/*.spec.ts`）、pytest（`tests/*.py`）、vitest（`admin-web/src/**/*.test.ts`）、node:test（`tests/miniprogram/*.test.js`）。
- 登记表：`test.config.json`。新增测试文件当趟执行 `python3 scripts/sync_test_config.py --prune`，并把 `test.config.json` 一并纳入提交。漏登记＝回归面不跑它＝假绿。
- **teardown 禁全表删**：只按本 spec 创建的 id 精确回收。共享测试库的种子数据下游有依赖，全表删会污染其它 spec。症状＝全量跑才红、单跑不红。
- **修复类改动做红验证**：备份 → 精确文本替换掉修复 → 跑测试看红 → 精确替换回。禁整体覆盖，避免抹掉并行会话改动。
- 语义/权限类变更：验收含「测试基座盘点」（harness 默认前置、fixtures 样例、既有负例是否需演进正例）。

## 阶段 5 · 业务代码

- 关联加载用 `preload`。`whereIn + Map` 名称反查是被禁的形态。
- 模型必须 `extends AppBaseModel`。用 `BaseModel` 会退化为 CamelCase，旧前端取值静默 undefined。
- 乐观锁域 transformer 缺 `version` → 前端编辑保存全坏（`src.version ?? 1`）。
- 注释只写当前状态。禁「原为 / 此前 / 修复前 / 旧版」等历史词（`tests/test_architecture.py::test_no_comment_history_words` 扫整文件源码，含语义演绎）。历史叙述归方案档。

## 阶段 6 · 自觉回归验收

前置：`python tools/canon_orchestrator.py --all`（幂等秒级）。canon 相关守卫会随源同步转绿，避免测试中途变红。

### 高频误判（均实测）

1. **小程序用例禁直接 `node --test`**。会因 server bridge 的 ESM import 报 `ERR_MODULE_NOT_FOUND`，整文件全红且与改动无关。必须走 `bash scripts/run-miniprogram-tests.sh <file>`。
2. **pytest 少文件并行易假红**。只跑 2–3 个文件时并行 worker 争用测试库，失败会伪装成 Adonis `MigrationRunner` 报错。判据只有两个：单文件复跑，或全量 `python -m pytest tests/ -q`。
3. **server Japa 禁 `node ace test`**。它恒报 `Cannot find package "@adonisjs/assembler"`，而该包已装且可直接导入。上游 `try { await app.import(...) } catch {}` 吞掉真实错误，**报错文本不可信**。单源用 `cd server && npm test`。
4. **同一会话并发两个 Japa 实例 → 超时假红**。判据：报错全为 `Timeout` 且单跑即绿。确认上一次 Japa 完全结束后再跑第二次。
5. **管道吞退出码**。`cmd | grep … && git push` 会把红的树推上去。固定落日志取 rc，只按 rc 判绿。
6. **冻结守卫报错文件可能是扫描序末位**，不是新增点。逐文件比对计数，勿信报错文件名。修法优先「收敛为单一解析点」，禁抬冻结值。
7. **新 worktree 先跑 `bash scripts/bootstrap-dev.sh`**。`git worktree add` 不带任何 gitignored 依赖（`node_modules`、`.env`）。直接跑测试会出现整片与本改动无关的红。

### 测试预算

- Japa 与小程序 E2E 不跑全量。按 `bash scripts/run-domain-tests.sh --staged` 定向。
- 根 pytest 全量面 `python -m pytest tests/ -q` 只在收口批跑一次。
- 域表 SSOT = `canon.d/test-domains.yaml`。规则实现 = `scripts/git-hooks/domain_scope.py`。判域入口 = `scripts/run-domain-tests.sh`。

## 阶段 7 · 文档回写

- 待办表维护见 `docs/system/工程纪律手册.md` §2.5。完成项删行归档，禁残留「已完成」。
- 待办表结构闸：`tools/check_md_table_structure.py`。表格体内禁空行。
- 改 `.md` 后跑 `docs_lint.py --files <文件>`。新增文档挂 `_sidebar.md`。

## 阶段 8 · 提交与推送

- 暂存后再编辑同一文件，提交只收录暂存快照，后续编辑留在工作树且不报错。提交前 `git status --short` 复核 `MM`，或提交后 `git show --stat HEAD` 抽查文件集。
- `git commit -- <路径>` 提交的是**工作树**内容。核对内容用 `git show HEAD:<文件>`。
- 推送 refspec 先组好整个字符串。zsh 下裸写 `$SHA:refs/heads/main` 会被 `:r` 历史修饰符吞冒号。三选一：`"${SHA}:refs/heads/main"`、`"$(git rev-parse HEAD):refs/heads/main"`、字面 sha。
- 推送前复判 fast-forward。对端可能在 merge 完成到 push 之间继续推：
  ```bash
  git fetch origin
  git merge-base --is-ancestor origin/main HEAD && git push || echo "非 FF：需再 merge"
  ```
- `git pull` 被他人未提交 WIP 挡死时，不碰他人 WIP。走 plumbing：`git merge-tree --write-tree HEAD origin/main` → `git commit-tree` → `git update-ref` → `git reset -q --mixed`。**一条命令串完**，跨命令复用中间变量会因对端新提交而回滚。合并后核对双方特征串都在，且 `git status --short` 显示他人 WIP 未丢。
- 门禁已停用（commit 钩子不装）。`scripts/git-lock safe-commit` 只在 index 争用或 pull 被挡时启用，是纯并发锁，不跑门禁。

## 阶段 9 · 技能自迭代

- 触发信号 5 条见 SKILL.md。命中即提案，禁只口头承认。
- 提案格式：位置（文件 + 小节）｜现状原文｜拟改后｜理由（触发信号 + 实证）。
- 确认后改 `skills/feature-dev/`，`CHANGELOG.md` 追加一行，跑 `install-skill.sh` 重装。
- 边界：仓库文档自身的遗漏 → 修文档并指路。技能只收「执行流程自身的缺陷」。
