# 系统架构 · 栏目首页

本栏目是一级文档目录，描述框架的结构、分层与接入契约，不记录历史演进。

| 文档 | 内容 |
|---|---|
| [系统架构](/architecture/系统架构) | 三端结构、数据基座、请求链路 |
| [稳定性分层治理](/architecture/稳定性分层治理) | 冻结层／受控层／活跃层的判层与审批 |
| [README](/architecture/README) | 本页 |

## 与公共服务栏目的分工

- 本栏目回答「系统怎么组织」：目录、层、契约、治理。
- `services/` 回答「系统提供什么能力」：每个功能服务的入口、数据面与判据。
- 数据定义见 `data/`，规则与权限见 `prd/` 与 `checklist/`。

## 判层

分层事实源＝`canon.d/stability.yaml`。判层须实调 `scripts/lib/stability_common.classify(<相对路径>, load_stability())`，禁按文件名归类。
