# 变更日志

所有重要改动都会记录在本文件。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/spec/v2.0.0.html)。

## [Unreleased]

### Added

- 新增开源治理文件：`LICENSE`（Apache-2.0）、`CONTRIBUTING.md`、`SECURITY.md`、`CODE_OF_CONDUCT.md`（Contributor Covenant v2.1）、`THIRD-PARTY.md`、`.github` issue 与 Pull Request 模板。（2026-11）
- 新增 `docs/system/asap-模式.md`，作为 asap 热修复快速通道的单一权威源；仅当维护者显式写明 asap 才触发该通道。（2026-11）

### Changed

- 命名去项目化：共享包统一为 `@app/common`，测试库统一为 `test_japa_<hex>`，nginx 上游统一为 `node_api`，应用账号统一为 `app`，样例端点统一为 `*.example.com`。代码与配置不再写旧项目代号和旧品牌词。（2026-11）
- 测试性能审计：完成测试体系深度审计与优化方案，明确两阶段并行回归配方，缩短根守卫全量回归耗时。（2026-11）

### Removed

- 移除 CI：不接远端或服务端 CI，不保留本地一键 CI 脚本与 `.github/workflows/ci.yml`。所有回归改为按改动域自觉跑本地命令，无自动门禁。（2026-11）
- 新仓启用 CI：`.github/workflows/ci.yml` 生效。push main 与 PR 触发 single static job。依赖 MySQL 的回归仍本地跑。本地源仍是 `scripts/ci.sh`。（2026-12）
- commit 门禁停用：`pre-commit`、`commit-msg`、`pre-merge-commit`、`post-commit` 钩子不再默认调用，`scripts/git-hooks/` 源码保留但不装机。提交改为维护者按改动域自觉跑回归。（2026-11）

[Unreleased]: https://github.com/yekz/startkit/compare/v0.1.0...HEAD