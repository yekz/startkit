# 测试体系

本板块只保留测试体系现状与能力说明。

| 面 | 命令 |
|---|---|
| 根守卫 | `python -m pytest tests/ -q` |
| 服务端 | `cd server && npm run test`、`npm run lint` |
| Web 后台 | `cd admin-web && npm run type-check`、`npm run test` |
| 小程序 | `cd miniprogram && npm run typecheck`、`npm run lint` |
| canon 重编 | `python tools/canon_orchestrator.py --all` |

守卫的具体判据在 `tests/`、豁免与阈值配置在 `canon.d/guards.yaml`、机器生成的守卫名册在 `canon.d/guards.roster.yaml`、域判定清单在 `canon.d/test-domains.yaml`。
