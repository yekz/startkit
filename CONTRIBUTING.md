# 贡献指南

感谢你参与本项目。本文说明如何准备环境、如何提交改动、以及提交前必须完成的本地回归。

## 1. 开始前必读

- 先读仓库根目录的 `AGENTS.md`。它是本项目唯一的上下文入口，包含命令边界、环境与铁律。
- 按你要改的域，再读对应的 `AGENTS.md`：
  - `server/AGENTS.md`：改 `server/**`、跑 Japa 或改数据库结构。
  - `admin-web/AGENTS.md`：改 `admin-web/**`、构建前端产物。
  - `miniprogram/AGENTS.md`：改 `miniprogram/**` 或写渲染级测试。
  - `scripts/AGENTS.md`：写 shell 脚本、改部署脚本或跑 git 推送。
- 做新功能或改库结构前，先读 `skills/feature-dev/SKILL.md`，按其中的阶段顺序执行。

## 2. 拉取最新代码

改或删任何文件前，先拉取最新代码：

```bash
git pull
```

远端前进时用 merge，不要用 rebase。仅当多会话争用 index、`git pull` 被挡死时，才考虑 `scripts/git-lock safe-commit` 作为并发锁兜底。

## 3. 环境准备

- 换机或新建 worktree 后，先跑 `bash scripts/bootstrap-dev.sh`。它会探测并准备 Node 24 与带 pyyaml 的 Python。
- Node 版本须满足各端 `package.json` 的 engines（`>=24.0.0`）。
- `@app/common` 是本地 `file:` 依赖。装包必须带 `--install-links=true --no-save`。
- 需要密钥时，参考 `canon.secrets.example.yaml`，把真实值放进 gitignored 的 `canon.secrets.yaml`。不要提交真实密钥。

## 4. 按改动域跑回归

本仓不接 CI。没有远端或服务端自动门禁，也没有自动拦截的 commit 钩子。提交前由你自己按改动域跑本地回归，并在提交说明里报告命令与通过/失败读数。

| 改动域 | 回归命令 |
|---|---|
| `server/**` | `cd server && npm run test`；`cd server && npm run lint`（tsc --noEmit） |
| `admin-web/**` | `cd admin-web && npm run type-check`；`npm run test`；`npm run lint` |
| `miniprogram/**` | `cd miniprogram && npm run typecheck`；`npm run lint` |
| 根守卫 / 文档 / wxml 测试 | `python -m pytest tests/ -q`（单进程全量） |
| canon 生成链 | `python tools/canon_orchestrator.py --all` |

执行口径：

1. 只跑命中域的命令。域不确定时跑根守卫 `python -m pytest tests/ -q`。
2. 改 `canon.d/`、`tools/gen_*.py`、miniprogram 页面后，先跑 `python tools/canon_orchestrator.py --all`。改 canon 列后再跑一次 `npm run migration:run`。
3. 改 `.md` 后跑 `python3 scripts/docs_lint.py --files <文件>` 与 `python3 scripts/check_change_linkage.py --staged`。
4. 改 git hooks、部署、nginx、待办或 bootstrap 类文件后，跑 `bash scripts/run-domain-tests.sh --domain process`。
5. 报告实测读数。任一红先修再提交，不得跳过，不得编造绿灯。
6. `python -m pytest tests/ -q --lf` 只跑上次失败用例，不能单独当成回归结论。

## 5. 提交

- 提交用明确路径。禁止裸全量暂存。
- 提交信息写清改了什么、为什么改。一个提交聚焦一件事。
- 提交顺序：`git add <明确路径>` → `git commit -- <明确路径>` → `git pull`（merge）→ `git push`。
- 代码与配置不写项目名或旧品牌词。名字按职责：共享包 `@app/common`、测试库 `test_japa_<hex>`、样例端点 `*.example.com`。
- 一个领域只保留一个权威文件。过时结论直接改写，不追加。
- 生成物禁止手改。

## 6. 提出改动

- 小修复可以直接开 Pull Request。新功能、改数据库结构或改测试体系，先开 issue 讨论方案，再动手。
- 报告 Bug 用 `.github/ISSUE_TEMPLATE/bug_report.yml`。提新需求用 `.github/ISSUE_TEMPLATE/feature_request.yml`。
- Pull Request 请按 `.github/PULL_REQUEST_TEMPLATE.md` 填全改动说明与回归读数。
- 不要在公开 issue 里报告安全漏洞。披露渠道见 `SECURITY.md`。

## 7. 行为准则

参与本项目即表示你接受 `CODE_OF_CONDUCT.md`。请保持友善、尊重与专业。
