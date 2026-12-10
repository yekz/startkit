# AI 服务

## 定位

自然语言问答、意图分类、上下文装配与图片核验。失败降级人工核验，不阻塞主写路径。

## 入口

| 面 | 文件 |
|---|---|
| 领域键与共享常量 | `server/app/services/ai-shared.ts` |
| 上下文装配 | `server/app/services/ask-context.ts` |
| 回答分块 | `server/app/services/ai-answer-blocks.ts` |
| 权限与作用域 | `server/app/auth/ai-perms.ts`、`ai-scope.ts` |
| 控制器 | `server/app/controllers/AiController.ts` |

## 数据面

`ai_conversations`、`ai_messages`。模型与超时配置在 `canon.d/config.yaml` 的 `ai.*` 键。

## 判据

- 外呼超时与整请求预算分别由 `ai.qwen_timeout_ms` 与 `ai.inspect_request_budget_ms` 控制。
- 图片核验在写事务外执行，结果不落库时降级转人工。
- 领域键只登记现存业务域，删域后同步摘键。
