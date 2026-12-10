#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""gen_contract_baseline.py — 三端契约层阶段一验收「三元组」现查工具 + committed 基线件现查重钉。

口径老板 2026-10-01 逐字裁定「甲＝三元组＋基线 JSON 入册」，2026-10-02 逐字裁定「乙·改口径＋双数入册」
（②拆成旧口径对照＋真裸模型面两式），2026-10-03 逐字裁定「甲·先修口径为真接线，再补 6 域」（③ 分子判据）
＋「甲·两式都加，先只诊断不执法」（②b 两枚诊断式）。各值单源 = canon.d/contract.yaml
（git 跟踪基线件，经 docs/system/STATE_CANON.md 的 GEN:BLOCK state 渲染可见）：
--write 现查重钉，--check 是漂移闸（基线与现查不一致 exit 1，打印每个指标的旧值/新值/命中站点样例），
--list 打印全量站点明细（守卫红了据此排查）。数字禁手写进本脚本与任何散文文档。

取数口径（一行一条；全部为行级正则，扫描面 server/ 下 TypeScript 源码）：
  ① 代码旁路站点数 bypassSites = 入参旁路 A ＋ 裸模型出网 B：
     A 散装 body 读取（绕过 api/action-body.ts::actionBody() 单源）：
       代码行（注释/字符串先涂白，涂白器复用 check_explicit_any.strip_comments_and_strings）匹配
       `\\.body\\(\\)`（request.body() cast 同族）或 `as\\s+any\\s*\\)\\s*\\??\\.\\s*body_`（(ctx.request as any).body_ 同族）；
       豁免边界本体三件 = server/app/api/action-body.ts（单源本体）、
         server/app/controllers/ApiController.ts（信封读 + 载荷注入）、
         server/app/middleware/json_body_middleware.ts（body_ 镜像注入）；
     B 裸模型出网（绕过 Transformer 序列化层）：
       B1 `\\.toJSON\\(\\)` 代码行，剔除「快照面」两类形态（大小写不敏感）：
            a) 同行含 `audit`/`before`/`after` 词——典型 `const before = model.toJSON()` 快照取值行；
            b) 所在调用为 `audit(`——自本行向上回溯涂白行（遇空行、行尾 `;`/`}`、或**控制流/函数体**的
               行尾 `{` 即停，上限 12 行；对象字面量独占一行的 `{` 不停——多行 `audit(` 的 after 快照
               正是这种形态，误判成断点会把快照计成出网旁路），
               窗口内出现 `audit(` 即豁免；`await audit(` 常独占一行、`.toJSON()` 落在后续实参行，
               仅靠 a) 会把这类快照行错计成出网旁路。
            ＝ audit／before／after 快照豁免面（方案 §Step 6 口径订正 2026-09-02 裁定）。
       B2 `\\bdata:\\s*rows?\\b` 代码行（response.json 裸返模型行 `data: rows`／`data: row` 形态）；
  ② 隐式裸模型面数——两个口径**双数入册**（老板 2026-10-02 逐字裁「乙·改口径＋双数入册」）：
     ②a 旧口径 implicitBareFaces（保留作历史对照，不再执法，见 _RATCHET_DIRECTION 注释）：
       server/app/api/registry.ts 的 ACTION_META 块键（行首正则 `^\\s*'([^']+)'\\s*:\\s*\\{`）
       减去 server/scripts/gen_action_types.ts 的 EXACT_OUT_TYPES 表键（行首 `^\\s*'([^']+)'\\s*:`）；
       差集 = 出参未落籍**手工表**的 action 数。现查证伪其意图：334 条契约里未落籍手工表的 229 条中，
       168 条生成器已推导出精确 out（out 侧另有 173 条纯字面量精确发射），手工再登记一遍＝指标剧场。
     ②b 真裸模型面 bareOutFaces（本项起棘轮）＝取数源换成**发射产物**
       packages/common/action-contract.d.ts（其内容＝源码重生成由 tests/test_action_contract_freshness.py
       逐字节钉住，故产物可信），对 ACTION_META 每个 action 看它实际 out：
         bareOutUnknownFaces        ＝该 action 无 out override ⇒ 落到基底 `ActionContractEntry.out: unknown`，
                                      含 ACTION_META 有、产物未发射的情形（产物撒谎/漏发射同样判裸）；
         bareOutRowProjectionFaces  ＝**结构识别**（2026-10-02 老板裁「改结构识别判据」，替掉原「在册 DTO 名含
                                      `*RowDTO` 后缀」的面名匹配＝在册缺陷 D-1）：把 packages/common/dtos.d.ts
                                      里该 DTO 的顶层键集（`extends` 递归并入）与 server/app/models 对应模型的
                                      `@column` 列集比对，**键集 ⊇ 列集**＝一字不裁＝全列镜像，判红；
                                      真裁掉至少一列的投影面一律不判红（哪怕它叫 `*RowDTO`），
                                      不带 `RowDTO` 名的全列镜像同样判红（原面名匹配在这头是漏抓的）；
                                      模型匹配不到的 `*RowDTO` 保守判红（不可证明裁剪就不洗白）。
       两式互斥（无 out 的条目不可能引用 DTO），相加即 bareOutFaces。
       判据只随收口收敛（--list 逐条列 action 名、命中面名与其镜像的模型/键列数）。
       另列**两枚诊断式**（2026-10-03 老板裁「甲·两式都加，先只诊断不执法」＝不进基线数值键、不判红，只 --list 可见）：
         式（一）bareLegUnregistered ＝**未落籍面的裸腿检测**：未落籍 EXACT_OUT_TYPES 且产物 out 含宽值的 action。
             这类面既不进 ②b 红名单（②b 只认「out 引用全列镜像 DTO」）、也不进 ③ 分子，两指标互盲（取证 G⑧）；
         式（二）wideValueFaces ＝值域逃逸全量：out 仍含 `Record<string, unknown>`／`<string, any>` 的 action。
             键面完整但值无型，实测零顶层命中（`Record<string, unknown>` 作整个 out 的 action 数＝0），只藏在嵌套位。
       式（一）⊆ 式（二）。是否升为第三式（入执法）仍待裁，本工具先把两式的逐条名册摆出来。
  ③ Transformer 覆盖域数 transformerDomainsWired／transformerDomainsTotal：
     业务域 = action 名点分首段；总域数 = ACTION_META 全部键的域前缀去重数；
     已接线域数（2026-10-03 老板裁「甲·先修口径为真接线」，替掉原「落籍手工表」代理量）
       = 其中至少 1 个 action 的**发射产物 out 引用了 `server/app/transformers/**` 里 export 的类型符号**的域前缀去重数
       （生成器只从 transformers 收 DTO，故产物引用该层符号＝该域的出参确实过序列化层）。
     换判据的成因：「落籍 EXACT_OUT_TYPES」量的是**手工登记过**，与是否真接线两回事——
       假阴侧 `purpose` 域磁盘上早已接生产（PurposesController 走 PurposeTransformer）却因未落籍计未接线；
       假阳侧 6 域（ai／auth／follow／kb／punch／report）落籍但 out 整串内联、不过任何 Transformer，原口径把它们算已接线。
     两口径的分歧名册都进 --list（只诊断）：真接线但未落籍／落籍但未真接线。判据读结构不读名，与 ②b 同一立场。
  ④ 出参覆盖面漂移 unregisteredTransformerFaces（CP-03-A，2026-10-05 老板裁「甲·改成增量棘轮」）：
     生成器 `server/scripts/gen_action_types.ts` 的 Step 3b 本就有两条 `console.warn`（文案「有 DTO 但 EXACT_OUT_TYPES
     未登记」与「登记了，但 controller 没发现 …Transformer 调用」；在册报告写 `:786,795`，行号随生成器自身的批次改动
     已漂两轮，故此处只锚文案不锚行号），但 `tools/canon_orchestrator.py` 的
     `_run_action_contract` 只看 `returncode`，warn 落进日志即散 ⇒ 「少登记一条 ⇒ 生成器照常绿」这条链没人拦。
     老板 2026-10-03 否掉了报告原述的修法 A（两条 warn 直接 `exit 1`），逐字裁**「甲·改成增量棘轮」**：
     历史漂移不当场全红（那会把并行会话正常收口连坐），只判**新增**为红。
       ④甲 `unregisteredTransformerFaces`（**入棘轮，只降不升**）＝ `server/app/controllers/*.ts`（非 `Api*` 文件，
         与生成器同一读法：**不涂白注释**，判据源是生成器本身，涂白会让两侧口径分家）里出现
         `XTransformer.item|collection`、且 `server/app/transformers/` 目录下存在同名模块文件，但 `XDTO` 没出现在
         `EXACT_OUT_TYPES` 的**字符串值**里 ⇒ 记一枚。值名册取自登记行的字面量本体（单/双引号皆认），
         块内注释行一律不参与 ⇒ 与 TS 侧 `Object.values(EXACT_OUT_TYPES)` 同一视野；某行有键却取不出字面量值＝
         口径源损坏，`raise` 判红而非静默漏读（假阴方向才是这条闸真正要防的）。
       ④乙 反向面（落籍表引用了 DTO、控制器却找不到 `XTransformer` 调用，条数走 --list 现查）＝**只 --list 诊断、不入基线**：
         生成器只认 `XTransformer.item|collection` 这一种字面形态，间接调用／别名解构全都不认 ⇒ 名册以假阳为主，
         给它上棘轮＝给噪声上锁（与 ②b 两枚诊断式同一处置，2026-10-03 老板裁「先只诊断不执法」在前有例）。
     两侧口径的对账不在本工具内做（跑 node 会让 --check/--ratchet 挂上 toolchain 依赖，门禁钩子据此 fail-loud 会误伤），
     由守卫 `tests/test_contract_baseline.py` 另有一枚「双口径对账」：实跑生成器 `--out-dir` 临时目录，
     把 ④甲 名册与生成器自己打出的 `⚠️ …未登记` 逐条比名字——镜像与本尊分家时红点直接点名是哪一侧。

用法：
  python3 tools/gen_contract_baseline.py --write            # 现查重钉基线（写 canon.d/contract.yaml）
  python3 tools/gen_contract_baseline.py --check            # 漂移闸：现查 vs 基线，不一致 exit 1（精确对账）
  python3 tools/gen_contract_baseline.py --ratchet          # 棘轮闸：只判退步为红（门禁挂本模式，见 cmd_ratchet）
  python3 tools/gen_contract_baseline.py --list             # 站点/面明细（文件:行 — 形态；action 名逐条）
  以上任一模式可加 --root <dir> 指向替代树（守卫用例对临时样本喂同一入口取证）。

退出码：0 = --check/--ratchet 通过、--write、--list 成功；1 = --check 漂移 / --ratchet 退步；2 = 用法错或扫描源缺失（fail-loud）。
"""

from __future__ import annotations

import argparse
import datetime
import re
import sys
from pathlib import Path

import yaml

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT_DEFAULT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
from check_explicit_any import strip_comments_and_strings  # noqa: E402

# ---- ① 扫描面与形态 ----
SCAN_DIR = "server/app"
TS_GLOB = "**/*.ts"
# 边界本体：入参单源及其信封装配链，body/body_ 读取属实现而非旁路（豁免清单，可解释）
BOUNDARY_FILES = frozenset({
    "server/app/api/action-body.ts",
    "server/app/controllers/ApiController.ts",
    "server/app/middleware/json_body_middleware.ts",
})
RE_BODY_READ = re.compile(r"\.body\(\)|as\s+any\s*\)\s*\??\.\s*body_")
RE_TOJSON = re.compile(r"\.toJSON\(\)")
RE_AUDIT_EXEMPT = re.compile(r"\baudit\s*\(")
RE_SNAPSHOT_WORD = re.compile(r"audit|before|after", re.IGNORECASE)
# 向上回溯遇「语句结束」即停；但 `… {` 要分两种：对象/数组字面量的开括号**属于同一条表达式**
# （`audit(` 的多行实参里 `after` 快照常独占一个 `{` 行，判成断点就把快照误计成出网旁路），
# 而控制流/函数体的 `{` 才是真边界——带关键字或箭头的才算断。
RE_BLOCK_OPEN = re.compile(r"\b(if|for|while|switch|catch|try|else|do|function)\b|=>\s*\{\s*$")
RE_DATA_ROWS = re.compile(r"\bdata:\s*rows?\b")

# ---- ②③ 登记表来源 ----
REGISTRY_PATH = "server/app/api/registry.ts"
GEN_TYPES_PATH = "server/scripts/gen_action_types.ts"
# ②b 取数源＝发射产物（消费端真正读到的 out 形状；由 tests/test_action_contract_freshness.py 逐字节钉住可信）
CONTRACT_ARTIFACT_PATH = "packages/common/action-contract.d.ts"
RE_BLOCK_KEY_OBJ = re.compile(r"^\s*'([^']+)'\s*:\s*\{")
RE_BLOCK_KEY_ANY = re.compile(r"^\s*'([^']+)'\s*:")
RE_CONTRACT_ENTRY = re.compile(r"^\s{2}'([^']+)'\s*:\s*ActionContractEntry(.*)$")
RE_CONTRACT_OUT = re.compile(r"\bout:\s*(.+)$")
RE_ROW_DTO = re.compile(r"\b([A-Za-z_]\w*RowDTO)\b")
RE_ANY_DTO = re.compile(r"\b([A-Z]\w*DTO)\b")
RE_WIDE_VALUE = re.compile(r"Record<\s*string\s*,\s*(?:unknown|any)\s*>")

# ---- ②b 结构识别----
# 判据：产物 out 里引用的任一 DTO，其**顶层键集 ⊇ 对应模型的列集** ⇒ 该面出网未裁掉任何一列＝全列镜像，判红。
# 面名不再参与判定（真裁剪的 `*RowDTO` 因此可如实登记而不再被误计；不带 RowDTO 名的全列镜像也不再漏抓）。
# 模型→DTO 的名册桥＝单数化后取**全部**前缀候选（`ItemsDetailRowDTO`→`Items`、`TeamMemberListRowDTO`→`TeamMembers`／`Teams`）；
# 任一候选被全列出网即判红（只取最长前缀会让判绿挂着另一种读法成立＝以错理由洗白）；
# 匹配不到模型的 `*RowDTO` 一律**保守判红**（不可证明裁剪就不洗白），非 RowDTO 名匹配不到则不计。
DTOS_ARTIFACT_PATH = "packages/common/dtos.d.ts"
MODELS_DIR = "server/app/models"
RE_DTO_IFACE = re.compile(r"^export interface (\w+)(?:\s+extends\s+([^{]+?))?\s*\{")
RE_DTO_FIELD = re.compile(r"^\s*(\w+)\??:")
RE_MODEL_DECLARE = re.compile(r"^\s*declare public (\w+)\s*:")
RE_MODEL_COLUMN_DEC = re.compile(r"@column\b")
RE_MODEL_REL_DEC = re.compile(r"@(hasMany|hasOne|belongsTo|manyToMany|hasManyThrough|morphMany|morphTo|morphToMany)\b")

# ---- ③ 真接线判据----
# 符号源＝Transformer 层的导出类型名；产物 out 引用到它，才叫该域真过序列化层。
# 与 ②b 同一立场：**读结构不读名**——不按 `*DTO` 后缀筛。本树实测有 out 引用不带该后缀的 Transformer
# 导出面（`ScheduleFlowCursor`）；按后缀筛＝把判据挂在命名习惯上（②a/面名匹配那次踩过的坑）。
TRANSFORMERS_DIR = "server/app/transformers"
RE_EXPORT_TYPE = re.compile(r"^\s*export\s+(?:interface|type)\s+(\w+)", re.M)
RE_OUT_SYMBOL = re.compile(r"\b([A-Z]\w*)\b")

# ---- ④ 出参覆盖面漂移（CP-03-A＝生成器 Step 3b 那两条软 warn 的棘轮化；判据全文见模块头注 ④ 段）----
# 与生成器同视野的三处刻意选择：① 控制器只扫 `server/app/controllers` 顶层、跳过 `Api*` 文件；
# ② 只认 `XTransformer.item|collection` 这一种字面形态；③ 读原文不涂白注释。
# 三者都是**生成器本尊的口径**（`scanAllTransformerUsage()`），镜像一旦各自改良就和判据源分家——
# 对账由 tests/test_contract_baseline.py 的双口径用例负责，红时以生成器 stdout 为准修本镜像。
CONTROLLERS_DIR = "server/app/controllers"
RE_TF_CALL = re.compile(r"(\w+Transformer)\.(item|collection)")
RE_DTO_IN_VALUE = re.compile(r"\w+DTO", re.ASCII)  # 与 TS 的 `(\w+DTO)` 同形：ASCII 词字符、词尾不要求边界
RE_OUT_MAP_ROW = re.compile(
    r"^\s*'([^']+)'\s*:\s*(?:"
    r"'((?:[^'\\]|\\.)*)'"
    r"|"
    r'"((?:[^"\\]|\\.)*)"'
    r")"
)


BASELINE_PATH = "canon.d/contract.yaml"
METRIC_KEYS = ("bypassSites", "implicitBareFaces", "bareOutFaces", "bareOutUnknownFaces",
               "bareOutRowProjectionFaces", "transformerDomainsWired", "transformerDomainsTotal",
               "unregisteredTransformerFaces")

_SAMPLE_CAP = 10  # --check 漂移时每个指标打印的命中样例条数


def _ts_files(root: Path) -> list[Path]:
    base = root / SCAN_DIR
    if not base.is_dir():
        # 以下各条 fail-loud 点名里的路径一律出 `.as_posix()` 形：这些串同时是守卫断言读的
        # needle（tests/test_contract_baseline.py 按 POSIX 写死 `server/app/models` 等），
        # Windows 原生形带反斜杠 ⇒ needle 读不到、在机上判成「没点名」而假红（实测）。
        raise FileNotFoundError(f"扫描面缺失：{base.as_posix()}（--root 指错树？）")
    return sorted(p for p in base.glob(TS_GLOB) if "node_modules" not in p.parts)


def _rel(root: Path, p: Path) -> str:
    return p.resolve().relative_to(root.resolve()).as_posix()


def _in_audit_call(lines: list[str], idx: int) -> bool:
    """判 `.toJSON()` 所在调用是否为快照面：自本行向上回溯涂白行，窗口内出现 `audit(` 即判快照。

    遇空行（注释涂白后同为空）或行尾 `;`/`{`/`}` 即判语句边界、停止回溯；回溯上限 12 行。
    """
    for i in range(idx, max(-1, idx - 12), -1):
        t = lines[i].strip()
        if RE_AUDIT_EXEMPT.search(t):
            return True
        if not t:
            return False
        if t.endswith(";") or t.endswith("}"):
            return False
        if t.endswith("{") and RE_BLOCK_OPEN.search(t):
            return False
    return False


def scan(root: Path) -> dict:
    """现查验收基线各值。返回 {metrics: {METRIC_KEYS 非负 int}, details: {分类站点/面明细}}。"""
    body_sites: list[tuple[str, int, str]] = []
    tojson_sites: list[tuple[str, int, str]] = []
    datarow_sites: list[tuple[str, int, str]] = []
    for f in _ts_files(root):
        rel = _rel(root, f)
        src = f.read_text(encoding="utf-8", errors="replace")
        stripped_lines = strip_comments_and_strings(src).splitlines()
        orig_lines = src.splitlines()
        for ln, (s, o) in enumerate(zip(stripped_lines, orig_lines), 1):
            if RE_TOJSON.search(s) and not (
                RE_SNAPSHOT_WORD.search(s) or _in_audit_call(stripped_lines, ln - 1)
            ):
                tojson_sites.append((rel, ln, o.strip()))
            if RE_DATA_ROWS.search(s):
                datarow_sites.append((rel, ln, o.strip()))
            if rel not in BOUNDARY_FILES and RE_BODY_READ.search(s):
                body_sites.append((rel, ln, o.strip()))

    meta_actions = _block_keys(root / REGISTRY_PATH, "export const ACTION_META", RE_BLOCK_KEY_OBJ)
    exact_actions = _block_keys(root / GEN_TYPES_PATH, "const EXACT_OUT_TYPES", RE_BLOCK_KEY_ANY)
    unregistered = sorted(meta_actions - exact_actions)
    all_domains = {a.split(".")[0] for a in meta_actions}

    emitted = _contract_outs(root)
    # ③ 分子：产物 out 引用到 Transformer 层导出符号才算已接线。
    tf_symbols = _transformer_symbols(root)
    wired_domains = {a.split(".")[0] for a in meta_actions
                     if emitted.get(a) and tf_symbols.intersection(RE_OUT_SYMBOL.findall(emitted[a]))}
    # 旧「落籍手工投影表」口径只作 --list 对照（与是否真过序列化层无关），两口径分歧名册逐条可见
    luoji_domains = {a.split(".")[0] for a in (meta_actions & exact_actions)}
    # 产物未发射的 action 与落到基底 unknown 的 action 同判「出参无型」
    bare_unknown = sorted(a for a in meta_actions if emitted.get(a) is None)
    # ②b 第二式＝结构识别的全列镜像面（判据见 _full_projection_faces；面名不参与判定）
    bare_row = _full_projection_faces(emitted, meta_actions,
                                      _dto_field_sets(root), _model_column_sets(root))
    # 诊断式（二）（不入基线、不执法）：out 里仍带 `Record<string, unknown>`／`<string, any>` 值域逃逸的 action
    # ——键面看着全、值却无型（如 `{ swaps: Record<string, unknown>[] }`），是 ②b 的下一层。
    wide_value = sorted(a for a in meta_actions
                        if emitted.get(a) and RE_WIDE_VALUE.search(emitted[a]))
    # 诊断式（一）（不入基线、不执法）：未落籍面里的裸腿＝上述宽值面 ∩ 未落籍 EXACT_OUT_TYPES。
    # 这批面②b 与③两头都看不见（互盲盲区，取证 G⑧），故单列名册。
    bare_leg_unregistered = sorted(set(wide_value) - exact_actions)
    # ④ 出参覆盖面漂移（CP-03-A，「甲·改成增量棘轮」）＝生成器 Step 3b 两条 warn 的镜像；
    # ④甲 入棘轮、④乙 只 --list 诊断（判据与两侧口径的选择见模块头注 ④ 段）。
    out_tf_gaps, out_unconsumed = _out_coverage_faces(root)

    bypass = len(body_sites) + len(tojson_sites) + len(datarow_sites)
    metrics = {
        "bypassSites": bypass,
        "implicitBareFaces": len(unregistered),
        "bareOutFaces": len(bare_unknown) + len(bare_row),
        "bareOutUnknownFaces": len(bare_unknown),
        "bareOutRowProjectionFaces": len(bare_row),
        "transformerDomainsWired": len(wired_domains),
        "transformerDomainsTotal": len(all_domains),
        "unregisteredTransformerFaces": len(out_tf_gaps),
    }
    details = {
        "body": body_sites,
        "tojson": tojson_sites,
        "datarow": datarow_sites,
        "unregistered_actions": unregistered,
        "bare_unknown_actions": bare_unknown,
        "bare_row_actions": bare_row,
        "wide_value_actions": wide_value,
        "bare_leg_unregistered_actions": bare_leg_unregistered,
        "out_tf_gaps": out_tf_gaps,
        "out_unconsumed_dtos": out_unconsumed,
        "wired_domains": sorted(wired_domains),
        "total_domains": sorted(all_domains),
        "luoji_domains": sorted(luoji_domains),
        "wired_unregistered_domains": sorted(wired_domains - luoji_domains),
        "luoji_only_domains": sorted(luoji_domains - wired_domains),
    }
    return {"metrics": metrics, "details": details}


def _transformer_symbols(root: Path) -> set[str]:
    """③ 真接线判据的符号源：`server/app/transformers/**` 里 `export` 的 interface／type 名。

    先涂白注释与字符串再生效——注释里的示例 `export interface` 会把域数虚增。
    fail-loud：目录缺失或零导出类型一律抛错（rc=2）。判据源损坏时若静默返回空集，
    整层 Transformer 退役会被读成「已接线域＝0」以外的任意形状，棘轮闸就此失去意义。
    """
    base = root / TRANSFORMERS_DIR
    if not base.is_dir():
        raise FileNotFoundError(f"Transformer 层缺失：{base.as_posix()}（③ 真接线判据的符号源，--root 指错树？）")
    names: set[str] = set()
    for f in sorted(base.glob(TS_GLOB)):
        if "node_modules" in f.parts:
            continue
        src = strip_comments_and_strings(f.read_text(encoding="utf-8", errors="replace"))
        names.update(RE_EXPORT_TYPE.findall(src))
    if not names:
        raise RuntimeError(f"{base.as_posix()} 解析出 0 个导出类型（形态漂移，③ 真接线判据源损坏）")
    return names


def _contract_outs(root: Path) -> dict[str, str | None]:
    """解析发射产物，返回 action → out 串（无 out override ⇒ None＝落到基底 unknown）。

    fail-loud：产物缺失/锚点缺失/零条目一律抛错（rc=2），不静默给出「零裸面」的假绿。
    """
    p = root / CONTRACT_ARTIFACT_PATH
    try:
        content = p.read_text(encoding="utf-8")
    except OSError as e:
        raise FileNotFoundError(f"契约产物缺失：{p.as_posix()}（②b 取数源，{e}）") from e
    if "export interface ActionContract {" not in content:
        raise RuntimeError(f"{p.as_posix()} 缺锚点「export interface ActionContract {{」（产物形态变更，②b 判据源损坏）")
    outs: dict[str, str | None] = {}
    for line in content.splitlines():
        m = RE_CONTRACT_ENTRY.match(line)
        if not m:
            continue
        tail = m.group(2)
        om = RE_CONTRACT_OUT.search(tail)
        outs[m.group(1)] = om.group(1).strip() if om else None
    if not outs:
        raise RuntimeError(f"{p.as_posix()} 解析出 0 条契约条目（缩进/形态漂移，②b 判据源损坏）")
    return outs


def _dto_field_sets(root: Path) -> dict[str, set[str]]:
    """DTO 名 → 顶层键集（`extends` 递归并入父面键）。

    fail-loud：产物缺失或零 interface 一律抛错（②b 结构判据源损坏时禁给「零全列镜像」的假绿）。
    """
    p = root / DTOS_ARTIFACT_PATH
    try:
        content = p.read_text(encoding="utf-8")
    except OSError as e:
        raise FileNotFoundError(f"DTO 产物缺失：{p.as_posix()}（②b 结构判据取数源，{e}）") from e
    # 必须先涂掉注释与字符串：产物里 `/** …｛user_id, role｝… */` 这类带括号的说明行会把深度跟踪打歪，
    # 后果是首个 interface 永不收口、其后上百个面被当成字段吞掉（实测只剩 13 个面，判据静默失真）。
    content = strip_comments_and_strings(content)
    declared: dict[str, set[str]] = {}
    parents: dict[str, list[str]] = {}
    cur: str | None = None
    depth = 0
    for line in content.splitlines():
        if cur is None:
            m = RE_DTO_IFACE.match(line)
            if m:
                cur = m.group(1)
                parents[cur] = [x.strip() for x in re.split(r"[,\s]+", m.group(2) or "") if x.strip()]
                declared[cur] = set()
                depth = line.count("{") - line.count("}")
            continue
        before = depth
        depth += line.count("{") - line.count("}")
        if depth < 0:
            depth = 0
        if before == 1:  # 只取顶层键：嵌套对象字面量里的同名键不算出网面键
            fm = RE_DTO_FIELD.match(line)
            if fm:
                declared[cur].add(fm.group(1))
        if depth == 0 and "}" in line:
            cur = None
    if not declared:
        raise RuntimeError(f"{p.as_posix()} 解析出 0 个 interface（产物形态漂移，②b 结构判据源损坏）")
    memo: dict[str, set[str]] = {}

    def union(name: str, trail: frozenset[str] = frozenset()) -> set[str]:
        if name in memo:
            return memo[name]
        if name in trail or name not in declared:
            return set()
        acc = set(declared[name])
        for base in parents.get(name, []):
            acc |= union(base, trail | {name})
        memo[name] = acc
        return acc

    return {name: union(name) for name in declared}


def _model_column_sets(root: Path) -> dict[str, set[str]]:
    """模型类名 → 列名集（只认 `@column` 装饰的 `declare public`，关系声明与派生属性一律排除）。

    排除关系列是判据成立的前提：`@morphMany` 之类挂在 `declare public comments` 上，
    若误当列就会让真投影面（DTO 未带关系键）被读成「缺列＝已裁剪」而误洗白。
    """
    base = root / MODELS_DIR
    if not base.is_dir():
        raise FileNotFoundError(f"模型面缺失：{base.as_posix()}（②b 结构判据的列集源，--root 指错树？）")
    out: dict[str, set[str]] = {}
    for f in sorted(base.glob("*.ts")):
        lines = f.read_text(encoding="utf-8", errors="replace").splitlines()
        cols: set[str] = set()
        for i, line in enumerate(lines):
            m = RE_MODEL_DECLARE.match(line)
            if not m:
                continue
            dec = ""
            for j in range(i - 1, max(-1, i - 7), -1):  # 向前找最近的装饰器行
                t = lines[j].strip()
                if t.startswith("@"):
                    dec = t
                    break
                if not t or t.startswith("//") or t.startswith("*"):
                    continue
                break
            if RE_MODEL_COLUMN_DEC.search(dec) and not RE_MODEL_REL_DEC.search(dec):
                cols.add(m.group(1))
        if cols:
            out[f.stem] = cols
    return out


def _singularize(model_name: str) -> str:
    for suf, rep in (("ies", "y"), ("es", ""), ("s", "")):
        if model_name.endswith(suf) and len(model_name) > len(suf):
            return model_name[: -len(suf)] + rep
    return model_name


def _models_for_dto(dto_name: str, singular_map: dict[str, str]) -> list[str]:
    """DTO 名 → 候选模型类名表：剥 `RowDTO` 后缀后，凡单数名是其前缀的模型都算，按前缀长到短排。

    多候选是判据保守性的关键：`ItemMasterDetailRowDTO` 既可读成 ItemMasters 的明细面，也可读成
    Items 行投影面（wire.ts:65 的注实际是后者）。只取最长前缀会放过另一种读法＝以**错理由**判绿；
    改为「任一候选被全列出网即判红」，判绿就只在每种读法都真裁了列时才发生。
    """
    stem = dto_name[:-len("RowDTO")] if dto_name.endswith("RowDTO") else dto_name
    hits = [(len(sing), model) for model, sing in singular_map.items()
            if stem == sing or stem.startswith(sing)]
    return [model for _, model in sorted(hits, key=lambda x: (-x[0], x[1]))]


def _full_projection_faces(outs: dict[str, str | None], meta: set[str],
                           dto_fields: dict[str, set[str]],
                           model_cols: dict[str, set[str]]) -> list[tuple[str, tuple[str, ...]]]:
    """②b 结构判据：产物 out 引用的 DTO 里，只要有一面把模型列一字不裁地全出网就判该 action 红。

    返回 (action, 命中的全列镜像面名) 明细；不可解析的 `*RowDTO` 保守判红并标 `?模型未匹配`。
    """
    singular_map = {m: _singularize(m) for m in model_cols}
    faces: list[tuple[str, tuple[str, ...]]] = []
    for action in sorted(meta):
        out = outs.get(action)
        if not out:
            continue
        hits: list[str] = []
        for name in dict.fromkeys(RE_ANY_DTO.findall(out)):  # 同一 out 里重复引用同一面只记一次
            models = _models_for_dto(name, singular_map)
            if not models:
                if RE_ROW_DTO.fullmatch(name):
                    hits.append(f"{name}?模型未匹配")
                continue
            keys = dto_fields.get(name, set())
            mirrored = [m for m in models if keys and keys >= model_cols[m]]
            if mirrored:
                m = mirrored[0]
                hits.append(f"{name}={m}（{len(keys)} 键全出 {len(model_cols[m])} 列）")
        if hits:
            faces.append((action, tuple(hits)))
    return faces


def _block_keys(path: Path, opener: str, key_re: re.Pattern) -> set[str]:
    """从 TS 文件截取 `opener` 起、首个顶格 `}`/`};` 收的注册表块，收集块内键名。"""
    try:
        content = path.read_text(encoding="utf-8")
    except OSError as e:
        raise FileNotFoundError(f"登记表源缺失：{path.as_posix()}（{e}）") from e
    keys: set[str] = set()
    in_block = False
    for line in content.splitlines():
        if not in_block:
            if opener in line:
                in_block = True
            continue
        if line.strip().startswith("}"):
            break
        m = key_re.match(line)
        if m:
            keys.add(m.group(1))
    if not in_block:
        raise RuntimeError(f"{path.as_posix()} 未找到登记块（锚点「{opener}」缺失，口径源损坏）")
    return keys


def _exact_out_values(root: Path) -> tuple[set[str], list[tuple[str, str]]]:
    """`EXACT_OUT_TYPES` 的**值字面量**名册（＝TS 侧 `Object.values(EXACT_OUT_TYPES)` 的同一视野）。

    返回 (块内出现过的 DTO 名集合, [(action 键, 值字面量)])。只认登记行的引号本体：块内注释、
    示例源码一概不进视野——把注释算进来会让 ④甲 漏判（在表里注释一句 `PurposeDTO` 就能把真未登记的那枚
    洗白），而这正是本条要防的假阴方向。登记行取不出字面量值＝口径源损坏，直接抛（禁静默少读一行）。
    """
    path = root / GEN_TYPES_PATH
    try:
        content = path.read_text(encoding="utf-8")
    except OSError as e:
        raise FileNotFoundError(f"登记表源缺失：{path.as_posix()}（{e}）") from e
    rows: list[tuple[str, str]] = []
    in_block = False
    for line in content.splitlines():
        if not in_block:
            if "const EXACT_OUT_TYPES" in line:
                in_block = True
            continue
        s = line.strip()
        if s.startswith("}"):
            break
        if not s or s.startswith("//") or s.startswith("/*") or s.startswith("*"):
            continue
        m = RE_OUT_MAP_ROW.match(line)
        if not m:
            raise RuntimeError(
                f"{path.as_posix()} 的 EXACT_OUT_TYPES 登记行取不出值字面量：{s[:80]}——"
                "④甲 的值名册会漏读该键，禁静默跳过（改判据前先确认生成器侧仍是一行一键的字面量表）"
            )
        rows.append((m.group(1), m.group(2) if m.group(2) is not None else m.group(3)))
    if not in_block:
        raise RuntimeError(f"{path.as_posix()} 未找到登记块（锚点「const EXACT_OUT_TYPES」缺失，口径源损坏）")
    dtos: set[str] = set()
    for _, value in rows:
        dtos.update(RE_DTO_IN_VALUE.findall(value))
    return dtos, rows


def _out_coverage_faces(root: Path) -> tuple[list[tuple[str, str, list[str]]], list[str]]:
    """④ 两面名册。返回 (④甲 未登记的在用 Transformer, ④乙 落籍表里控制器找不到的 DTO)。

    ④甲 是入棘轮的那一面；④乙 只进 --list（判据为何只诊断，见模块头注 ④ 乙段）。
    """
    dto_names, _rows = _exact_out_values(root)
    controllers = root / CONTROLLERS_DIR
    if not controllers.is_dir():
        raise FileNotFoundError(f"控制器目录缺失：{controllers.as_posix()}（--root 指错树？）")
    tf_dir = root / TRANSFORMERS_DIR
    used: dict[str, list[str]] = {}
    for f in sorted(controllers.glob("*.ts")):
        if f.name.startswith("Api"):
            continue
        rel = _rel(root, f)
        src = f.read_text(encoding="utf-8", errors="replace")
        for ln, line in enumerate(src.splitlines(), 1):
            for m in RE_TF_CALL.finditer(line):
                used.setdefault(m.group(1), []).append(f"{rel}:{ln}")
    unregistered: list[tuple[str, str, list[str]]] = []
    for tf in sorted(used):
        dto = tf.replace("Transformer", "DTO")
        if dto in dto_names:
            continue
        if not (tf_dir / (tf.replace("Transformer", "") + ".ts")).is_file():
            continue  # 无独立 DTO 文件＝生成器侧同为「跳过」，不计面
        unregistered.append((tf, dto, used[tf][:3]))
    unconsumed = sorted(dto for dto in dto_names
                        if dto.replace("DTO", "Transformer") not in used)
    return unregistered, unconsumed


# ---- 基线件读写 ----
_BASELINE_HEADER = """\
# ===== 三端契约层阶段一验收「三元组」committed 基线件（SSOT）=====
# 数值单源 = 现查重钉：python3 tools/gen_contract_baseline.py --write
# 漂移闸（判据与取数口径见 tools/gen_contract_baseline.py 头注，逐条可解释）：
#   python3 tools/gen_contract_baseline.py --check   # 基线 vs 现查不一致 exit 1（精确对账）
#   python3 tools/gen_contract_baseline.py --ratchet # 棘轮闸（门禁挂此项：退步 exit 1，收敛判绿并提示重钉）
#   python3 tools/gen_contract_baseline.py --list    # 站点明细（守卫红了据此排查）
# 禁手写数字：本文件数值只允许由 --write 产出；散文文档与本表只留指针，禁复制数值副本。
# asOf = 最近一次现查重钉取证日期；渲染出口 = docs/system/STATE_CANON.md（GEN:BLOCK state）。
"""


def render_baseline(metrics: dict, as_of: str) -> str:
    lines = [_BASELINE_HEADER, "version: 2", "note: 契约层阶段一验收基线（②＝②a 口径对照＋②b 真裸模型面双数入册；"
             "③＝真接线口径，名册分歧见 --list；"
             "④甲＝在用而未落籍的 Transformer 面数，按增量棘轮只降不升；"
             "现查重钉，禁手填）。",
             f"asOf: '{as_of}'",
             "tool: 'python3 tools/gen_contract_baseline.py --write'"]
    for k in METRIC_KEYS:
        lines.append(f"{k}: {int(metrics[k])}")
    return "\n".join(lines) + "\n"


def load_baseline(root: Path) -> dict:
    p = root / BASELINE_PATH
    if not p.is_file():
        raise FileNotFoundError(f"基线件缺失：{p.as_posix()}（先跑 --write 现查重钉）")
    data = yaml.safe_load(p.read_text(encoding="utf-8"))
    missing = [k for k in METRIC_KEYS if k not in data]
    if missing:
        raise RuntimeError(f"基线件缺键：{missing}（应含 {'/'.join(METRIC_KEYS)}）")
    return data


def _sample_lines(kind: str, details: dict) -> list[str]:
    if kind == "bypassSites":
        rows = [("入参旁路", s) for s in details["body"]] + \
               [("裸模型出网(toJSON)", s) for s in details["tojson"]] + \
               [("裸模型出网(data:rows)", s) for s in details["datarow"]]
        return [f"  {rel}:{ln} — {tag}｜{code[:90]}" for tag, (rel, ln, code) in rows[:_SAMPLE_CAP]]
    if kind == "implicitBareFaces":
        return [f"  {a} — 出参未落籍手工投影表（②a 旧口径，只作对照）" for a in details["unregistered_actions"][:_SAMPLE_CAP]]
    if kind == "bareOutFaces":
        rows = [f"  {a} — ②b 出参无型（基底 unknown）" for a in details["bare_unknown_actions"]]
        rows += [f"  {a} — ②b 出参＝模型全列镜像 {' '.join(names)}" for a, names in details["bare_row_actions"]]
        return rows[:_SAMPLE_CAP]
    if kind == "bareOutUnknownFaces":
        return [f"  {a} — 出参无型（基底 unknown）" for a in details["bare_unknown_actions"][:_SAMPLE_CAP]]
    if kind == "bareOutRowProjectionFaces":
        return [f"  {a} — 出参＝模型全列镜像 {' '.join(names)}"
                for a, names in details["bare_row_actions"][:_SAMPLE_CAP]]
    if kind == "transformerDomainsWired":
        return [f"  {dom} — 该域无一 action 的产物 out 引用 Transformer 层导出类型（出参未过序列化层）"
                for dom in sorted(set(details["total_domains"]) - set(details["wired_domains"]))[:_SAMPLE_CAP]]
    if kind == "unregisteredTransformerFaces":
        return [f"  {tf} → {dto} — 控制器在用（{sites[0]}）但该 DTO 未落籍 EXACT_OUT_TYPES"
                for tf, dto, sites in details["out_tf_gaps"][:_SAMPLE_CAP]]
    return []


def cmd_write(root: Path) -> int:
    data = scan(root)
    text = render_baseline(data["metrics"], datetime.date.today().isoformat())
    out = root / BASELINE_PATH
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text, encoding="utf-8")
    print(f"[contract-baseline] 已现查重钉 {out.relative_to(root)}：" + _fmt(data["metrics"]))
    return 0


def cmd_check(root: Path) -> int:
    fresh = scan(root)
    baseline = load_baseline(root)
    diffs: list[str] = []
    for k in METRIC_KEYS:
        old, new = baseline[k], fresh["metrics"][k]
        if int(old) != int(new):
            diffs.append(f"  {k}: 基线 {old} → 现查 {new}（Δ{int(new) - int(old):+d}）")
            samples = _sample_lines(k, fresh["details"])
            if samples:
                diffs.append("    命中站点样例：")
                diffs.extend(samples)
    if diffs:
        print("[contract-baseline] ❌ 三元组漂移（基线 ≠ 现查）。逐条明细跑 "
              "`python3 tools/gen_contract_baseline.py --list`；确认为有意收敛后 "
              "`--write` 重钉并随同批提交：")
        print("\n".join(diffs))
        return 1
    print("[contract-baseline] ✅ 三元组与基线一致：" + _fmt(fresh["metrics"])
          + f"（取证日期 {baseline.get('asOf', '?')}）")
    return 0


# ②a（implicitBareFaces）**退出棘轮**：「乙·改口径」后它只作历史对照入册。
# 执法面移交 ②b（bareOutFaces＝产物 out 真裸的 action 数）。不为「让数好看」放宽：①③ 的执法一字未动，
# 且②b 判据比②a 更严——②a 只要手工表登记过就判收敛（哪怕产物仍是全列镜像），②b 直接读发射产物。
# ④甲（unregisteredTransformerFaces） 由「甲·改成增量棘轮」入执法、方向只降不升——
# 刻意**不是**报告原述的 `exit 1`：历史存量不当场全红，只拦新增（详工具头注 ④ 段）。
_RATCHET_DIRECTION = {"bypassSites": -1, "bareOutFaces": -1, "transformerDomainsWired": 1,
                      "unregisteredTransformerFaces": -1}


def cmd_ratchet(root: Path) -> int:
    """棘轮闸（挂门禁用）：只判「变差」为红，判「变好」为绿并提示基线陈旧。

    方向：旁路站点数与真裸模型面数（②b）只允许降（铁律 7.2 只进不退）；已接线覆盖域数只允许升。
    ②a 旧口径（implicitBareFaces）与总域数不执法、只随 --list 可见（前者作历史对照，后者随 action 增删自然变动）。
    精确对账仍走 --check（手工/验收用），门禁走本模式——否则并行会话的正常收敛会连坐成假红。
    """
    fresh = scan(root)
    baseline = load_baseline(root)
    regressions: list[str] = []
    improvements: list[str] = []
    for k, direction in _RATCHET_DIRECTION.items():
        old, new = int(baseline[k]), int(fresh["metrics"][k])
        delta = new - old
        if delta == 0:
            continue
        worse = (delta > 0) == (direction < 0)
        line = f"  {k}: 基线 {old} → 现查 {new}（Δ{delta:+d}）"
        if worse:
            regressions.append(line)
            samples = _sample_lines(k, fresh["details"])
            if samples:
                regressions.append("    命中站点样例：")
                regressions.extend(samples)
        else:
            improvements.append(line)
    if regressions:
        print("[contract-baseline] ❌ 契约层棘轮退步（比基线更差）。明细跑 "
              "`python3 tools/gen_contract_baseline.py --list`：")
        print("\n".join(regressions))
        return 1
    if improvements:
        print("[contract-baseline] 🟡 三元组比基线更收敛（棘轮绿）。基线件属陈旧快照，"
              "本批或后续批跑 `--write` 重钉即可（重钉只允许收紧，禁先扩再收）：")
        print("\n".join(improvements))
    print("[contract-baseline] ✅ 契约层棘轮未退步：" + _fmt(fresh["metrics"])
          + f"（基线取证日期 {baseline.get('asOf', '?')}）")
    return 0


def cmd_list(root: Path) -> int:
    data = scan(root)
    m, d = data["metrics"], data["details"]
    print("[contract-baseline] 现查值：" + _fmt(m))
    print(f"\n—— ① 入参旁路（{len(d['body'])} 站，绕过 actionBody() 单源）——")
    for rel, ln, code in d["body"]:
        print(f"  {rel}:{ln} — request.body()/body_ 散装读取｜{code[:100]}")
    print(f"\n—— ① 裸模型出网 · API 响应路径 toJSON（{len(d['tojson'])} 站；audit/before/after 快照已豁免）——")
    for rel, ln, code in d["tojson"]:
        print(f"  {rel}:{ln} — .toJSON() 出网｜{code[:100]}")
    print(f"\n—— ① 裸模型出网 · data:rows 形态（{len(d['datarow'])} 站）——")
    for rel, ln, code in d["datarow"]:
        print(f"  {rel}:{ln} — data: rows/row｜{code[:100]}")
    print(f"\n—— ②b 真裸模型面（{m['bareOutFaces']} 个 action：产物 out 无型或全列镜像；本项起棘轮）——")
    print(f"  · 出参无型／落到基底 unknown（{m['bareOutUnknownFaces']} 个）：")
    for a in d["bare_unknown_actions"]:
        print(f"    {a} — 产物无 out override（消费端读到的就是 unknown）")
    print(f"  · 出参＝模型全列镜像（结构判据：DTO 顶层键集 ⊇ 模型 `@column` 列集；{m['bareOutRowProjectionFaces']} 个）：")
    named = [a for a, hits in d["bare_row_actions"]
             if any(h.split("=")[0].split("?")[0].endswith("RowDTO") for h in hits)]
    print(f"    （其中面名带 `RowDTO` {len(named)} 个｜不带该后缀而结构同样全列 {m['bareOutRowProjectionFaces'] - len(named)} 个"
          f"＝原面名匹配的漏抓面，2026-10-02 判据改造后入执法）")
    for a, names in d["bare_row_actions"]:
        print(f"    {a} — {' '.join(names)}（字段裁剪白名单未生效）")
    print(f"\n—— ②a 旧口径对照：未落籍手工投影表（{m['implicitBareFaces']} 个 action，2026-10-02 起不执法）——")
    for a in d["unregistered_actions"]:
        print(f"  {a} — 登记于 ACTION_META、未落籍 EXACT_OUT_TYPES")
    print(f"\n—— 诊断（不入基线、不执法）· ②b 式（二）值域逃逸：out 仍带 `Record<string, unknown>`／`<string, any>`（{len(d['wide_value_actions'])} 个）——")
    print("  键面完整但值无型（如 `{ swaps: Record<string, unknown>[] }`），是 ②b 的下一层，2026-10-03 裁只诊断不执法：")
    for a in d["wide_value_actions"]:
        print(f"    {a}")
    print(f"\n—— 诊断（不入基线、不执法）· ②b 式（一）未落籍面的裸腿（{len(d['bare_leg_unregistered_actions'])} 个）——")
    print("  上述宽值面里未落籍 EXACT_OUT_TYPES 的那批：②b 红名单不认（只认全列镜像）、③ 分子也不认，两头互盲：")
    for a in d["bare_leg_unregistered_actions"]:
        print(f"    {a}")
    print(f"\n—— ③ Transformer 覆盖域（真接线口径）{m['transformerDomainsWired']}/{m['transformerDomainsTotal']} ——")
    print("  判据＝该域 ∃ action 的产物 out 引用 `server/app/transformers/**` 导出的类型符号（2026-10-03 老板裁「甲·先修口径为真接线」）")
    print("  已接线：" + " ".join(d["wired_domains"]))
    print("  未接线：" + " ".join(sorted(set(d["total_domains"]) - set(d["wired_domains"]))))
    print(f"  对照·旧「落籍手工投影表」口径 = {len(d['luoji_domains'])} 域（只诊断，2026-10-03 起退出执法）：")
    print("    " + " ".join(d["luoji_domains"]))
    print(f"  两口径分歧·真接线但未落籍（{len(d['wired_unregistered_domains'])}，旧口径的假阴侧＝out 已过序列化层、只是没手工登记）："
          + (" " + " ".join(d["wired_unregistered_domains"]) if d["wired_unregistered_domains"] else "无"))
    print(f"  两口径分歧·落籍但未真接线（{len(d['luoji_only_domains'])}，旧口径的假阳侧＝out 整串内联、未过 Transformer）："
          + (" " + " ".join(d["luoji_only_domains"]) if d["luoji_only_domains"] else "无"))
    print(f"\n—— ④甲 在用而未落籍的 Transformer（{m['unregisteredTransformerFaces']} 面；本项起棘轮，只降不升）——")
    print("  判据＝控制器里出现 `XTransformer.item|collection`、`server/app/transformers/` 目录下存在同名模块文件，"
          "而 `XDTO` 不在 EXACT_OUT_TYPES 的值字面量里（＝生成器 Step 3b 的第一条 warn 的镜像）")
    for tf, dto, sites in d["out_tf_gaps"]:
        print(f"    {tf} → {dto} — 在用 {' '.join(sites)}")
    print(f"\n—— 诊断（不入基线、不执法）· ④乙 落籍表引用而控制器找不到的 DTO（{len(d['out_unconsumed_dtos'])} 面）——")
    print("  生成器只认 `XTransformer.item|collection` 一种字面形态，间接调用／别名解构全都不认 ⇒ 名册以假阳为主，"
          "上棘轮＝给噪声上锁（判据见工具头注 ④ 乙段）：")
    for dto in d["out_unconsumed_dtos"]:
        print(f"    {dto}")
    return 0


def _fmt(m: dict) -> str:
    return (f"旁路站点 {m['bypassSites']}｜真裸模型面 {m['bareOutFaces']}"
            f"（无型 {m['bareOutUnknownFaces']}＋全列镜像 {m['bareOutRowProjectionFaces']}）"
            f"｜旧口径对照 {m['implicitBareFaces']}｜覆盖域 "
            f"{m['transformerDomainsWired']}/{m['transformerDomainsTotal']}"
            f"｜未落籍在用 Transformer {m['unregisteredTransformerFaces']}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="契约层阶段一验收三元组现查 + 基线重钉（判据见模块头注）")
    g = parser.add_mutually_exclusive_group(required=True)
    g.add_argument("--write", action="store_true", help="现查三个数并重钉 canon.d/contract.yaml")
    g.add_argument("--check", action="store_true", help="漂移闸：现查 vs 基线，不一致 exit 1（精确对账，手工/验收用）")
    g.add_argument("--ratchet", action="store_true", help="棘轮闸：只判比基线差为红，收敛为绿并提示重钉（门禁用本模式）")
    g.add_argument("--list", action="store_true", help="打印全量站点/面明细（文件:行 — 形态）")
    parser.add_argument("--root", default=None, help="替代树根目录（守卫用例喂临时样本；默认本工具所在仓）")
    args = parser.parse_args(argv)
    root = Path(args.root).resolve() if args.root else ROOT_DEFAULT
    try:
        if args.write:
            return cmd_write(root)
        if args.check:
            return cmd_check(root)
        if args.ratchet:
            return cmd_ratchet(root)
        return cmd_list(root)
    except (FileNotFoundError, RuntimeError) as e:
        print(f"[contract-baseline] 错误（fail-loud）：{e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
