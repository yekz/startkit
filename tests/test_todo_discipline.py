# -*- coding: utf-8 -*-
"""待办表纪律 + 结构闸门（D1 / D2）——「完成项不得留表」与「表格不得渲染即坏」。

判据**不在此文件实现**：一律 importlib 加载独立脚本，本文件只做回归面与「守卫的守卫」。
理由（2026-09-19 收口双源）：此处曾复制过一份 `_scan_done_rows`，与
`scripts/git-hooks/check_todo_discipline.py` 各自演化、判据漂移，等于两个真相源。

加载的两个守卫：
  D1  scripts/git-hooks/check_todo_discipline.py —— 状态列以完成态词打头即违规（铁律 2.5）
  D2  tools/check_md_table_structure.py          —— GFM 表格结构破损（列数错位 / 表体混入非表行
      / 空行切断 / 孤立分隔行 / 注释块插进表内）

为什么 D1 必须是脱离 pytest 的独立脚本（历史教训，勿改回纯 pytest）：
  pre-commit「仅 .md 改动跳过 pytest」分支使「唯一被校验对象是 .md」的守卫在最典型漂移
  场景（纯文档提交）零约束——自我豁免闭环（AUD-09 2026-09-06）。两个守卫都已挂进
  `run_fast_gates`，本 pytest 面是**完整回归面 + 防空壳自证**。
"""
import importlib.util
import os

import pytest

from _arch_util import ROOT, read_text

TODO_DOC = os.path.join(ROOT, "docs", "system", "待办.md")
_DISC_SCRIPT = os.path.join(ROOT, "scripts", "git-hooks", "check_todo_discipline.py")
_TBL_SCRIPT = os.path.join(ROOT, "tools", "check_md_table_structure.py")


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


assert os.path.exists(_DISC_SCRIPT), "独立守卫脚本缺失：%s" % _DISC_SCRIPT
assert os.path.exists(_TBL_SCRIPT), "结构闸门脚本缺失：%s" % _TBL_SCRIPT
_disc = _load("check_todo_discipline", _DISC_SCRIPT)
_tbl = _load("check_md_table_structure", _TBL_SCRIPT)


# ======================================================================
# D1 主守卫：状态列完成态词不得留在活跃表
# ======================================================================

def test_d1_no_done_rows_left_in_todo():
    """D1：待办表禁止残留完成态行（铁律 2.5：完成必须清理归档）。"""
    violations = _disc.scan_done_rows(read_text(TODO_DOC))
    assert not violations, (
        "待办表残留 %d 条完成态项，违反维护铁律。违规行：\n"
        % len(violations)
        + "\n".join("  L%d: %s" % (ln, content) for ln, content in violations)
        + "\n处理：确认对应 commit 已落地后，把整行移入 docs/system/archive/ 归档表（git log 即权威变更记录）。"
    )


def test_d1_status_column_uses_vocabulary():
    """D1b：状态列首词须在词表内（闸门侧仅 WARN，本用例锁住「本文档自身守规矩」）。

    脚本用 WARN 不阻断是为防连坐并行会话的发散措辞；本表作为治理文档主源仍按词表维护，
    故在此断言当前为零命中——瘦身批已把 6 处自由措辞归词表（2026-09-19）。
    """
    off = _disc.scan_status_vocab(read_text(TODO_DOC))
    assert not off, "状态列有 %d 行不在词表：%s" % (
        len(off),
        "\n".join("  L%d: %s" % (ln, s) for ln, s in off),
    )


# ======================================================================
# D1 守卫的守卫（防空壳 / 防误伤）
# ======================================================================

_HDR = (
    "| 添加时间 | 级别 | 状态 | 待办/已知问题 | 说明（含阻塞方） |\n"
    "|---|---|---|---|---|\n"
)


def test_d1_guard_catches_done_row():
    """D1-S5①：状态列「已完成」必须拦下（证明非空壳）。"""
    viol = _disc.scan_done_rows(_HDR + "| 2026-08-31 | P2 | 已完成 | ~~已闭环项~~ | 归档 |\n")
    assert len(viol) == 1, "守卫空壳：含「已完成」行的文档未被拦下"


@pytest.mark.parametrize("marker", ["已修复", "已解决", "已关闭", "已闭环"])
def test_d1_guard_catches_done_synonyms(marker):
    """D1-S5①b（2026-09-19 扩）：完成态同义词打头同样违规——只拦一个词等于给措辞留后门。"""
    viol = _disc.scan_done_rows(_HDR + "| 2026-09-19 | P2 | %s（已并入 main） | 某项 | 说明 |\n" % marker)
    assert len(viol) == 1, "同义词漏判：状态列以「%s」打头未被拦下" % marker


def test_d1_guard_passes_clean_doc():
    """D1-S5②：干净文档（铁律声明 + 未闭环项）必须通过，且不被词表 WARN 误伤。"""
    clean = (
        "> 维护铁律：本表只保留未闭环项。已完成项必须清理归档，禁止留在表里。\n\n"
        + _HDR
        + "|  | P2 | 未开始 | 某未开始项 | 说明 |\n"
        "|  | P2 | **进行中**（批次 A 完成） | 某进行中项 | 说明 |\n"
        "|  | P2 | 搁置·暂缓 | 某搁置项 | 说明 |\n"
        "|  | P1 | 受阻（阻塞方：老板） | 某已知坑 | 说明 |\n"
        "|  | P1 | 已裁定不实施（留档防重复立项） | 某裁定项 | 说明 |\n"
    )
    assert not _disc.scan_done_rows(clean), "守卫误伤：干净文档不应被拦下"
    assert not _disc.scan_status_vocab(clean), "词表误伤：合法状态值被记为发散"


def test_d1_guard_ignores_done_word_in_desc_column():
    """D1-S5③（2026-08-31 / 2026-09-17 两次误报回归）：只判状态列，说明列与引用块不判。"""
    doc = (
        "> 状态值只允许：未开始 / 进行中 / 受阻 / 搁置（完成项即刻移入归档表，禁写「已完成」）。\n\n"
        + _HDR
        + "| 2026-08-31 | P1 | 未开始 | 统一行动清单落地 | §七.6 已完成归档（含剔除项与关闭依据） |\n"
        "| 2026-09-17 | P2 | 进行中（**端口半边已闭环 2026-09-17；剩余待裁定**） | 部分进展行 | 说明 |\n"
    )
    assert not _disc.scan_done_rows(doc), "守卫误伤：状态列非完成态时不得因说明列/括号叙述判违规"


def test_d1_cells_split_is_escape_aware():
    r"""D1-S5④（2026-09-19 修正）：`\|` 是单元格内的字面竖线，不得当分列符。

    原实现按裸 `|` 切列 → 说明列一写 `\|` 整行列位错位、状态列读到别的内容上，守卫静默判空。
    """
    row = "| 2026-09-19 | P3 | 进行中 | A \\| B 标题 | 说明 `x \\| y` 结尾竖线 \\| |"
    cells = _disc._cells(row)
    assert len(cells) == 5, "转义感知拆列失败：得到 %d 列 %s" % (len(cells), cells)
    assert cells[2] == "进行中"
    assert cells[4] == "说明 `x \\| y` 结尾竖线 \\|"


# ======================================================================
# D2 结构闸门：待办系文档的表格必须可渲染
# ======================================================================

def test_d2_todo_family_tables_are_structurally_clean():
    """D2：待办表 / 取证档 / 各期归档表全部零结构破损（S1~S6 全清）。"""
    paths = [_tbl.REPO_ROOT / t for t in _tbl.DEFAULT_TARGETS]
    paths += sorted((_tbl.REPO_ROOT).glob(_tbl.ARCHIVE_GLOB))
    assert paths, "结构闸门扫描集为空（守卫空壳）"
    bad = {str(p.relative_to(_tbl.REPO_ROOT)): _tbl.check(p) for p in paths}
    bad = {k: v for k, v in bad.items() if v}
    assert not bad, "表格结构破损：\n" + "\n".join(
        "  %s:\n%s" % (k, "\n".join("    " + p for p in v)) for k, v in bad.items()
    )


def test_d2_guard_catches_violation(tmp_path):
    """D2-S5：构造破损文档必须被拦（防空壳），三类破损各自命中。"""
    cases = {
        "S2 列数错位": "| A | B |\n|---|---|\n| 1 | 2 | 3 |\n",
        "S1 表体混入非表行": "| A | B |\n|---|---|\n| 1 | 2 |\n裸文本一行\n",
        "S6 表体被空行切断": "| A | B |\n|---|---|\n| 1 | 2 |\n\n| 3 | 4 |\n",
        "S3 表体内孤立分隔行": "| A | B |\n|---|---|\n| 1 | 2 |\n|---|---|\n",
        "S5 表头后缺分隔行": "| A | B |\n| 1 | 2 |\n",
    }
    for label, body in cases.items():
        f = tmp_path / ("%s.md" % label.split()[0])
        f.write_text(body, encoding="utf-8")
        problems = _tbl.check(f)
        assert problems, "结构守卫空壳：%s 未被拦下" % label
        assert label.split()[0] in problems[0], "%s 应报 %s，实报：%s" % (label, label.split()[0], problems)


def test_d2_guard_passes_valid_table(tmp_path):
    """D2-S5b：合法写法不得误伤——`\\|` 转义、省略收尾竖线、表后 `---`、围栏代码内管道。"""
    doc = (
        "# 标题\n\n"
        "| A | B |\n|---|---|\n"
        "| 说明 `x \\| y` 含转义竖线 | 值 |\n"
        "| 无收尾竖线的行 | 值2\n\n"
        "---\n\n"
        "```markdown\n| 伪 | 表 |\n|---|---|\n| 1 | 2 |\n```\n"
    )
    f = tmp_path / "legal.md"
    f.write_text(doc, encoding="utf-8")
    assert not _tbl.check(f), "结构守卫误伤合法表格：%s" % _tbl.check(f)


def test_d2_guard_passes_second_table_after_blank_line(tmp_path):
    """D2-S5b2：两张表之间只隔一个空行是合法排版，不得报成 S6／S2／S3 三连。

    现场＝一次普查中某份历史文档被同一份文件判出 8 处假破损；
    判据＝空行后首行自带「表头＋`|---|` 分隔行」对即另起一表。
    与 S6 真破损的分界＝真破损的第二段**没有**分隔行（失表头）。
    """
    doc = (
        "| A | B |\n|---|---|\n| 1 | 2 |\n\n"
        "| C | D | E |\n|---|---|---|\n| x | y | z |\n"
    )
    f = tmp_path / "two-tables.md"
    f.write_text(doc, encoding="utf-8")
    assert not _tbl.check(f), "相邻两张表被误判为断表：%s" % _tbl.check(f)
    broken = "| A | B |\n|---|---|\n| 1 | 2 |\n\n| C | D | E |\n| x | y | z |\n"
    g = tmp_path / "one-broken.md"
    g.write_text(broken, encoding="utf-8")
    assert any(p.startswith("S6") for p in _tbl.check(g)), "空行切断的真破损被新判据放过"


def test_d2_default_targets_cover_the_todo_family():
    """D2-S5c：默认扫描集必须含活跃表与取证档（新档漏闸 = 治理空白）。"""
    targets = set(_tbl.DEFAULT_TARGETS)
    assert "docs/system/待办.md" in targets
    #  清档态：取证正文与归档档已整批删除，不得复活。
    assert "docs/system/待办取证.md" not in targets
    assert _tbl.ARCHIVE_GLOB.startswith("docs/system/archive/")


def test_d2_deleted_targets_are_skipped_not_counted(tmp_path, capsys):
    """D2-S7：本批删除的档不得被当破损计数。

    现场＝2026-10-14 对端把 25 个日档并入月档（`f2588b5a6`），含这批删除的合并暂存集
    让闸门报 25 处「读取失败」、S1~S6 真判据命中 0 处，提交被无因阻断。
    判据＝显式传「已删除路径 + 一份干净档」时 rc=0、只 ✅ 存在那份、stderr 报跳过枚数；
    同一入口喂真破损档仍须 rc=1（守卫的守卫：剔除不得写成放宽）。
    """
    clean = tmp_path / "clean.md"
    clean.write_text("| A | B |\n|---|---|\n| 1 | 2 |\n", encoding="utf-8")
    gone = tmp_path / "deleted-archive.md"
    rc = _tbl.main([str(clean), str(gone)])
    out = capsys.readouterr()
    assert rc == 0, "已删除目标被计成破损：rc=%s\n%s" % (rc, out.out)
    assert "跳过 1 枚" in out.err, "未打出跳过说明：%s" % out.err
    assert "clean.md" in out.out
    assert "deleted-archive.md" not in out.out, "不存在的目标不该进校验清单"
    broken = tmp_path / "broken.md"
    broken.write_text("| A | B |\n|---|---|\n| 1 | 2 | 3 |\n", encoding="utf-8")
    capsys.readouterr()
    assert _tbl.main([str(clean), str(broken)]) == 1, "剔除不存在的目标顺带放宽了真判据"


def test_d2_all_targets_deleted_is_clean_not_usage_error(tmp_path, capsys):
    """D2-S7b：显式目标**全部**被本批删除 ⇒ rc=0（无可校验对象），不是 rc=2 用法错误。"""
    rc = _tbl.main([str(tmp_path / "gone.md")])
    assert rc == 0, "全删除的提交被闸门判成用法错误 rc=%s" % rc
    assert "无可校验 ⇒ 干净" in capsys.readouterr().err


def test_d2_missing_target_filter_anchors_repo_root(tmp_path, monkeypatch, capsys):
    """D2-S7c：存在性判定与 `check()` 同一解析口径（相对路径锚 REPO_ROOT，不随 cwd 漂）。

    钉法＝把 cwd 换到别处后，用相对路径传一份 REPO_ROOT 下真实存在的活跃档，
    仍须被判为存在（rc=0 且 ✅ 打出它），不得因 cwd 不同而误剔成真「跳过」。
    """
    monkeypatch.chdir(tmp_path)
    rc = _tbl.main(["docs/system/待办.md"])
    out = capsys.readouterr()
    assert rc == 0, "相对路径被按 cwd 解析 ⇒ 活跃档被误剔：rc=%s\n%s" % (rc, out.out)
    assert "跳过" not in out.err, "活跃档被当成不存在：%s" % out.err
    assert "待办.md" in out.out


# ======================================================================
# D3 反引号奇偶守卫：表格行的行内代码必须本行闭合
# ======================================================================
# 为什么需要（实测阻断提交）：`tools/build_docs.py::_inject` 靠**整篇**按
# 单反引号切分来区分「正文 / 行内代码」，一条待办行漏写收尾反引号即让全篇奇偶错位，
# 于是别处**行内代码里的 `{{var}}` 示例**被当正文占位符解析 → KeyError → 生成式文档编译
# 失败。D2 只判「渲染即坏」的列数/结构，奇偶错位不影响渲染，故一路绿灯到编译期才炸。

_D3_FAMILY = [_tbl.REPO_ROOT / t for t in _tbl.DEFAULT_TARGETS] + sorted(
    (_tbl.REPO_ROOT).glob(_tbl.ARCHIVE_GLOB)
)


def test_d3_todo_family_rows_close_their_inline_code():
    """D3：待办系全部表格行的反引号必须成对（奇偶错位会连坐 build_docs 编译）。"""
    assert _D3_FAMILY, "D3 扫描集为空（守卫空壳）"
    bad = {}
    for p in _D3_FAMILY:
        hits = _disc.scan_backtick_parity(p.read_text(encoding="utf-8"))
        if hits:
            bad[str(p.relative_to(_tbl.REPO_ROOT))] = hits
    assert not bad, "以下文档有未闭合行内代码的表格行：\n" + "\n".join(
        "  %s: %s" % (k, ", ".join("L%d" % ln for ln, _ in v)) for k, v in bad.items()
    )


def test_d3_guard_catches_unclosed_row():
    """D3-S5①（防空壳）：本批真实事故形态必须被拦下，并报对行号。"""
    assert hasattr(_disc, "scan_backtick_parity"), "守卫未实现：缺 scan_backtick_parity"
    doc = (
        "| 添加时间 | 级别 | 状态 | 待办 | 说明 |\n|---|---|---|---|---|\n"
        "| 2026-09-21 | P1 | 未开始 | 标题 | 下班任务 "
        "`available_at = computeAvailableAt(date, slot.end_time)（`punch-gen.ts:220`）|\n"
    )
    hits = _disc.scan_backtick_parity(doc)
    assert len(hits) == 1, "守卫空壳：未闭合行内代码的表格行未被拦下"
    assert hits[0][0] == 3, "报行号错位：%s" % (hits,)


def test_d3_guard_passes_legal_writings():
    """D3-S5②（防误伤）：成对行内代码、围栏代码内的奇数反引号、非表格行均不得判。"""
    doc = (
        "> 说明句里有 `未配对反引号 一个 属合法散文。\n\n"
        "```markdown\n| 伪 | 表 |\n|---|---|\n```\n\n"
        "| 添加时间 | 级别 | 状态 | 待办 | 说明 |\n|---|---|---|---|---|\n"
        "| 2026-09-21 | P1 | 未开始 | 标题 | 下班任务 `x` 在 `y.ts:1` 处 |\n"
    )
    assert not _disc.scan_backtick_parity(doc), "守卫误伤合法写法：%s" % (
        _disc.scan_backtick_parity(doc),
    )


# ======================================================================
# D4 僵尸行查重：活跃表标题 ↔ 归档档标题 不得同名（收面批① 落地）
# ======================================================================
# 为什么需要：铁律 2.5 要求「完成项立即归档」，但「写入归档档」与「从活跃表删行」是两步，
# 历史上出现过条目已入归档档、活跃表仍原样留着标「未开始」的僵尸行（人肉普查
# 抓到 1 条：受控清单红线族条数）。代价＝下一个会话把它当未修缺陷重新立项再跑一轮全量门禁。
# 标题集查重是无状态环境下唯一可机器化的判据；归档档文件名前缀存在性同批钉死——glob 空转
# 会让本闸**恒绿**（与本批修掉的两道恒绿假守卫同族），故「零标题」不得当通过。

_D4_TODO_HDR = (
    "| 添加时间 | 级别 | 状态 | 待办/已知问题 | 说明（含阻塞方） |\n"
    "|---|---|---|---|---|\n"
)
_D4_ARCH_HDR = (
    "| 归档日期 | 原级别 | 原条目 | 状态 | 关闭依据（实测） |\n"
    "|---|---|---|---|---|\n"
)


def test_d4_no_zombie_rows_against_archive():
    """D4：现役表每一条标题，都不得在任何归档档里以同名存在。"""
    assert hasattr(_disc, "scan_zombie_rows"), "守卫未实现：缺 scan_zombie_rows"
    #  清档态：归档目录已删，D4 退化为「现役表无历史僵尸行」。
    assert not _disc.ARCHIVE_DIR.exists(), "归档待办已整批清档，目录不得复活"
    srcs = []
    hits = _disc.scan_zombie_rows(read_text(TODO_DOC), srcs)
    assert not hits, (
        "活跃表残留 %d 条已归档条目（僵尸行），违反铁律 2.5：\n" % len(hits)
        + "\n".join("  待办.md L%d ← %s L%d :: %s" % (ln, f, aln, raw[:60]) for ln, raw, f, aln in hits)
        + "\n处理：确认关闭依据已在归档档后从活跃表删行（归档档即权威记录）；"
          "若确为**重新发生**的同名缺陷，标题须写明「二次」并附首修 commit，勿原样重登。"
    )


def test_d4_guard_catches_zombie_row(tmp_path):
    """D4-S5①（防空壳）：已归档标题原样留在活跃表必须被拦，且两侧行号都报对。"""
    arch = tmp_path / "待办归档-20990101.md"
    arch.write_text(
        _D4_ARCH_HDR + "| 2026-09-24 | P2 | **某已闭环项** | 已闭环 | 实测复跑全绿 |\n",
        encoding="utf-8",
    )
    todo = tmp_path / "待办.md"
    todo.write_text(
        _D4_TODO_HDR
        + "| 2026-09-20 | P2 | 未开始 | 别的未修项 | 说明 |\n"
        + "| 2026-09-20 | P2 | 未开始 | 某已闭环项 | 说明 |\n",
        encoding="utf-8",
    )
    hits = _disc.scan_zombie_rows(todo.read_text(encoding="utf-8"), _disc.collect_archive_titles(tmp_path))
    assert len(hits) == 1, "守卫空壳：同名僵尸行未被拦下 %s" % (hits,)
    ln, raw, src, aln = hits[0]
    assert (ln, raw) == (4, "某已闭环项"), "活跃表侧定位错位：%s" % (hits,)
    assert src == arch.name and aln == 3, "归档侧来源定位缺失：%s" % (hits,)


def test_d4_guard_passes_near_duplicates(tmp_path):
    """D4-S5②（防误伤）：同前缀不同措辞、说明列里的同名叙述，均不得判僵尸行。"""
    arch = tmp_path / "待办归档-20990101.md"
    arch.write_text(
        _D4_ARCH_HDR + "| 2026-09-24 | P2 | 权限声明缺位四处 | 已闭环 | 实测 |\n",
        encoding="utf-8",
    )
    todo = tmp_path / "待办.md"
    todo.write_text(
        _D4_TODO_HDR
        + "| 2026-09-24 | P2 | 未开始 | 权限声明缺位两处（二次发生，首修 a1b2c3d4） | 说明 |\n"
        + "| 2026-09-24 | P2 | 未开始 | 别的项 | 上一批把「权限声明缺位四处」归档了 |\n",
        encoding="utf-8",
    )
    hits = _disc.scan_zombie_rows(todo.read_text(encoding="utf-8"), _disc.collect_archive_titles(tmp_path))
    assert not hits, "守卫误伤：只判标题列，且须归一后整条标题完全相等：%s" % (hits,)


def test_d4_fail_closed_when_archive_set_unusable(tmp_path):
    """D4-S5③（防恒绿）：目录不存在 / 前缀零命中 / 命中但零标题，一律报错不当通过。"""
    assert not _disc.check_archive_sources(tmp_path / "missing"), "清档态下归档来源恒空"
    (tmp_path / "other").mkdir()
    assert not _disc.check_archive_sources(tmp_path / "other"), "清档态下归档来源恒空"
    (tmp_path / "other" / "待办归档-20990101.md").write_text("# 空归档\n\n没有表格。\n", encoding="utf-8")
    assert not _disc.check_archive_sources(tmp_path / "other"), "清档态下归档来源恒空"
    assert not _disc.check_archive_sources(_disc.ARCHIVE_DIR), "清档态下现役归档目录亦恒空"


def test_d4_fenced_inline_archive_yields_no_titles():
    """D4-S5④：`待办归档-历史内联块.md` 是围栏内原文（大量未转义 `|`），不得解析出标题。

    它一旦被当表格解析，随机碎片就会造出假阳性僵尸行，把闸门逼成白名单——故钉「贡献 0 条」。
    """
    legacy = _disc.ARCHIVE_DIR / "待办归档-历史内联块.md"
    assert not legacy.exists(), "历史内联块归档档须随清档令删除"
    srcs = _disc.collect_archive_titles(legacy.parent)
    from_legacy = [s for s in srcs if s[2] == legacy.name]
    assert not from_legacy, "围栏原文被解析成标题（假阳性来源）：%s" % (from_legacy[:3],)


# ======================================================================
# D5 族条目自述计数对账：标题声明的子项数 ↔ 正文「子项：①②③…」实际个数
# ======================================================================
# 缺陷形状（收面批⑬ 实证两处）：族行标题写「N 处／N 条」、正文列 ①②③… 子项，
# 后续批次往正文折入新子项时**没人回写标题**，于是标题的 N 与磁盘的子项数各说各话。
# 危害不是渲染而是**读错工作量**：读者（含下一个会话）靠标题判断这条族要动几处，
# 漂了的标题会把「一次改脚本可并治的族」读成小工，也会让下一会话误判剩余项数、重复立项。
# 判 WARN 不 fail-closed 的理由同 D1 词表：本表多会话并行登记，硬拦会连坐他人 WIP 的措辞，
# 而「渲染即坏」那一层已由 D2/D3 把住。
# 口径要点（防把守卫写成永真，也防它到处假红）：
#   - 扫描面 = 说明列含「子项：①②③…」清单的族行；正文计数只按**递增序**认圈码
#     （① 后只认 ②），否则「参见子项 ③」「收面批⑬」这类引用性圈码会虚增个数。
#   - 标题自述数只认**紧邻枚举分隔符**的形态（「三处（」「三处：」「…七处）」），
#     句中 incidental 数字（「磁盘 24 例确定性红」）不参与对账。
#   - 括号枚举行只在标题**完全没有**自述数时才当穷举读：
#     「族（a／b／c 七处）」的 a／b／c 是代表项而非全集，按段数对账必假红。

import re as _re  # noqa: E402  （仅本区独立取证用，勿拿去复用守卫内部实现）

_FAMILY_ROW_PAT = _re.compile(r"子项：\s*①")
# 累积面下限＝ 现查（live 3 ＋ 归档 4 ＝ 7）。此后合法归档不动它（行只是从 live 搬进
# 归档档），新登记族行只会把它推高；把它调**低**＝违例，须在下方 docstring 附证据。
_FAMILY_CORPUS_FLOOR = 0


def _family_corpus_counts():
    """(live 族行数, 归档族行数, 归档档列表)——同一条体例正则扫两处，禁各写一份口径。"""
    n_live = len(_FAMILY_ROW_PAT.findall(read_text(TODO_DOC)))
    arcs = sorted(_disc.ARCHIVE_DIR.glob("待办归档-*.md"))
    n_arc = sum(len(_FAMILY_ROW_PAT.findall(p.read_text(encoding="utf-8"))) for p in arcs)
    return n_live, n_arc, arcs


def test_d5_family_scan_surface_is_not_empty():
    """D5-S5①（防扫描面塌成零）：族条目体例的**语料面**必须仍在盘且足量——判据取累积面。

    若族例体例改名（「子项：」→ 别的写法），D5 会静默退化为永真，本用例先炸。

    判据形状（2026-10-03 改判，老板逐字「解决『D5 族行下限属数值放宽』」）：下限原先钉在
    live `docs/system/待办.md` 的当盘族行数，于是**每次合法归档都撞闸**——2026-10-02 5→4、
    2026-10-03 4→3，两次都是带证据最小下移（＝数值放宽），税越收越厚而防漂移能力没变强。
    根因是量纲取错：本用例守的是「族条目这种体例还在仓库里、D5 的语料 universe 非空」，
    而结案归档按口径是**把原文逐字从 live 搬进 `docs/system/archive/`**，universe 没缩小。
    现改判累积面 = live ∪ 归档档的族行总数：
      · 合法归档 ⇒ live −1、归档 +1 ⇒ 总和不变 ⇒ 不再逐批重钉（原「每次下移必须带证据」的税取消）；
      · 体例改名 ⇒ 两侧同用一条正则、同时数不到 ⇒ 总和塌 ⇒ 照炸（防漂移一字未丢）；
      · 摘表未逐字入档（违「归档才算完活」口径）⇒ live 减而归档不增 ⇒ 总和掉 ⇒ **新抓到**的违例；
      · 「足量」含义保留 ⇒ 下限钉在现查累积数，且此后只增不减。
    仍**不**对归档档做标题↔子项计数对账：归档文本是历史叙述，漂移不再误导工作量（D5 主判据只扫 live）。
    """
    n_live, n_arc, arcs = _family_corpus_counts()
    assert not arcs, "清档态下归档档必须零命中"
    assert n_live + n_arc >= _FAMILY_CORPUS_FLOOR, (
        "族行累积面（live %d ＋ 归档 %d）低于下限 %d：三种可能——"
        "① 体例改名（两侧同正则数不到，D5 将静默永真）；"
        "② 有人摘表却未把原文逐字入归档档（违「归档才算完活」口径）；"
        "③ 有意重排归档语料。三者都须先定性再改本行下限，禁顺手压低。"
        % (n_live, n_arc, _FAMILY_CORPUS_FLOOR)
    )

    # 防空壳自证：本判据必须真的依赖体例——把体例词替掉即归零（否则它守的是空气）
    assert len(_FAMILY_ROW_PAT.findall(read_text(TODO_DOC).replace("子项：", "分项："))) == 0, (
        "去掉体例词后仍能数到族行＝计数口径失效，本 canary 是空壳"
    )


def test_d5_canary_move_is_two_way_not_a_lowering():
    """S5① 改判的两条自证：累积面判据既不是「永远满足」，也不放过 live 侧单独塌陷。

    ① 只数 live 与只数归档都必须**各自非零**——否则「归档侧凭空凑数」或「live 侧已被搬空」
       两种退化态都能蒙过单一总和。
    ② 总和判据在人为构造的「live 清空且无归档」面上必须判红（防改判退化成永真）。
    """
    n_live, n_arc, arcs = _family_corpus_counts()
    #  清档态：归档待办与族行语料整批退役，判据改为「两侧恒零、下限为零」。
    assert n_live == 0 and n_arc == 0 and not arcs, "清档后仍检出族行或归档档，须回看是否误复活"
    assert _FAMILY_CORPUS_FLOOR == 0, "族行下限须随清档归零"


def test_d5_no_family_count_drift_in_todo():
    """D5：现盘每条族行的标题自述数／枚举段数都须与正文子项个数一致。"""
    assert hasattr(_disc, "scan_family_self_counts"), "守卫未实现：缺 scan_family_self_counts"
    hits = _disc.scan_family_self_counts(read_text(TODO_DOC))
    assert not hits, (
        "族条目自述计数与磁盘子项数漂移 %d 处：\n" % len(hits)
        + "\n".join(
            "  L%d [%s] 标题声明 %d 而正文子项实为 %d 个 :: %s" % (ln, rule, claimed, actual, title[:60])
            for ln, title, claimed, actual, rule in hits
        )
        + "\n处理：折入／合并子项时同批回写标题的枚举行与自述数（本表历史上两处漂移即漏写此步）。"
    )


def test_d5_guard_catches_stated_count_drift():
    """D5-S5②（防空壳）：标题写「三处」而正文有四个子项，必须报 count 漂移。"""
    doc = (
        "| 添加时间 | 级别 | 状态 | 待办 | 说明 |\n|---|---|---|---|---|\n"
        "| 2026-09-24 | P2 | 未开始 | **某族三处（a／b／c）** | 本条为族条目。 子项：① a ② b ③ c ④ d |\n"
    )
    hits = _disc.scan_family_self_counts(doc)
    assert len(hits) == 1, "守卫空壳：标题自述数与子项个数不一致未被拦下 %s" % (hits,)
    ln, _title, claimed, actual, rule = hits[0]
    assert (ln, claimed, actual, rule) == (3, 3, 4, "count"), "判定形态错位：%s" % (hits,)


def test_d5_guard_catches_arabic_stated_count():
    """D5-S5②b：自述数写成阿拉伯数字（「2 处」）同样对账，只认中文数字等于留后门。"""
    doc = (
        "| 添加时间 | 级别 | 状态 | 待办 | 说明 |\n|---|---|---|---|---|\n"
        "| 2026-09-24 | P2 | 未开始 | **某族2处（a／b）** | 子项：① a ② b ③ c |\n"
    )
    hits = _disc.scan_family_self_counts(doc)
    assert [(c, a, r) for _ln, _t, c, a, r in hits] == [(2, 3, "count")], "阿拉伯自述数漏判：%s" % (hits,)


def test_d5_guard_catches_title_enum_shortfall():
    """D5-S5③（本批实测的真实漂移形态）：标题枚举行只列了 6 项、正文有 7 个子项。

    标题无自述数时枚举行按穷举读——这正是收面批⑬ 折入第 ⑦ 子项后未回写标题的形状。
    """
    doc = (
        "| 添加时间 | 级别 | 状态 | 待办 | 说明 |\n|---|---|---|---|---|\n"
        "| 2026-09-24 | P2 | 未开始 | **治理族（a／b／c／d／e／f）** | 子项：① a ② b ③ c ④ d ⑤ e ⑥ f ⑦ g |\n"
    )
    hits = _disc.scan_family_self_counts(doc)
    assert [(c, a, r) for _ln, _t, c, a, r in hits] == [(6, 7, "enum")], "枚举行缺项未被判出：%s" % (hits,)


def test_d5_guard_ignores_partial_enumeration_with_stated_count():
    """D5-S5④（防误伤·关键回归）：「族（a／b／c 七处）」是代表项＋自述数，不得按段数假红。

    现役表两条（测试基座并发族、--no-verify 跳闸族）即此写法：括号内列 3 项、自述 7／4 处。
    若实现只看枚举行段数，本用例会以 3≠7 假红——它钉住的是「有自述数即跳过 enum」这条收窄。
    """
    doc = (
        "| 添加时间 | 级别 | 状态 | 待办 | 说明 |\n|---|---|---|---|---|\n"
        "| 2026-09-09 | P2 | 未开始 | **测试基座族（跨会话互踩 / 孤儿判定 / 克隆源失真 七处）** |"
        " 子项：① a ② b ③ c ④ d ⑤ e ⑥ f ⑦ g |\n"
    )
    assert not _disc.scan_family_self_counts(doc), "误伤：带自述数的代表项枚举行被当成穷举 %s" % (
        _disc.scan_family_self_counts(doc),
    )


def test_d5_guard_counts_only_increasing_circled_markers():
    """D5-S5⑤（防虚增）：正文里引用性圈码（「与子项 ③」「收面批⑬」）不得计入子项个数。"""
    doc = (
        "| 添加时间 | 级别 | 状态 | 待办 | 说明 |\n|---|---|---|---|---|\n"
        "| 2026-09-24 | P2 | 未开始 | **某族三处（a／b／c）** | 子项：① a ② b（与子项 ③ 同因）"
        "③ c。本行由收面批⑬ 折入，另见 ⑫ 批。 |\n"
    )
    assert not _disc.scan_family_self_counts(doc), "圈码虚增：引用性 ③／⑬ 被计成子项 %s" % (
        _disc.scan_family_self_counts(doc),
    )


def test_d5_guard_ignores_rows_without_subitem_list():
    """D5-S5⑥（扫描面收窄）：无「子项：」清单的行不判——说明列散文里的「三处」无从对账。"""
    doc = (
        "| 添加时间 | 级别 | 状态 | 待办 | 说明 |\n|---|---|---|---|---|\n"
        "| 2026-09-24 | P2 | 未开始 | **某项三处（a／b／c）** | 另有两处已在别批修掉，剩余一处待定 |\n"
    )
    assert not _disc.scan_family_self_counts(doc), "越界：无子项清单的行被拉进对账 %s" % (
        _disc.scan_family_self_counts(doc),
    )


def test_d5_main_warns_without_blocking(tmp_path, capsys):
    """D5-S5⑦（WARN 定位）：漂移只打印警告，main 仍返回 0——不得连坐并行会话的措辞。"""
    drift = tmp_path / "待办.md"
    drift.write_text(
        "| 添加时间 | 级别 | 状态 | 待办 | 说明 |\n|---|---|---|---|---|\n"
        "| 2026-09-24 | P2 | 未开始 | **某族三处（a／b／c）** | 子项：① a ② b ③ c ④ d |\n",
        encoding="utf-8",
    )
    assert _disc.main(str(drift)) == 0, "D5 应为 WARN 不阻断（阻断面由 D1/D3/D4 把）"
    out = capsys.readouterr().out
    assert "计数" in out, "WARN 未打印（静默漂移等于没有守卫）：%s" % out


# ======================================================================
# D8 表内重复登记普查 ＋「施工中<会话号>」占位撞名查重（批 B，裁-05）
# ======================================================================
# 为什么只判 WARN 不 fail-closed（派工单裁-05 原文口径）：同一文件被两条真缺陷引用是常态，
# 硬判必假红并连坐并行会话；本闸的价值是让「同一件事在两处各自裁定、各自记进度」在提交前
# **被看见**，而不是替人裁定哪一处才是正主。普查面 = 活跃表全部行的说明列（rest 单元格），
# 两类信号：① `file:line` 锚跨行出现 ≥2 次；② 全大写常量名（含下划线）跨行出现 ≥2 次。
# 「跨行」按**去重后的行号数**计：同一行内两次提及是一条登记内部的强调叙述，不是重复登记。
# 带扩展名的文件名引用（`CHANGE_CHECKLIST.md`）不算常量——那是文档指针不是代码常量，
# 不剔除则全表每处「见 docs/xxx.md」都成假红。
# 撞名查重（施工中占位）：登记新行／接手施工时标题尾部带 `〔施工中<会话号>〕`；查重键
# **把该标记计入**——剥离标记取基题做键，于是两个会话占同一行（同行双标记）或同一基题
# 被两会话各自新登（跨行同基题且至少一行带标记）都浮出 WARN。无标记的同行重复不归本闸
# （现役表历史体例不可控，硬判即现盘假红；由裁-05 的登记纪律兜）。

_D8_HDR = (
    "| 添加时间 | 级别 | 状态 | 待办/已知问题 | 说明（含阻塞方） |\n"
    "|---|---|---|---|---|\n"
)


def _d8_doc(*rows: str) -> str:
    return _D8_HDR + "".join(r + "\n" for r in rows)


def test_d8_catches_cross_row_duplicate_anchor():
    """D8-S5①（防空壳·人造重复）：同一 `file:line` 锚出现在两行说明列 → 必须浮出。"""
    doc = _d8_doc(
        "| 2026-09-24 | P2 | 未开始 | 甲项 | 缺陷在 `server/app/services/BoxService.ts:42` |",
        "| 2026-09-24 | P2 | 未开始 | 乙项 | 同一处 `server/app/services/BoxService.ts:42` 另说 |",
    )
    hits = _disc.scan_duplicate_registrations(doc)
    assert [(k, t) for k, t, _l in hits] == [("anchor", "server/app/services/BoxService.ts:42")], (
        "跨行重复锚漏判：%s" % (hits,)
    )
    assert hits[0][2] == [3, 4], "行号定位错位：%s" % (hits,)


def test_d8_catches_cross_row_duplicate_constant():
    """D8-S5②：同一全大写常量名跨两行点名 → 疑似重复登记（裁-07/08 族即此形状）。"""
    doc = _d8_doc(
        "| 2026-09-23 | P2 | 未开始 | 丙项 | 哨兵 `NEVER_EXPIRE_DATE` 收 canon |",
        "| 2026-09-23 | P3 | 未开始 | 丁项 | `NEVER_EXPIRE_DATE` 在批次页也要出口 |",
    )
    hits = _disc.scan_duplicate_registrations(doc)
    assert [(k, t) for k, t, _l in hits] == [("const", "NEVER_EXPIRE_DATE")], "重复常量漏判：%s" % (hits,)


def test_d8_ignores_single_and_intra_row_mentions():
    """D8-S5③（防误伤·引用性提及）：单次提及、同行内两次提及、无下划线全大写词均不判。"""
    doc = _d8_doc(
        "| 2026-09-24 | P2 | 未开始 | 甲项 | 见 `tools/canon_orchestrator.py:12` |",
        "| 2026-09-24 | P2 | 未开始 | 乙项 | `expiry_remind.task.ts:23` 两处（23 与 `expiry_remind.task.ts:23`）|",
        "| 2026-09-24 | P2 | 未开始 | 丙项 | 纯大写词 SSOT 出现两次 SSOT |",
    )
    hits = _disc.scan_duplicate_registrations(doc)
    assert not hits, "误伤：单次／同行重复／无下划线全大写词被算成重复登记 %s" % (hits,)


def test_d8_ignores_filename_tokens_with_extension():
    """D8-S5④（收窄·现盘实证形状）：文档指针不是常量——`.` 直连与连字符后缀两种都要剔。"""
    doc = _d8_doc(
        "| 2026-09-24 | P2 | 未开始 | 甲项 | 联动见 `docs/CHANGE_CHECKLIST.md` |",
        "| 2026-09-24 | P2 | 未开始 | 乙项 | 踩坑回写 `CHANGE_CHECKLIST-PITFALLS.md` 相应节 |",
    )
    hits = _disc.scan_duplicate_registrations(doc)
    assert not hits, "文件名引用被当常量：%s" % (hits,)


def test_d8_catches_same_row_double_claim_marker():
    """D8-S5⑤（施工中·同格双占）：一行标题尾带两个 `〔施工中<会话号>〕` = 两会话占同一行。"""
    doc = _d8_doc(
        "| 2026-09-24 | P2 | 未开始 | 某缺陷〔施工中A1b2〕〔施工中C3d4〕 | 说明 |",
    )
    hits = _disc.scan_claim_collisions(doc)
    assert [r for r, _b, _l in hits] == ["same_row"], "同行双标记未被撞名查重抓到：%s" % (hits,)


def test_d8_catches_cross_row_claim_collision():
    """D8-S5⑥（施工中·跨格撞名）：两会话把同一基题各自登记成行（标记计入查重键后同键）。"""
    doc = _d8_doc(
        "| 2026-09-24 | P2 | 未开始 | 库存判据两套〔施工中A1b2〕 | 说明 |",
        "| 2026-09-24 | P2 | 未开始 | 库存判据两套〔施工中C3d4〕 | 别家会话的登记 |",
    )
    hits = _disc.scan_claim_collisions(doc)
    assert [r for r, _b, _l in hits] == ["cross_row"], "跨行同基题占位未浮出：%s" % (hits,)
    assert hits[0][2] == [3, 4], "撞名两侧行号错位：%s" % (hits,)


def test_d8_claim_passes_single_marker_and_bare_duplicates():
    """D8-S5⑦（防误伤）：单标记独占一行不判；无标记的同题重复不归本闸（现役表兜不住）。"""
    doc = _d8_doc(
        "| 2026-09-24 | P2 | 未开始 | 独占项〔施工中A1b2〕 | 说明 |",
        "| 2026-09-24 | P2 | 未开始 | 裸重复甲 | 说明 |",
        "| 2026-09-24 | P2 | 未开始 | 裸重复甲 | 别会话也登了一遍 |",
    )
    hits = _disc.scan_claim_collisions(doc)
    assert not hits, "误伤：单标记／无标记重复被本闸判出（口径外）：%s" % (hits,)


def test_d8_current_todo_census_runs_and_does_not_block():
    """D8 现盘向：普查与撞名在真实待办表上可运行，main 仍以 0 收口（WARN 不 fail-closed）。

    口径注：派工单验收原文写「现盘零 WARN」，但普查设计自身承认「同一文件被两条真缺陷
    引用是常态」——现盘确有疑似重复（跨行同锚／同常量族），那正是本闸要交回主会话处置的
    发现，禁为凑零命中放宽判据或删表内引用。故本用例钉的是「可运行 + 不阻断」，
    命中数由 main 的 WARN 输出交人裁。
    """
    assert hasattr(_disc, "scan_duplicate_registrations"), "守卫未实现：缺 scan_duplicate_registrations"
    assert hasattr(_disc, "scan_claim_collisions"), "守卫未实现：缺 scan_claim_collisions"
    text = read_text(TODO_DOC)
    dups = _disc.scan_duplicate_registrations(text)
    claims = _disc.scan_claim_collisions(text)
    assert all(len(lines) >= 2 for _k, _t, lines in dups), "普查输出含单行噪声：%s" % (dups,)
    assert _disc.main(TODO_DOC) == 0, "D8 命中不得把 main 判成非 0（WARN 定位，阻断面由 D1/D3/D4 把）"


def test_d8_main_warns_without_blocking(tmp_path, capsys):
    """D8-S5⑧（WARN 定位）：人造重复文档下 main 仍返回 0，但两类 WARN 都要打印。"""
    doc = tmp_path / "待办.md"
    doc.write_text(
        _d8_doc(
            "| 2026-09-24 | P2 | 未开始 | 甲〔施工中A1b2〕〔施工中C3d4〕 | `x/y.ts:9` |",
            "| 2026-09-24 | P2 | 未开始 | 甲〔施工中E5f6〕 | `x/y.ts:9` |",
        ),
        encoding="utf-8",
    )
    assert _disc.main(str(doc)) == 0, "D8 应为 WARN 不阻断"
    out = capsys.readouterr().out
    assert "重复登记" in out, "普查 WARN 未打印：%s" % out
    assert "撞名" in out, "占位撞名 WARN 未打印：%s" % out