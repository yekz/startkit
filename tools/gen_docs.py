#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
gen_docs.py — 从 canon.yaml（公开事实源）+ server/.env.example（运行环境变量声明）生成派生文档。

产出（渲染函数，供 build_docs.py 板块整篇模板调用；产物落 docs_dist/<板块>/）：
  - STATE_CANON.md    当前状态速览（版本/AppID/生产端点/UI/AI/约定）→ docs_dist/system/
  - ENV_REFERENCE.md 环境参数权威总表（AppID/生产端点与端口/环境变量/AI）→ docs_dist/ops/
  - DESIGN_CANON.md  设计体系决策级契约速览（默认主题/24主题白名单/核心token/对比度基线/组件清单/已知债务）→ docs_dist/design/
    散文文档（ops/*、系统与环境搭建、系统架构 环境段、architecture/README 环境段）涉及上述易变事实时，
    **只引用 ENV_REFERENCE.md，不得复制真值**——这是「全面 canon 化文档」消除漂移的核心机制。

机密分级：本脚本只消费 canon.yaml 公开字段 + server/.env.example 的变量**名**（绝不取值），
不读 canon.secrets.yaml、不展示任何 openid / apiKey / webhook 真值。clone 后无 secrets 也能生成，
彻底消除「多人协作须各自维护本地机密文件」的断点；真隐私永不进文档、永不进 git。

用法：python tools/gen_docs.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from canon_schema import load_canon

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(REPO_ROOT, "docs", "generated")
OUT_STATE = os.path.join(OUT_DIR, "STATE_CANON.md")
OUT_ENV = os.path.join(OUT_DIR, "ENV_REFERENCE.md")
OUT_DESIGN = os.path.join(OUT_DIR, "DESIGN_CANON.md")
SERVER_ENV_TEMPLATE = os.path.join(REPO_ROOT, "server", ".env.example")

# 这些环境变量名对应真密钥（真值在 canon.secrets.yaml / 部署环境，由 load-secrets 注入）
SECRET_ENV_KEYS = {"QWEN_API_KEY", "FEISHU_WEBHOOK", "FINANCE_APPROVER_OPENID",
                   "APP_KEY", "HEALTH_CHECK_TOKEN", "WECHAT_SECRET", "DB_PASSWORD",
                   "COS_SECRET_ID", "COS_SECRET_KEY", "UPLOADS_SIGN_SECRET"}


def _server_env_keys():
    """取 `server/.env.example` 声明的环境变量**名**（绝不取值——模板里的值是 dev 口令）。

    环境变量清单的真源 = server 侧的 .env.example；缺失时 fail-loud，禁止静默生成空表伪装「无变量」。
    """
    with open(SERVER_ENV_TEMPLATE, encoding="utf-8") as f:
        return [ln.split("=", 1)[0].strip()
                for ln in f
                if ln.strip() and not ln.strip().startswith("#") and "=" in ln]


def gen_state_body(c):
    """STATE_CANON 正文（纯函数 · 返回 md 字符串，不落盘）。"""
    # 仅消费 canon.yaml（公开字段）；机密不读不展示
    ws = c["ui"]["weekStrip"]
    note = c["conventions"]["notify"]
    be = c["env"]["backend"]
    ad = c["env"]["admin"]
    ai = c["ai"]
    ct = c["contract"]  # 契约层三元组基线（canon.d/contract.yaml，现查工具重钉）

    md = f"""# 当前状态速览（机器生成 · 禁止手改）

> **本文件由 `canon.yaml` 经 `tools/gen_docs.py` 自动生成，禁止手改。**
> 改任何「当前状态事实」（版本号 / AppID / 生产端点与端口 / UI 参数 / 约定）只改 `canon.d/<域>.yaml`，
> 然后运行 `python tools/validate_canon.py && python tools/canon_orchestrator.py --all`。
> 手改本文件会在下次生成时被覆盖，且会被校验器判定为事实漂移。
> 环境参数（AppID / 生产端点 / 端口 / 环境变量 / AI）的完整权威表见 **[ENV_REFERENCE.md](ENV_REFERENCE.md)**（同由 canon 生成）。

_最后生成：{c['meta']['lastUpdated']}（owner: {c['meta']['owner']}）_

## 项目

| 项 | 值 |
|---|---|
| 项目名称 | 系统设置 `system.project_name`（唯一源＝canon.d/config.yaml） |
| AppID | `{c['project']['appId']}` |

## 部署

| 项 | 值 |
|---|---|
| 当前体验版 | **{c['deploy']['currentExperienceVersion']}** |
| 最近上传日期 | {c['deploy']['lastUploadDate']} |
| 远端最新 commit | `{c['deploy']['lastCommit']}` |
| 上传工具 | {c['deploy']['uploadTool']} |

## 环境 · 生产端点（唯一事实源见 `canon.yaml` → env.backend / env.admin；完整参数表见 ENV_REFERENCE.md）

| 项 | 值 |
|---|---|
| 后端 API（小程序调用） | `{be['productionBaseUrl']}` |
| 后台站点（admin-web） | `{ad['productionBaseUrl']}` |
| 后台 API 前缀（构建期 `VITE_API_BASE`） | `{ad['apiBasePath']}` |
| 开发环境 server 端口 | `{c['deploy']['dev_server_port']}` |
| 生产 PM2 监听端口（ECS 同机回环） | `{c['deploy']['ecs_server_port']}` |

> 生产拓扑 = 单机 ECS + nginx 反代 + PM2，见 `docs/ops/部署与-onboarding.md`。


| 参数 | 值 | 说明 |
|---|---|---|
| 列距 gap | {ws['gapRpx']} rpx | 7 列等分时单格净宽；越小单格越宽 |
| 漏出量 peek | {ws['peekPx']} px | 相邻周单侧漏出；同时作 `.week-track` 左右内边距 |
| 卡片内缩 | {ws['itemPaddingRpx']} rpx | `.week-swiper-item` 内缩，peek 露出更多相邻周 |
| 日标签文案 | 「{ws['dayTagText']}」 | 显示用（原「人流日」） |
| 日类型术语 | {ws['dayTypeConcept']} | 逻辑层 isPeak 判定术语，非显示文案 |

## AI 配置（唯一事实源见 `canon.yaml` → ai；完整参数表见 ENV_REFERENCE.md）

| 项 | 值 |
|---|---|
| 视觉识别模型 vlModel | `{ai['vlModel']}` |
| 结构化模型 turboModel | `{ai['turboModel']}` |
| API 域名 host | `{ai['host']}` |

## 协作约定

| 项 | 值 |
|---|---|
| Git | {c['conventions']['git']} |
| 通知渠道 | {note['channel']}（open_id 由本地机密注入，不在文档展示） |

## 契约层基线 · 阶段一验收（唯一事实源 `canon.d/contract.yaml` · 现查重钉禁手填）

| 指标 | 现查基线值 | 口径 |
|---|---|---|
| ① 代码旁路站点数 | **{ct['bypassSites']}** | 绕过 `actionBody()` 入参单源的散装 body 读取 ＋ 绕过 Transformer 的裸模型出网点（audit/before/after 快照豁免） |
| ②b 真裸模型面数（执法） | **{ct['bareOutFaces']}**（无型 {ct['bareOutUnknownFaces']}＋全列镜像 {ct['bareOutRowProjectionFaces']}） | 读**发射产物** `packages/common/action-contract.d.ts`：出参无 override⇒落到基底 `unknown`，或出参所引 DTO 的顶层键集 ⊇ 对应模型 `@column` 列集＝模型全列镜像（字段裁剪未生效；2026-10-02 老板裁「改结构识别判据」，面名不参与判定） |
| ②a 旧口径对照（不执法） | **{ct['implicitBareFaces']}** | 登记于 ACTION_META 但未落籍手工投影表 `EXACT_OUT_TYPES` 的 action 数；2026-10-02 老板裁「乙·改口径」后只作历史对照（改口径时的现查证据＝「其中绝大多数生成器已推导出精确 out，手工再登记一遍＝指标剧场」，见 `tools/gen_contract_baseline.py` 头注 ②a 段；逐条名单走 `--list`。本表不复制该历史数值副本，以免后续批落籍后此处静默失真） |
| ③ Transformer 覆盖域数 | **{ct['transformerDomainsWired']} / {ct['transformerDomainsTotal']}** | 已接线业务域／业务域总数（域＝action 名点分首段）。2026-10-03 老板裁「甲·先修口径为真接线」：已接线＝该域 ∃ action 的**发射产物 out 引用 `server/app/transformers/**` 导出的类型符号**（读结构不读名，与 ②b 同一立场）；旧「落籍手工投影表 `EXACT_OUT_TYPES`」口径退出执法，两口径的分歧名册（真接线未落籍／落籍未真接线）走 `--list` |
| ④甲 在用而未落籍的 Transformer 面数（执法） | **{ct['unregisteredTransformerFaces']}** | 控制器里出现 `XTransformer.item|collection`、`server/app/transformers/X.ts` 存在，而 `XDTO` 不在 `EXACT_OUT_TYPES` 的值字面量里＝生成器 Step 3b 第一条 `console.warn` 的镜像。2026-10-05 老板否掉报告原述的「warn 直接 `exit 1`」、逐字裁**「甲·改成增量棘轮」**：历史存量不当场全红，只拦新增（只降不升）。反向面（落籍表引用而控制器找不到 `XTransformer`）以假阳为主，只 `--list` 诊断、不入基线；镜像与生成器的逐面对账由 `tests/test_contract_baseline.py` 实跑生成器 `--out-dir` 钉住（口径全文见工具头注 ④ 段） |

> 取证日期 {ct['asOf']}；取数/重钉/漂移闸命令 = `python3 tools/gen_contract_baseline.py --list / --write / --check`
> （口径逐条见工具头注；散文文档只留指针，禁复制本表数值）。

"""
    return md


def gen_env_body(c):
    """ENV_REFERENCE 正文（纯函数 · 返回 md 字符串，不落盘）。

    数据来源：canon.yaml（公开事实）+ server/.env.example（变量**名**声明）。
    只列变量名，绝不展示密钥真值；真值由 secrets / 生产 .env 注入，不进文档。
    本文件是散文文档（ops/*、系统与环境搭建 等）应引用的唯一环境事实源，
    禁止在散文里复制 AppID / 生产端点 / 端口等真值。
    """
    be = c["env"]["backend"]
    ad = c["env"]["admin"]
    ai = c["ai"]

    # 环境变量清单（来源 server/.env.example，仅列名 + 性质）
    env_rows = []
    for k in sorted(_server_env_keys()):
        if k in SECRET_ENV_KEYS:
            kind = "🔒 密钥 · 真值在 `canon.secrets.yaml` / 生产 `server/.env`，由 `scripts/load-secrets` 注入；本表不展示"
        else:
            kind = "配置"
        env_rows.append(f"| `{k}` | server（AdonisJS） | {kind} |")
    env_table = "\n".join(env_rows)

    md = f"""# 环境参数参考（机器生成 · 禁止手改）

> **本文件由 `canon.yaml` + `server/.env.example` 经 `tools/gen_docs.py` 自动生成，禁止手改。**
> 它是**操作类文档（ops/*、系统与环境搭建、系统架构 环境段、architecture/README 环境段）唯一应引用的环境事实源**。
> 散文文档不得复制 AppID / 生产端点 / 端口等真值——改事实只改 `canon.d/<域>.yaml`（或 `server/.env.example` 的变量声明），跑 `python tools/validate_canon.py && python tools/canon_orchestrator.py --all` 即可。
> 🔒 密钥只列变量名，真值由 `scripts/load-secrets` 注入，**永不进文档 / 不进 git**。

_最后生成：{c['meta']['lastUpdated']}_

## 一、生产端点与端口

| 项 | 值 |
|---|---|
| 小程序 AppID | `{c['project']['appId']}` |
| 后端 API（小程序调用） | `{be['productionBaseUrl']}` |
| 后台站点（admin-web） | `{ad['productionBaseUrl']}` |
| 后台 API 前缀（构建期 `VITE_API_BASE`） | `{ad['apiBasePath']}` |
| 开发环境 server 端口 | `{c['deploy']['dev_server_port']}` |
| 生产 PM2 监听端口（ECS 同机回环，仅 nginx 可达） | `{c['deploy']['ecs_server_port']}` |
| 当前体验版 | **{c['deploy']['currentExperienceVersion']}** |

> 生产拓扑 = 单机 ECS + nginx 反代 + PM2 蓝绿发布（`scripts/deploy-ecs.sh`）。

## 二、Server 运行环境变量（来源 `server/.env.example`，仅列名）

| 变量 | 归属 | 性质 / 注入方式 |
|---|---|---|
{env_table}

> 生产真值落在 ECS `releases/<ts>/../shared` 侧的 `server/.env`（不在 git）；本地开发由 `server/.env`（同样不入库）提供。

## 三、AI 配置（来源 `canon.yaml` → ai）

| 项 | 值 |
|---|---|
| 视觉识别 vlModel | `{ai['vlModel']}` |
| 结构化 turboModel | `{ai['turboModel']}` |
| API 域名 host | `{ai['host']}` |
"""
    return md


def gen_design_body(c):
    """DESIGN_CANON 正文（纯函数 · 返回 md 字符串，不落盘）。

    数据来源：canon.yaml → design 域（决策级契约：默认主题/24主题白名单/核心token/
    对比度基线/组件清单/已知债务）。token 全量权威源是 _base.wxss（渲染 SSOT），
    本文件只展示 canon 决策子集，不替代代码事实源。
    """
    d = c["design"]
    theme_groups = d.get("themeGroups", {})
    registry = d.get("themeRegistry", {})
    ct = d["coreTokens"]
    pc = d["platformChrome"]

    def _theme_label(tid):
        entry = registry.get(tid)
        if entry:
            return f"`{tid}` {entry['name']}"
        return f"`{tid}`"

    theme_rows = ["| 分组 | 主题 |", "|---|---|"]
    for gkey, gcfg in theme_groups.items():
        gname = gcfg.get("name", gkey) if isinstance(gcfg, dict) else gkey
        tids = gcfg.get("list", []) if isinstance(gcfg, dict) else []
        theme_rows.append(f"| {gname}（{len(tids)}） | {'、'.join(_theme_label(t) for t in tids)} |")
    theme_table = "\n".join(theme_rows)

    # 默认主题中文名
    default_entry = registry.get(d["defaultTheme"])
    default_label = f"**{default_entry['name']}**（`{d['defaultTheme']}`）" if default_entry else f"**`{d['defaultTheme']}`**"

    token_rows = ["| 分组 | token 契约值 |", "|---|---|"]
    for group, toks in ct.items():
        cells = "、".join("`--%s`=%s" % (k, v) for k, v in toks.items())
        token_rows.append(f"| {group} | {cells} |")
    token_table = "\n".join(token_rows)

    chrome_rows = ["| 区域 | 值 |", "|---|---|"]
    chrome_rows += [
        f"| {area} | " + "、".join(f"`{k}`={v}" for k, v in vals.items()) + " |"
        for area, vals in pc.items()
    ]
    chrome_table = "\n".join(chrome_rows)

    comps = d["components"]
    md = f"""# 设计体系决策级契约

> 设计体系治理：canon.d/design.yaml = 契约 SSOT（决策+关键值+白名单+组件清单）；
> `miniprogram/styles/themes/_base.wxss` = 渲染 SSOT（token 全量，代码事实源）；
> Ardot 画布 = 视觉投影。机器守卫 `tools/validate_design.py` 反解析 wxss ↔ canon 交叉比对。
> 改任何决策只改 `canon.d/design.yaml`，然后运行 `python tools/validate_canon.py && python tools/gen_docs.py`。

_最后生成：{c['meta']['lastUpdated']}_

## 默认主题与铁律

| 项 | 值 |
|---|---|
| 默认主题 | {default_label}（基层基准，utils/theme.ts DEFAULT_THEME 已同步） |
| 设计体系版本 | V{d['version']} |
| 功能性色彩铁律 | {chr(10).join('- ' + law for law in d['functionalColorLaw'])} |

## 主题白名单（24 分组）

{theme_table}

## 核心 token 契约值（决策级，值 = _base.wxss 实测；全量 268 见 _base.wxss）

{token_table}

## 平台 chrome（app.json 实测，validate_design 与 app.json 比对）

{chrome_table}

## 对比度基线（WCAG 2.1）

| 场景 | 基线 |
|---|---|
| 正文 | ≥{d['contrastBaseline']['normalText']}:1 |
| 大字/图标 | ≥{d['contrastBaseline']['largeText']}:1 |

## 组件清单对账（{comps['count']} 项 vs miniprogram/components/s-*）

| 项 | 值 |
|---|---|
| 数量 | {comps['count']} |
| 组件 | {', '.join('`%s`' % x for x in comps['list'])} |
| 文档缺规格 | {', '.join('`%s`' % x for x in comps.get('docGaps', [])) or '—'} |
| 已删除 | {', '.join('`%s`' % x for x in comps.get('removed', [])) or '—'} |

## 已知设计债务

{chr(10).join('- ' + i for i in d['knownIssues'])}
"""
    return md


def main():
    """本模块已退化为渲染库：gen_state_body/gen_env_body/gen_design_body 供
    build_docs.py 的 BLOCKS 注册表调用（模板引擎统一编译到 docs_dist/）。

    不再直接写盘 docs/generated/（否则复活死目录、与 docs_dist 双源）；
    如需查看渲染结果用 --stdout。
    """
    if "--stdout" in sys.argv:
        c = load_canon().model_dump()
        for name, out in (("STATE_CANON", OUT_STATE), ("ENV_REFERENCE", OUT_ENV),
                          ("DESIGN_CANON", OUT_DESIGN)):
            text = {"STATE_CANON": gen_state_body, "ENV_REFERENCE": gen_env_body,
                    "DESIGN_CANON": gen_design_body}[name](c)
            print(f"===== {name} =====")
            print(text)
        return
    sys.exit(2)  # 不再直接写盘；统一走 python tools/build_docs.py --compile


if __name__ == "__main__":
    main()
