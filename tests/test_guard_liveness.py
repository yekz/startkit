# -*- coding: utf-8 -*-
"""守卫活性守卫——禁止「整模块静默跳过」这种自我关闭写法（2026-09-19 建）。

背景（真 bug，非风格洁癖）：`tests/test_seed_integrity.py` 与
`tests/test_seed_canon_contract.py` 长期靠模块级
`pytest.skip(..., allow_module_level=True)` 兜「canon 生成物加载失败」。
2026-09-03 起 canon schema 生成物加载失败，
两个模块的**每一条用例**从此再没执行过，而全量 pytest 只报 `2 skipped`（0.01 秒），
门禁一路绿灯——共约 40 条种子/字段契约断言静默空转两周以上。
同类风险（`tests/test_mockdb_canon_contract.py`）也在，只是它依赖的 canon 装配壳仍在，
暂时没被触发。

根因不在路径写错，而在**写法本身**：加载依赖失败被翻译成「跳过」，等于让守卫
拥有「自己下岗」的权力。仓库的口径是环境缺失必须**响亮报错**（见 AGENTS「依赖与配置
缺失的症状一律伪装成代码故障」——对付它的办法是暴露，不是沉默）。

守卫项：
  L1（硬断言）：`tests/test_*.py` 源码里不得出现 `pytest.skip(..., allow_module_level=True)`。
  L2（防空壳）：把一条违规样本喂给检测器，必须被抓到；合法写法（函数级
      `pytest.mark.skipif`、用例内 `pytest.skip("理由")`）不得误伤。
  L3（死路径哨，2026-09-20 闸门体系审计 F1 加装）：`tests/test_*.py` 里
      ROOT 锚定的字面量 `os.path.join(ROOT, "a", "b")`（含单层模块常量）解析出的
      路径必须存在且非空目录。真 bug 复盘：扫描根目录失效后 A 族 ratchet、
      G-2 反回归 walk 的根目录消失，`read_text` 吞错 + 空根 walk 让十几条守卫
      静默空转（全绿假象）直到人工审计才发现——本闸把「扫描根烂掉」变成机器红。
      确属故意引用不存在路径的合法形态（负例断言/归档哨兵/用例自产临时件/
      待裁豁免）进 `_L3_EXEMPTIONS` 登记册，带 expires 的到期即强制续审。
"""
import ast
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTS_DIR = os.path.join(ROOT, "tests")


def find_module_level_skips(src):
    """返回 src 中 `pytest.skip(..., allow_module_level=True)` 调用的行号列表（1 起）。

    走 AST 而非正则：本守卫自身的文档与违规样本串都含该写法，文本匹配会自噬。
    """
    hits = []
    for node in ast.walk(ast.parse(src)):
        if not isinstance(node, ast.Call):
            continue
        callee = ast.unparse(node.func)
        if callee not in ("pytest.skip", "skip"):
            continue
        for kw in node.keywords:
            if kw.arg == "allow_module_level" and getattr(kw.value, "value", None) is True:
                hits.append(node.lineno)
    return hits


def _test_files():
    for fn in sorted(os.listdir(TESTS_DIR)):
        if fn.startswith("test_") and fn.endswith(".py"):
            yield fn, os.path.join(TESTS_DIR, fn)


def test_no_module_level_skip_in_pytest_guards():
    """L1：任何 pytest 守卫模块都不得用模块级 skip 自我关闭。"""
    violations = []
    for fn, fp in _test_files():
        with open(fp, encoding="utf-8", newline="") as f:
            src = f.read()
        for line in find_module_level_skips(src):
            violations.append("%s:%d" % (fn, line))
    assert not violations, (
        "发现模块级静默跳过（加载失败即整模块空转，实测两周无人察觉）：%s —— "
        "依赖缺失应响亮报错或收窄到用例级 skipif，禁止 allow_module_level"
        % ", ".join(violations)
    )


def test_detector_catches_real_violation():
    """L2 守卫的守卫：违规样本必须被抓到，合法写法不得误伤。"""
    bad = (
        "import pytest\n"
        "try:\n"
        "    DATA = open('missing.json').read()\n"
        "except Exception as e:\n"
        '    pytest.skip(f"无法加载：{e}", allow_module_level=True)\n'
    )
    assert find_module_level_skips(bad), "检测器未识别模块级 skip —— 守卫是空壳"

    bad_multiline = (
        "import pytest\n"
        "pytest.skip(\n"
        '    "无法加载",\n'
        "    allow_module_level=True,\n"
        ")\n"
    )
    assert find_module_level_skips(bad_multiline), "换行书写的模块级 skip 未被识别"

    legal = (
        "import pytest\n"
        "@pytest.mark.skipif(NODE is None, reason='node 不可用')\n"
        "def test_a():\n"
        '    pytest.skip("数据不足")\n'
    )
    assert not find_module_level_skips(legal), "合法写法被误伤"


# ======================================================================
# L3：死路径哨——ROOT 锚定字面量 join 解析出的扫描根/读取路径必须真实存在
# ======================================================================
import datetime

_L3_EXEMPTIONS = [
    # 数据源改接活树并集（scan_registered_actions_union）而删除——死路径读取本身被移除。
    #  F3·D3-6：原属 test_canon_db_schema_guard.py 的 4 条 sqlite 豁免
    # （database.sqlite / m5-poc.sqlite / m5-test.sqlite / __no_such_db__.sqlite）随该
    # ②/③ 向由 G-2④（整包逐字节）+ test_schema_ts_freshness（canon≡schema.ts 全 77 类）接管。
    {
        "file": "test_design_canon.py",
        "prefix": "_drift-*",
        "reason": "用例自产漂移探针临时件（写→测→删），常态不存在",
        "expires": None,
    },
    {
        "file": "test_guard_liveness.py",
        "prefix": "no_such_zz_dir*",
        "reason": "L3 防空壳探针的故意死路径样本（检测器 AST 无法区分自用代码与样本串）",
        "expires": None,
    },
    {
        #  待办九行收口批（L48 候选乙）：影子重编量化器的四件运行期临时件
        # （探针脚本本体 + 影子契约/dtos/todo 三份产物）——写→比对→finally 删，
        # 与 test_design_canon.py 的 `_drift-*` 同形；真身路径全部存在且被该守卫实读。
        "file": "test_contract_nullable_guard.py",
        "prefix": "scripts/tmp/contract-nullable-probe*",
        "reason": "影子重编探针的临时产物（生成→与正式契约比对→finally 删除），常态不存在",
        "expires": None,
    },
    {
        "file": "test_contract_nullable_guard.py",
        "prefix": "server/scripts/tmp/contract_nullable_probe.ts",
        "reason": "影子探针脚本本体（须落在 server/ 子树才能解析到 typescript/tsx，运行期写、finally 删）",
        "expires": None,
    },
    {
        #  连带修净（对端 226ebb2ca 引入的 L3 红）：与上两条同形的影子重编探针，
        # 探针脚本落 server/scripts/tmp/（须在 server 子树内解析 typescript/tsx），
        # 影子产物经真生成器 `--out-dir` 通道落 scripts/tmp/，两者运行期写、finally 删。
        "file": "test_gen_action_types_r5_prune.py",
        "prefix": "server/scripts/tmp/gen_r5_prune_probe.ts",
        "reason": "R5 剪枝影子探针脚本本体（运行期写、finally 删；落 server/ 子树才能解析 tsx/typescript）",
        "expires": None,
    },
    {
        "file": "test_gen_action_types_r5_prune.py",
        "prefix": "scripts/tmp/contract-r5-prune-probe*",
        "reason": "R5 剪枝影子产物目录（生成→与正式契约比对→finally rmtree），常态不存在",
        "expires": None,
    },
]


def _l3_root_join_targets(src):
    """AST 解析单文件源码，返回 [(lineno, relpath)]：ROOT 锚定的字面量 os.path.join。

    锚定 = 直接 `os.path.join(ROOT, ...)`，或经单层模块常量
    （`FOO = os.path.join(ROOT, 'a')` 后再 join / 直接消费该常量）。
    仅收全字面量段（含 '*' 的 glob 路径、变量段一律跳过，静态不可判）。
    """
    tree = ast.parse(src)
    consts = {}
    for node in tree.body:
        if not (isinstance(node, ast.Assign) and len(node.targets) == 1
                and isinstance(node.targets[0], ast.Name)):
            continue
        v = node.value
        if isinstance(v, ast.Call) and ast.unparse(v.func) == "os.path.join":
            segs, anchored, ok = [], False, True
            for a in v.args:
                if isinstance(a, ast.Name) and a.id == "ROOT":
                    anchored = True
                    continue
                if isinstance(a, ast.Name) and a.id in consts:
                    segs = consts[a.id].split("/") + segs
                    anchored = True
                    continue
                if isinstance(a, ast.Constant) and isinstance(a.value, str):
                    segs.append(a.value)
                    continue
                ok = False
                break
            if ok and segs and anchored:
                consts[node.targets[0].id] = "/".join(s.strip("/") for s in segs)

    hits = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        if ast.unparse(node.func) != "os.path.join":
            continue
        segs, anchored, ok = [], False, True
        for a in node.args:
            if isinstance(a, ast.Name) and a.id == "ROOT":
                anchored = True
                continue
            if isinstance(a, ast.Name) and a.id in consts:
                segs += consts[a.id].split("/")
                anchored = True
                continue
            if isinstance(a, ast.Constant) and isinstance(a.value, str):
                segs.append(a.value)
                continue
            ok = False
            break
        if not ok or not segs or not anchored:
            continue
        rel = "/".join(s.strip("/") for s in segs)
        if "*" in rel:
            continue
        hits.append((node.lineno, rel))
    return hits


def _l3_path_problem(fp):
    """路径级判定：不存在 / 空目录（walk 无任何文件）→ 返回问题描述，健康返回 None。"""
    if not os.path.exists(fp):
        return "路径不存在"
    if os.path.isdir(fp):
        for _, _, files in os.walk(fp):
            if files:
                return None
        return "目录存在但零文件（空根 = walk 型守卫静默空转）"
    return None


def _l3_match(ex, fn, rel):
    """豁免条目与 (文件, 相对路径) 是否匹配；prefix 以 '*' 结尾表示前缀式通配。"""
    if ex["file"] != fn:
        return False
    p = ex["prefix"]
    if p.endswith("*"):
        return rel.startswith(p[:-1])
    return rel == p or rel.startswith(p.rstrip("/") + "/")


def _l3_find_exemption(fn, rel):
    """返回匹配到的豁免条目（含已到期者），无则 None。"""
    for ex in _L3_EXEMPTIONS:
        if _l3_match(ex, fn, rel):
            return ex
    return None


def test_l3_no_dead_root_join_paths():
    """L3：全部 pytest 守卫的 ROOT 锚定字面量路径必须存在且非空，豁免须登记（带 expires 到期即失效）。"""
    violations = []
    for fn, fp in _test_files():
        with open(fp, encoding="utf-8", newline="") as f:
            src = f.read()
        for line, rel in _l3_root_join_targets(src):
            problem = _l3_path_problem(os.path.join(ROOT, rel))
            if problem is None:
                continue
            ex = _l3_find_exemption(fn, rel)
            if ex is not None and not (
                    ex["expires"]
                    and datetime.date.fromisoformat(ex["expires"]) < datetime.date.today()):
                continue
            tag = "（豁免已到期 %s，须强制续审）" % ex["expires"] if ex else ""
            violations.append("%s:%d %s [%s]%s" % (fn, line, rel, problem, tag))
    assert not violations, (
        "发现死路径守卫（扫描根/读取路径已不存在或为空 = 断言静默空转）：\n%s\n"
        "  → 路径重指活树、删除僵尸用例，或确属故意负例时登记 _L3_EXEMPTIONS"
        % "\n".join(violations)
    )


def test_l3_detector_catches_dead_path_and_spares_healthy(tmp_path):
    """L3 守卫的守卫：死路径/空根必须被抓到；活路径、glob、非 ROOT 锚定不得误伤。"""
    dead_src = "ROOT='/x'\nFOO = os.path.join(ROOT, 'no_such_zz_dir')\nBAR = os.path.join(FOO, 'a.js')\n"
    targets = _l3_root_join_targets(dead_src)
    assert ("no_such_zz_dir" in [r for _, r in targets]
            and "no_such_zz_dir/a.js" in [r for _, r in targets]), \
        "L3 检测器未识别死路径/常量二跳 —— 守卫是空壳"

    glob_src = "ROOT='/x'\nos.path.join(ROOT, 'node_modules', '*', 'pkg.js')\n"
    assert not _l3_root_join_targets(glob_src), "含 '*' 的 glob 路径应跳过而非判死"

    unanchored_src = "ROOT='/x'\nos.path.join('pages', 'p1', 'p1.wxml')\n"
    assert not _l3_root_join_targets(unanchored_src), "非 ROOT 锚定的 join（合成相对样本）不得误伤"

    live = _l3_path_problem(TESTS_DIR)
    assert live is None, "tests/ 目录本体被判为死路径 —— 判定函数失真：%s" % live
    empty = tmp_path / "empty_root"
    empty.mkdir()
    assert _l3_path_problem(str(empty)) and "零文件" in _l3_path_problem(str(empty)), \
        "空目录未被判死 —— L3 对 walk 型空转失明"
    (tmp_path / "f.txt").write_text("x")
    assert _l3_path_problem(str(tmp_path)) is None, "有文件的目录被误判"
    assert _l3_path_problem(os.path.join(ROOT, "no_such_zz_dir")) == "路径不存在"


# ======================================================================
# L4／L5 守卫名册对账（K3，「立」）
# ======================================================================
# 为什么还要一道：L3 只看单枚守卫源码里的 ROOT 锚定字面量，抓不到「整枚守卫的判据输入
# 全部已不存在却照样报绿」。实测 3 枚（test_expense_attachment_guard 之 ExpenseService、
# 已删台账）在对象消失后仍 18 passed。名册把「谁守什么、读哪些输入」变成可机读面，
# L4 管有没有登记，L5 管登记里的死输入必须交代。

ROSTER = os.path.join(ROOT, "canon.d", "guards.roster.yaml")

_L5_EXEMPTIONS = [
    {
        "file": "test_secret_scan.py",
        "inputs": ["tests/ask-schedule-context.spec.ts"],
        "reason": "负例样本：`sk-` 正则缺左边界时会误伤该文件名的词中子串，本条目测的是"
                  "检测器不误伤——被扫文件按设计就不该存在，不是路径漂移。",
        "expires": None,
    },
]


def _load_roster():
    import yaml

    assert os.path.isfile(ROSTER), (
        "缺 canon.d/guards.roster.yaml —— 跑 python tools/gen_guard_roster.py 生成（K3 名册）")
    with open(ROSTER, encoding="utf-8") as f:
        return yaml.safe_load(f)


def _l5_violations(guards, exemptions):
    """判据输入全部已消失且未登记的守卫 → 违规清单（存在性运行时现查）。"""
    out = []
    for fn, info in (guards or {}).items():
        ins = info.get("inputs") or []
        if not ins:
            continue
        paths = sorted(x["path"] if isinstance(x, dict) else x for x in ins)
        if any(os.path.exists(os.path.join(ROOT, p)) for p in paths):
            continue
        ex = next((e for e in exemptions if e["file"] == fn), None)
        if ex is None:
            out.append("%s：判据输入全部不存在（%s）却未登记豁免" % (fn, "、".join(paths)))
            continue
        if sorted(ex.get("inputs") or []) != paths:
            out.append("%s：豁免登记的输入清单与名册不符（登记 %s／实有 %s）"
                       % (fn, sorted(ex.get("inputs") or []), paths))
        elif not (ex.get("reason") or "").strip():
            out.append("%s：豁免缺理由" % fn)
        elif ex.get("expires"):
            from datetime import date

            if date.fromisoformat(ex["expires"]) < date.today():
                out.append("%s：豁免已到期 %s，须强制续审" % (fn, ex["expires"]))
    return out


def test_l4_roster_covers_every_guard():
    """L4：名册与 tests/ 一一对应，且名册不是陈旧副本。"""
    roster = _load_roster()
    disk = {fn for fn in os.listdir(TESTS_DIR) if fn.startswith("test_") and fn.endswith(".py")}
    reg = set(roster["guards"])
    assert disk == reg, "名册与磁盘不齐：缺登记 %s ／ 名册里有磁盘无 %s" % (
        sorted(disk - reg), sorted(reg - disk))
    assert roster["stats"]["guards"] == len(reg), "stats.guards 与条目数不一致"
    import subprocess
    import sys

    rc = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "gen_guard_roster.py"), "--check"],
                        cwd=ROOT, capture_output=True, text=True, encoding="utf-8",
                        errors="replace", timeout=180)
    assert rc.returncode == 0, "名册与磁盘不同步（改过 tests/ 或输入面没重编）：%s%s" % (
        rc.stdout.strip(), rc.stderr.strip())


def test_l5_dead_input_guards_are_explained():
    """L5：输入全死的守卫必须点名交代——静默空转不许无声报绿。"""
    roster = _load_roster()
    viol = _l5_violations(roster["guards"], _L5_EXEMPTIONS)
    assert not viol, "发现判据输入已全部消失的守卫：\n%s" % "\n".join("  - " + v for v in viol)


def test_l5_guard_not_shell():
    """L5 的守卫的守卫：未登记要抓、登记对了要放、清单不符要抓（防 L5 退化成装饰）。"""
    guards = {
        "test_ghost_guard.py": {"inputs": [{"path": "server/app/Gone.ts", "exists": False}]},
        "test_live_guard.py": {"inputs": [{"path": "canon.d/meta.yaml", "exists": True}]},
    }
    assert _l5_violations(guards, []), "未登记的死输入守卫未被抓到 —— L5 是空壳"
    assert not _l5_violations(guards, [{"file": "test_ghost_guard.py",
                                       "inputs": ["server/app/Gone.ts"],
                                       "reason": "合成自证样本", "expires": None}]), \
        "登记齐备仍被判红 —— L5 判据失真"
    assert _l5_violations(guards, [{"file": "test_ghost_guard.py",
                                    "inputs": ["server/app/Other.ts"],
                                    "reason": "清单不符样本", "expires": None}]), \
        "豁免清单与名册不符却放行 —— L5 可被空壳豁免绕过"
    assert _l5_violations(guards, [{"file": "test_ghost_guard.py",
                                    "inputs": ["server/app/Gone.ts"],
                                    "reason": "", "expires": None}]), \
        "无理由的豁免仍放行 —— 登记面失去审计价值"
    assert not _l5_violations({"test_ok.py": {"inputs": []}}, []), "无输入形态不应误伤"
