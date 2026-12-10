# Pull Request

## 改动说明

写清改了什么、为什么改。一个 PR 聚焦一件事。

## 关联 issue

例如：`Closes #123`。没有关联 issue 时写「无」。

## 改动域

- [ ] `server/**`
- [ ] `admin-web/**`
- [ ] `miniprogram/**`
- [ ] 根守卫 / 文档 / wxml 测试
- [ ] canon 生成链
- [ ] 部署 / scripts

## 本地回归读数

远端 CI 已启用。请按改动域跑命令，并写出实测读数。不得跳过，不得编造绿灯。

| 命令 | 结果（passed / failed） |
|---|---|
| 例：`cd server && npm run test` | 例：598 passed / 0 failed |
|  |  |

## 联动检查

- [ ] 已读 `AGENTS.md` 和相关域 `AGENTS.md`。
- [ ] 改 `canon.d/` 后已跑 `python tools/canon_orchestrator.py --all`。
- [ ] 改 `.md` 后已跑 `python3 scripts/docs_lint.py --files <文件>`。
- [ ] 提交使用明确路径，未裸全量暂存。
- [ ] 代码与配置没有旧项目代号或旧品牌词。
- [ ] 没有提交真实密钥、`.env` 或用户数据。

## 其他说明

截图、部署注意事项或需要评审者特别关注的地方。
