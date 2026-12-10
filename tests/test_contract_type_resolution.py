# -*- coding: utf-8 -*-
"""丁批（2026-10-07·37 枚 xprj 出参无型的收口面）：契约产物的**类型可达性**与**收割出处**双闸。

G-IMP（tests/test_contract_dts_imports.py）守的是「被引用的名字必须落 import」这一侧；
本档补它看不见的三侧，全部由本批实测暴露过的形态反推：

① 产物自证可编译（skipLibCheck 关掉跑真 tsc）——
   G-IMP 只查 action-contract.d.ts 一侧的名字，且**从不编译**；dtos.d.ts 内部若出现
   悬空引用（服务层类型被搬进来了、它引用的另一枚没搬），两侧闸都不红、三端 tsc 又因
   skipLibCheck 不查 .d.ts 而全绿，端上拿到的仍是静默 any。
   实测：本批首跑就是靠这条抓到 `CategoryDTO`（见 ②）。

② 反向 unused import 闸（imported ⇒ 必被已发射条目引用）——
   `category.*` 的 action key 早在批C-2 随域更名摘除（现查 registry 里 `'category.` 零命中），
   但手工表 EXACT_OUT_TYPES 留着 `'category.list': 'CategoryDTO[]'` 两行残迹；旧收集器扫的是
   **整张表**而非**已发射面**，于是产物 import 了一枚 dtos.d.ts 查无此型的名字
   （`tsc --skipLibCheck false` 报 TS2305，HEAD 版产物同现＝既存缺陷、非本批引入）。

③ 服务层类型闭包的出处对账——
   dtos.d.ts 尾部「服务层类型闭包」段的每一枚名字，必须在 `server/app/**` 真有同名顶层
   `type`／`interface`／`enum` 声明。收割器的 fail-closed（同名多形态／找不到声明＝整条不搬）
   靠这条兜底：哪天有人把该段改成手工塞名，或生成器不再核对声明面，本闸即红。

④ xprj 域逐枚有 out（本批裁定的按域补真名册）——
   registry 的 ACTION_META 里每枚 `xprj.*` action 都必须在产物里有 `out:`。
   全局棘轮 bareOutFaces 已为 0，本枚把失败信息点名到域与 action，避免「棘轮退步 22 枚」
   这类要再查一轮的报错。

判据一律读结构不读名册；覆盖面自证（禁「扫到 0 条也算绿」）逐条自带。
"""
import os
import re
import shutil
import subprocess

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PKG = os.path.join(ROOT, "packages", "common")
CONTRACT = os.path.join(PKG, "action-contract.d.ts")
DTOS = os.path.join(PKG, "dtos.d.ts")
SERVER = os.path.join(ROOT, "server")
REGISTRY = os.path.join(SERVER, "app", "api", "registry.ts")
APP_DIR = os.path.join(SERVER, "app")
# 生成器本体（③ 的「收割机制仍在」验收面：段头文案与 harvestTypeClosure 都必须还在）
GEN_TYPES = os.path.join(SERVER, "scripts", "gen_action_types.ts")

# 服务层闭包段的段头（生成器 dtos.d.ts 尾段锚点；文案改了本闸必须同步＝两侧不许悄悄分家）
SERVICE_SECTION = "// ── 服务层类型闭包（按引用面收割，非 transformers 产出；名字与服务层声明逐字一致）──"

# 于是 ② 的「已发射引用面」被少数名字→多数名字误报成陈旧 import。
_ENTRY = re.compile(r"^\s*'([A-Za-z_]+(?:\.[A-Za-z_]+)+)':\s*(ActionContractEntry.*)$", re.M)
_IMPORT = re.compile(r"^import type \{([^}]*)\} from '\./dtos'", re.M)
_DECL = re.compile(r"^(?:export\s+)?(?:type|interface|enum)\s+([A-Za-z0-9_]+)", re.M)
_TYPE_REF = re.compile(r"\b([A-Z][A-Za-z0-9_]{2,})\b")
_BUILTIN = {
    "ActionContract", "ActionContractEntry", "Array", "Boolean", "Date", "Function",
    "Map", "Number", "Object", "Promise", "Record", "Set", "String", "Symbol", "Uint8Array",
}


def _read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def _entries(text):
    return _ENTRY.findall(text)


def _imported(text):
    m = _IMPORT.search(text)
    return {n.strip() for n in m.group(1).split(",") if n.strip()} if m else set()


# ───────────────────────── ① 产物在关掉 skipLibCheck 后必须编得过 ─────────────────────────

def _tsc_bin():
    exe = shutil.which("node")
    if not exe:
        pytest.fail("PATH 里没有 node——本枚要跑真 tsc。环境未备齐时先跑 bash scripts/bootstrap-dev.sh")
    tscc = os.path.join(SERVER, "node_modules", "typescript", "bin", "tsc")
    if not os.path.exists(tscc):
        pytest.fail(f"缺 {tscc}——先跑 bash scripts/bootstrap-dev.sh 补依赖")
    return exe, tscc


def _run_tsc(files_dir):
    """把两份产物放进临时目录，用 tsconfig 显式列根文件＋skipLibCheck=false 跑 tsc --noEmit。"""
    exe, tscc = _tsc_bin()
    cfg = files_dir / "tsconfig.json"
    cfg.write_text(
        '{\n  "compilerOptions": {"target": "ES2020", "module": "ESNext", '
        '"moduleResolution": "Bundler", "strict": false, "noEmit": true, '
        '"skipLibCheck": false},\n  "files": ["dtos.d.ts", "action-contract.d.ts"]\n}\n',
        encoding="utf-8",
    )
    return subprocess.run(
        [exe, tscc, "-p", str(cfg)], capture_output=True, text=True, timeout=300,
    )


def test_products_compile_without_skip_lib_check(tmp_path):
    """入库产物自证：两份 d.ts 作为根文件、skipLibCheck 关掉，tsc 必须零错。

    覆盖面自证＝断言本轮真的编译了两份文件（产物存在且非空），并断言 rc 与 stderr 同源；
    tsc 没跑起来（rc 非 0 且无 `error TS` 行）同样判红，不接受「没输出就算绿」。
    """
    for p in (CONTRACT, DTOS):
        assert os.path.getsize(p) > 1000, f"{p} 体积异常＝产物未生成/被截断，本闸无面可编"
        shutil.copy(p, tmp_path / os.path.basename(p))
    r = _run_tsc(tmp_path)
    errs = re.findall(r"error TS\d+.*", r.stdout + r.stderr)
    assert r.returncode == 0 or errs, (
        f"tsc rc={r.returncode} 却一条 error 都没打＝本轮没编译成功，判红不判绿：{r.stderr[-400:]}"
    )
    assert not errs, "产物在 skipLibCheck=false 下编不过（悬空类型名／缺导出成员）：\n" + "\n".join(errs[:10])


def test_tsc_face_catches_dangling_export_sample(tmp_path):
    """差分自证·必抓：复刻 `CategoryDTO` 形态（import 了 dtos 查无此型）必须被 ① 抓到。"""
    (tmp_path / "dtos.d.ts").write_text(
        "export interface RealDTO { id: number }\n", encoding="utf-8",
    )
    (tmp_path / "action-contract.d.ts").write_text(
        "import type { MissingDTO, RealDTO } from './dtos'\n"
        "export interface ActionContractEntry { in: Record<string, unknown>; out: unknown }\n"
        "export interface ActionContract {\n"
        "  'x.y': ActionContractEntry & { out: { rows: MissingDTO[]; real: RealDTO } }\n"
        "}\n",
        encoding="utf-8",
    )
    r = _run_tsc(tmp_path)
    assert r.returncode != 0, "缺导出成员的样本竟编得过＝① 是假闸"
    assert "MissingDTO" in (r.stdout + r.stderr), f"报错没点名缺的名：{r.stdout[:400]}"


# ─────────────────────② imported ⇒ 必被已发射条目用到（禁陈旧 import） ─────────────────────

def _unused_imports(text):
    """产物 import 名单里，没有任何**已发射契约条目**引用的名字（＝手工表残迹被扫进 import）。"""
    imported = _imported(text)
    used = set()
    for _, body in _entries(text):
        used.update(_TYPE_REF.findall(body))
    return sorted(n for n in imported if n not in used)


def test_no_stale_import_in_contract():
    """活树硬零：契约的 import 行只准服务已发射条目。

    未发射的手工表条目（域已更名／action 已摘 key）不该把它的类型名带进 import——
    名字一旦在 dtos.d.ts 里不存在就是 TS2305，存在则是「契约引用了没人产出的面」＝端上假精度。
    """
    text = _read(CONTRACT)
    assert _imported(text), "产物没有 import 行＝本闸扫不到面，判红"
    unused = _unused_imports(text)
    assert not unused, (
        "action-contract.d.ts import 了未被任何已发射条目引用的类型名（手工表残迹）：" + ", ".join(unused)
    )


def test_unused_import_checker_catches_sample():
    """差分自证·必抓：造一条「import 了但没人用」的样本，本闸必须点名。"""
    sample = (
        "import type { UsedDTO, StaleDTO } from './dtos'\n"
        "export interface ActionContractEntry { in: Record<string, unknown>; out: unknown }\n"
        "export interface ActionContract {\n"
        "  'a.b': ActionContractEntry & { out: { rows: UsedDTO[] } }\n"
        "}\n"
    )
    assert _unused_imports(sample) == ["StaleDTO"]


def test_unused_import_checker_accepts_camel_case_action_key():
    """差分自证·零误报：camelCase 的 action 键（`admin.backupList`）也是已发射面。

    条目读法一旦只认小写段，该条引用的类型名就读不到，② 会把**在用**的名字报成陈旧 import
    ——本枚首跑正是这样误报了 10 枚（`AdminBackupLogDTO` 等），故把它钉成样本。
    """
    sample = (
        "import type { AdminBackupLogDTO } from './dtos'\n"
        "export interface ActionContractEntry { in: Record<string, unknown>; out: unknown }\n"
        "export interface ActionContract {\n"
        "  'admin.backupList': ActionContractEntry & { out: { backups: AdminBackupLogDTO[] } }\n"
        "}\n"
    )
    assert _unused_imports(sample) == []


def test_unused_import_checker_accepts_complete_sample():
    """差分自证·零误报：import 名单与已发射引用面相等时不得判红（ActionContractEntry 走自声明）。"""
    sample = (
        "import type { UsedDTO } from './dtos'\n"
        "export interface ActionContractEntry { in: Record<string, unknown>; out: unknown }\n"
        "export interface ActionContract {\n"
        "  'a.b': ActionContractEntry & { out: { rows: UsedDTO[] } }\n"
        "}\n"
    )
    assert _unused_imports(sample) == []


# ─────────────────────────── ③ 收割段的出处对账 ───────────────────────────

def _service_section_names(text):
    """dtos.d.ts 尾部服务层闭包段里声明的类型名（段不存在＝空列表）。"""
    idx = text.find(SERVICE_SECTION)
    if idx < 0:
        return []
    return _DECL.findall(text[idx + len(SERVICE_SECTION):])


def _app_top_level_type_names():
    """`server/app/**` 里所有顶层 `type`／`interface`／`enum` 声明名（与收割器同一判据）。"""
    names = set()
    for dirpath, dirnames, filenames in os.walk(APP_DIR):
        dirnames[:] = [d for d in dirnames if d != "node_modules"]
        for fn in filenames:
            if not fn.endswith(".ts") or fn.endswith(".d.ts"):
                continue
            for line in _read(os.path.join(dirpath, fn)).splitlines():
                # 只认顶格声明：缩进里的同名行属于嵌套形态，生成器不认、本闸也不该认
                m = re.match(r"^(?:export\s+)?(?:declare\s+)?(type|interface|enum)\s+([A-Za-z0-9_]+)", line)
                if m:
                    names.add(m.group(2))
    return names


def test_harvested_service_types_have_source_declarations():
    """dtos.d.ts 的「服务层类型闭包」段必须逐枚能在 server/app 找到顶层同名声明。

    【2026-10-21 平台化沿革】本段当初是为「37 枚 xprj 无型」收口的，收割面＝**被 out 引用到的
    服务层类型**。xprj／hotitem 两域整域下线后，产物里已无任何服务层类型引用 ⇒ 段头不再落盘、
    `harvested` 合法为空。故此处把「段非空」改为「**机制仍在**」：直接对生成器源码验收割函数还在
    （`harvestTypeClosure` 与段头文案都没被摘），段为空时逐名对账天然空跑、不判红。
    """
    gen = _read(GEN_TYPES)
    assert "harvestTypeClosure" in gen and "服务层类型闭包" in gen, (
        "生成器里的服务层类型闭包收割机制被摘了（段头文案或 harvestTypeClosure 消失）"
    )
    text = _read(DTOS)
    harvested = _service_section_names(text)
    missing = sorted(set(harvested) - _app_top_level_type_names())
    assert not missing, "闭包段里有名字在 server/app 找不到顶层声明（凭空造型／文案分家）：" + ", ".join(missing)


def test_harvest_section_name_count_matches_product():
    """覆盖面自证：闭包段名册与「契约 out 引用到的收割名」两侧不许悄悄分家。

    只数 dtos 一侧会漏掉「契约引用了闭包段之外的服务名」这种形态——那枚名字既不在 transformers
    收割面、也不在闭包段，① 会抓到（编译错）；本枚抓的是**计数级**漂移（段变空／整段被并进 DTO 段）。

    【2026-10-21 平台化沿革】xprj／hotitem 域下线后收割面清零，`harvested` 与
    `emitted_service_refs` 允许同时为空（两侧都空＝一致）；只禁止「一边空一边不空」的分家形态。
    """
    dto_text = _read(DTOS)
    contract_text = _read(CONTRACT)
    harvested = set(_service_section_names(dto_text))
    emitted_service_refs = set()
    for _, body in _entries(contract_text):
        for name in _TYPE_REF.findall(body):
            if name in harvested:
                emitted_service_refs.add(name)
    assert bool(harvested) == bool(emitted_service_refs), (
        "闭包段名册与契约引用面分家：harvested=%d 枚、被 out 引用的 %d 枚（生成器与产物脱钩）"
        % (len(harvested), len(emitted_service_refs))
    )


#
# （A7 反向哨：域删了、钉子还在 ⇒ 当场判红）。

