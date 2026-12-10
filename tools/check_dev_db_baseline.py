#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""dev 活库基线闸门：把「本地开发库 `app` 现在到底是什么形状」变成一条可重跑的只读判据。

## 为什么需要它（判据来自两次真实事故，不是假想风险）

共享开发库被并行会话刷过之后，**代码里、待办里、库里都没有痕迹**，只有跑测试时才炸：

1. **播种量被刷小**：`teams=2 / users=5 / team_members=6(removed=0)`（基线 `5/8/20/≥3`），
   当时凡带 pytest 门禁的提交都被 `tests/test_seeder_quality.py` 拦停，只能靠人手工 `db:seed` 补。
2. **schema 级分叉（`db:seed` 修不了的那种）**：对端把 `categories` 改名成 `purposes` 的迁移
   **没推上来**，本盘代码仍读 `Categories` ⇒ 凡写该表的用例成片 500；更糟的是模板库从活库克隆结构，
   把缺口抄进每一轮测试库。表清单看着齐全（83 张全在），列形状已经分叉。

两条的共同结构＝「环境状态」与「本盘代码」谁都没有义务一致，而现行门禁只在跑测试时才发现。
本闸门把判据提前到**进环境就跑一次只读探针**（`scripts/bootstrap-dev.sh` 的 ②c 段），
并作为基线条目的**唯一权威源**——`tests/test_seeder_quality.py` 从这里取期望值，禁两处各写一份。

## 五条判据

| # | 判据 | 执法 |
|---|---|---|
| ① | 播种行数下界（`ROW_BASELINE` + `MEMBER_REMOVED_MIN` + 内置角色名 + 成员角色覆盖 + 全局审批流） | 缺即分叉 |
| ② | 表清单：canon `data.collections.yaml` 声明的集合必须都在库里；库里多出的表必须在 `INFRA_TABLES` 具名例外台账里（每条带理由） | 未登记的新表即分叉签名 |
| ③ | 列形状：canon 声明的每一列（含 `created_at`／`updated_at`）必须都在库里（写路径读不存在的列＝500，事故形态正是这个方向） | 缺列即分叉 |
| ④ | 枚举列值域：canon `data.enums.yaml` 登记的枚举列，库里出现的每个值都必须在值域内 | 库里有 canon 没登记的值＝契约与实况脱节 |
| ⑤ | 退役列名册：`RETIRED_COLUMNS` 点名的列（已用迁移删掉的）**不得出现在库里** | 删过的列回到库里＝复活签名 |

判据 ③ 不设审计列豁免。理由＝活库 `app` 与模板库 `app_template` 现查（2026-09-30）对 canon
声明的 73 张带 `created_at` 的表零缺列，「另册」今天遮蔽不了任何真缺口，留着只会让
「某表的审计列被刷掉」变成静默分叉；库里**多出**的列（框架列/生成列）本来就不判，不产生噪声——
多出方向里唯一需要点判的那一类（迁移已删的列复活）由判据 ⑤ 的具名名册承担，不在此开后门。

判据 ④ 补的是 ①②③ 共同够不到的那一层：**表在、列在、行数达标，值域照样能分叉**。
列是 `string` 而非 DB `ENUM`（见 `server/database/migrations/031_create_schedules_table.ts`
的 `table.string('status')`），所以库里写进 canon 没登记的值，MySQL 不会拦，而读侧的
`where('status', ...)` 与前端的状态文案会各自按自己的理解处理——它不报 500，只在筛选
与统计处静默漏行。首跑（2026-10-01，dev 活库 `app`；canon 现查 76 枚标量枚举列、剔带理由
例外后 inspect 75 列）即抓到一枚真缺口：
`schedules.status` 有 `published`，而 canon 只登记 `normal/swapped/cancelled`——生产写路径
（`services/schedule-write.ts` 的单条与整店发布）都在写它，属 canon 漏登而非脏数据。

判据 ⑤ 补的是 ③ 的**镜像盲区**：③ 只判 canon → 库 的缺失方向，库里多出的列一概不判（生成列/
框架列的噪声会把真分叉淹没）。代价就是「迁移删掉的列被刷回来」这一形态在 ①②③④ 下**全绿**——
表在、列不缺、值域不越界，而库里躺着一列 canon 已注明退役、代码只当派生数组用的镜像列。
首跑（2026-10-03，dev 活库 `app`）即命中一枚真复活：`task_instances.follower_ids`（192 号迁移
删列）在 `app` 与 `app_template` 双双在场；现查 `app.task_instances` 共 17 行、该列 **NULL 17/17**
（`COUNT(DISTINCT)=0`）⇒ 零信息量，纯结构分叉。台账侧可排除「192 被 rollback 后重跑」这一条通道
（`adonis_schema` 里 192 行完好：id=155 / batch=43，紧随其后的 id=156 是 124 号在 batch 44 的
空转登记，124 的台账守卫命中 157 故未补列）——来源不可考，而**克隆链会把这一次不可考固化成常态**：
模板库 `app_template` 由 `CREATE TABLE LIKE` 从源库逐表抄结构，而「模板落后」的判定只看
缺表/缺列/多余**表**，多余列不触发重建（`scripts/run-miniprogram-tests.sh` 的对账段），
于是源库一脏，每一轮测试库都跟着脏，且没人报红。本条判据的作用正是把这种「只能靠人手工现查」
的分叉变成进环境就跑一次的结论；判红后按名册理由走**一次性**幂等收敛，禁反复手工删列
（ALTER 的 MDL 会抽走他人套件正在用的表结构，是本机争用源之一）。
收敛的范围要说清：本闸只判 `DB_DATABASE` 指向的那个库，而 `app_template` 的脏列得**单独**收敛——
模板指纹 `computeHash()` 取的是文件（canon + `100_init` + seeder），不含活库形态，
源库清干净并不会自动触发模板重建（`server/database/seeder_lib/template_schema.ts` 的 `computeHash()`）。

## 只读与自伤防护

- 连接凭据取 `server/.env`（与 `scripts/bootstrap-dev.sh` 的 ②b 实连自证同口径，禁另立一套）。
- `DB_HOST` 不在本机回环白名单 → 判「无法自证」（退出码 2），**绝不向疑似远端/生产库发起探测**。
- 全程 SELECT，无 DDL / DML。
- 「探不到」与「有分叉」是两个结论：缺 `.env` / 缺驱动 / 库不可达一律退出码 2，
  让调用方跳过判定，而不是报一个不存在的失败让人去修。

用法：
  python3 tools/check_dev_db_baseline.py                     # 人读输出
  python3 tools/check_dev_db_baseline.py --json              # 机器消费
  python3 tools/check_dev_db_baseline.py --show-contract     # 只打印基线契约（不连库）
  python3 tools/check_dev_db_baseline.py --json | python3 tools/check_dev_db_baseline.py --automigrate-decision
                                                            # 判『本盘 migration:run 可否自动补齐』（不连库）

退出码：0=五判据全绿  1=检出分叉（调用方按「只报不修」处置，唯一例外见 `automigrate_decision`）  2=无法自证
`--automigrate-decision` 的退出码：0=已给出判定（YES 或 NO）  2=stdin 里的结论不可解析（调用方按不修处置）
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV_FILE = os.path.join(REPO_ROOT, "server", ".env")
COLLECTIONS_FILE = os.path.join(REPO_ROOT, "canon.d", "data.collections.yaml")
# 同一 data.collections 命名空间可由多份按份合并装配（canon.d/data.yaml 的 `!include_merge`）＝
#   业务域主份 ＋ 各拆分域份。各份都是**顶层扁平映射、集合名互不重名**，
#   故本探针按文本串接后 safe_load 一次即等于合并形态——不引 canon 的 pydantic 加载器，
#   免得这个「只对本机库做只读探测」的脚本被无关域的校验缺口带崩。
#   漏登记某一份 = 该域的表在库里建出后被判据②报「库里有但 canon 未登记」＝分叉红（假漂移）。
#   改为 **readdir 现扫**（凡 `data.*.collections.yaml` 都算），新增/下线域无需再改本脚本。
def _collections_files():
    d = os.path.join(REPO_ROOT, "canon.d")
    if not os.path.isdir(d):
        return (COLLECTIONS_FILE,)
    found = sorted(
        os.path.join(d, f)
        for f in os.listdir(d)
        if f.startswith("data.") and ".collections.yaml" in f
    )
    return tuple(found) or (COLLECTIONS_FILE,)
ENUMS_FILE = os.path.join(REPO_ROOT, "canon.d", "data.enums.yaml")


def read_collections_raw() -> str:
    """读全 collections 命名空间（存在的份才读；缺任一域份＝旧检出，仍按已存在的份判）。"""
    parts = []
    for path in _collections_files():
        if os.path.isfile(path):
            with open(path, encoding="utf-8") as fh:
                parts.append(fh.read())
    return "\n".join(parts)

LOCAL_DB_HOSTS = ("", "127.0.0.1", "localhost", "::1", "localhost.localdomain")

# 判据 ② 的具名例外台账：库里允许存在、canon 集合清单里没有的表。**每条必须带理由**，
# 新增例外要给理由，不给理由的裸表名一律判红（范式同 tools/check_phantom_columns.py 的白名单）。
INFRA_TABLES = {
    "adonis_schema": "AdonisJS 迁移账本表（npm run migration:run 自维护，非业务集合）",
    "adonis_schema_versions": "AdonisJS 迁移版本表（框架自带，同上）",
    "locks": "并发写护栏的运行时互斥原语（services/lib/concurrent-write-guard），不进业务集合清单",
}

# 判据 ① 的行数基线：真值来源 = server/database/seeders/BaselineSeeder.ts +
# ApprovalFlowSeeder.ts 的硬编码播种量。**本表是唯一权威源**，守卫测试从这里 import。
ROW_BASELINE = {
    # 基线刻意保持最小：一个测试租户即可跑通全部读侧与写侧链路。多租户判定的第二个租户
    #   由用例在运行时自建（隐式共用大基线会让用例之间的耦合不可查）。
    #   `approval_flows` 出基线（零注册业务类型 ⇒ 全局默认流程现查 0 行，见 APPROVAL_FLOW_TYPES）。
    "teams": 1,
    "members": 4,
    "platform_admins": 2,
    "users": 2,
    "roles": 5,
    "invitations": 1,
}

# members 里 status='removed' 的下界：基线含离职样本（软删读侧用例依赖它）。
# 被刷成 0 是「半量播种没收尾」最快的签名，故单列成判据而非埋在行数里。
MEMBER_REMOVED_MIN = 1

# 内置角色的 id→名称：下游 seeder/用例硬依赖 supervisor=4。
ROLE_NAMES = {1: "老板", 2: "店长", 3: "店员", 4: "系统管理员", 5: "注册用户"}
# 租户档三枚＋平台档一枚＋C 端档一枚；id 契约单源 server/app/auth/builtin-role-ids.ts。

# 成员行必须覆盖的租户档角色（slug 形态；库里按 role_id 指向 roles，判定走内置 id 反查）。
MEMBER_ROLES = {"owner", "manager", "staff"}
APPROVAL_FLOW_TYPES = set()  # 2026-11-04：审批三型与 stock 全下线，注册表零业务类型

# 判据 ④ 的具名例外台账：canon 登记了枚举、但**值面**不按 `data.enums.yaml` 判的列。
# 与 `INFRA_TABLES` 同一条纪律——每条必须带理由，无理由的裸列名一律判红。
ENUM_VALUE_EXEMPTIONS = {
    "roles.id": (
        "canon 枚举 role_builtin 登记的是符号名（role_builtin_owner 等），而库里存固定数值 id"
        "（预置角色 1/2/3/4，自定义角色走 genId('role')）——符号名与数值不是同一值域，"
        "数值面的契约由判据 ①b 的 ROLE_NAMES（id→名称逐一对账）承担，此处不重复判。"
    ),
}

# `ENUM_VALUE_EXEMPTIONS` 同一条纪律——每条必须带理由（写清「哪一号迁移删的、凭什么删、
# 复活通道在哪」），无理由的裸列名一律判红。列名 `表.列` 取物理列（snake_case）。
# 出表＝判红，不＝放行；修法是**一次性**幂等收敛（DDL 属写侧，须老板逐字授权），
# 禁反复手工删列——见本文件头判据 ⑤ 的论述。
RETIRED_COLUMNS = {
    "teams.owner_id": (
        "SaaS 账号模型删列：租户归属与角色单源 `members`（唯一键 openid+team_id），"
        "「谁是老板」判定改读 members.role_id 指向的内置 owner 档。结构重建走清库重建"
        "（`server/database/migrations/100_init_mysql_schema.ts` 单文件基线），不另开增量迁移。"
    ),
    "users.primary_team_id": (
        "SaaS 账号模型删列：`users` 现指 C 端用户，无租户归属；B 端身份的租户绑定在 "
        "`members.team_id`。同上，结构由 100 号基线迁移直出。"
    ),
    "task_instances.follower_ids": (
        "192 号迁移退役的关注名单镜像列（老板 2026-10-01 逐字「甲：直接授权删列」；权威源单点化＝"
        "`entity_follows` 的 `source='manual'` 且 `revoked_at IS NULL` 生效行，canon "
        "`data.collections.yaml` 的 task_instances 段已注明「关注名单不在本表」）。"
        "复活有两条通道：① 192 的 `down()` 在 rollback 时按实测形态补回空列；"
        "② 源库脏列经 `app_template` 的 `CREATE TABLE LIKE` 克隆链固化进每一轮测试库（模板落后判定"
        "只看缺表/缺列/多余表，多余列不触发重建）。"
        "现值面零信息量（2026-10-03 现查 `app.task_instances` 17 行全 NULL），故判红只指向结构收敛，"
        "不指向数据回填；出网的 `follower_ids` 键由 `attachFollowers` 从权威表派生，与本物理列无关，"
        "删列不动契约。"
    ),
}

# DISTINCT 出来是整串 JSON 而非枚举成员，按标量值域判必假红。
ENUM_SCALAR_TYPES = ("string", "string?", "integer")

# ── YAML 解析：加载器 ＋ 单进程内容寻址缓存（第五效率批 ，两处纯性能、不改判据）──
# 成本形态（cProfile 实测）：每次 `evaluate()` 付 **3 次全量解析**（canon_collections 一次
# collections ＋ canon_enum_fields 各一次 collections/enums），而守卫的「十种分叉形态逐个注入」
# 用例把 evaluate 跑 10 次 ⇒ 该文件 39 次解析、cumtime 9.78s/10.76s ＝ **91% 时间在 YAML 扫描器里**。
# ① 加载器 `yaml.safe_load`（纯 Python）→ `CSafeLoader`（libyaml，缺件自动回落）——
#   与 `canon.d` 装配侧 `_IncludeLoader` 同口径（效率审计台账 §9.11 第 1 项，该处实测 6.9×）；
#   等价性由 `tests/test_dev_db_baseline.py::test_yaml_loader_and_cache_are_transparent` 逐字节对拍。
# ② 缓存 key ＝ **YAML 文本本身**：内容改一个字节即换 key，结构上不存在「改了 canon 还吃旧解析」
#   的陈旧判据面（台账 §2.3「恒绿假守卫」）；绕过通路留给守卫自证。
# 返回的文档对象会被同一进程内的多次判据共用 ⇒ 本文件的判据函数一律**只读**消费
_YAML_CACHE: dict = {}
_YAML_CACHE_ENABLED = True
_YAML_CACHE_CAP = 32


def _load_doc(raw_yaml_text: str):
    """解析一份 YAML 文档（安全加载器，无自定义 tag），按文本内容缓存。"""
    import yaml  # 延迟 import：--show-contract 不需要 pyyaml

    if _YAML_CACHE_ENABLED:
        hit = _YAML_CACHE.get(raw_yaml_text)
        if hit is not None:
            return hit
    loader = getattr(yaml, "CSafeLoader", None) or yaml.SafeLoader
    doc = yaml.load(raw_yaml_text, Loader=loader) or {}
    if _YAML_CACHE_ENABLED:
        if len(_YAML_CACHE) >= _YAML_CACHE_CAP:
            _YAML_CACHE.clear()
        _YAML_CACHE[raw_yaml_text] = doc
    return doc


def canon_collections(raw_yaml_text: str) -> dict:
    """解析 canon 集合清单：集合名 → 该集合声明的物理列名集合。

    canon 里的点号字段名（如 `settings.inventory_public`）是 JSON 子键的登记写法，
    其物理列是**拍平形态**（`settings_inventory_public`，活库实测即此形）。只收拍平形态：
    两个形态都收会让本闸把「点号写法」当成缺列，报出永远修不掉的分叉。
    """
    doc = _load_doc(raw_yaml_text)
    out: dict = {}
    for name, body in doc.items():
        if not isinstance(body, dict) or "fields" not in body:
            continue
        cols: set = set()
        for field in body.get("fields") or []:
            raw = field.get("name") if isinstance(field, dict) else None
            if not raw:
                continue
            cols.add(str(raw).replace(".", "_"))
        out[str(name)] = cols
    return out


def canon_enum_fields(collections_raw: str, enums_raw: str) -> tuple:
    """判据 ④ 的参照面：canon 声明的标量枚举列 → 允许值集合。

    返回 `(allowed, unresolvable)`：
    - `allowed`：`表.列`（列取拍平形态，与 `canon_collections` 同口径）→ 允许值字符串集合。
    - `unresolvable`：字段写了 `enum: <名字>` 但 `data.enums.yaml` 里没有该枚举的列。
      这类**不能静默跳过**——跳过等于该列一直免检，而契约断链本身就是分叉，故回传给判据 ④ 报红。

    数组类字段（`array` / `string[]` / `number[]`，见 `ENUM_SCALAR_TYPES`）不收：它们存的是
    JSON 列表，库里 DISTINCT 出来是整串 JSON 而非枚举成员，按标量值域判必假红。
    """
    col_doc = _load_doc(collections_raw)
    enum_doc = _load_doc(enums_raw)
    allowed: dict = {}
    unresolvable: list = []
    for table, body in col_doc.items():
        if not isinstance(body, dict):
            continue
        for field in body.get("fields") or []:
            if not isinstance(field, dict) or not field.get("enum"):
                continue
            if str(field.get("type")) not in ENUM_SCALAR_TYPES:
                continue
            key = "%s.%s" % (table, str(field["name"]).replace(".", "_"))
            spec = enum_doc.get(str(field["enum"]))
            if not isinstance(spec, dict) or "values" not in spec:
                unresolvable.append("%s（枚举 %s 在 data.enums.yaml 未登记）" % (key, field["enum"]))
                continue
            allowed[key] = {str(v["value"]) for v in spec["values"] if isinstance(v, dict) and "value" in v}
    return allowed, sorted(unresolvable)


def check_enum_values(
    declared: dict, live_values: dict, exemptions: dict, unresolvable: list
) -> list:
    """判据 ④：返回「库里出现了 canon 未登记的值」清单。

    只判 库 → canon 的越界方向（同判据 ③ 的取向）：canon 登记了而库里暂时没出现的值**不判**
    ——那是「播种/用例还没覆盖到」，不是分叉，判红只会逼人往库里灌无意义数据。
    """
    gaps = list(unresolvable)
    for key in sorted(declared):
        if key in exemptions:
            continue
        values = live_values.get(key)
        if values is None:
            continue  # 表不在库里由判据 ② 报，不在此重复计数
        for v in sorted(values - declared[key]):
            gaps.append("%s 值域越界 %r（canon 枚举未登记该值）" % (key, v))
    return gaps


def check_row_baseline(counts: dict, baseline: dict, removed_count: int, removed_min: int) -> list:
    """判据 ①（行数面）：返回缺口描述清单，空清单＝达标。"""
    gaps = []
    for table, expect in baseline.items():
        actual = counts.get(table)
        if actual is None:
            gaps.append("%s 行数取不到（表不在库里）" % table)
        elif actual < expect:
            gaps.append("%s 行数 %d < 基线 %d" % (table, actual, expect))
    if removed_count < removed_min:
        gaps.append("team_members removed=%d < 基线 %d" % (removed_count, removed_min))
    return gaps


def check_role_names(roles: list, expected: dict) -> list:
    """判据 ①b（角色面）：`roles` 的 id→name 必须与契约逐一对上。

    独立成条而非并入行数：`baseline.ts` 硬编码 `supervisor = 4`，行数达标而名称/id 错位
    （例如对端把 4 改名）同样是分叉，且比行数更难查——它不报 500，只在权限判定处静默走偏。
    """
    gaps = []
    seen = {}
    for rid, name in roles:
        seen[int(rid)] = name
    for rid, name in sorted(expected.items()):
        if rid not in seen:
            gaps.append("roles 缺 id=%d（%s）" % (rid, name))
        elif seen[rid] != name:
            gaps.append("roles id=%d 名称 %r != 契约 %r" % (rid, seen[rid], name))
    for rid in sorted(set(seen) - set(expected)):
        gaps.append("roles 多出未登记 id=%d（%s）" % (rid, seen[rid]))
    return gaps


def check_table_inventory(collections: set, live_tables: set, infra: dict) -> tuple:
    """判据 ②：返回 (canon 声明但库里没有的表, 库里有但 canon 未登记且不在例外台账的表)。"""
    missing = sorted(collections - live_tables)
    unregistered = sorted(t for t in (live_tables - collections) if t not in infra)
    return missing, unregistered


def check_column_shape(canon_cols: dict, live_cols: dict) -> list:
    """判据 ③：返回「canon 声明的列在库里缺失」的 `表.列` 清单（含 `created_at`／`updated_at`）。

    只判 canon → 库 的缺失方向（写路径读不存在的列即 500，正是事故形态）；库里多出的列
    由判据 ② 的例外台账兜，本函数不判——生成列/框架列噪声会把真分叉淹没。

    审计列不设豁免：活库 `app` 与模板库 `app_template` 现查（2026-09-30）对 canon 声明的
    73 张带 `created_at` 的表**零缺列**，所以「另册口径」今天遮蔽不了任何真缺口，留着只会
    让「谁把某表的审计列刷掉了」变成静默分叉。
    """
    gaps = []
    for table, cols in sorted(canon_cols.items()):
        if table not in live_cols:
            continue  # 整表缺失由判据 ② 报，不在此重复计数
        gaps.extend("%s.%s" % (table, c) for c in sorted(cols - live_cols[table]))
    return gaps


def check_retired_columns(live_cols: dict, retired: dict) -> list:
    """判据 ⑤：返回「已退役的列在库里复活」的 `表.列` 清单。

    与判据 ③ 反向、且不并入 ③：③ 参照 canon 声明面（缺列），本条参照**退役名册**（多列）。
    两者混在一个函数里会让「canon 未声明的多余列」全部变成红（框架列/生成列噪声淹没真分叉），
    正是 ③ 当初只判缺失方向的理由。

    表整体不在库里即跳过——那是判据 ② 的活，在此重复报会双计。
    """
    out = []
    for key in sorted(retired):
        table, column = key.split(".", 1)
        if table in live_cols and column in live_cols[table]:
            out.append(key)
    return out


def check_contract_shape(contract: dict) -> list:
    """基线契约自身的完整性（不连库也能跑）：三张具名台账必须条条带理由。"""
    bad = []
    if not contract.get("member_removed_min"):
        bad.append("member_removed_min 缺失或被置 0")
    for k, v in (contract.get("infra_tables") or {}).items():
        if not str(v).strip():
            bad.append("infra_tables 例外 %s 未写理由" % k)
    for k, v in (contract.get("enum_value_exemptions") or {}).items():
        if not str(v).strip():
            bad.append("enum_value_exemptions 例外 %s 未写理由" % k)
    for k, v in (contract.get("retired_columns") or {}).items():
        if not str(v).strip():
            bad.append("retired_columns 名册 %s 未写理由" % k)
        elif "." not in k:
            bad.append("retired_columns 名册 %s 未写成 `表.列` 形态" % k)
    for k, v in (contract.get("role_names") or {}).items():
        if not str(v).strip():
            bad.append("role_names id=%s 名称为空" % k)
    return bad


def evaluate(probe: dict, collections_raw: str, enums_raw: str) -> dict:
    """把探针现值跑完五条判据，返回结构化结论（纯函数，CLI 与守卫共用同一实现）。"""
    canon_cols = canon_collections(collections_raw)
    declared_enums, unresolvable = canon_enum_fields(collections_raw, enums_raw)
    missing_tables, unregistered = check_table_inventory(set(canon_cols), probe["tables"], INFRA_TABLES)
    return {
        "database": probe["database"],
        "row_gaps": check_row_baseline(
            probe["counts"], ROW_BASELINE, probe["member_removed"], MEMBER_REMOVED_MIN
        ),
        "missing_tables": missing_tables,
        "unregistered_tables": unregistered,
        "column_gaps": check_column_shape(canon_cols, probe["columns"]),
        "retired_column_gaps": check_retired_columns(probe["columns"], RETIRED_COLUMNS),
        "enum_value_gaps": check_enum_values(
            declared_enums, probe["enum_values"], ENUM_VALUE_EXEMPTIONS, unresolvable
        ),
        "role_gaps": check_role_names(probe["roles"], ROLE_NAMES),
        #  审批三型全下线后登记集为空：判据改为「库内审批类型必须与登记集相等」，
        # 否则空集差集恒空 ⇒ 闸门空转（任何残留 leave/expense/swap 行都查不出来）。
        "flow_gaps": sorted(APPROVAL_FLOW_TYPES.symmetric_difference(probe["flow_types"])),
        "member_role_gaps": sorted(MEMBER_ROLES - probe["member_roles"]),
    }


GAP_KEYS = (
    "row_gaps",
    "missing_tables",
    "unregistered_tables",
    "column_gaps",
    "retired_column_gaps",
    "enum_value_gaps",
    "role_gaps",
    "flow_gaps",
    "member_role_gaps",
)


def verdict_ok(verdict: dict) -> bool:
    # 用 `verdict[k]` 而非 `.get(k)`：GAP_KEYS 加一条而 evaluate 漏接线时，本函数必须炸给
    # 人看，不能把「新判据静默免检」当成绿。
    return not any(verdict[k] for k in GAP_KEYS)


def automigrate_decision(verdict: dict) -> tuple:
    """判「本盘迁移能否安全地把活库补齐」——放行即 `scripts/bootstrap-dev.sh` 可自动跑 `migration:run`。

    返回 `(放行与否, 一句话理由)`。纯函数：不连库、不重复实现任何比对，判据全部取自
    `evaluate()` 的结论，因此 CLI 文本模式、②c 段、守卫用例三条消费的是同一份判定。

    放行要同时满足三条：
      1. 缺口方向＝本盘有、库里没有（`missing_tables` 或 `column_gaps` 非空）。这是 `migration:run`
         唯一修得了的方向，它只补 canon/本盘迁移声明的表与列。
      2. 库里没有「本盘没声明的表」（`unregistered_tables` 为空）。非空＝活库被未推送分支刷过的
         痕迹，此时再叠本盘迁移＝两套迁移混进同一台共享库，现场比原来更难查。
      3. 没有退役列复活（`retired_column_gaps` 为空）。那是 DDL 写侧收敛，须老板逐字授权。

    其余分叉（播种行数／内置角色名／成员角色覆盖／审批流类型／枚举值域）一律不在本函数放行面内——
    `migration:run` 修不了它们，照旧由 ②c 段只报不修。
    """
    for k in GAP_KEYS:
        if verdict[k] is None:
            raise KeyError("verdict 缺键 %s——automigrate_decision 的判定面必须以 GAP_KEYS 为准" % k)
    behind = bool(verdict["missing_tables"] or verdict["column_gaps"])
    if not behind:
        return (False, "库不落后于本盘迁移声明（缺表 %d、缺列 %d），migration:run 无事可做"
                % (len(verdict["missing_tables"]), len(verdict["column_gaps"])))
    if verdict["unregistered_tables"]:
        return (False, "库里还有本盘未声明的表 %d 枚（%s）＝疑似被未推送分支刷过的现场，"
                       "禁在此叠本盘迁移" % (len(verdict["unregistered_tables"]),
                                           ", ".join(verdict["unregistered_tables"][:3])))
    if verdict["retired_column_gaps"]:
        return (False, "有退役列在库里复活 %d 枚（%s）＝DDL 写侧缺口，须老板逐字授权后才动"
                % (len(verdict["retired_column_gaps"]), ", ".join(verdict["retired_column_gaps"][:3])))
    return (True, "纯落后形态（缺表 %d、缺列 %d，无未登记表、无退役列复活）→ 本盘 migration:run 可补齐"
            % (len(verdict["missing_tables"]), len(verdict["column_gaps"])))


def render(verdict: dict) -> str:
    if verdict_ok(verdict):
        return "活库 `%s` 基线达标（播种行数 × 表清单 × 列形状 × 枚举值域 × 退役列五判据全绿）" % verdict["database"]
    labels = (
        ("row_gaps", "播种行数"),
        ("missing_tables", "canon 声明但库里没有的表"),
        ("unregistered_tables", "库里有但 canon 未登记（也不在例外台账）"),
        ("column_gaps", "canon 声明但库里没有的业务列"),
        ("retired_column_gaps", "已退役却在库里复活的列"),
        ("enum_value_gaps", "枚举列值域"),
        ("role_gaps", "内置角色 id/名称"),
        ("flow_gaps", "全局默认审批流"),
        ("member_role_gaps", "成员角色覆盖"),
    )
    lines = ["活库 `%s` 基线分叉：" % verdict["database"]]
    for key, label in labels:
        for item in verdict[key]:
            lines.append("  - %s：%s" % (label, item))
    return "\n".join(lines)


def read_env_value(env_path: str, key: str) -> str:
    """从 `server/.env` 取一个键（无依赖的 KEY=VALUE 解析，去首尾引号）。"""
    if not os.path.isfile(env_path):
        return ""
    with open(env_path, encoding="utf-8") as fh:
        for line in fh:
            m = re.match(r"^\s*%s\s*=\s*(.*)$" % re.escape(key), line)
            if m:
                return m.group(1).strip().strip('"').strip("'")
    return ""


def probe_live_db(env_path: str, enum_columns: dict) -> dict:
    """只读探针：连本机开发库取回表清单 / 列形状 / 播种行数 / 角色与审批流 / 枚举列值域现值。

    `enum_columns`＝判据 ④ 要 inspect 的列（`表.列` → `(表, 列)`，由调用方从 canon 解析并
    剔掉例外台账里的列）。列不在库里即跳过——那是判据 ③ 的活，在此重复报会双计。

    连不上或驱动缺失一律抛 RuntimeError，由 `main` 归到退出码 2（无法自证 ≠ 漂移）。
    """
    db_name = read_env_value(env_path, "DB_DATABASE")
    if not db_name:
        raise RuntimeError("server/.env 缺 DB_DATABASE")
    try:
        import pymysql
    except ImportError:
        raise RuntimeError("当前 python 解释器无 pymysql（带 pymysql 的解释器重跑即可自证）")
    conn = pymysql.connect(
        host=read_env_value(env_path, "DB_HOST") or "127.0.0.1",
        port=int(read_env_value(env_path, "DB_PORT") or 3306),
        user=read_env_value(env_path, "DB_USER"),
        password=read_env_value(env_path, "DB_PASSWORD"),
        database=db_name,
        charset="utf8mb4",
        read_timeout=10,
    )
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT table_name FROM information_schema.tables WHERE table_schema=%s", (db_name,)
            )
            tables = {r[0] for r in cur.fetchall()}
            cur.execute(
                "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema=%s",
                (db_name,),
            )
            cols: dict = {}
            for t, c in cur.fetchall():
                cols.setdefault(t, set()).add(c)
            counts = {}
            for table in ROW_BASELINE:
                if table in tables:
                    cur.execute("SELECT COUNT(*) FROM `%s`" % table)
                    counts[table] = int(cur.fetchone()[0])
            removed, roles, flows, members = 0, [], set(), set()
            if "team_members" in tables:
                cur.execute("SELECT COUNT(*) FROM team_members WHERE status='removed'")
                removed = int(cur.fetchone()[0])
                cur.execute("SELECT DISTINCT role FROM team_members")
                members = {r[0] for r in cur.fetchall()}
            if "roles" in tables:
                cur.execute("SELECT id, name FROM roles ORDER BY id")
                roles = [(r[0], r[1]) for r in cur.fetchall()]
            if "approval_flows" in tables:
                cur.execute(
                    "SELECT business_type FROM approval_flows WHERE team_id IS NULL AND is_active = 1"
                )
                flows = {r[0] for r in cur.fetchall()}
            enum_values: dict = {}
            for key, (table, column) in enum_columns.items():
                if table not in tables or column not in cols.get(table, set()):
                    continue
                # 标识符只来自 canon 且全部反引号包裹；非白名单字符直接不探——值域判据不值得开标识符拼接面
                if not re.fullmatch(r"[A-Za-z0-9_]+", table) or not re.fullmatch(r"[A-Za-z0-9_]+", column):
                    continue
                cur.execute(
                    "SELECT DISTINCT `%s` FROM `%s` WHERE `%s` IS NOT NULL" % (column, table, column)
                )
                enum_values[key] = {str(r[0]) for r in cur.fetchall()}
    finally:
        conn.close()
    return {
        "database": db_name,
        "tables": tables,
        "columns": cols,
        "counts": counts,
        "member_removed": removed,
        "roles": roles,
        "flow_types": flows,
        "member_roles": members,
        "enum_values": enum_values,
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="check_dev_db_baseline.py")
    ap.add_argument("--json", action="store_true", help="输出结构化结论（bootstrap-dev.sh 消费）")
    ap.add_argument("--show-contract", action="store_true", help="只打印基线契约，不连库")
    ap.add_argument("--automigrate-decision", action="store_true",
                    help="从 stdin 读一份 --json 结论，打印 YES|NO ＋理由，判『本盘 migration:run 可否自动补齐』（不连库）")
    ns = ap.parse_args(argv)

    if ns.automigrate_decision:
        # 只吃上游 `--json` 的现成结论：本分支绝不连库，免得「判能不能修」这件事本身又依赖一次探测。
        try:
            _v = json.load(sys.stdin)
            _allow, _why = automigrate_decision(_v)
        except Exception as exc:
            print("NO verdict 不可解析（%s）→ 按不修处置" % exc, file=sys.stderr)
            return 2
        print("%s %s" % ("YES" if _allow else "NO", _why))
        return 0

    if ns.show_contract:
        print(json.dumps(
            {
                "row_baseline": ROW_BASELINE,
                "member_removed_min": MEMBER_REMOVED_MIN,
                "infra_tables": INFRA_TABLES,
                "enum_value_exemptions": ENUM_VALUE_EXEMPTIONS,
                "retired_columns": RETIRED_COLUMNS,
                "enum_scalar_types": list(ENUM_SCALAR_TYPES),
                "role_names": ROLE_NAMES,
                "member_roles": sorted(MEMBER_ROLES),
                "flow_types": sorted(APPROVAL_FLOW_TYPES),
            },
            ensure_ascii=False,
            indent=2,
        ))
        return 0

    if not os.path.isfile(ENV_FILE):
        print("无法自证：server/.env 不存在（先跑 bash scripts/bootstrap-dev.sh）", file=sys.stderr)
        return 2
    host = read_env_value(ENV_FILE, "DB_HOST")
    if host not in LOCAL_DB_HOSTS:
        print("跳过：DB_HOST=%s 非本机回环，不对疑似远端/生产库发起探测" % host, file=sys.stderr)
        return 2
    try:
        collections_raw = read_collections_raw()
        with open(ENUMS_FILE, encoding="utf-8") as fh:
            enums_raw = fh.read()
        declared = canon_enum_fields(collections_raw, enums_raw)[0]
        enum_columns = {}
        for key in declared:
            if key in ENUM_VALUE_EXEMPTIONS:
                continue
            table, column = key.split(".", 1)
            enum_columns[key] = (table, column)
        probe = probe_live_db(ENV_FILE, enum_columns)
        verdict = evaluate(probe, collections_raw, enums_raw)
    except Exception as exc:
        print("无法自证：%s" % exc, file=sys.stderr)
        return 2
    print(json.dumps(verdict, ensure_ascii=False) if ns.json else render(verdict))
    return 0 if verdict_ok(verdict) else 1


if __name__ == "__main__":
    sys.exit(main())
