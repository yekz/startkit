# -*- coding: utf-8 -*-
"""新文件显式 any 熔断闸（`tools/check_explicit_any.py`）的回归面。

背景（待办「TypeScript strict:false 渐进开启」子项①＋②，P1）：server 域没有 eslint
（`lint` 脚本 = `tsc --noEmit`），admin-web 侧靠 `no-explicit-any: warn` 的熔断在
server 无载体，须自研纯 python 闸挂 pre-commit。子项② 点名「MP 侧仍无熔断」，
本文件的 ⑤ 段把扫描端钉成三端同口径。本文件钉六件事：
  ① 守卫的守卫：伪造含显式 any 的新文件喂同一纯函数/CLI → 必判红且点名 文件:行号:内容；
  ② 反例：干净新文件 → 零命中；
  ③ 剥注释/字符串边界：`// any`、块注释、单双引号串、模板字面量里的 any 不算，
     `anything`/`anyThing` 标识符不误伤，`${x as any}` 插值内的真命中不被吞；
  ③′ 涂白主循环的**快路径**（普通段整块透传，2026-10-11 第六效率批）边界金标：
     18 格 EOF／未闭合／CRLF／NUL／连排特殊字符逐格硬钉（golden 由改动前副本现跑对拍后钉下），
     外加全仓真实语料的三条不变量（等长、逐行长度序列相同、差异必为空格）；
  ④ 棘轮不变量：闸只硬拦状态 A 的新文件——存量文件（状态 M）即便满是 any 也只 WARN；
     对现盘全仓跑 `--inventory` 得到的是「统计 + exit 0」而非失败。
  ⑤ 扫描端 = 三端（server/app ＋ miniprogram ＋ admin-web/src）：各端的显式 any 必须真能判红
     （不是名义上在册），端归属须在输出里点名，依赖/产物/生成物三段剔除须双向自证；
     执法档位＝**三端一律零容忍**（MP 曾有的 `(this as any).成员` 端级豁免已于 2026-10-05 批⑳
     按老板裁定撤除，本文件反向钉住「不许再把豁免做回来」）；
     端名含连字符（`admin-web`）时统计出口与解析正则须同批跟上，否则加端＝静默漏端；
  ⑥ 受控层接线面：pre-commit 的触发谓词（server/app **或** miniprogram **或** admin-web 的 .ts）——
     工具侧判据再对，hook 不触发等于零。
"""
import importlib.util
import os
import subprocess
import sys
import textwrap

from _arch_util import ROOT

_TOOL = os.path.join(ROOT, "tools", "check_explicit_any.py")


def _load():
    spec = importlib.util.spec_from_file_location("check_explicit_any", _TOOL)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


assert os.path.exists(_TOOL), "显式 any 熔断工具缺失：" + _TOOL
_mod = _load()


def _run_cli(*args):
    return subprocess.run([sys.executable, _TOOL, *args], capture_output=True, text=True)


# ---------- ① 守卫的守卫：新文件含显式 any 必判红 ----------

_DIRTY = textwrap.dedent("""\
    export function load(row: any) {
      const id = (row as any).item_id
      const list: string[] = (row as any[]) || []
      const bag: Record<string, any> = {}
      const arr = new Array<any>()
      const k: keyof any = 'id'
      type U = string | any
      const p: number | undefined
      return p ?? (row <any>1)
    }
    """)

# 形态 → 该形态所在行号（与 _DIRTY 逐行对齐，硬断言每种形态都被抓到）
_DIRTY_LINES = {
    "as any": 2,
    ": any 类型注解": 1,
    "any[]": 3,
    "<any> 泛型实参/尖角断言": 5,
    "keyof any": 6,
    "| any / & any 联合交叉": 7,
}


def test_explicit_any_catches_violation(tmp_path):
    """伪造一段含各类显式 any 的「新文件」喂纯函数 → 每种形态都必须命中（缺一不可）。"""
    hits = _mod.find_explicit_any(_DIRTY)
    lines = {ln for ln, _ in hits}
    for name, ln in _DIRTY_LINES.items():
        assert ln in lines, f"形态「{name}」未被检出（应在第 {ln} 行）——闸对该形态失明"
    # 输出必须带可定位证据：evaluate 返回 (path, lineno, 原始行内容)
    hard, warn = _mod.evaluate([{"path": "server/app/x.ts", "status": "A", "content": _DIRTY}])
    assert hard and not warn
    _path, _ln, txt = hard[0]
    assert txt.strip(), "命中行内容必须回显（让人一眼能改）"


def test_cli_check_file_catches_violation(tmp_path):
    """CLI 层同判：--check-file 对脏文件 exit 1 且打印 文件:行号: 行内容。"""
    f = tmp_path / "dirty.ts"
    f.write_text(_DIRTY, encoding="utf-8")
    proc = _run_cli("--check-file", str(f))
    assert proc.returncode == 1, f"脏夹具必须判红：\n{proc.stdout}{proc.stderr}"
    assert f"{f.as_posix()}:1:" in proc.stdout, "报错必须点名行号"
    assert "export function load(row: any)" in proc.stdout, "报错必须回显命中行内容"


# ---------- ② 反例：干净新文件零命中 ----------

_CLEAN = textwrap.dedent("""\
    interface Row { id: number; name: string }
    export function load(row: Row): string {
      const anything = 1               // 标识符前缀撞词，不是类型
      const anyThing = row.name
      const bag: Record<string, string> = {}
      const arr = new Array<number>()
      return `${anything}-${anyThing}-${row.id}`
    }
    // 注释里写 : any / as any / any[] 都不算
    /* 块注释同样：Record<string, any> */
    const s = "字符串里的 as any 不算"
    const t = `模板里的 : any 也不算`
    """)


def test_clean_new_file_zero_hits():
    assert _mod.find_explicit_any(_CLEAN) == [], (
        f"干净夹具被判红（假阳性），命中：{_mod.find_explicit_any(_CLEAN)}")
    hard, warn = _mod.evaluate([{"path": "server/app/ok.ts", "status": "A", "content": _CLEAN}])
    assert hard == [] and warn == []


def test_cli_check_file_clean_is_green(tmp_path):
    f = tmp_path / "clean.ts"
    f.write_text(_CLEAN, encoding="utf-8")
    proc = _run_cli("--check-file", str(f))
    assert proc.returncode == 0, f"干净夹具应绿：\n{proc.stdout}{proc.stderr}"


# ---------- ③ 剥注释/字符串与标识符边界 ----------

def test_stripping_preserves_line_numbers():
    """涂白必须保长度保换行——行号错位等于报错指错行，比漏报更伤信任。"""
    stripped = _mod.strip_comments_and_strings(_CLEAN + "\n" + _DIRTY)
    assert stripped.count("\n") == (_CLEAN + "\n" + _DIRTY).count("\n")
    assert len(stripped) == len(_CLEAN) + 1 + len(_DIRTY)


def test_template_interpolation_code_kept():
    """模板字面量 `${x as any}` 的插值代码是真命中，剥串不许吞。"""
    src = "const s = `${value as any}后缀`\n"
    assert [ln for ln, _ in _mod.find_explicit_any(src)] == [1]


def test_unterminated_quote_falls_back_to_char():
    """行内未闭合引号（正则字面量里的孤立引号形态）按普通字符处理，不得把整行涂白。"""
    src = "const re = /[\"']/;\nconst x: any = 1\n"
    hits = _mod.find_explicit_any(src)
    assert [ln for ln, _ in hits] == [2], f"应只命中第 2 行，实际：{hits}"


# ---------- ③′ 快路径（普通段整块透传）边界金标 ----------
#  效率批（第六批）：`strip_comments_and_strings` 主循环从「逐字符 append」改为
# 「先用 `_NEXT_SPECIAL` 定位下一个可能开启涂白区的字符，之前的整段原样透传」。判据分支一字未动，
# 但这层「整块跳过」是**新代码路径**，一旦 off-by-one 就会漏字符／错位行号（比漏报更伤信任）。
# 下面每格的 golden 都不是手算：由 `tools/check_explicit_any.py` 改动前副本（`git show HEAD:`）
# 与改动后现跑**逐字节对拍**（18/18 全同）后钉下的实测值，因此本表同时是「等价性证据」与「回归金标」。

_FAST_PATH_GOLDEN: list[tuple[str, str, str]] = [
    ("空串", "", ""),
    ("单普通字符（唯一的普通段即整档）", "x", "x"),
    ("特殊字符恰为末字符（EOF 不许越界读 nxt）", "/", "/"),
    ("长普通段紧跟末字符 /", "abcde/", "abcde/"),
    ("行注释无换行收尾（注释涂到 EOF）", "a = 1;\n// tail comment", "a = 1;\n               "),
    ("块注释未闭合（find 不到 */ 时涂到 EOF 且保 \n）",
     "a/* never closed\nb */c", "a               \n    c"),
    ("整档无特殊字符 → 逐字透传", "const abcdefgh = 12345;\n" * 3, "const abcdefgh = 12345;\n" * 3),
    ("闭合单引号串", "const q = 'plain';\n", "const q =        ;\n"),
    ("未闭合单引号到 EOF（按普通字符处理）", "const q = 'abc", "const q = 'abc"),
    ("串内反斜杠紧贴 EOF（转义跳两格不越界）", "const q = 'abc\\", "const q = 'abc\\"),
    ("孤立反引号（模板未闭合按普通字符）", "const t = `;\n", "const t = `;\n"),
    ("模板插值代码保留", "const s = `${value as any}后缀`;\n", "const s =  ${value as any}   ;\n"),
    ("特殊字符连排（无普通段可透传）", "''``////", "        "),
    ("CRLF 行注释（\r 随注释涂白、\n 保留）",
     "a = 1;\r\n// cmt\r\nb: any = 2;\r\n", "a = 1;\r\n       \nb: any = 2;\r\n"),
    ("NUL 混入普通段（不许被当成特殊字符截断）",
     "const a = 1;\x00const b: any = 2;\n", "const a = 1;\x00const b: any = 2;\n"),
    ("正则里的引号对（既非串也非注释）",
     'const re = /["\']/;\nconst x: any = 1\n', 'const re = /["\']/;\nconst x: any = 1\n'),
    ("注释内的 any 涂白、下一行真命中仍在",
     "/* x as any */\nconst y: any = 1;\n", "              \nconst y: any = 1;\n"),
]


def test_fast_path_golden_table():
    """金标表逐格硬断：快路径输出与钉死的 golden 逐字符相同，且长度／换行数守恒。"""
    for name, src, golden in _FAST_PATH_GOLDEN:
        got = _mod.strip_comments_and_strings(src)
        assert got == golden, f"边界形态「{name}」涂白结果漂移：\n  in ={src!r}\n  got={got!r}\n  exp={golden!r}"
        assert len(got) == len(src), f"「{name}」长度不守恒（快路径漏/重字符）：{len(src)} → {len(got)}"
        assert got.count("\n") == src.count("\n"), f"「{name}」换行数变化＝行号会错位"
        # 涂白只有一种合法形态：把非换行字符换成空格，绝不新增/移动任何字符
        assert all(a == b or b == " " for a, b in zip(src, got)), f"「{name}」出现非空格改写"


def test_fast_path_keeps_hit_after_long_plain_run():
    """真命中前有大段普通文本（快路径会一次透传数百字符）时，命中行号必须仍为最后一行。"""
    src = "const pad = 1;\n" * 200 + "const bad: any = 2;\n"
    assert [ln for ln, _ in _mod.find_explicit_any(src)] == [201], "大块透传后行号坐标漂移"
    assert _mod.strip_comments_and_strings(src) == src, "整档无特殊字符却被改写"


def _corpus() -> list[tuple[str, str]]:
    """与 `cmd_inventory` 同口径取真实语料（同一端表 SCAN_TARGETS + 同一排除函数），
    返回 [(rel, content)]。不复用它的读取循环是为了能拿到内容做逐字节不变量断言。"""
    from pathlib import Path

    root = Path(ROOT)
    paths: list[tuple[str, Path]] = []
    for _name, prefix in _mod.SCAN_TARGETS:
        base = root / prefix.rstrip("/")
        if not base.is_dir():
            continue
        for f in base.rglob("*" + _mod.SCAN_SUFFIX):
            rel = f.relative_to(root).as_posix()
            if _mod._excluded(rel) or _mod._generated(rel):
                continue
            paths.append((rel, f))
    paths.sort(key=lambda t: t[0])
    out: list[tuple[str, str]] = []
    for rel, f in paths:
        try:
            out.append((rel, f.read_text(encoding="utf-8", errors="replace")))
        except OSError:
            continue
    return out


def test_fast_path_preserves_every_offset_over_real_corpus():
    """全仓真实语料（三端、与 `--inventory` 同排除口径）逐文件三条不变量：
    ① 输出长度 == 输入长度；② 逐行长度序列完全相同（⇒ 每个换行偏移一字未动，行号坐标不可能漂）；
    ③ 任一位置要么原样、要么变成空格（⇒ 不可能插入/替换内容字符）。
    快路径若截错块边界（漏一段／重一段／把 \n 吞进涂白段／把普通段当成涂白区），三条中必炸其一。
    下限只是**防空心化**的地板（本批现查：811 份 / 587 万字符），不是基线——真值现跑 `--inventory`。"""
    corpus = _corpus()
    chars = sum(len(c) for _, c in corpus)
    # （仍能抓「端表被改空／排除口径写错」这类空心化）。
    assert len(corpus) >= 400, f"语料仅 {len(corpus)} 份——端表或排除口径变了，本用例判据已空心化"
    assert chars >= 1_800_000, f"语料仅 {chars} 字符，覆盖不足（SCAN_SUFFIX／排除面改动？）"
    for rel, content in corpus:
        stripped = _mod.strip_comments_and_strings(content)
        assert len(stripped) == len(content), f"{rel} 长度不守恒"
        assert [len(x) for x in stripped.splitlines()] == [len(x) for x in content.splitlines()], (
            f"{rel} 存在行内长度或行数漂移——行号坐标失真")
        assert all(a == b or b == " " for a, b in zip(content, stripped)), (
            f"{rel} 出现非空格改写（快路径把普通段当成涂白区处理了）")


def test_evaluate_scope_is_new_files_only():
    """棘轮语义纯函数层锚定：状态 M 的存量文件满 is any 也只进 WARN，绝不进 hard。"""
    entry_m = {"path": "server/app/legacy.ts", "status": "M", "content": _DIRTY,
               "added_lines": {2}}
    hard, warn = _mod.evaluate([entry_m])
    assert hard == [], "存量文件（状态 M）任何命中都不许判红"
    assert warn and all(ln == 2 for _, ln, _ in warn), "WARN 只收本次新增行"
    # 状态 A（新增行 = 全文件）同内容 → 必红
    hard2, _ = _mod.evaluate([{"path": "server/app/legacy.ts", "status": "A", "content": _DIRTY}])
    assert len(hard2) == len(_mod.find_explicit_any(_DIRTY))


def test_parse_added_lines_diff_coord():
    """WARN 通道的行号坐标解析：+ 行占新文件行号、- 行不占、hunk 头重置计数；
    且代码行本身以 `++` 打头（diff 后呈 `+++x`）不得被当成文件头吞掉。"""
    diff = textwrap.dedent("""\
        diff --git a/server/app/a.ts b/server/app/a.ts
        --- a/server/app/a.ts
        +++ b/server/app/a.ts
        @@ -10,0 +11,2 @@
        +const x: any = 1
        +const ok = 2
        @@ -20,1 +22,1 @@
        -const old = 1
        +const y = bar++
        """)
    got = _mod.parse_added_lines(diff)
    assert got["server/app/a.ts"] == {11, 12, 22}, f"新增行坐标失真：{got}"


# ---------- ④ 棘轮不变量：存量 1000+ 面不因本闸而红 ----------

def test_inventory_of_real_repo_is_stats_not_failure():
    """现盘全仓扫存量：`--inventory` 恒 exit 0（只报数、不判红），端表与合计自洽。

    2026-10-04 批⑭ 把 server／miniprogram 两端显式 any 存量削尽（含受控/冻结层），2026-10-05
    批⑲ 把 admin-web/src 的 `.ts` 面也削尽并入端表（`.vue` 面走 eslint `error`，见工具端表注），
    真盘余量不再是「扫描式有效力」的证据——效力证明在下一用例（各端各喂一枚脏夹具实打实判 1 处）。
    真盘这一档改为钉**归零下限**：任何回涨即红（`--staged` 只硬拦状态 A 的新文件，
    改存量文件的新增行走 WARN，故全仓归零须由本用例兜住才不退化）。
    """
    proc = _run_cli("--inventory")
    assert proc.returncode == 0, f"存量统计绝不能判红：\n{proc.stdout}{proc.stderr}"
    assert "存量统计" in proc.stdout
    import re as _re
    per_side = _re.findall(r"端 ([\w-]+)：.*?共 (\d+) 处显式 any / (\d+) 个文件", proc.stdout)
    got = {name: int(n) for name, n, _f in per_side}
    assert set(got) == {name for name, _p in _mod.SCAN_TARGETS}, (
        f"端表与统计出口不一致（加端必同步出口）：{per_side}")
    assert got == {name: 0 for name in got}, (
        f"显式 any 存量已归零，任一端回涨即违棘轮：{got}")
    total = _re.search(r"存量合计：(\d+) 处", proc.stdout)
    assert total and int(total.group(1)) == sum(got.values()), "合计须等于各端之和（禁漏端／禁重计）"


def test_inventory_scanner_is_effective_per_end():
    """扫描式效力自证（不靠真盘余量兜）：每端各喂一枚脏夹具 → 必须如实报 1 处 1 件。"""
    for end_name, prefix in _mod.SCAN_TARGETS:
        root = _tmp_root_with(prefix + "dirty_probe.ts",
                              "export function f(row: any) { return (row as any).id }\n")
        proc = _run_cli("--inventory", "--root", root)
        assert proc.returncode == 0, f"{end_name} 端统计档不得判红：\n{proc.stderr}"
        assert f"端 {end_name}：{prefix}**/.ts 共 1 处显式 any / 1 个文件" in proc.stdout, (
            f"{end_name} 端扫描式失明（脏夹具未被计数）：\n{proc.stdout}")


# ---------- ⑤ 扫描端＝三端同口径（子项②「MP／admin-web 侧仍无熔断」的工具侧收口） ----------

# 小程序侧主流惯用形态：Component/Page 实例上暂存私有字段
_MP_IDIOM = "Component({\n  onLoad() { (this as any)._kbCb = null } })\n"


def test_scan_targets_cover_three_ends():
    """端表单源在册：server/app ＋ miniprogram ＋ admin-web/src 都在扫描集内（子项② 的落点）。"""
    prefixes = [p for _n, p in _mod.SCAN_TARGETS]
    assert "server/app/" in prefixes, "server 段（子项①）不许被摘"
    assert "miniprogram/" in prefixes, "MP 段（子项②）未进端表 = 熔断仍是零"
    assert "admin-web/src/" in prefixes, "admin-web 段（子项② AW 侧）未进端表 = 该端 `.ts` 仍在裸奔"
    # 向后兼容别名仍指 server 段（历史用例与外部引用按此名取）
    assert _mod.SCAN_PREFIX == "server/app/"


def test_miniprogram_new_file_hard_blocks():
    """MP 新文件的显式 any 必须落 hard（不是名义在册、实际判不出来）。"""
    src = "Component({\n  onLoad() { const bag: Record<string, any> = {} } })\n"
    hard, warn = _mod.evaluate([{"path": "miniprogram/components/s-x/index.ts",
                                 "status": "A", "content": src}])
    assert hard and not warn, "MP 新文件命中须判红而非仅计数"
    # 三端同形同判＝端级档位不许有差异（曾有的 MP 端级豁免已于批⑳ 撤除，见下枚）
    for path in ("server/app/x.ts", "miniprogram/pages/a/a.ts", "admin-web/src/pages/x.ts"):
        hard_side, _ = _mod.evaluate([{"path": path, "status": "A", "content": _MP_IDIOM}])
        assert hard_side, f"{path} 端零容忍失明：`(this as any)` 未判红"


def test_three_ends_zero_tolerance_after_exempt_retired():
    """批⑳（2026-10-05）＝老板逐字「③ 撤 MP this 豁免……开干」→ 三端一律零容忍，无端级豁免。

    撤除前置判据＝撤当刻 MP 端 `(this as any).成员` 现查命中为 0（豁免面为空，零爆破）；
    本枚是**防回归**判据：任何人把该形态重新做成「某端放行」，这里必红。
    判据本体只有一条形状（`(this as any).成员`），同形异写法与同行别的 any 一并照判。
    """
    assert not hasattr(_mod, "THIS_CAST_EXEMPT_SIDES"), "端级豁免档须整体摘除，留空集等于留后门"
    assert not hasattr(_mod, "THIS_CAST_MEMBER"), "涂白正则须随豁免档一并摘除"
    hard, _ = _mod.evaluate([{"path": "miniprogram/pages/a/a.ts", "status": "A",
                              "content": _MP_IDIOM}])
    assert hard, f"MP 的 (this as any).成员 应判红（豁免已撤），实际放行：{hard}"
    # 形状全覆盖：cast 后无成员／cast 成别的类型／把 this 交给 any 变量 → 皆判红
    for src in (
        "const t = (this as any);\n",
        "const t = (this as any as Foo).bar;\n",
        "const t: any = this;\n",
    ):
        hard2, _ = _mod.evaluate([{"path": "miniprogram/pages/a/a.ts", "status": "A", "content": src}])
        assert hard2, f"该形态未被判红：{src!r}"
    # 同行混合只报一次（每行至多一条），且必须点名那一行
    hard3, _ = _mod.evaluate([{"path": "miniprogram/pages/a/a.ts", "status": "A",
                               "content": "(this as any)._t = 1; const y: any = 2\n"}])
    assert [(p, ln) for p, ln, _t in hard3] == [("miniprogram/pages/a/a.ts", 1)], (
        f"同行重复计数或漏判：{hard3}")
    root = _tmp_root_with("miniprogram/pages/a/a.ts", _MP_IDIOM)
    proc = _run_cli("--inventory", "--root", root)
    assert proc.returncode == 0 and "端 miniprogram" in proc.stdout \
        and "共 1 处显式 any" in proc.stdout, (
            f"统计面须含 (this as any)：\n{proc.stdout}{proc.stderr}")


def _tmp_root_with(rel_path: str, content: str) -> str:
    """造一个最小仓根夹具（供 --inventory 的 --root 用），返回其路径。"""
    import tempfile
    from pathlib import Path

    base = Path(tempfile.mkdtemp())
    target = base / rel_path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")
    return str(base)


def test_render_names_the_side_of_hits():
    """端归属失明 = 红错人：硬拦/WARN 抬头须点名命中所在端。"""
    lines = _mod.render([("miniprogram/pages/a/a.ts", 2, "(this as any)")],
                        [("server/app/legacy.ts", 7, "x: any")])
    head = "\n".join(lines)
    assert "miniprogram 1" in head, f"硬拦抬头未点名 MP 端：{head}"
    assert "server 1" in head, f"WARN 抬头未点名 server 端：{head}"


def test_exclusion_catches_dep_and_build_dirs_both_ways():
    """剔除面双向自证：依赖/产物目录判剔，同名前缀的正常目录不得误伤。"""
    assert _mod._excluded("miniprogram/miniprogram_npm/x/index.ts")
    assert _mod._excluded("server/node_modules/y.ts")
    assert not _mod._excluded("miniprogram/utils/dist_utils.ts"), "子串误伤会静默扩大豁免面"
    assert _mod._generated("miniprogram/utils/canon-rules.generated.ts")
    assert not _mod._generated("miniprogram/utils/canon-rules.ts")


def test_precommit_wiring_present():
    """快闸接线在册：staged 含 server/app/** **或** miniprogram/** **或** admin-web/src 的 .ts 时调用本闸。

    2026-10-02 老板裁「丙」后接线面扩到 MP（`_HAS_MP_TS`），2026-10-05 批⑲ 再扩到 admin-web
    （`_HAS_ADMIN_TS`，只点 `.ts`——`.vue` 由 eslint `error` 管，见工具端表注）。本用例的正判据
    就是「三台触发变量都在、且以 OR 挂到 6.65」——摘掉任一台会让该端-only 提交再次绕过本闸，
    等于把接线成果退回工具侧。
    """
    hook = os.path.join(ROOT, "scripts", "git-hooks", "pre-commit")
    with open(hook, encoding="utf-8") as f:
        text = f.read()
    assert "tools/check_explicit_any.py --staged" in text, "显式 any 熔断未接入 pre-commit"
    seg = text.split("run_fast_gates() {", 1)[1]
    assert "check_explicit_any.py" in seg, "熔断须挂在 run_fast_gates 前置区"
    assert "_HAS_SERVER_APP" in seg, "server 触发判定须在（禁全量连坐）"
    gate = seg.split("tools/check_explicit_any.py --staged", 1)[0]
    assert "_HAS_MP_TS" in gate, "MP 触发变量未接线 = 子项① 扩端退回"
    assert "_HAS_ADMIN_TS" in gate, "admin-web 触发变量未接线 = 该端提交绕过本闸"
    assert '"$_HAS_SERVER_APP" = "1" ] || [ "$_HAS_MP_TS" = "1" ] || [ "$_HAS_ADMIN_TS" = "1"' in gate, (
        "三台触发变量须以 OR 挂闸，写成 && 会让各端都进不了闸")
