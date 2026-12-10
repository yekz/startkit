#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""tests/test_contract_baseline.py — 契约层验收基线件 + 现查工具漂移/棘轮闸的守卫。

钉住九件事：
  1) 基线件 canon.d/contract.yaml 存在、各数值键齐（①／②a 旧口径对照／②b 三值／③ 分子分母／④甲）、值为非负整数；
  2) `--ratchet` 对当前树 exit 0（棘轮：现查不比基线差）、`--check` 只给 0/1 两态（精确对账属手工命令）；
  3) 非空现证：临时样本树喂同一入口，`--check` 真的 exit 1 且点名「文件:行」；
  4) `--write` 幂等：连跑两次产物逐字节一致，且写出的数值 = 对样本树现查的预期值；
  5) ②b（真裸模型面）两式互斥且退步判红、②a（旧口径）退出棘轮、判据源（发射产物）缺失/零条目一律 rc=2；
  6) ②b 第二式＝结构识别（键集 ⊇ 模型列集判全列镜像，面名不参与）：真裁剪的 `*RowDTO` 洗白、
     不带该名的镜像与匹配不到模型的名保守判红，两个取数源（DTO 产物/模型面）缺失一律 rc=2；
  7) ③ 分子＝真接线（产物 out 引用 Transformer 层导出类型），落籍与否不参与判定：
     落籍但内联 out 的域不计、未落籍但 out 已过 Transformer 的域照计；注释/字符串里的假导出面不得进分子；
     判据源（transformers 目录）缺失或零导出类型一律 rc=2。
  8) ②b 两枚诊断式（未落籍面裸腿／值域逃逸）只 --list 可见、不进基线数值键、不判红。

判据/取数口径单源在 tools/gen_contract_baseline.py 头注，本文件不复制口径细节（单一权威源）。
"""

from __future__ import annotations

import re
import shutil
import subprocess
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "gen_contract_baseline.py"
BASELINE = ROOT / "canon.d" / "contract.yaml"
GEN = ROOT / "server" / "scripts" / "gen_action_types.ts"
SERVER = ROOT / "server"
METRIC_KEYS = ("bypassSites", "implicitBareFaces", "bareOutFaces", "bareOutUnknownFaces",
               "bareOutRowProjectionFaces", "transformerDomainsWired", "transformerDomainsTotal",
               "unregisteredTransformerFaces")


def _run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(TOOL), *args],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )


# ---------- fixture 样本树（--root 替代树，不碰真实仓） ----------

# ②b 样本树覆盖四种结构读法（判据＝DTO 顶层键集 ⊇ 模型列集；面名不参与判定）：
#   gamma.three  ItemsRowDTO        全列出网 → 红
#   delta.four   ItemCardRowDTO     真裁 3 列 → 不判红（面名带 RowDTO 也不误计＝原面名匹配的假红侧）
#   epsilon.five OrderDTO           不带 RowDTO 名但全列出网 → 红（原面名匹配的漏抓侧）
#   zeta.six     LegacyRowDTO       单数名匹配不到模型、无法证明裁剪 → 保守判红
#   eta.seven    无 DTO 引用＋宽值 `Record<string, unknown>` → ②b 不判红，但进两枚诊断式名册
REGISTRY_TS = """\
export const ACTION_META: Record<string, { auth: string[] }> = {
  'alpha.one': { auth: [] },
  'beta.two': { auth: ['user'] },
  'gamma.three': { auth: ['owner'] },
  'delta.four': { auth: [] },
  'epsilon.five': { auth: [] },
  'zeta.six': { auth: [] },
  'eta.seven': { auth: [] },
};
"""

GEN_TYPES_TS = """\
const EXACT_OUT_TYPES: Record<string, string> = {
  'alpha.one': '{ x: TrimmedDTO; ghost: LegacyRowDTO }',
};
export default EXACT_OUT_TYPES;
"""

# ④ 覆盖面漂移样本树。四行各钉一头（判据＝与生成器 Step 3b 同一视野：只扫 controllers 顶层、跳过 `Api*`、
# 只认 `XTransformer.item|collection`、**读原文不涂白注释**）：
#   PurposeTransformer.item   → Purpose.ts 存在、PurposeDTO 未落籍 ⇒ ④甲 记一枚
#   TrimmedTransformer.item   → 该 DTO 已在表值里 ⇒ 不记（④甲 的反证：登记过就不算面）
#   GhostTransformer.item     → 写在**注释**里，但生成器同样读得到 ⇒ 照记（绊线：镜像若自行涂白就和判据源分家）
#   AbsentTransformer.item    → transformers/Absent.ts 不存在 ⇒ 跳过（无独立 DTO 面，两侧同口径）
# LegacyRowDTO 只在表值里出现、控制器没用它 ⇒ ④乙 名册恰好这一枚（只诊断、不入基线）。
CONTROLLERS_TS = """\
export default class SampleController {
  async list(ctx: HttpContext) {
    return ctx.response.json({ data: PurposeTransformer.item(row) })
  }

  async detail(ctx: HttpContext) {
    return ctx.response.json({ data: TrimmedTransformer.item(row) })
  }

  // GhostTransformer.item(row) — 注释里的形态，生成器与本镜像都看得见，故照样计面
  async other(ctx: HttpContext) {
    return ctx.response.json({ data: AbsentTransformer.collection(rows) })
  }
}
"""

# `Api*` 前缀文件必须整支跳过（生成器同口径）：里面放一枚**别家** Transformer 的调用，
# 若被计入则 ④甲 名册多一面（Purpose 那枚同名、加不出差异，故这里刻意用不同名）。
API_CONTROLLER_TS = """\
export default class ApiSampleController {
  async any(ctx: HttpContext) {
    return ctx.response.json({ data: ApiOnlyTransformer.item(row) })
  }
}
"""

# ②b 取数源＝发射产物样本：alpha 有精确 out（不判裸）／beta 无 override（⇒ 基底 unknown）／余下走结构判据
# ③ 真接线侧的四种读法：alpha 落籍但内联 out（不计分子）／gamma·delta 引 Transformer 导出面（计）／
#   epsilon·zeta 引的面不在本层（不计）／eta 只引注释里的假面（绊线，见 TRANSFORMERS_TS）
CONTRACT_DTS = """\
export interface ActionContractEntry {
  in: Record<string, unknown>
  out: unknown
}

export interface ActionContract {
  'alpha.one': ActionContractEntry & { out: { x: number } }
  'beta.two': ActionContractEntry
  'gamma.three': ActionContractEntry & { out: { rows: ItemsRowDTO[] } }
  'delta.four': ActionContractEntry & { out: { rows: ItemCardRowDTO[] } }
  'epsilon.five': ActionContractEntry & { out: { rows: OrderDTO[] } }
  'zeta.six': ActionContractEntry & { out: { rows: LegacyRowDTO[] } }
  'eta.seven': ActionContractEntry & { out: { rows: string[]; extra: Record<string, unknown>; ghost: GhostDTO } }
}
"""

# ③ 真接线判据的符号源样本＝Transformer 层的导出类型名（真实仓由 server/app/transformers/*.ts 提供）。
# 只有 ItemsRowDTO／ItemCardRowDTO 算本层导出 ⇒ 分子只含 gamma/delta 两域：
#   alpha 落籍却内联 out（旧口径的假阳侧）、epsilon/zeta 引的面不在本层（真未接线）、eta 只引 GhostDTO。
# GhostDTO 故意写成模板字符串里的示例源码＝绊线：涂白器一旦失效，它会被当成真导出面，
# eta 域混进分子（transformerDomainsWired 变 3），下面的 EXPECT 与 --check 当场抓到。
TRANSFORMERS_TS = """\
import { BaseModel } from '@adonisjs/lucid/orm'

export interface ItemsRowDTO {
  id: number
  team_id: number
}

export interface ItemCardRowDTO {
  id: number
}

export const SAMPLE_SOURCE = `
export interface GhostDTO { id: number }
`

export default class ItemTransformer extends BaseModel {}
"""

# ②b 结构判据的键集源＝DTO 产物样本（真实产物由 server/scripts/gen_action_types.ts 生成）
DTOS_DTS = """\
export interface ItemsRowDTO {
  id: number
  team_id: number
  name: string
  photo_urls: string[]
  is_active: boolean
  created_at: string
}

export interface ItemCardRowDTO {
  id: number
  name: string
  created_at: string
}

export interface OrderDTO {
  id: number
  team_no: string
  amount: number
  remark: string
}

export interface LegacyRowDTO {
  id: number
}
"""

# ②b 结构判据的列集源＝模型样本（键＝文件名，工具按文件名 stem 登记类名）。
# 关系声明必须与 `@column` 分家：DTO 天然不带关系键，把 `declare public comments` 误计成列，
# 会让真投影面被读成「已裁剪」而洗白。
MODELS_TS = {
    "Items.ts": """\
import { BaseModel, column, hasMany } from '@adonisjs/lucid/orm'

export default class Items extends BaseModel {
  @column({ isPrimary: true })
  declare public id: number

  @column()
  declare public team_id: number

  @column()
  declare public name: string

  @column()
  declare public photo_urls: string[] | null

  @column()
  declare public is_active: boolean

  @column.dateTime({ autoCreate: true })
  declare public created_at: string

  @hasMany(() => Items)
  declare public comments: unknown
}
""",
    "Orders.ts": """\
import { BaseModel, column } from '@adonisjs/lucid/orm'

export default class Orders extends BaseModel {
  @column({ isPrimary: true })
  declare public id: number

  @column()
  declare public team_no: string

  @column()
  declare public amount: number
}
""",
}

BAD_SERVICE_TS = """\
export async function list(ctx: HttpContext) {
  const data = ctx.request.body() as Record<string, any>
  const rows = await Model.query().exec()
  const merged = rows.map((r) => ({ ...r.toJSON(), flag: true }))
  return ctx.response.json({ code: 0, msg: 'ok', data: rows })
}

export async function update(ctx: HttpContext) {
  const before = ctx.request.body() as Record<string, any>
  await audit(actor, 'x.y', 't', 1, before, null)
  return { code: 0 }
}
"""

# audit 快照豁免的形状边界：多行 `audit(` 的 after 快照对象字面量常独占一个 `{` 行——
# 该 `{` 不是语句边界（否则快照被误计成出网旁路）；而控制流（`if (…) {`）的 `{` 是真边界，
# 其块内的 `.toJSON()` 出网必须仍被计数。本文件两行各钉一头。
AUDIT_SNAPSHOT_TS = """\
export async function leaveMember(member: Model, response: Response) {
  const before = member.toJSON()
  if (before.status !== 'active') {
    response.json({ code: 0, msg: 'ok', data: { snap: member.toJSON() } })
  }
  await audit(
    { user_id: 1 },
    'member.leave',
    'team_members',
    7,
    before,
    {
      ...member.toJSON(), grants_revoked: 2,
    },
  )
}
"""

# 样本树预期（逐行核）：入参旁路 2（audit 豁免只作用 toJSON 行，`const before = ...body()` 仍算旁路）；
# toJSON 出网 2（AUDIT_SNAPSHOT_TS 的 if 块内那处；同文件的多行 audit 快照按豁免不计数）；
# data: rows 1；audit( 行不含命中形态不计数。样本模型文件（server/app/models）不含任一命中形态。
EXPECT = {
    "bypassSites": 5,      # 2 入参 + 2 toJSON 出网 + 1 data:rows
    "implicitBareFaces": 6,  # 7 登记 action − 1 落籍（②a 旧口径，只作对照）
    "bareOutFaces": 4,       # ②b：beta（基底 unknown）+ gamma/epsilon/zeta（结构判据全列镜像）
    "bareOutUnknownFaces": 1,
    "bareOutRowProjectionFaces": 3,
    "transformerDomainsWired": 2,  # ③ 真接线：gamma＋delta（alpha 内联／eta 只引注释假面）
    "transformerDomainsTotal": 7,  # alpha/beta/gamma/delta/epsilon/zeta/eta
    "unregisteredTransformerFaces": 2,  # ④甲：Purpose（真未落籍）＋Ghost（注释里的形态，与生成器同视野）
}


def _fixture(tmp_path: Path, baseline_values: dict[str, int], *, artifact: str | None = CONTRACT_DTS,
             dtos: str | None = DTOS_DTS, models: bool = True,
             transformers: str | None = TRANSFORMERS_TS,
             gen_types: str | None = GEN_TYPES_TS, slot: str = "") -> Path:
    # slot 让同一 tmp_path 能装下两棵样本树（棘轮方向用例要并排比「基线记少」与「记多」两轮）
    tmp_path = tmp_path / slot if slot else tmp_path
    (tmp_path / "server" / "app" / "api").mkdir(parents=True, exist_ok=True)
    (tmp_path / "server" / "app" / "services").mkdir(parents=True, exist_ok=True)
    (tmp_path / "server" / "scripts").mkdir(parents=True, exist_ok=True)
    (tmp_path / "server" / "app" / "api" / "registry.ts").write_text(REGISTRY_TS, encoding="utf-8")
    if gen_types is not None:
        (tmp_path / "server" / "scripts" / "gen_action_types.ts").write_text(gen_types, encoding="utf-8")
    (tmp_path / "server" / "app" / "services" / "BadService.ts").write_text(BAD_SERVICE_TS, encoding="utf-8")
    (tmp_path / "server" / "app" / "services" / "AuditSnapshot.ts").write_text(AUDIT_SNAPSHOT_TS, encoding="utf-8")
    (tmp_path / "server" / "app" / "controllers").mkdir(parents=True, exist_ok=True)
    (tmp_path / "server" / "app" / "controllers" / "SampleController.ts").write_text(
        CONTROLLERS_TS, encoding="utf-8")
    (tmp_path / "server" / "app" / "controllers" / "ApiSampleController.ts").write_text(
        API_CONTROLLER_TS, encoding="utf-8")
    if transformers is not None:
        tf_dir = tmp_path / "server" / "app" / "transformers"
        tf_dir.mkdir(parents=True, exist_ok=True)
        if transformers is TRANSFORMERS_TS:
            # ④甲 的「有独立 DTO 文件」分支需要三枚同名文件在场；Absent.ts 刻意**不建**（跳过分支）。
            # 只在默认样本下补建：传入自定义 Transformer 层的用例（缺失／零导出）验的正是 fail-loud，
            # 顺手补齐会把那两枚用例的判据源洗白。
            for name in ("Purpose.ts", "Trimmed.ts", "Ghost.ts"):
                (tf_dir / name).write_text("export interface Placeholder {}\n", encoding="utf-8")
        (tf_dir / "sample.ts").write_text(transformers, encoding="utf-8")
    if artifact is not None:
        (tmp_path / "packages" / "common").mkdir(parents=True, exist_ok=True)
        (tmp_path / "packages" / "common" / "action-contract.d.ts").write_text(artifact, encoding="utf-8")
    if dtos is not None:
        (tmp_path / "packages" / "common").mkdir(parents=True, exist_ok=True)
        (tmp_path / "packages" / "common" / "dtos.d.ts").write_text(dtos, encoding="utf-8")
    if models:
        (tmp_path / "server" / "app" / "models").mkdir(parents=True, exist_ok=True)
        for name, content in MODELS_TS.items():
            (tmp_path / "server" / "app" / "models" / name).write_text(content, encoding="utf-8")
    doc = {"version": 2, "note": "fixture", "asOf": "2026-10-02",
           "tool": "python3 tools/gen_contract_baseline.py --write", **baseline_values}
    (tmp_path / "canon.d").mkdir(exist_ok=True)
    (tmp_path / "canon.d" / "contract.yaml").write_text(
        yaml.safe_dump(doc, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return tmp_path


# ---------- 1) 基线件结构 ----------

def test_baseline_file_exists_with_nonneg_int_metrics():
    assert BASELINE.is_file(), "canon.d/contract.yaml 缺失——跑 --write 现查重钉"
    data = yaml.safe_load(BASELINE.read_text(encoding="utf-8"))
    for key in METRIC_KEYS:
        assert key in data, f"基线件缺数值键 {key}"
        val = data[key]
        assert isinstance(val, int) and not isinstance(val, bool), f"{key} 必须是整数，实得 {type(val)}"
        assert val >= 0, f"{key} 必须非负，实得 {val}"
    assert data["transformerDomainsWired"] <= data["transformerDomainsTotal"]
    assert data.get("asOf"), "基线件必须带取证日期 asOf"


# ---------- 2) 现查自证：当前树 --check 全绿 ----------

def test_ratchet_passes_on_current_tree():
    """门禁语义＝棘轮（只判退步为红）。精确对账走 --check，属手工/验收命令，不进门禁：
    并行会话把某个面收口后，等值判据会在「变好」时也判红，等于把正常收敛连坐成假红。"""
    r = _run("--ratchet")
    assert r.returncode == 0, (
        "契约层棘轮退步（现查比基线差）——这是棘轮闸的正确行为：\n"
        f"stdout={r.stdout}\nstderr={r.stderr}\n"
        "明细看 --list；若确属新增旁路站点/未登记出参面，按契约层口径收口后再复跑"
    )


def test_check_reports_current_tree_state():
    r = _run("--check")
    assert r.returncode in (0, 1), f"--check 只允许 0（一致）或 1（漂移），实得 {r.returncode}\n{r.stderr}"
    if r.returncode == 1:
        assert "基线" in r.stdout and "现查" in r.stdout, f"漂移输出须给出旧值/新值：\n{r.stdout}"


# ---------- 3) 非空现证：样本树违规必须被抓并点名 ----------

def test_fixture_violation_caught_and_named(tmp_path):
    skewed = dict(EXPECT)
    skewed["bypassSites"] = 99  # 与样本树现查值不符 → 必须 exit 1 并点名旁路站点
    root = _fixture(tmp_path, skewed)
    r = subprocess.run(
        [sys.executable, str(TOOL), "--check", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert r.returncode == 1, f"样本树基线失真必须判红，实得 exit={r.returncode}\n{r.stdout}"
    assert "bypassSites" in r.stdout and "99" in r.stdout and "现查 5" in r.stdout, \
        f"判红输出须含指标名与旧值/新值：\n{r.stdout}"
    assert "BadService.ts:" in r.stdout, f"判红输出须点名命中站点 文件:行：\n{r.stdout}"


def test_fixture_correct_baseline_check_green(tmp_path):
    root = _fixture(tmp_path, EXPECT)
    r = subprocess.run(
        [sys.executable, str(TOOL), "--check", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert r.returncode == 0, f"样本树基线一致应判绿：\n{r.stdout}\n{r.stderr}"
    lst = subprocess.run(
        [sys.executable, str(TOOL), "--list", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert lst.returncode == 0
    assert "BadService.ts:2" in lst.stdout and "BadService.ts:5" in lst.stdout, \
        f"--list 须输出 文件:行 — 形态 明细：\n{lst.stdout}"


# ---------- 4) --write 幂等 ----------
def test_write_idempotent_on_fixture(tmp_path):
    root = _fixture(tmp_path, {k: 0 for k in METRIC_KEYS})
    out = root / "canon.d" / "contract.yaml"
    first = subprocess.run(
        [sys.executable, str(TOOL), "--write", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert first.returncode == 0, first.stderr
    snap1 = out.read_bytes()
    second = subprocess.run(
        [sys.executable, str(TOOL), "--write", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert second.returncode == 0, second.stderr
    assert out.read_bytes() == snap1, "--write 连跑两次产物必须逐字节一致"
    data = yaml.safe_load(out.read_text(encoding="utf-8"))
    for key, want in EXPECT.items():
        assert data[key] == want, f"--write 现查值不符：{key} 期望 {want} 实得 {data[key]}"


# ---------- 5) 棘轮方向：退步判红、收敛判绿并提示重钉 ----------

def _ratchet(root: Path) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(TOOL), "--ratchet", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )


def test_ratchet_caught_regression(tmp_path):
    # 基线记得比现查更**少**＝同一棵树现查多出旁路站点＝退步，必须判红
    worse = dict(EXPECT)
    worse["bypassSites"] = EXPECT["bypassSites"] - 2
    r = _ratchet(_fixture(tmp_path, worse))
    assert r.returncode == 1, f"现查比基线差必须判红，实得 exit={r.returncode}\n{r.stdout}"
    assert "bypassSites" in r.stdout and "棘轮退步" in r.stdout, f"判红须点名指标：\n{r.stdout}"
    assert "BadService.ts:" in r.stdout, f"判红须点名命中站点：\n{r.stdout}"


def test_ratchet_allows_improvement_and_flags_stale(tmp_path):
    better = dict(EXPECT)
    better["bypassSites"] = EXPECT["bypassSites"] + 5      # 基线记得更差 = 树已收敛
    better["implicitBareFaces"] = EXPECT["implicitBareFaces"] + 2
    r = _ratchet(_fixture(tmp_path, better))
    assert r.returncode == 0, f"收敛不得判红（等值对账属 --check）：\n{r.stdout}\n{r.stderr}"
    assert "基线" in r.stdout and "重钉" in r.stdout, f"收敛须提示基线陈旧待重钉：\n{r.stdout}"


def test_ratchet_wired_domain_only_grows(tmp_path):
    shrunk = dict(EXPECT)
    shrunk["transformerDomainsWired"] = EXPECT["transformerDomainsWired"] + 1  # 接线域倒退
    r = _ratchet(_fixture(tmp_path, shrunk))
    assert r.returncode == 1, f"已接线覆盖域倒退必须判红：\n{r.stdout}"
    assert "transformerDomainsWired" in r.stdout, f"判红须点名覆盖域：\n{r.stdout}"


# ---------- 6) ②b 真裸模型面 ----------

def test_bare_out_face_types_split_by_two_forms(tmp_path):
    """两式互斥且各自点名：基底 unknown 与 *RowDTO 全列镜像不能混判。"""
    root = _fixture(tmp_path, EXPECT)
    lst = subprocess.run(
        [sys.executable, str(TOOL), "--list", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert lst.returncode == 0, lst.stderr
    assert "beta.two — 产物无 out override" in lst.stdout, f"unknown 式须点名 action：\n{lst.stdout}"
    assert "gamma.three — ItemsRowDTO" in lst.stdout, f"全列镜像式须点名 action 与所引 RowDTO：\n{lst.stdout}"
    assert "alpha.one — 产物无 out override" not in lst.stdout, "已有精确 out 的 action 不得判裸"


def test_bare_out_regression_turns_ratchet_red(tmp_path):
    worse = dict(EXPECT)
    worse["bareOutFaces"] = EXPECT["bareOutFaces"] - 1  # 基线记得更干净 = 树退步
    r = _ratchet(_fixture(tmp_path, worse))
    assert r.returncode == 1, f"真裸模型面增多必须判红：\n{r.stdout}"
    assert "bareOutFaces" in r.stdout and "棘轮退步" in r.stdout, f"判红须点名指标：\n{r.stdout}"
    assert "beta.two" in r.stdout or "gamma.three" in r.stdout, f"判红须点名裸面 action：\n{r.stdout}"


def test_legacy_implicit_metric_no_longer_ratcheted(tmp_path):
    """②a 退出棘轮＝口径迁移而非放宽：它变差判绿（不再要求为降数而手工登记），但执法面 ②b 同步在场。"""
    skewed = dict(EXPECT)
    skewed["implicitBareFaces"] = EXPECT["implicitBareFaces"] - 2  # 现查比基线「更差」，旧口径曾判红
    r = _ratchet(_fixture(tmp_path, skewed))
    assert r.returncode == 0, f"②a 不再执法，退步不得判红：\n{r.stdout}\n{r.stderr}"
    assert "implicitBareFaces" not in r.stdout, f"②a 退步不应出现在棘轮输出：\n{r.stdout}"


def test_missing_contract_artifact_fails_loud(tmp_path):
    """产物缺失＝判据源损坏，必须 rc=2 点名，禁静默给出「零裸面」的假绿。"""
    root = _fixture(tmp_path, EXPECT, artifact=None)
    for mode in ("--check", "--list", "--write"):
        r = subprocess.run(
            [sys.executable, str(TOOL), mode, "--root", str(root)],
            capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
        )
        assert r.returncode == 2, f"{mode} 遇产物缺失须 rc=2，实得 {r.returncode}\n{r.stdout}{r.stderr}"
        assert "action-contract.d.ts" in (r.stdout + r.stderr), f"{mode} 须点名缺失产物：\n{r.stdout}{r.stderr}"


def test_artifact_without_entries_fails_loud(tmp_path):
    """产物存在但解析出零条目（缩进/形态漂移）同样判据源损坏。"""
    root = _fixture(tmp_path, EXPECT, artifact="export interface ActionContract {\n}\n")
    r = subprocess.run(
        [sys.executable, str(TOOL), "--list", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert r.returncode == 2, f"零条目须 rc=2，实得 {r.returncode}\n{r.stdout}"
    assert "0 条契约条目" in (r.stdout + r.stderr), f"须给出成因：\n{r.stdout}{r.stderr}"


# ---------- 7) ②b 结构识别判据 ----------

def _mirror_block(stdout: str) -> str:
    """截取 --list 里「出参＝模型全列镜像」到 ②a 段之前的子块（delta.four 在 ②a 段在场，禁全局断言缺席）。"""
    head = "· 出参＝模型全列镜像"
    tail = "—— ②a 旧口径对照"
    assert head in stdout and tail in stdout, f"--list 结构段缺失：\n{stdout}"
    return stdout[stdout.index(head):stdout.index(tail)]


def test_structural_judgement_catches_three_forms_and_clears_trimmed(tmp_path):
    """判据读结构不读名：全列出网（键集==列集）／超集出网（键集⊃列集）／匹配不到模型的 `*RowDTO`
    三样判红；带 `RowDTO` 名但真裁了列的不判红。"""
    root = _fixture(tmp_path, EXPECT)
    r = subprocess.run(
        [sys.executable, str(TOOL), "--list", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert r.returncode == 0, r.stderr
    mb = _mirror_block(r.stdout)
    assert "gamma.three — ItemsRowDTO=Items（6 键全出 6 列）" in mb, f"键集==列集须判红：\n{mb}"
    assert "epsilon.five — OrderDTO=Orders（4 键全出 3 列）" in mb, \
        f"不带 `RowDTO` 名的全列镜像（原判据漏抓侧）须判红、且超集同样算全出：\n{mb}"
    assert "zeta.six — LegacyRowDTO?模型未匹配" in mb, \
        f"匹配不到模型的 `*RowDTO` 无法证明裁剪，须保守判红：\n{mb}"
    assert "delta.four" not in mb and "ItemCardRowDTO" not in mb, \
        f"真裁 3 列的 `*RowDTO`（原判据误计侧）不得进全列镜像明细：\n{mb}"
    assert "不带该后缀而结构同样全列 1 个" in mb, f"--list 须给出漏抓侧计数：\n{mb}"


def test_structural_judgement_ratchets_on_mirror_count(tmp_path):
    """结构判据入执法：全列镜像面数走 bareOutFaces 棘轮，退步判红、逐条点名 action。"""
    worse = dict(EXPECT)
    worse["bareOutFaces"] = EXPECT["bareOutFaces"] - 2
    r = subprocess.run(
        [sys.executable, str(TOOL), "--ratchet", "--root", str(_fixture(tmp_path, worse))],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert r.returncode == 1, f"全列镜像面数上升须判红：\n{r.stdout}"
    assert "epsilon.five" in r.stdout and "zeta.six" in r.stdout, f"判红须点名结构面：\n{r.stdout}"


def test_missing_structural_sources_fail_loud(tmp_path):
    """结构判据两个取数源（DTO 产物、模型面）任一缺失＝判据源损坏：rc=2 点名，禁给出「零全列镜像」假绿。
    两例各喂独立子树——同树里两处都缺时，DTO 源先抛错，模型面的点名取不到。"""
    for idx, (kwargs, needle) in enumerate((({"dtos": None}, "dtos.d.ts"),
                                             ({"models": False}, "server/app/models"))):
        tree = tmp_path / f"tree{idx}"
        tree.mkdir()
        root = _fixture(tree, EXPECT, **kwargs)
        r = subprocess.run(
            [sys.executable, str(TOOL), "--list", "--root", str(root)],
            capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
        )
        assert r.returncode == 2, f"取数源 {needle} 缺失须 rc=2，实得 {r.returncode}\n{r.stdout}{r.stderr}"
        assert needle in (r.stdout + r.stderr), f"须点名缺失的取数源 {needle}：\n{r.stdout}{r.stderr}"


def test_dto_product_without_interfaces_fails_loud(tmp_path):
    """DTO 产物存在但零 interface（形态漂移）＝键集源损坏，同样禁假绿。"""
    root = _fixture(tmp_path, EXPECT, dtos="export type Anything = string\n")
    r = subprocess.run(
        [sys.executable, str(TOOL), "--list", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert r.returncode == 2, f"零 interface 须 rc=2，实得 {r.returncode}\n{r.stdout}{r.stderr}"
    assert "0 个 interface" in (r.stdout + r.stderr), f"须给出成因：\n{r.stdout}{r.stderr}"


# ---------- 8) ③ 真接线判据 ----------

def _list_out(root: Path) -> str:
    r = subprocess.run(
        [sys.executable, str(TOOL), "--list", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert r.returncode == 0, f"--list 须 rc=0：\n{r.stdout}\n{r.stderr}"
    return r.stdout


def test_wired_domain_counts_transformer_reference(tmp_path):
    """分子读接线不读登记：未落籍的 gamma/delta 因 out 引用 Transformer 导出面而计入；
    落籍的 alpha 因 out 整串内联而不计（旧口径的假阳侧）；注释/字符串里的假导出面（GhostDTO）
    涂白后不生效，故 eta 也不混进分子——绊线若失效本用例当场变红。"""
    out = _list_out(_fixture(tmp_path, EXPECT))
    seg = out[out.index("—— ③ Transformer 覆盖域"):]
    assert "2/7" in seg.splitlines()[0], f"真接线分子须是 gamma＋delta：\n{seg}"
    assert "已接线：delta gamma" in seg, f"已接线名册须逐域点名：\n{seg}"
    assert "未接线：alpha beta epsilon eta zeta" in seg, f"未接线名册须含落籍但内联的 alpha：\n{seg}"


def test_wired_domain_names_both_divergence_rosters(tmp_path):
    """两口径分歧必须双向可见：真接线未落籍（假阴侧）／落籍未真接线（假阳侧）各自点名，
    否则换判据只留下一个新数字、看不出换判据买到了什么。"""
    seg = _list_out(_fixture(tmp_path, EXPECT))
    seg = seg[seg.index("—— ③ Transformer 覆盖域"):]
    assert "旧「落籍手工投影表」口径 = 1 域" in seg, f"旧口径对照数须在：\n{seg}"
    assert "真接线但未落籍（2" in seg and "delta gamma" in seg, f"假阴侧名册须在：\n{seg}"
    assert "落籍但未真接线（1" in seg and "alpha" in seg, f"假阳侧名册须在：\n{seg}"


def test_transformer_layer_missing_fails_loud(tmp_path):
    """③ 判据源（Transformer 层目录）缺失＝判据损坏：rc=2 点名，禁静默把整层读成「零已接线域」。"""
    root = _fixture(tmp_path, EXPECT, transformers=None)
    r = subprocess.run(
        [sys.executable, str(TOOL), "--list", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert r.returncode == 2, f"目录缺失须 rc=2，实得 {r.returncode}\n{r.stdout}{r.stderr}"
    assert "server/app/transformers" in (r.stdout + r.stderr), f"须点名缺失的取数源：\n{r.stdout}{r.stderr}"


def test_transformer_layer_without_exports_fails_loud(tmp_path):
    """目录在但零导出类型（形态漂移／全被涂白）同样判据源损坏，禁假绿。"""
    root = _fixture(tmp_path, EXPECT, transformers="export const X = 1\nclass Hidden {}\n")
    r = subprocess.run(
        [sys.executable, str(TOOL), "--list", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert r.returncode == 2, f"零导出类型须 rc=2，实得 {r.returncode}\n{r.stdout}{r.stderr}"
    assert "0 个导出类型" in (r.stdout + r.stderr), f"须给出成因：\n{r.stdout}{r.stderr}"


# ---------- 9) ②b 两枚诊断式 ----------

def test_diagnostics_are_listed_but_not_enforced(tmp_path):
    """式（一）未落籍面裸腿／式（二）值域逃逸：逐条点名进 --list，但不占基线数值键、不进棘轮方向表。"""
    root = _fixture(tmp_path, EXPECT)
    seg = _list_out(root)
    assert "式（二）值域逃逸" in seg and "eta.seven" in seg, f"值域逃逸名册须点名 eta.seven：\n{seg}"
    assert "式（一）未落籍面的裸腿（1 个）" in seg, f"裸腿式须给出计数：\n{seg}"
    w = subprocess.run(
        [sys.executable, str(TOOL), "--write", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert w.returncode == 0, f"{w.stdout}{w.stderr}"
    data = yaml.safe_load((root / "canon.d" / "contract.yaml").read_text(encoding="utf-8"))
    extra = set(data) - set(METRIC_KEYS) - {"version", "note", "asOf", "tool"}
    assert not extra, f"--write 把诊断式写进了基线数值键（越权执法）：{sorted(extra)}"
    keys = re.search(r"METRIC_KEYS = \(([^)]*)\)", TOOL.read_text(encoding="utf-8")).group(1)
    assert "wide" not in keys and "bare_leg" not in keys and "bareLeg" not in keys, f"数值键表混入诊断式：{keys}"
    direction = re.search(r"_RATCHET_DIRECTION = \{([^}]*)\}", TOOL.read_text(encoding="utf-8")).group(1)
    assert set(re.findall(r'"(\w+)"', direction)) == {
        "bypassSites", "bareOutFaces", "transformerDomainsWired", "unregisteredTransformerFaces",
    }, f"执法面须是这四项（②a 与分母不执法）：{direction}"
    assert "out_unconsumed" not in direction and "④乙" not in direction, \
        f"④乙 反向面只许诊断，不得进棘轮方向表：{direction}"


def test_diagnostic_change_does_not_move_ratchet(tmp_path):
    """只诊断＝宽值面增减不得动棘轮结论（否则「不执法」是句空话）。"""
    root = _fixture(tmp_path, EXPECT)
    p = root / "packages" / "common" / "action-contract.d.ts"
    p.write_text(p.read_text(encoding="utf-8").replace(
        "'delta.four': ActionContractEntry & { out: { rows: ItemCardRowDTO[] } }",
        "'delta.four': ActionContractEntry & { out: { rows: ItemCardRowDTO[], extra: Record<string, unknown> } }",
    ), encoding="utf-8")
    r = subprocess.run(
        [sys.executable, str(TOOL), "--ratchet", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert r.returncode == 0, f"新增一枚宽值裸腿不该判红（只诊断）：\n{r.stdout}\n{r.stderr}"
    assert "bareLegUnregistered" not in r.stdout, f"诊断式不得进棘轮输出：\n{r.stdout}"


# ---------- 10) ④ 出参覆盖面漂移（CP-03-A，「甲·改成增量棘轮」） ----------

def _out_seg(root: Path) -> str:
    seg = _list_out(root)
    return seg[seg.index("—— ④甲"):]


def test_out_coverage_roster_two_sides(tmp_path):
    """④甲 名册逐面点名，④乙 只诊断——两面各钉正反面，防判据写成恒绿或把噪声也执法。"""
    root = _fixture(tmp_path, EXPECT)
    # ApiOnly.ts 只在这一枚用例里补建：有了 DTO 文件，`Api*` 跳过分支才是唯一能解释「不计面」的原因
    (root / "server" / "app" / "transformers" / "ApiOnly.ts").write_text(
        "export interface Placeholder {}\n", encoding="utf-8")
    seg = _out_seg(root)
    assert "④甲 在用而未落籍的 Transformer（2 面" in seg, f"④甲 计数须为 2：\n{seg}"
    assert "PurposeTransformer → PurposeDTO" in seg, f"真未落籍那面须点名：\n{seg}"
    assert "GhostTransformer → GhostDTO" in seg, f"注释里的形态两侧同视野，须照样计面：\n{seg}"
    assert "TrimmedTransformer" not in seg and "AbsentTransformer" not in seg, \
        f"已落籍（Trimmed）与无 DTO 文件（Absent）都不得成面：\n{seg}"
    assert "ApiOnlyTransformer" not in seg, f"`Api*` 前缀控制器文件须整支跳过：\n{seg}"
    assert "SampleController.ts:3" in seg, f"④甲 须给出在用站点 文件:行：\n{seg}"
    assert "④乙 落籍表引用而控制器找不到的 DTO（1 面）" in seg, f"④乙 名册须恰为 LegacyRowDTO 一面：\n{seg}"
    assert "LegacyRowDTO" in seg[seg.index("④乙"):] and "TrimmedDTO" not in seg[seg.index("④乙"):], \
        f"④乙 只认控制器找不到的那面：\n{seg}"


def test_out_coverage_ratchet_direction_only_down(tmp_path):
    """增量棘轮的方向＝只拦新增：基线记少了（现查多一面）判红并点名，记多了（已收口）判绿提示重钉。"""
    worse = dict(EXPECT)
    worse["unregisteredTransformerFaces"] = EXPECT["unregisteredTransformerFaces"] - 1
    r = _ratchet(_fixture(tmp_path, worse, slot="worse"))
    assert r.returncode == 1, f"新增未落籍面必须判红，实得 exit={r.returncode}\n{r.stdout}"
    assert "unregisteredTransformerFaces" in r.stdout and "棘轮退步" in r.stdout, \
        f"判红须点名指标：\n{r.stdout}"
    assert "PurposeTransformer" in r.stdout, f"判红须点名是哪一面：\n{r.stdout}"
    better = dict(EXPECT)
    better["unregisteredTransformerFaces"] = EXPECT["unregisteredTransformerFaces"] + 3
    g = _ratchet(_fixture(tmp_path, better, slot="better"))
    assert g.returncode == 0, f"收口（现查比基线少）不得判红：\n{g.stdout}\n{g.stderr}"
    assert "重钉" in g.stdout, f"收敛须提示基线陈旧：\n{g.stdout}"


def test_out_coverage_comment_in_table_does_not_wash_face(tmp_path):
    """假阴方向才是本条真正要防的：表里注释一句 `PurposeDTO` 不等于登记过，④甲 仍须计这面。"""
    commented = GEN_TYPES_TS.replace(
        "  'alpha.one': '{ x: TrimmedDTO; ghost: LegacyRowDTO }',",
        "  // PurposeDTO 曾考虑在此登记（未采纳）\n"
        "  'alpha.one': '{ x: TrimmedDTO; ghost: LegacyRowDTO }',")
    assert commented != GEN_TYPES_TS, "样本登记行没改成，绊线失效"
    root = _fixture(tmp_path, EXPECT, gen_types=commented)
    seg = _out_seg(root)
    assert "PurposeTransformer → PurposeDTO" in seg, f"注释里的 DTO 名不得洗白真未落籍面：\n{seg}"
    assert "④甲 在用而未落籍的 Transformer（2 面" in seg, f"计数不得被注释带偏：\n{seg}"


def test_out_coverage_nonliteral_value_fails_loud(tmp_path):
    """登记行取不出值字面量＝口径源损坏：rc=2 点名，禁静默少读一行把面数读小（＝假阴）。"""
    broken = GEN_TYPES_TS.replace(
        "  'alpha.one': '{ x: TrimmedDTO; ghost: LegacyRowDTO }',",
        "  'alpha.one': APPROVAL_DETAIL,")
    assert broken != GEN_TYPES_TS, "样本登记行没改成，绊线失效"
    root = _fixture(tmp_path, EXPECT, gen_types=broken)
    r = subprocess.run(
        [sys.executable, str(TOOL), "--list", "--root", str(root)],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )
    assert r.returncode == 2, f"非字面量登记行须 rc=2，实得 {r.returncode}\n{r.stdout}{r.stderr}"
    assert "取不出值字面量" in (r.stdout + r.stderr), f"须给出成因：\n{r.stdout}{r.stderr}"


def test_real_tree_out_coverage_matches_generator(tmp_path):
    """双口径对账（真实树）＝本镜像与生成器 Step 3b 的 warn 名册逐面相等。

    两侧分家时 CP-03 的失效模式会以「棘轮绿着但生成器仍在 warn」复活，故红点必须能指出是哪一侧：
    ④甲 比生成器多＝镜像读宽了（假阳，会连坐并行会话），比生成器少＝镜像读漏了（假阴，棘轮形同虚设）。
    """
    exe = shutil.which("node")
    assert exe, (
        "PATH 里没有 node——本枚是双口径对账，不比产物新鲜度可跳过。"
        "环境未备齐时先跑 bash scripts/bootstrap-dev.sh"
    )
    assert (SERVER / "node_modules" / "tsx").is_dir(), (
        f"缺 {SERVER / 'node_modules' / 'tsx'}——先跑 bash scripts/bootstrap-dev.sh 补依赖"
    )
    out_dir = tmp_path / "gen"
    out_dir.mkdir()
    r = subprocess.run(
        [exe, "--import", "tsx", str(GEN.relative_to(SERVER)), "--out-dir", str(out_dir)],
        cwd=str(SERVER), capture_output=True, text=True, encoding="utf-8", timeout=300,
    )
    assert r.returncode == 0, f"生成器 rc={r.returncode}\n{r.stderr[-800:]}\n{r.stdout[-800:]}"
    gen_out = r.stdout + r.stderr  # console.warn 落 stderr，两侧都得读
    gen_unregistered = {tf for tf, _dto in re.findall(
        r"⚠️\s+(\w+Transformer) → (\w+DTO)（有 DTO 但 EXACT_OUT_TYPES 未登记）", gen_out)}
    gen_unconsumed = set(re.findall(r"🟡 (\w+DTO):", gen_out))
    assert gen_unregistered or gen_unconsumed, (
        "生成器一条 warn 都没打＝对账样本为空，本枚会恒绿失效；"
        "要么 warn 文案变了（须同步本镜像的正则），要么 Step 3b 被删（那 CP-03 就换了失效模式，须重新取证）"
    )
    mirror = _out_seg(ROOT)
    mirror_unregistered = set(re.findall(r"^\s{4}(\w+Transformer) → \w+DTO — 在用", mirror, re.M))
    mirror_unconsumed = set(re.findall(r"^\s{4}(\w+DTO)$", mirror[mirror.index("④乙"):], re.M))
    assert mirror_unregistered == gen_unregistered, (
        f"④甲 两侧分家：镜像多读={sorted(mirror_unregistered - gen_unregistered)}"
        f"｜生成器独有={sorted(gen_unregistered - mirror_unregistered)}")
    assert mirror_unconsumed == gen_unconsumed, (
        f"④乙 两侧分家：镜像多读={sorted(mirror_unconsumed - gen_unconsumed)}"
        f"｜生成器独有={sorted(gen_unconsumed - mirror_unconsumed)}")
    baseline = yaml.safe_load(BASELINE.read_text(encoding="utf-8"))
    assert baseline["unregisteredTransformerFaces"] == len(gen_unregistered), (
        f"基线件与生成器现查不符（基线 {baseline['unregisteredTransformerFaces']} vs 现查 "
        f"{len(gen_unregistered)}）——跑 --write 重钉，禁手填")
