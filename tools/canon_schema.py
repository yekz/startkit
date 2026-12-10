#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
canon_schema.py — canon 事实源的 Pydantic 类型模型 + 加载/合并。

取代旧 validate_canon.py 里手维护的 SCHEMA dict：类型即文档，
yaml.safe_load 后由 Pydantic 做结构 + 类型校验（extra='forbid' 防冗余/笔误字段）。

机密分级（核心设计，根治「文档漂移 + 安全 + 协作断点」三角矛盾）：
- 公开事实（appId / 生产端点 env.backend·env.admin / UI / 约定等）
  写在 canon.yaml，进 git，是文档派生的唯一真相源（SSOT），人人可写、clone 即得。
- 真隐私（ownerOpenids / notify.openId / secrets.qwen.apiKey / secrets.feishu.* /
   secrets.wechat.appSecret）不进 git，只在 gitignored 的 canon.secrets.yaml；
  load_canon_dict() 合并两者后返回完整事实 dict，仅供运行时消费。
- 机密字段设为 Optional（缺省 None）；文档派生（gen_docs）不消费它们，
  故无 secrets 也能生成，彻底消除「多人协作须各自维护本地机密文件」的断点。
- 第三方密钥经 scripts/load-secrets.sh 注入 server 运行所需环境变量
  （QWEN_API_KEY / FEISHU_WEBHOOK / WECHAT_* / FEISHU_APP_* …），与 openid 同套 gitignored 机密治理。
- 公开但易漂配置（千问模型配置 ai.*）进 canon.yaml 的 ai 公开 SSOT（非机密/非私有，
  但每环境不同，单源治理根治漂移）。
"""
from __future__ import annotations

import os
import re
from datetime import date
from pathlib import Path
from typing import Any, Literal, List, Optional

import yaml
from pydantic import BaseModel, ConfigDict, model_validator

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CANON_PATH = os.path.join(REPO_ROOT, "canon.yaml")
SECRETS_PATH = os.path.join(REPO_ROOT, "canon.secrets.yaml")


class _Strict(BaseModel):
    # 禁止冗余字段：canon.yaml 写错 key 或偷偷加字段，校验直接 FAIL
    model_config = ConfigDict(extra="forbid")


class Meta(_Strict):
    schemaVersion: int
    lastUpdated: str
    owner: str
    note: str = ""


class Project(_Strict):
    # 品牌位的唯一运行时源＝canon.d/config.yaml::system.project_name，禁在本域写第二份字面量
    appId: str          # 公开（小程序包标识），来自 canon.yaml（进 git）


class Deploy(_Strict):
    currentExperienceVersion: str
    lastUploadDate: str
    lastCommit: str
    uploadTool: str
    dev_server_port: int = 3340       # 开发环境 server 端口（SSOT：server/.env PORT + miniprogram/config.ts dev apiBase 必须对齐）
    ecs_server_port: int = 3333       # 生产 ECS server 监听端口（SSOT：nginx proxy_pass + deploy-ecs.sh HEALTH_URL 必须对齐；127.0.0.1 回环）
    # 两端 commit 对账（deploy.sh record_batch_commits 回写；一致性守卫 tests/test_deploy_commit_pairing.py）
    mpCommit: str = ""                # MP 端最近一次成功上传的 HEAD 短 sha；"" = 尚未登记
    srvCommit: str = ""               # SRV 端最近一次成功部署的 HEAD 短 sha；"" = 尚未登记
    lastBatchUnits: str = ""          # 最近一次发布批所涉端：MP / SRV / MP+SRV；单侧批是两端不一致的合法登记依据


class WeekStrip(_Strict):
    gapRpx: int
    peekPx: int
    itemPaddingRpx: int
    dayTagText: str
    dayTypeConcept: str


class Ui(_Strict):
    weekStrip: WeekStrip


class DesignThemes(_Strict):
    """24 主题白名单分组（决策；与 themes/*.wxss + utils/theme.ts + 后端 auth.js 三侧一致）。"""
    brandRed: list[str]
    info: list[str]
    ip: list[str]


class ThemeRegistryEntry(_Strict):
    """主题注册表条目 = 主题系统唯一事实源（SSOT）。

    含全部视觉字段；展示分组归属与顺序由 themeGroups（唯一分组轴）驱动，主题内不含 group 字段。
    由 tools/gen_theme_code.py 消费生成：
      - miniprogram/utils/theme.generated.ts（THEMES / THEME_GROUPS / DEFAULT_THEME）
      - server/app/controllers/AuthController.ts 的 THEME_WHITELIST（标记块；登录/切主题的服务端白名单）
      - tests/test_themes.py 的 EXPECTED_THEMES（标记块）
      - miniprogram/styles/themes/index.wxss 的 @import（标记块）
      - docs/design/小程序端/主题系统.md §4.3 计数 + 表（经 build_docs.py）
    新增/修改主题：只改本条目 → 跑 gen_theme_code.py 全量生成。禁止手改上述生成物。
    """
    name: str                                  # 中文名，如"雾感点墨"
    desc: str                                  # 一句话说明
    swatches: list[str]                        # 预览色板（4 色）
    navBg: str                                 # 导航栏背景色
    navFg: str                                 # 导航栏前景色：white/black
    tabActive: Optional[str] = None            # 底部导航选中色（缺省回退品牌红/次级灰）
    tabInactive: Optional[str] = None          # 底部导航未选中色
    chart: list[str]                           # 图表 SVG 色板（8 色）
    img: Optional[str] = None                  # 联名主题 IP 水印图（首页用；非联名缺省）
    tabIcons: Optional[list] = None            # 联名主题 tab 图标（按位：[槽位1..槽位5] 与 navbar 5 槽依次对应，12345 命名；模块增减/换位无需改映射）
    enabled: bool = True                # 启用开关（缺省启用）；false 的主题从所有产物消失（gen_theme_code.py 过滤）。
                                         # defaultTheme 即使标 false 也强制保留，避免 DEFAULT_THEME 落空。
    recommended: bool = False            # 推荐开关（缺省不推荐）；true 的主题在其所在 themeGroups 分组内被标记"推荐"
                                         # （gen_theme_code.py 输出 THEME_GROUPS[group].rec = 该分组内首个 recommended:true 的主题；
                                         # 若该分组无显式推荐则回退 ids[0]，保持向后兼容）。前端 mine 页据此打"推荐"徽标。
    selectorHidden: bool = False         # 选择器隐藏（2026-09-15 老板裁定「只藏选择器、保留能力」）：选择器不展示该主题卡，
                                         # 但 THEMES/THEME_GROUPS/后端白名单/EXPECTED_THEMES 全量保留——存量手选与登录恢复不受影响；
                                         # 跟随系统映射（themeSystemFollow）生成器按亮度豁免深色主题，二者独立。


class ThemeSystemFollow(_Strict):
    """跟随系统深浅映射（canon.design.themeSystemFollow；2026-09-15 老板裁定）。

    语义：系统切深色时手选主题命中 DARK_FOLLOW_MAP → 生效目标主题；系统回浅色自动切回手选。
    生成器豁免：themeGroups ip 组（联名不切）+ 深色主题（swatches[0] 亮度 <0.5，手选已是深色无需切）。
    """
    defaultTarget: Optional[str] = None  # 其余非联名浅色主题的跟随目标（缺省 = 不生成映射）
    overrides: dict[str, str] = {}       # 显式指定：主题ID → 目标主题ID（优先于 defaultTarget；键值均须已注册）


class ThemeGroup(_Strict):
    """主题分组展示条目（themeGroups 的新结构：group 标识 → {name 展示名, list 组内有序主题ID}）。

    旧结构为 group → 字符串展示名（dict[str, str]），已于 canon 演进为对象结构，
    由 tools/gen_theme_code.py 消费（themes 输出顺序 + THEME_GROUPS.title 来源）。
    themeGroups 为唯一分组轴；主题的分组归属/顺序只由各组 list 声明（2026-08-27 去主题内 group 字段）。
    """
    name: str                           # 前端分组展示名（THEME_GROUPS.title）
    list: List[str] = []                # 组内有序主题 ID（= themeRegistry 的 key；输出顺序 = 本列表顺序）


class ComponentNav(_Strict):
    """导航件（非 s-* 组件，组件库设计-V3.1.md §2.6 唯一事实源）。"""

    status: str = ""
    desc: str = ""


class DesignComponents(_Strict):
    """组件清单对账 SSOT（vs miniprogram/components/s-* 目录双向一致）。

    categories：组件原生分类（与业务/demo 无关；业务组件单独成类；2026-08-23 由 tiers+demo_categories 合并重定）——
    三类：通用件/业务件/调试件；展平必须 == list（validate_design 规则④ + tests/test_components.py 守卫，
    集合+数量一致不锁顺序）。分类汇总块（组件库设计-V3.1.md §二）与 §6.3 组件分类口径唯一事实源；
    component-demo 页分区同样读此生成，无「demo 分区」独立概念。
    specs：组件功能说明（§二 明细表唯一事实源，2026-08-23 收归）——键集必须 == list（同守卫），值为 desc 字符串。
    nav：导航件（§2.6 唯一事实源，非 s-* 组件）。
    """
    count: int
    list: list[str]
    categories: dict[str, list[str]] = {}
    specs: dict[str, str] = {}
    nav: dict[str, ComponentNav] = {}
    docGaps: list[str] = []
    removed: list[str] = []


class DesignContrastBaseline(_Strict):
    """WCAG 2.1 对比度基线（决策；check_contrast.py 实测依据）。"""
    normalText: float
    largeText: float


class DesignContrastMatrixRow(_Strict):
    """三向对照矩阵单行（方案B机器生成映射源 SSOT）。

    section    : 参考稿分区（component-demo-v3.1.html 展示区块）
    specDomain : 规范主题域关键词，必须能在视觉规范.md 标题中匹配（validate_design 规则⑩ fail-closed）
    components : 小程序组件列表（须 ∈ DesignComponents.list；custom-tab-bar 等实现件可例外由 build_docs 特殊处理）
    """
    section: str
    specDomain: str
    components: list[str] = []


class StatusColorSlot(_Strict):
    """一个 s-tag 语义档所用的 token 名（值本体在 coreTokens / _base.wxss，此处只钉「哪一档用哪两枚」）。

    default 档＝无档（身份信息不进色档），故两枚均可缺省；其余档必须 fg＋bg 齐备
    （判据 tests/test_ui_status_color_single_source.py::G-USC-3）。
    """
    fg: Optional[str] = None
    bg: Optional[str] = None


class StatusColor(_Strict):
    """业务 status 枚举 → s-tag 语义档 单源表（R-UI-1，老板 2026-10-18 裁定建表）。

    slots     : 档位值域，必须与 miniprogram/components/s-tag/index.ts 的 STATUS_TEXT 键集一致（G-USC-2）。
    slotTokens: 档 → token 名，逐个必须在 miniprogram/styles/themes/_base.wxss 有定义（G-USC-3）。
    map       : 枚举名 → 枚举值 → 档。键集必须与 canon.d/data.enums.yaml 的 ``*_status`` 枚举双向一致
                （G-USC-1：漏一枚＝端上无处取色；多一枚＝canon 已退役的死值仍占档）。
    消费链    : 本表 → tools/gen_status_color_js.py → miniprogram/utils/canon-status-color.generated.ts
                → 端上 require STATUS_COLOR；禁在页面/组件里再手写 status→档 字典（G-USC-4）。
    """
    slots: list[str] = []
    slotTokens: dict[str, StatusColorSlot] = {}
    map: dict[str, dict[str, str]] = {}


class Design(_Strict):
    """设计体系决策级契约（2026-08-20 建）：决策 + 关键值 + 白名单 + 组件清单。

    coreTokens 为「决策级」token 契约值（值 = _base.wxss 实测，signal-ink 基准），
    由 tools/validate_design.py 反解析 wxss 交叉比对，漂移即 FAIL。
    挑选标准见 canon.d/design.yaml 头注释；纯派生值（--td-* 桥接/别名/数字名细分）不入 canon。
    """
    version: str
    defaultTheme: str
    functionalColorLaw: list[str]
    themes: Optional[DesignThemes] = None     # 旧 hue 色系分组（已废弃，被 themeGroups 取代）；canon.design.yaml 已删除此段，保留 Optional 仅作向后兼容，不再被消费。
    themeRegistry: dict[str, ThemeRegistryEntry] = {}  # id → {name, desc, swatches...}，主题注册表（SSOT；分组见 themeGroups）
    themeGroups: dict[str, ThemeGroup] = {}     # 主题分组（SSOT）：group 标识(mist/v2/v3/v4/ip) → {name 展示名, list 组内有序主题ID}；gen_theme_code.py 读此生成 THEME_GROUPS.title + 主题输出顺序
    themeSystemFollow: Optional[ThemeSystemFollow] = None  # 跟随系统深浅映射（2026-09-15 老板裁定）：gen_theme_code.py 读此生成 DARK_FOLLOW_MAP（theme.generated.ts）
    coreTokens: dict[str, dict[str, str]]
    statusColor: StatusColor = StatusColor()   # 业务 status→s-tag 语义档 单源表（R-UI-1；判据见该类 docstring）
    platformChrome: dict[str, dict[str, str]]   # app.json 导航栏/TabBar 色（与 app.json 比对）
    contrastBaseline: DesignContrastBaseline
    components: DesignComponents
    contrastMatrix: list[DesignContrastMatrixRow] = []
    knownIssues: list[str] = []


class Notify(_Strict):
    channel: str
    openId: Optional[str] = None   # 真隐私，来自 canon.secrets.yaml（gitignore）；缺省 None


class Ai(_Strict):
    # 千问/DashScope 模型配置（公开，进 canon.yaml 公开 SSOT；非机密，此前靠代码默认值散落）
    vlModel: str       # 视觉识别模型，默认 qwen-vl-plus
    turboModel: str    # 结构化模型，默认 qwen-turbo
    host: str          # API 域名，默认 dashscope.aliyuncs.com


class Conventions(_Strict):
    git: str
    notify: Notify


class Backend(_Strict):
    # 从本值剥协议派生（铁律 2.6——canon 内同一事实只有一处手写）。
    productionBaseUrl: str   # 小程序生产 API 入口（ECS nginx 反代到同机回环端口；端口真值在 canon.d/deploy.yaml → ecs_server_port，此处不复制）


class AdminWeb(_Strict):
    productionBaseUrl: str   # admin-web 线上入口（nginx root = shared/admin-web）
    apiBasePath: str         # 构建期注入的 VITE_API_BASE（同源反代，禁绝对 URL）


class EnvHosts(_Strict):
    """登记「URL 承载不了」的主机事实——nginx `server_name` / 301 分流 / 证书目录名。

    谁是源、谁是派生（本域唯一口径，消费方禁各写一份）：
      · 源 = `env.backend.productionBaseUrl` / `env.admin.productionBaseUrl`（两条完整 URL）
            + 本块三枚裸主机名（`apex` / `www` / `app`，它们没有对应的 canon URL，只能按 host 登记）。
      · 派生 = `api` / `admin` 两个裸主机名与三者的 `scheme`，一律由 `tools/gen_endpoints.py`
            从上面两条 URL 现算（剥协议取 host、协议段取 scheme），**不在本块重复登记**，
            否则 canon 内部就有两份 api/admin 域名真相（域名轮换时必漂一份）。
    消费方（nginx/脚本/模板无法 import 生成物）由 `tests/test_endpoint_ssot.py` 比对守卫钉住：
    盘上出现的每个 `*.example.com` 主机名必须落在「本块三枚 ∪ URL 派生两枚」的集合内。
    """
    apex: str        # 主域（nginx default_server 静态站 + 证书目录名）
    www: str         # 主域 www 别名（与 apex 同 server block，301 目标 = apex）
    app: str         # 项目域（80 层 301 → admin；生产 CORS 白名单在列，origin 由 gen_endpoints 拼协议）


class OwnerOpenids(_Strict):
    owner: str          # 真隐私
    lingling: str       # 真隐私


class Env(_Strict):
    backend: Backend
    admin: AdminWeb
    hosts: EnvHosts            # 主机名单源（详见 EnvHosts docstring 的「源/派生」口径）
    certDirPrefix: str         # 证书目录前缀；实际目录 = certDirPrefix + "/" + hosts.apex（派生，canon 不写整串）
    ownerOpenids: Optional[OwnerOpenids] = None   # 真隐私，来自 secrets；缺省 None


# ── Config 域（系统配置注册表） ──
class ConfigKey(_Strict):
    key: str
    default: object  # Any（Pydantic forbid 下用 object 接受任意类型）
    type: str        # string | number | boolean | json
    description: str
    category: str
    # 数值域约束：仅 type=number 生效；缺省 None = 不约束。
    # 单一事实源——ConfigService.configSet 据此拒绝越界写入，admin-web 据此渲染输入框上下限。
    # 消费方禁再写第二份范围字面量（铁律 2.6 SSOT 收归）。
    min: Optional[float] = None
    max: Optional[float] = None
    # 步长约束：值须为本值的整数倍（如 0.5 表示只接受 0.5 的整数倍）；缺省 None = 不约束
    multiple_of: Optional[float] = None
    # 敏感标记：true = 值承载凭据/口令/个人标识，任何 API 回显必须脱敏。
    # 单一事实源——admin.configList 据此掩码。**禁再用 key 名正则猜敏感**： 实测
    # 旧正则 /(secret|api_key|token|password|webhook|signature|private_key)/i 对 41 个 canon 键
    # 只覆盖 4 个，system.invite_code（邀请口令，可直接换取老板登录态）漏网 → 提权链。
    sensitive: Optional[bool] = None
    # 覆盖层级：platform = 平台级（全局单值，租户不可覆盖）；tenant = 租户级（租户可覆盖平台值）。
    # 单一事实源——ConfigService 据此决定 configGetFor 是否查 tenant_configs，
    # admin.configList 据此给配置项标层级、决定「恢复继承」按钮是否可用。
    scope: Literal["platform", "tenant"] = "platform"


class Config(_Strict):
    version: int
    note: str = ''
    categories: object = {}  # category → display_name
    keys: list[ConfigKey]


class Contract(_Strict):
    """三端契约层阶段一验收 committed 基线件（canon.d/contract.yaml，2026-10-01 老板裁定甲入册）。

    数值只允许由 `python3 tools/gen_contract_baseline.py --write` 现查重钉（手填数字即口径撒谎）；
    漂移闸 = 同工具 `--check`（不一致 exit 1 并打印旧值/新值/命中站点样例），棘轮闸 = `--ratchet`（门禁用）。
    ② 双口径（老板 2026-10-02 裁「乙·改口径＋双数入册」）：implicitBareFaces＝旧口径（手工投影表覆盖率，
    只作对照、2026-10-02 起退出棘轮）；bareOutFaces＝真裸模型面（读发射产物，执法面）。
    取数口径逐条见 tools/gen_contract_baseline.py 头注；本域不参与散文文档副本（禁在文档手写数值）。
    """
    version: int
    note: str = ''
    asOf: str                                  # 最近一次现查重钉取证日期（YYYY-MM-DD）
    tool: str                                  # 现查重钉命令（自描述，红闸时照抄执行）
    bypassSites: int                           # ① 代码旁路站点数（入参散装读取 + 裸模型出网）
    implicitBareFaces: int                     # ②a 旧口径对照：出参未落籍手工投影表 EXACT_OUT_TYPES 的 action 数
    bareOutFaces: int                          # ②b 真裸模型面数（＝下面两项之和，本项起棘轮）
    bareOutUnknownFaces: int                   # ②b 之甲：产物无 out override ⇒ 消费端读到基底 unknown
    bareOutRowProjectionFaces: int             # ②b 之乙：产物 out 引用 *RowDTO＝模型全列镜像投影
    transformerDomainsWired: int               # ③ 分子：真接线业务域数（产物 out 引用 transformers/** 导出类型；2026-10-03 裁定，旧「落籍」口径退 --list 对照）
    transformerDomainsTotal: int               # ③ 分母：业务域总数（ACTION_META 域前缀去重）
    unregisteredTransformerFaces: int          # ④甲 在用而未落籍 EXACT_OUT_TYPES 的 Transformer 面数（CP-03-A，2026-10-05 老板裁「甲·改成增量棘轮」入执法，只降不升）


class Qwen(_Strict):
    # 千问/DashScope API Key（真机密，来自 canon.secrets.yaml）；字段全 Optional，缺省 None
    # 模型配置 vlModel/turboModel/host 已移入 canon.yaml 公开 ai 段（非机密，单源治理）
    apiKey: Optional[str] = None        # 真机密，server 经环境变量 QWEN_API_KEY 消费


class Feishu(_Strict):
    # 飞书推送 webhook（真机密，来自 canon.secrets.yaml）；全 Optional，缺省 None
    webhookUrl: Optional[str] = None    # server 经环境变量 FEISHU_WEBHOOK 消费
    appId: Optional[str] = None         # 飞书自建应用 app_id（server ConfigService 读 FEISHU_APP_ID）
    appSecret: Optional[str] = None     # 飞书自建应用 app_secret（真机密，FEISHU_APP_SECRET）


class Wechat(_Strict):
    # 微信小程序凭证（真机密，来自 canon.secrets.yaml）；登录功能启用时填真实值
    appId: Optional[str] = None         # 小程序 AppID（code2session 请求参数，2026-08-30 E-17 启用）
    appSecret: Optional[str] = None     # 登录 code2session 必备（真机密，WECHAT_SECRET）


class Uploads(_Strict):
    # 凭证类上传 URL 的 HMAC 签名密钥（真机密，「乙·只对 credentials 签名」收口批）。
    # 全 Optional、缺省 None；**缺值 = server 拒签**（UploadController 抛错、读取路由 403），
    # 不是「回落公开 URL」——所以本键一旦没登记，线上凭证上传必 500（线上缺陷取证面）。
    # 声明链四段（本 schema 字段 ↔ canon.secrets.example.yaml 占位 ↔ load-secrets 导出 ↔ server/.env.example 注释键）
    # 由 tests/test_uploads_credentials_signed.py::TestC5SecretDeclarationChain 逐段钉住。
    signSecret: Optional[str] = None    # server 经环境变量 UPLOADS_SIGN_SECRET 消费


class Xprj(_Strict):
    # 一次性从 MuMu 提取后脱离模拟器、纯走接口；sessionId 有时效（该登录信息 expires ≈ ），
    # 全 Optional，缺省 None；server 经环境变量 XPRJ_API_BASE / XPRJ_SESSION_ID 消费。
    apiBase: Optional[str] = None     # 网关基址（GET <base>?apiKey=<ec-…>&sessionId=<会话>）
    sessionId: Optional[str] = None   # 会话 id（真机密，有时效，XPRJ_SESSION_ID）


class Secrets(_Strict):
    # 第三方密钥统一收纳（与 ownerOpenids/notify.openId 同套 gitignored 机密治理）
    qwen: Optional[Qwen] = None
    feishu: Optional[Feishu] = None
    wechat: Optional[Wechat] = None     # appSecret 预留（登录启用时填）
    uploads: Optional[Uploads] = None   # 凭证签名密钥（UPLOADS_SIGN_SECRET，缺值即拒签）
    xprj: Optional[Xprj] = None         # 笑铺日记 slh 网关凭据（XPRJ_API_BASE / XPRJ_SESSION_ID）
    financeApproverOpenid: Optional[str] = None   # 财务审批人 openid（真隐私）


class Field(_Strict):
    # 集合字段口径（领域事实，公开 SSOT，进 canon.yaml 的 data.collections）
    name: str          # 字段名（snake_case）
    type: str          # 类型（string/number/boolean/...）
    desc: str = ""     # 口径说明（Markdown 片段，`\|` 为转义竖线）
    enum: Optional[str] = None   # 取值域引用：指向 data.enums 中某枚举名（标量字段的取值集合/状态机）

    # 背景：文档库时代不需要约束元数据，canon 里 nullable/default/index/unique/ref 全为 0 处；
    #       迁移到关系库后，tools/gen_db_schema.py 需要它们才能生成正确的 migration。
    #       （canon-collections.generated.js / canon-schema.generated.json）按「缺省 None
    #       即沿用原语义」处理，不得因新增键而改变既有输出。
    nullable: Optional[bool] = None   # 可空性。None=未登记，由 ? 后缀兜底判定（见 resolve_nullable）
    # 建表默认值（SQL DEFAULT）。文档库时代缺字段=字段不存在，关系库缺列=NULL，
    # 而 NOT NULL 列缺值会直接插不进去；计数器类字段（乐观锁 version）登记 default 后，
    # 「不写即取初始值」的既有语义得以保留，不必为此把列放宽成可空。
    default: Any = None               # 缺省 None = 不落 DEFAULT

    # ── Lucid cast 声明（新增，P2-07 D-21）──────────────
    # 缺省 None = 走生成器默认行为（string | null，写侧显式 JSON.stringify）
    # 'json' = 输出 @column({ cast: 'json' }) + TS 类型 Record<string, unknown>
    # 注意：cast: 'json' 的字段**写侧不得再显式 JSON.stringify**，Lucid 会自动处理
    cast: Optional[str] = None

    # 缺省 None = 不落 UNIQUE（默认即可空/可重复语义）。设为 True = 单列 UNIQUE。
    # 复合唯一（多列）请用集合级 Collection.unique（见下），字段级受 _Strict 约束仅支持单列。
    # 唯一性在 canon 声明后由生成器渲染进 migration（table.unique），守卫必须接到整包 fresh
    # （test_g2_mysql_init_bundle_is_fresh）——否则 --init-bundle 重跑会把手写 unique 抹掉（P2 实锤路径）。
    unique: Optional[bool] = None

    # ── GENERATED 常量列（新增，P3「singleton_flag 弱于真单例约束」）────────
    # 值为 SQL 生成表达式（如 "1"）。语义：列值由表达式算出、**写侧不得提供**（MySQL 拒绝写生成列），
    # 用于「本表至多一行」这类普通列 + 唯一索引表达不了的不变量——普通列的值由调用方给，
    # 换个值就能绕开唯一索引造出第二行（本机 dev 库实测 `INSERT … (singleton_flag) VALUES (2)` 成功）。
    # 生成器据此渲染 `table.specificType(<col>, '<sqltype> GENERATED ALWAYS AS (<expr>) TEAMD NOT NULL')`
    # 并**跳过** notNullable/defaultTo 链（生成列不接受 DEFAULT）。缺省 None = 普通列，既有字段零影响。
    generated: Optional[str] = None

    # ── DB 列类型覆盖（新增，迁移合并回 100）────────
    # 场景：approval_flows/approval_flow_versions 的 definition 存 FlowDefinition JSON 快照，
    #   varchar(255) 装不下（73e44315 实测 JSON 超长）。canon type 保持 string（下游
    #   gen_schema_js/gen_collections_js/model TS 类型 forward-compat），仅 migration
    #   渲染时用 db_type 覆盖 knex 方法。缺省 None = 走 _TYPE_MAP[string]=string(255)。
    db_type: Optional[str] = None  # 如 'longtext' → table.longText()

    # FK 列由生成器自动 unsigned（increments 主键是 unsigned），但**自引用 belongsTo**
    # 同形先例），该通道下无任何途径表达 unsigned；本键补这一面。
    # 缺省 None = 不落 unsigned，既有字段输出不变。
    unsigned: Optional[bool] = None


def resolve_nullable(f: "Field") -> Optional[bool]:
    """字段可空性的单一判定口径（显式 nullable 键优先，缺省回落到 type 的 `?` 后缀）。

    canon 里存在两种可空表达，历史成因：
      · 显式键 `nullable: true/false` —— 2026-08-29 为关系库建表新增，覆盖全类型；
      · `type: string?` 后缀（37 处）—— 文档库时代约定，gen_schema_js.required_of() 已在消费，
        但只覆盖了 string/object/number 三类，integer/array/bool 无处表达。

    为避免同一事实出现两个真源，本函数是**唯一**判定入口，消费方一律走它，
    不得各自解析 `?`：显式键登记过就以键为准，未登记才回落到后缀。
    返回 None 表示「canon 未登记可空性」，生成 migration 时按可空处理（不落 NOT NULL）。
    D-4 裁定（2026-08-29）对可空性的要求是**语义性**的：created_at/updated_at 等
    「有值必填」的时间/审计列，通过 canon 显式登记 `nullable: false` 落 NOT NULL；
    deleted_at / completed_at 等「未发生即无值」的列显式登记 `nullable: true`。
    本函数不替 canon「全字段默认 NOT NULL」——那会把未登记的存量可空字段误判为必填，
    导致既有创建/改库存路径落库失败（P2 实锤：30+ 测试用例连锁 NOT NULL 崩溃）。
    """
    if f.nullable is not None:
        return bool(f.nullable)
    if f.type.endswith("?"):
        return True
    return None


class EnumValue(_Strict):
    # 枚举的一个取值
    value: str         # 取值字面量（snake_case；数值型枚举如会签模式存 "1"/"2"）
    desc: str = ""     # 该取值的语义说明


class EnumDef(_Strict):
    # 一个枚举 / 状态机（领域事实，公开 SSOT，进 canon.yaml 的 data.enums）
    # 字段通过 Field.enum 引用，禁止在字段 desc 内联枚举清单（G-2 反回归）
    desc: str = ""     # 枚举语义说明
    values: list[EnumValue]            # 完整取值集合（闭合，单一事实源）
    transitions: Optional[dict[str, list[str]]] = None   # 状态机：from -> [to]（仅状态枚举有）
    initial: Optional[list[str]] = None    # 初始态
    terminal: Optional[list[str]] = None   # 终态（吸收态）


class Collection(_Strict):
    # 一个集合（云数据库 collection）的注册登记
    team_scoped: bool     # true=店铺作用域，必须携带 team_id（租户维度）
    owner_scoped: bool = False  # true=老板作用域（仅 owner 可见/操作，跨店不构成店铺隔离维度）
    backup: bool           # true=业务态集合，登记进 BACKUP_COLLECTIONS 盘点白名单；false=临时/系统态（代码用到的须在守卫例外清单具名）
    business_export: bool = False  # true=进入业务导出/导入白名单（BUSINESS_COLLECTIONS，admin 全量导出/导入）
    fields: list[Field] = []

    # 声明方式：unique: [[team_id, period], ...]（一组列 = 一个复合唯一索引）。
    # 落库语义：生成器渲染进 migration 的 table.unique([...], { indexName: '<table>_<cols>_unique' })，
    # 守卫必须覆盖（test_g2_mysql_init_bundle_is_fresh）防 --init-bundle 抹除；前端生成物（collections/错误码）
    # 不含本字段，向后兼容（缺省 [] 不改变既有输出）。
    unique: list[list[str]] = []

    # ── 集合级普通索引（新增，迁移合并回 100 时 SSOT 化）──
    # 声明方式：indexes: [{columns: [a, b, ...], name: 'idx_x'}]（一组列 = 一个索引）。
    # 落库语义：生成器渲染进 migration 的 table.index([...], 'idx_x')；
    # 背景：103/105 增量迁移的审批索引（idx_business/idx_team_approver/idx_team_status/
    #   idx_business_team/idx_flow）此前只手写在增量迁移里，--init-bundle 重跑会抹掉；
    #   迁移合并回 100 后必须由 canon 声明 + 生成器渲染（与 Collection.unique 同机制）。
    indexes: list[dict] = []

    # 声明方式：`id_type: bigint` ⇒ 生成器渲染 `table.bigIncrements('id')`（bigint unsigned AI）；
    #   缺省 `"integer"` ⇒ `table.increments('id')`（int unsigned AI，全仓其余 135 表现状）。
    # 为什么要有这个键（不为「好看」，是消解一条已实证的两腿异形）：
    #   一张表走两条建表腿——**fresh 库**由本 canon 派生的 `100_init_mysql_schema.ts` 建出，
    #   建出，后者靠 INFORMATION_SCHEMA 探测在 fresh 库整段跳过。两腿文本一旦不同形，
    #   （100_init int unsigned vs 229 bigint unsigned）⇒ fresh 形状 `server/database/schema.ts`
    #   恒差 1 行（`XprjShopGoods.id: bigint｜number → number`），违反 229 头注释自述的
    #   「列形与 canon 逐枚同形、两处禁出现第三种写法」红线。修法＝把主键型收进 canon
    #   （两腿同源于此键），而不是去改已应用迁移的正文（那是 B1 禁改史）。
    # 为什么不从 fields 里登记的 `id` 推：canon 现存 51 张表登记的 `- name: id`（多为
    #   `type: integer` + `desc: genId('xx')`）是**字符串主键时代的 ID 前缀描述符**，不是列规格
    #   ——生成器对它们一律 `continue`（render_migration/render_model 两处），据此推断列型必误判。
    # 取值词表与 Field.type 同源（`integer`／`bigint`），由 Literal 强制（同 §FacilityRule.type 既例），
    #   杜绝 `int`／`INT` 这类第三种写法进 canon。
    id_type: Literal["integer", "bigint"] = "integer"


class RbacRole(_Strict):
    # 一个内置角色（纯权限模板；作用域由 scope 决定，租户归属由持有者的 team_id 决定）
    # 注：pydantic v2 把 _ 前缀视为 private，故字段名用 id；生成 JS 时映射回 id（与原 role.js 一致）。
    id: str                   # 固定角色 id（幂等落库，seeder 按 id upsert）
    name: str                 # 角色中文名
    permissions: list[str]    # 权限点集合（每个必须 ∈ all_perms，写侧 checkPerms 校验）
    # 准入分层：platform=平台后台（不隶属任何租户）／tenant=租户后台／c=C 端（一律拒绝后台登录）。
    # 判据读的是本键而非角色名——加角色不必改准入代码。
    scope: Literal["platform", "tenant", "c"] = "tenant"
    builtin: bool = True      # 内置角色不可删
    desc: str = ""            # 角色语义说明（落库，后台展示用）


class Rbac(_Strict):
    # RBAC 权限体系（领域事实，公开 SSOT，进 canon.yaml 的 data.rbac）。
    # 由 tools/gen_rbac_js.py 渲染 server/app/utils/canon-rbac.ts，消费方
    # server/app/auth/rbac.ts、server/app/auth/team-access.ts、server/app/controllers/admin-auth.ts；
    # 代码不再内联任何 RBAC 副本（G-2 反回归）。
    all_perms: list[str]                       # 全部权限点（单一登记；角色权限点必须取自此处）
    perm_desc: dict[str, str] = {}            # 权限点 → 中文语义（文档派生：权限清单/矩阵；键必须 ∈ all_perms）
    role_level: dict[str, int]                # 内置角色等级映射（审核直通判定用；自定义角色一律 staff 级=安全默认需审核）
    member_fallback_perms: dict[str, list[str]]  # 成员身份兜底权限（manager/staff 空窗保护；leave.supervise 等精确权限点不在此）
    builtin_roles: list[RbacRole]             # 内置角色定义（固定 id 幂等落库；owner 权限 = all_perms 全量）


class ErrorCode(_Strict):
    # 一个统一业务错误码（领域事实，公开 SSOT，进 canon.yaml 的 data.error_codes）。
    # 由 tools/gen_error_codes_js.py 渲染三端 canon-error-codes.generated.ts，消费方
    # server/app/services/util.ts（err 工厂默认文案）、admin-web/src/api/client.ts、
    # miniprogram/utils/request.ts；三端不再内联任何错误码字面量（G-2 反回归）。
    code: int            # 错误码（0=成功 / 4xx=客户端 / 5xx=服务端）
    key: str             # 语义键（err 工厂方法名 + ERROR_CODES 映射键）
    message: str         # 默认错误文案（ApiError 默认 msg）
    desc: str = ""       # 语义说明（文档派生/审计用）


class NotifyType(_Strict):
    # 一个站内通知点的语义说明（领域事实，公开 SSOT，进 canon.yaml 的 data.notify_types）。
    # 键集单一事实源 = data.enums 的 notification_type 枚举（落库 notify_type 取该枚举值）；
    # 本域的 key 集必须与该枚举的 value 集逐名相等，双向由守卫钉死
    # （tests/test_structural_governance.py::test_g2_notify_types_align_enum_keyset）。
    # 消费方只有文档块（build_docs §6.2）与守卫。
    # 走 data.wx_employee_templates，运行期就绪判据走 wechatNotifyReady）。
    key: str             # 通知点键（snake_case），必须命中 notification_type 枚举的取值
    purpose: str         # 通知语义说明（谁发给谁）
    desc: str = ""       # 备注（产生方模块与引入来源）


class WxEmployeeTemplate(_Strict):
    # 一条微信用工关系消息模板的登记（领域事实，公开 SSOT，进 canon.yaml 的 data.wx_employee_templates）。
    #  新增：微信用工关系「审批进度通知」接入（docs/方案/-微信用工关系消息通道接入方案.md）。
    # 与 data.notify_types 是两个域：notify_types 是通知点的语义说明面；本域按**站内通知点**
    # （canon 枚举 notification_type 的取值）索引，一条模板可覆盖多个通知点（一对多）。
    # 生成物：tools/gen_notify_js.py → server/app/services/lib/canon-notify.generated.js 的
    # WX_EMPLOYEE_TEMPLATES；server/app/services/wechat.ts 据此建「通知点 → 模板」映射，
    # 未命中映射的通知点 → 微信通道结果为 skipped（该点尚未申请模板），不重试。
    key: str                    # 模板键（canon 侧标识，如 approval_progress）
    title: str                  # 微信模板标题（须与 mp 后台一致，供审计比对）
    config_key: str             # 模板 ID 真值所在的系统配置键（canon.d/config.yaml；空串=未登记 → 微信降级 skipped）
    notify_types: list[str]     # 覆盖的站内通知点（notification_type 枚举取值，子集校验见 tests/test_structural_governance.py）
    # mp 平台侧为该模板申报的**日额度**（维度＝收件人 × 模板 × 东八区自然日，真值以 mp 后台申报为准）。
    # 消费链：tools/gen_notify_js.py → WX_EMPLOYEE_TEMPLATES.declaredDailyQuota →
    #   server/app/services/wechat.ts::templateQuotaScope → notification.ts 日额度闸。
    # 必填（无默认值）：漏登记即在 load_canon() 处 ValidationError 报红——额度是「限流粒度对齐」的
    #   唯一外部约束，宁可报错也不静默按不限放行（现盘各条申报值不等——mp 后台逐条申报，值只落
    #   canon.d/data.wx_employee_templates.yaml 一处，代码侧的 DEFAULT_WX_DECLARED_DAILY_QUOTA 仅在
    #   生成物尚未重编时兜底同值，不充当第二登记面）。
    declared_daily_quota: int
    # 模板槽位 → notifications.data 候选键（按序回退，首个非空者胜出；候选可含两个特殊源：
    # @created_at = 通知落库时刻（东八区格式化），@recipient = 收件人昵称）。
    # 全部候选皆空 → 该槽位不传（微信侧空槽位报错，故宁缺勿塞空串）。
    field_map: dict[str, list[str]]
    desc: str = ""              # 备注（审批背景/覆盖度结论）


class HolidayEntry(_Strict):
    # 中国法定节假日表的一个条目（年度维护，单一事实源，进 git）。
    # type 限制为 statutory（法定节假日/放假）或 makeup（调休补班/周末上班），
    # 由 Literal 强制，杜绝笔误值进入 canon。
    date: str          # YYYY-MM-DD
    name: str          # 节日/补班中文名（如「元旦」「春节调休补班」）
    type: Literal["statutory", "makeup"]


class BusinessRules(_Strict):
    # 业务阈值/规则（单一事实源；gen_business_js.py 派生双端生成物）
    expiryAlertDays: int        # 临期预警阈值：距到期 ≤N 天视为临期（现无运行期消费方）
    expiryBuckets: list[int]    # 临期报表分档（现无运行期消费方）
    taskDeadlineHours: int      # 任务超时升级阈值（小时；任务域仍服役，本键保留）


class BusinessRule(_Strict):
    # 业务规则登记册条目（data.rules 单一事实源；gen_rules_js.py 派生 JS，pytest 守卫盘点）。
    # 与 RBAC 不重叠：RBAC=权限点第一维；登记册=数据级/展示级业务语义第二维，
    # roles 只读引用 data.rbac.all_perms ∪ builtin_roles.id（不写不改 rbac）。
    id: str                    # R-<DOMAIN>-<n>，全册唯一（G-R1 正则 + 唯一）
    title: str                 # 规则短名
    description: str           # 可执行单句
    domain: Literal["SCHD", "ITEM", "TEAM", "AUTH", "AUDT", "UI", "PLAT"]
    roles: list[str]           # 适用角色/权限点引用（∈ data.rbac.all_perms ∪ builtin_roles.id）
    scope: str                 # 数据范围描述
    frontend_loc: list[str] = []
    backend_loc: list[str] = []
    test_loc: list[str] = []
    decided_at: str = ""       # YYYY-MM-DD
    updated_at: str = ""       # YYYY-MM-DD（规则口径变更日；首次登记可空）
    source: list[str] = []     # PRD 行号 / ADR / 代码注释出处
    note: str = ""
    status: Literal["implemented_with_test", "implemented_no_test", "not_implemented", "decision_only"]


class CoverageFeature(_Strict):
    # 一个功能点（页面 → 该页面的 call action 列表），「该测什么」的权威枚举（SSOT）。
    # 由 tools/gen_coverage_yaml.py 从 miniprogram WXML/TS 盘点生成（机器派生，fresh 守卫防漂移）。
    page: str               # 页面路径（如 pages/wifi/index）
    actions: list[str] = [] # 该页面的 call('action') 列表（操作 = 后端 action）


class CoverageFlow(_Strict):
    # 一条跨页面流程边（from → to 跳转 + 参数），「该测什么路径」的权威枚举。
    from_page: str
    to_page: str
    params: list[str] = []  # 跳转参数名（如 master_id/team_id）


class CoverageHandler(_Strict):
    # 一个「交互点」：页面 WXML 上可被用户手指触发的某个事件 handler——广度轴的完整维度
    # （补齐「纯前端交互 + wx.* 真机依赖」这类不触发 call('action') 却极易「点一下就崩」的盲区）。
    # 由 tools/gen_coverage_yaml.py 从 WXML bind*/catch* + 页面 TS methods 盘点生成（机器派生，fresh 守卫防漂移）。
    page: str                    # 页面路径（如 pages/wifi/index）
    handler: str                 # 事件 handler 名（如 addCurrent / openDialog）
    actions: list[str] = []      # handler 方法体内触发的 call('action') 列表；空=纯前端交互点
    wx: list[str] = []           # handler 方法体内调用的真机依赖 wx.* 白名单命中；空=无真机依赖


class Coverage(_Strict):
    # 测试覆盖广度枚举源（功能点 + 交互点 + 流程，单一事实源）。
    # 由 tools/gen_coverage_yaml.py 盘点生成；tests/test_coverage_family.py 守卫新鲜度。
    features: list[CoverageFeature] = []   # 后端 action 维度（页面 → call('action') 列表）
    handlers: list[CoverageHandler] = []   # 交互点维度（页面 → WXML 事件 handler，广度补全）
    flows: list[CoverageFlow] = []


class UsItem(_Strict):
    # US 故事/状态单一事实源条目（data.us 单一事实源；tools/gen_us_list.py 渲染
    # docs/prd/US-清单.md A.1 表与 docs/testing/RBAC-矩阵总览.md 表1，fresh 守卫 tests/test_us_list_fresh.py 守清单、tests/test_rbac_matrix_fresh.py 守矩阵）。
    # 状态为易变事实（改状态 → 改本文件 → 重跑生成器 → 守卫放行，与 deploy.yaml 同款纪律）。
    # test_loc / seed_scene 用于 spec ↔ 测试双向引用。
    id: str              # US 编号（域字母 + 域内序号，如 US-A1／US-J3；判据 tests/test_us_coverage.py 校唯一性）
    description: str     # 产品叙事（标题+场景；A.1 表「标题」列渲染此字段）
    domain: Literal["A", "E", "G", "H", "I", "J", "K", "L"]
    status: Literal["✅", "⚠️", "🏷️"]   # 状态：已实现有测试 / 已实现有缺口 / 纯决策工程运维项
    test_loc: list[str] = []      # 测试落点（[文件:行号]），双向引用守卫 test_us_coverage.py 消费
    seed_scene: list[str] = []    # 依赖的 seeder 场景（如 ["5店×26人×跨店借用"]）


class CapabilityDef(_Strict):
    # 审批操作能力定义（收归 canon：能力矩阵 SSOT，gen_capabilities 渲染文档）
    label: str           # 中文标签（如 通过/驳回/评论/催办/退回）
    desc: str = ""       # 能力语义说明（Markdown 片段）


class CapabilityDomain(_Strict):
    # 一个审批域的启用配置（公共能力自动全启，无需列出）
    label: str                      # 域中文名（请假/报销/换班/库存）
    optional: list[str] = []        # 启用的可选能力名（来自 Capabilities.optional 的 key）
    note: str = ""                  # 设计裁定记录（何时为何如此配置）
    chain_by_type: dict[str, list[str]] = {}  # 按动作类型配审批链（节点角色序列，如 [manager, supervisor]；空=链空直通）
    visible_in_center: bool = True  # 是否在审批中心列表筛选 tab 展示（默认 true；stock 走 review/index 故 false）
    #  新增：该审批域「全店可见」（管理视角，可见他人单据）所需权限点，任一命中即可。
    # 单一事实源：审批中心列表 scope=all 的过滤谓词与详情守卫共用同一份；
    # owner 恒可见（effectivePermsForTeam 返回 ALL_PERMS），无需在此列出。
    admin_perms: list[str] = []


class Capabilities(_Strict):
    # 审批域能力矩阵（SSOT）：common=公共能力（全域标配）+ optional=可选能力（按域启用）
    desc: str = ""
    common: dict[str, CapabilityDef] = {}
    optional: dict[str, CapabilityDef] = {}
    domains: dict[str, CapabilityDomain] = {}


class Relation(_Strict):
    # ORM 关系声明（P2-18，X1 阶段①：只声明不消费； 双向补全 + morph + hasOne/manyToMany/hasManyThrough）
    model: str                      # 源集合（持有关系装饰器的模型）
    type: str                       # hasMany | belongsTo | hasOne | manyToMany | hasManyThrough | morphMany | morphTo
    to: Optional[str] = None        # 目标集合（morphTo 无单一目标，由 morph_map 决定 → 可选）
    foreign_key: Optional[str] = None  # 缺省按 {model 名单数}_id 推导（hasMany/hasOne/hasManyThrough 侧）
    local_key: Optional[str] = None    # 对端表的连接列，缺省＝对端模型主键 `id`（Lucid 22 词汇：
                                    #   belongsTo 的对端是父表、hasMany 的对端是子表，见 RelationOptions.localKey）。
                                    #   而非自增主键，不显式声明就会拿对端 id 比本表业务 id →
    property: Optional[str] = None  # 显式属性名（同表多外键/语义外键必须，2026-09-01：
                                    #   from_team_id→fromTeam、approver_id→approver 等，
                                    #   否则默认按目标单数推导会属性名冲突）
    # ── DB 约束豁免（新增，迁移合并回 100）──
    # no_db_fk: true = 只声明 ORM 关系（belongsTo 装饰器 + Model 属性），但不生成物理外键
    #   ALTER。语义：逻辑关系存在但不要 DB 层 FK 约束（102_drop_audit_logs_fk 的最终态：
    #   audit_logs 是历史快照，被引用的 team/user 删除后 audit 仍须保留 → 不挂 FK，
    #   只保留普通索引保证查询性能）。缺省 false 不改变既有输出。
    no_db_fk: bool = False
    name: Optional[str] = None      # morph 关系名（module）
    morph_value: Optional[str] = None  # morphMany 的 morphValue（leave/expense/swap/task）
    morph_map: Optional[dict] = None   # morphTo 的 morphMap（{ 值: 目标集合 }，多态父模型）
    pivot_table: Optional[str] = None  # manyToMany 中间表（user_role_teams / team_members）
    pivot_foreign_key: Optional[str] = None  # manyToMany：源模型在中间表的外键列
    pivot_related_foreign_key: Optional[str] = None  # manyToMany：目标模型在中间表的外键列
    through: Optional[str] = None   # hasManyThrough：中间表（through 模型）
    through_foreign_key: Optional[str] = None  # hasManyThrough：related 表指向 through 表的外键列


class Data(_Strict):
    # 领域数据字段口径统一模型（原 tools/field_registry.yaml 收归于此）
    # 公开事实，进 canon.yaml；gen_field_docs / G-2 闸门统一从 canon 读。
    collections: dict[str, Collection]
    enums: dict[str, EnumDef] = {}   # 枚举 / 状态机（字段取值域单一事实源）
    capabilities: Capabilities = Capabilities()  # 审批能力矩阵（2026-08-23 收归）
    rbac: Rbac                       # RBAC 权限体系（权限点 / 角色等级 / 兜底 / 内置角色，单一事实源）
    error_codes: list[ErrorCode]     # 统一业务错误码（code/key/默认文案，单一事实源；errors.js 消费）
    notify_types: list[NotifyType]   # 站内通知点语义说明（键集须与 notification_type 枚举逐名相等；文档块与守卫消费）
    wx_employee_templates: list[WxEmployeeTemplate] = []  # 微信用工关系消息模板登记（wechat.ts 消费）
    holidays: dict[str, list[HolidayEntry]] = {}   # 中国法定节假日静态表（年度维护单一事实源；holidays.js 消费）
    business: BusinessRules          # 业务阈值/规则（单一事实源；gen_business_js.py 消费）
    rules: list[BusinessRule] = []   # 业务规则登记册（权限点之外的第二维；gen_rules_js.py + pytest G-R 守卫）
    coverage: Coverage = Coverage()  # 测试覆盖广度枚举源（功能点 + 流程；gen_coverage_yaml.py + fresh 守卫）
    us: list[UsItem] = []            # US 故事/状态全集（gen_us_list.py + fresh 守卫）
    relations: list[Relation] = []   # ORM 关系声明（P2-18 X1：只声明不消费）

    @model_validator(mode="after")
    def _us_ids_unique(self):
        """US 编号在 canon 内必须唯一（并行会话占号防撞的唯一执法面）。

        原防撞由手写台账「E2E 用户故事映射」的号位注册表承担（scripts/check_e2e_mapping_sync.py
        的 R3 腿，`--next-id` 申请号位）。该台账已于 2026-11-05 退役（K8 甲），号位真相收归本字段：
        撞号在此 FAIL ⇒ validate_canon.py 与 canon_orchestrator 的 validate 步同时拦住。
        """
        seen, dup = set(), []
        for item in self.us:
            if item.id in seen:
                dup.append(item.id)
            seen.add(item.id)
        if dup:
            raise ValueError("data.us 的 US 编号重复：%s" % "、".join(sorted(set(dup))))
        return self


class Dev(_Strict):
    """本机开发库口令（真隐私，只在 gitignored 的 canon.secrets.yaml；生产库口令不在此）。

    消费方＝`scripts/bootstrap-dev.sh`（经 `scripts/lib/read_secret.py`）注入 server/.env 的
    DB_PASSWORD；模板 `server/.env.example` 该位恒为占位假值。canon 生成链不消费本域。
    """
    dbPassword: Optional[str] = None


class Canon(_Strict):
    meta: Meta
    project: Project
    deploy: Deploy
    ui: Ui
    design: Design                       # 设计体系决策级契约（token 关键值/白名单/组件清单）
    ai: Ai
    conventions: Conventions
    env: Env
    config: Config                       # 系统配置注册表（canon.d/config.yaml，2026-09-05）
    contract: Contract                   # 契约层阶段一验收三元组基线（canon.d/contract.yaml，现查重钉）
    data: Data                       # 领域数据字段口径（集合→字段→类型/口径），公开 SSOT
    dev: Optional[Dev] = None         # 本机开发库口令（canon.secrets.yaml 的 dev.dbPassword），仅 bootstrap-dev.sh 注入 server/.env 时消费
    secrets: Optional[Secrets] = None   # 第三方密钥（千问/飞书等），来自 canon.secrets.yaml，仅运行时消费


def _deep_merge(base: dict, override: dict) -> dict:
    out = dict(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


# 基类取 libyaml 的 C 加载器（可用时）：canon 装配实测 0.46s → 0.07s（约 7×），
# 而每个加载 canon 的进程都要付这笔钱（编排器 13 个动作 + 各守卫/工具各一次）。
# C 加载器与纯 Python 的装配结果深度等价（对同一批 canon 源已逐字节对拍）；
# 无 libyaml 的环境自动回落 SafeLoader，行为不变。
_LoaderBase = getattr(yaml, "CSafeLoader", yaml.SafeLoader)


class _IncludeLoader(_LoaderBase):
    """SafeLoader 扩展：支持 `!include <相对路径>`，路径相对「被包含文件所在目录」解析。

    仅用于 canon 装配（canon.yaml 作壳，各域事实放在 canon.d/*.yaml），不引入任何新依赖。
    """


def _construct_include(loader: "_IncludeLoader", node):
    value = loader.construct_scalar(node)
    base_dir = getattr(loader, "_include_base_dir", Path("."))
    include_path = (base_dir / value).resolve()
    with open(include_path, "r", encoding="utf-8") as f:
        sub = _IncludeLoader(f)
        sub._include_base_dir = include_path.parent
        return sub.get_single_data()


_IncludeLoader.add_constructor("!include", _construct_include)


def _construct_include_merge(loader: "_IncludeLoader", node):
    """`!include_merge a.yaml b.yaml`＝把多份子文件按序深度合并成一个命名空间。

    存在理由：一枚 `!include` 只能供一份文件，集合域长大后（如 xprj_* 14 枚）整域只能挤在同一份
      大文件里，并行改动的 diff 面与冲突面同时放大。合并语义＝后者覆盖同名键（_deep_merge），
      故并进来的一份**禁与主份重名集合**（重名不报错、静默覆盖，靠 test_canon_yaml_dup_keys 兜）。
    """
    base_dir = getattr(loader, "_include_base_dir", Path("."))
    merged: dict = {}
    for token in loader.construct_scalar(node).split():
        include_path = (base_dir / token).resolve()
        with open(include_path, "r", encoding="utf-8") as f:
            sub = _IncludeLoader(f)
            sub._include_base_dir = include_path.parent
            merged = _deep_merge(merged, sub.get_single_data() or {})
    return merged


_IncludeLoader.add_constructor("!include_merge", _construct_include_merge)


# 集合定义文件归属（单源）：一枚集合的定义写在 canon.d 的哪一份文件里。
# 消费方＝生成物头部注释（gen_db_schema 的模型头、build_docs 的字段口径文档）——
COLLECTION_SOURCE_FILES = (
    ("xprj_", "canon.d/data.xprj.collections.yaml"),
)
COLLECTION_SOURCE_FILE_DEFAULT = "canon.d/data.collections.yaml"


def collection_source_file(name: str) -> str:
    """集合名 → 定义所在文件（前缀命中即归该份，否则主份）。新增域在此登记一行即可。"""
    for prefix, path in COLLECTION_SOURCE_FILES:
        if name.startswith(prefix):
            return path
    return COLLECTION_SOURCE_FILE_DEFAULT


def _load_yaml_with_includes(path: str) -> dict:
    with open(path, "r", encoding="utf-8") as f:
        loader = _IncludeLoader(f)
        loader._include_base_dir = Path(path).parent
        return loader.get_single_data() or {}


# ---------------------------------------------------------------------------
# canon 缓存：按「源文件指纹」失效（取代纯 lru_cache）
# ---------------------------------------------------------------------------
# 事故背景（P0）：纯 lru_cache 隐含假设「canon 源文件在进程生命周期内不变」，
# 该假设只对短驻进程成立。长驻进程（scripts/serve_docs.py 本地文档 dev server）在 canon
# 被改写后仍返回启动瞬间的快照，并据此把旧值静默写回 git 跟踪文件 —— 实测 dev server 将
# /assets/themes/（旧路径 ×20、零 ?v= hash）；又因 pytest 篡改型用例会物理改写
# canon.d/design.yaml（test_design_canon），表现为「跑完 pytest 生成物就变旧」。
# 修复：缓存条目随 canon 源文件指纹自动失效 —— 源未变则命中（性能与旧 lru_cache 等同），
# 源一变即重读（长驻进程也永远拿到新鲜 canon，无需任何 cache_clear）。
def _canon_source_paths() -> list:
    """参与指纹的 canon 源文件全集：装配壳 + canon.d 全域 + 机密文件。"""
    paths = [CANON_PATH]
    canon_d = os.path.join(REPO_ROOT, "canon.d")
    if os.path.isdir(canon_d):
        for name in sorted(os.listdir(canon_d)):
            if name.endswith((".yaml", ".yml")):
                paths.append(os.path.join(canon_d, name))
    paths.append(SECRETS_PATH)
    return paths


def _canon_fingerprint() -> tuple:
    """canon 源文件指纹：((文件名, mtime_ns, size), ...)；缺失文件记 (None, None)。

    用 mtime_ns 而非 mtime：秒级 mtime 在同秒内连续改写（测试篡改 + 恢复）会漏判。
    """
    fp = []
    for p in _canon_source_paths():
        try:
            st = os.stat(p)
            fp.append((os.path.basename(p), st.st_mtime_ns, st.st_size))
        except OSError:
            fp.append((os.path.basename(p), None, None))
    return tuple(fp)


# 常规（force=False）槽位：(fingerprint, payload)。force=True 不进缓存（见下）。
_CANON_DICT_CACHE = {}
_CANON_MODEL_CACHE = {}


def load_canon_dict(force: bool = False) -> dict:
    """读取 canon.yaml（!include 装配壳）+ canon.secrets.yaml（若存在）并深度合并。

    canon.yaml 仅作装配壳：各域事实写在 canon.d/<域>.yaml，加载时经 `!include` 合并为
    完整 dict（与历史单文件行为等价）。机密文件缺失时不做合并；
    ownerOpenids / notify.openId 为 Optional，缺省 None，文档派生不消费它们。

    缓存语义（2026-09-10 改，取代 lru_cache）：
      - force=False（常规）：canon 源文件指纹未变 → 命中缓存；任一源被改写 → 自动重读。
        实测单次加载 ~237ms；指纹为 canon 源文件的 os.stat（~27 次），微秒级，可忽略。
      - force=True（自证探针）：跳过指纹判断强制重读，且**不写入缓存**——篡改用例
        （G-D6b/G-D7b 物理改写 canon.d/design.yaml 再恢复）不会污染常规槽位，
        探针恢复后常规调用仍按「原状态指纹」命中，行为与旧 lru_cache 双键语义等价。
    """
    if not os.path.exists(CANON_PATH):
        raise FileNotFoundError(f"找不到 canon.yaml: {CANON_PATH}")
    fp = _canon_fingerprint() if not force else None
    if not force:
        hit = _CANON_DICT_CACHE.get("cached")
        if hit is not None and hit[0] == fp:
            return hit[1]
    canon = _load_yaml_with_includes(CANON_PATH)
    if os.path.exists(SECRETS_PATH):
        with open(SECRETS_PATH, "r", encoding="utf-8") as f:
            secrets = yaml.safe_load(f) or {}
        canon = _deep_merge(canon, secrets)
    if not force:
        _CANON_DICT_CACHE["cached"] = (fp, canon)
    return canon


def load_canon(force: bool = False) -> Canon:
    """加载并校验完整 canon（含机密合并），返回强类型模型实例。

    缓存语义同 load_canon_dict：按 canon 源文件指纹失效。canon 模型是 dict 的派生，
    源一变必须一并失效，否则长驻进程会拿着旧模型继续派生文档/产物。
    """
    fp = _canon_fingerprint() if not force else None
    if not force:
        hit = _CANON_MODEL_CACHE.get("cached")
        if hit is not None and hit[0] == fp:
            return hit[1]
    model = Canon.model_validate(load_canon_dict(force=force))
    if not force:
        _CANON_MODEL_CACHE["cached"] = (fp, model)
    return model


# ---------------------------------------------------------------------------
# 守卫配置单一事实源（canon.d/guards.yaml，建）
# 原散落于 validate_canon/validate_design/ssot_route/check_ghost_tokens 常量区
# 的豁免目录/语境词/已知历史值/事实清单/路由规则，统一收口到 guards.yaml。
# 守卫工具一律经 load_guards() 读取，不得再各自硬编码。
# ---------------------------------------------------------------------------
GUARDS_PATH = os.path.join(REPO_ROOT, "canon.d", "guards.yaml")


class GuardsConfigError(Exception):
    """guards.yaml 结构非法时抛出（fail-closed）。"""


def load_guards(raw: dict = None) -> dict:
    """读取 canon.d/guards.yaml，返回守卫配置 dict（含每个豁免清单的 note）。

    结构约定：
      - 每个 exempt/清单条目为 {"note": str, "values": list[str]}——note 强制，缺则抛错。
        可选 "expires": "YYYY-MM-DD"——豁免到期日（2026-08-21 增，防「永不过期的豁免」）。
        到期（今天 > expires）时 fail-closed 抛错：强制重新审视该豁免——要么续期
        （说明为何仍需豁免），要么移除（ratchet 只防膨胀、expires 防「一次豁免永久生效」）。
      - facts 为 list[dict]，每项 name/pattern/path[/collection]。
        可选 "version_fact": true——标记该事实为「单调递增版本号」：旧值仅当被
        「当前/现行/最新」等声明词括定时才判漂移（validate_canon 语义守卫，2026-08-25 建，
        根治部署升版本号后 PROJECT_STATE 历史部署记录被误拦）。
    返回原始 dict，由各守卫工具按需解析（保持工具端解析逻辑不变，只换数据来源）。
    """
    if raw is None:
        if not os.path.exists(GUARDS_PATH):
            raise GuardsConfigError(f"找不到守卫配置: {GUARDS_PATH}")
        raw = _load_yaml_with_includes(GUARDS_PATH)
    if not isinstance(raw, dict):
        raise GuardsConfigError("guards.yaml 顶层必须是映射")

    # 校验：豁免清单 — note 强制 + values 为 list[str] + expires（可选）合法性
    _list_containers = {
        ("canon_drift", "dup_warn_exclude_dirs"),
        ("canon_drift", "known_historical"),
        ("canon_drift", "historical_context_words"),
        ("canon_drift", "design_ver_exclude_dirs"),
        ("design", "page_title_exempt"),
        ("rendering", "simulate_fail_exempt"),
        # ARCH-19：node 侧 action 覆盖 ratchet 基线（tests/test_action_routes_guard.py）
        ("node_ratchet", "baseline"),
        # ARCH-08：tests/miniprogram/ 裸 fixture 字面量守卫的文件级白名单（test_fixture_literal_guard.py）
        ("fixture_literal_allow", "files"),
        # ARCH-16 / ARCH-01：刻意未注册的 action（安全入口移除类负例断言，建）
        ("expected_unregistered_actions", "actions"),
        # 店围栏豁免动作台账（候选甲建）：auth 含 anyteamperm 的动作全集，
        # 禁挂 team/owner/owned/perm 店围栏步（回归 = 全店模式 400「缺少店铺 ID」复发）
        ("no_team_fence_actions", "actions"),
        # 写类 action 无 RBAC 权限点豁免台账（第二轮深度审计 R1甲）：
        # ACTION_META 中「名字末段属写类动词且无 perms」全集（现值 84 条＝建线 83
        # ＋本批 task.list.create 因 auth 降 ['user'] 被动入册），按 6 个兜底通道
        # 分组定性；新增无权限点写类动作即红，补了 perms／改名出写类面须下压台账
        ("write_action_perms", "actions"),
        # check_ghost_tokens：有意由消费方注入、全仓无默认声明的组件 API 变量（建）
        ("ghost", "public_api_vars"),
        # check_ghost_tokens：禁用别名 token——WXSS 中 var() 在声明处（page 元素）解析，
        # 深色主题在其内部 .theme-* 上覆盖语义 token 也无法改变别名解析结果（建）
        ("ghost", "forbidden_vars"),
        # validate_design ⑪ 页面自造卡片容器收口（建）：legacy=确属内容卡待迁 s-card
        # （只减不增）；exempt=形态命中但语义非卡片（永久豁免）
        ("design", "card_container_legacy"),
        ("design", "card_container_exempt"),
        # validate_design ⑫ 页面层 WXML 组件对齐收口（建，UI 审计 §五-5）：
        # input 硬零豁免表 + picker/card/empty 三张存量挂账（只减不增）+ 已记录例外台账
        ("design", "wxml_input_exempt"),
        ("design", "wxml_picker_legacy"),
        ("design", "wxml_card_legacy"),
        ("design", "wxml_empty_legacy"),
        # validate_design ⑫-e 手写控件壳硬零豁免表（建）：
        # 控件唯一口径 = s-input / s-select（只读回显 s-input disabled）
        ("design", "wxml_control_shell_exempt"),
        ("design", "wxml_allowed_raw"),
        # validate_design ⑬ Toast 统一收口（批C）：wx.showToast 直调唯一活口=封装层
        ("design", "toast_direct_exempt"),
        # validate_design ⑮ token 裸值棘轮（前端债务收口，check_design_debt.py）：
        # 页面 wxss 裸 hex/rgba/字号基线（只进不退，real≠decl 即红）+ 近亲色存量挂账
        ("design", "debt_value_ratchet"),
        ("design", "debt_near_color_ledger"),
        # validate_design ⑱ 主题色字面量泄漏守卫（建，check_design_debt.py）：
        # 补 ⑮ 的结构盲区（计数棘轮抓不住「新增与减少互相抵消」）——跨主题可变 token 的
        # RGB 三通道反查裸字面量（忽略 alpha），扫描面含 ⑮ 不扫的 components/**；
        # 存量挂账 27 组（24 误报 + 3 真缺陷候选待裁定），新增即红、空转即红
        ("design", "theme_literal_ledger"),
        # ⑱ 永久误报豁免：形态命中但语义与本规则无关（白字压实底、恒暗浮层等）。
        # 与 ledger 分账，ledger 清零后判据仍有效，新增命中必须显式登记。
        ("design", "theme_literal_exempt"),
        # 全局原语的存量挂账（受保护集从 app.wxss PRIMITIVE-GROUP 锚点段派生，不手抄清单）
        ("design", "page_primitive_legacy"),
        # 丙①②：文档面守卫登记表（run_doc_guards.py 消费，md-only 提交必跑，建）
        ("doc_guards", "paths"),
    }
    for sec, key in _list_containers:
        node = raw.get(sec, {}).get(key)
        if node is None:
            raise GuardsConfigError(f"guards.yaml 缺 {sec}.{key}")
        if not isinstance(node, dict) or "note" not in node or "values" not in node:
            raise GuardsConfigError(
                f"guards.yaml {sec}.{key} 必须是 {{note, values}} 结构"
            )
        if not isinstance(node["values"], list):
            raise GuardsConfigError(f"guards.yaml {sec}.{key}.values 必须是 list")
        _check_expires(node, f"guards.yaml {sec}.{key}")

    # 校验：facts 为 list[dict]，每项 name/pattern/path
    facts = raw.get("canon_drift", {}).get("facts")
    if facts is None or not isinstance(facts, list):
        raise GuardsConfigError("guards.yaml canon_drift.facts 必须是 list")
    for f in facts:
        if not isinstance(f, dict) or not all(k in f for k in ("name", "pattern", "path")):
            raise GuardsConfigError(
                f"guards.yaml facts 每项须含 name/pattern/path: {f}"
            )
        # 可选语义标记：version_fact（单调版本号语义守卫用）
        vf = f.get("version_fact")
        if vf is not None and not isinstance(vf, bool):
            raise GuardsConfigError(
                f"guards.yaml facts 的 version_fact 必须是布尔值: {f}"
            )

    # 校验：completeness.forms 每项 name/note；正则单源——已指明守门人（covered_by 非空）的
    # 形态不得再自带 pattern（两份形态正则必漂移），未收归形态必须自带 pattern（B1 扫描面）。
    forms = (raw.get("completeness") or {}).get("forms")
    if forms is None or not isinstance(forms, list):
        raise GuardsConfigError("guards.yaml completeness.forms 必须是 list")
    for form in forms:
        if not isinstance(form, dict) or not all(k in form for k in ("name", "note")):
            raise GuardsConfigError(f"guards.yaml completeness.forms 每项须含 name/note: {form}")
        if "covered_by" not in form:
            raise GuardsConfigError(
                f"guards.yaml completeness.forms「{form['name']}」缺 covered_by 字段"
                "（已收归填守门人名，未收归填空串）"
            )
        if form["covered_by"]:
            if "pattern" in form:
                raise GuardsConfigError(
                    f"guards.yaml completeness.forms「{form['name']}」已由 {form['covered_by']} "
                    "罩住却仍自带 pattern —— 形态正则须单源（保留守门人那份，删本条）"
                )
        elif not form.get("pattern"):
            raise GuardsConfigError(
                f"guards.yaml completeness.forms「{form['name']}」未收归却无 pattern，B1 无从扫描"
            )
        try:
            if form.get("pattern"):
                re.compile(form["pattern"])
        except re.error as e:
            raise GuardsConfigError(
                f"guards.yaml completeness.forms「{form['name']}」pattern 非法正则: {e}"
            )

    return raw


_EXPIRES_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _check_expires(node: dict, label: str) -> None:
    """校验豁免条目的可选 expires 字段：格式合法 + 未到期（fail-closed）。

    - 无 expires → 视为永不过期（兼容存量豁免）。
    - 格式非法 → GuardsConfigError（防笔误日期静默失效）。
    - 已到期（今天 > expires）→ GuardsConfigError：强制续期/移除，杜绝「一次豁免永久生效」。
    """
    expires = node.get("expires")
    if expires is None:
        return
    if not isinstance(expires, str) or not _EXPIRES_RE.match(expires):
        raise GuardsConfigError(
            f"{label}.expires 必须是 YYYY-MM-DD 字符串，当前: {expires!r}"
        )
    today = date.today()
    exp = date.fromisoformat(expires)
    if today > exp:
        raise GuardsConfigError(
            f"{label}.expires={expires} 已到期（今天 {today}）。请重新审视该豁免："
            f"仍需豁免则续期并更新 expires；不再需要则从 guards.yaml 移除（ratchet 快照同步）。"
        )
