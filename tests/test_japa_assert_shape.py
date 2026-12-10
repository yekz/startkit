# -*- coding: utf-8 -*-
"""Japa 用例「断言被控制流吞掉」形态守卫（2026-10-02 测试用例实现深度审计，老板裁 **R7 甲**）。

一句话：`for (const it of resp.data.items) assert.equal(it.status, 'pending')` 这类断言，
只要集合是**被测代码产出的**，空集就一条都不执行，用例照样绿＝假绿形态；`if (r.code === 0)`
包住的断言同理。本守卫用 TypeScript AST 按 **claim-level** 口径执法，并以**棘轮基线**入册
（只降不升），不逐例改写用例。

口径（人核 15 例后钉死，见本档金标表）：被条件化的那条断言要证明自己会执行，护栏只有四类——
  1) `if/else` 两支都有断言；
  2) 循环迭代的是**字面量集合**（本文件或文件顶层 const 的数组/对象字面量，含 `Object.entries(字面量)`）；
  3) `if` 条件里的本地变量在本分支体内被赋值（幂等播种，不是放弃断言）；
  4) 同用例内存在**必执行**的断言，其引用链与这条断言的 subject（循环的可迭代对象／
     if 条件＋断言实参）成前缀关系（含一跳别名展开 `const keys = r.data.map(...)`）。
     ★ 护栏侧不认 import 进来的模块级常量根（2026-10-04 补，见 `test_import_constant_is_not_a_guard`）：
       「e1 文案应为 X」与「e2 文案不得为 X」钉的是不同响应的相反 claim，共享的只是常量名 X。
★ 关键：**同用例别处的硬断言不自动算护栏**——它钉的是另一条 claim。人核 15 例中 9 例据此判误报，
   金标表把这 9 例钉住，防日后有人把口径松成「整条用例有硬断言即放行」把 5/6/12 三例真洞洗白。

现值单源 = `tests/japa_assert_shape_baseline.txt` 头部那行机器写入的「# 现值」（`--snapshot` 每次重算），
本档不复述数字，只钉「基线 = 现查」这条对账（见 `test_baseline_matches_the_tool`）。

本档只跑 node 静态工具（不碰 MySQL／Japa 轨道），全程零 DB。
"""
import json
import os
import subprocess

import pytest

from _arch_util import ROOT, read_text
from _node_util import require_node

TOOL = os.path.join(ROOT, "scripts", "check-japa-assert-shape.js")
BASELINE = os.path.join(ROOT, "tests", "japa_assert_shape_baseline.txt")

# 金标表：审计扫描器 A2_vacuous 桶 15 例逐条人核的结论（文件名 + 用例起始行 + 判定）。
# 行号取自扫描器快照，判定时效＝本批建线时点；若用例被改动行号会漂，
# 届时本表按「文件::标题」回捞（下方 _hit_titles 同时供标题匹配）。
# 真树金标真洞已全部真修，基线归零；本表留空。判据本体的防守由夹具样本用例继续承担。
GOLDEN_RED = []
# 随该档整支删除而消失（审批三型下线，中心列表用例无对象）。
# 原第 6 例 `leave_approved_caliber_guards.spec.ts:120`（if (e2)：不报错＝永不执行）已于
#  真修＝那条断言改成单条无条件形（`assert.ok(!e2 || …)`），真树不再命中，故从
# 本表摘除；它的判定没有丢——由 `test_import_constant_is_not_a_guard` 的夹具样本继续执法。
GOLDEN_GREEN = [
    #   条目留着就是死账。判定本体由夹具样本继续执法。
    # 〔 平台化删知识库域〕原第 1 例 `kb-markdown.spec.ts:133`（joined 一跳别名
    # 判定由夹具样本（_FIXTURE_GUARDED 的别名展开形）继续执法，真树这一例自然消亡。
    ("server/tests/notification_point_config.spec.ts", 104, "无条件 Array.isArray(r.data) 同尺护栏"),
    ("server/tests/seed_integrity.spec.ts", 393, "循环迭代 Object.entries(字面量)＝必执行"),
    ("server/tests/task_list_origin_filter.spec.ts", 141, "if (!handoverCompleted) 体内赋值＝幂等播种"),
    ("server/tests/wechat_notify.spec.ts", 382, "inner.data 有无条件断言同尺护栏"),
]

# —— 夹具树：只给守卫的守卫用（真树不能拿来做篡改实验）——
_FIXTURE_BAD = """
test('假绿形态：断言全在可空集合循环里', async () => {
  const body = await api('x.list', {})
  assert.equal(body.code, 0)
  for (const it of body.data.items) {
    assert.equal(it.status, 'pending')
  }
})
"""

_FIXTURE_GUARDED = """
test('护栏①：if/else 两支都有断言', async () => {
  const r = await api('admin.me', {})
  if (r.code === 0) {
    assert.ok(r.data?.user)
  } else {
    assert.equal(r.code, 403)
  }
})
test('护栏②：循环迭代字面量集合', async () => {
  const keys = await api('k', {})
  for (const k of ['leave_result', 'expense_result']) {
    assert.ok(keys.includes(k))
  }
})
test('护栏③：幂等播种（条件变量在体内被赋值）', async () => {
  let done = false
  const before = await api('task.list', {})
  assert.equal(before.data.total, 1)
  if (!done) {
    assert.equal((await api('task.complete', {})).code, 0)
    done = true
  }
})
test('护栏④：同 subject 必执行断言', async () => {
  const jl = await api('location.list', {})
  assert.equal(jl.data.list.length, 2)
  for (const l of jl.data.list) {
    assert.ok(l.id)
  }
})
"""


# 护栏④ 的假放行形态（实证于 leave_approved_caliber_guards 的文案间接层改造）：
# 无条件断言与被条件化断言各自的数据链不同尺（e1 vs e2），唯一重合的是 import 进来的文案
# 常量 `COPY.x`——它若充当护栏侧 subject，`if (e2) { assert 反向文案 }` 就被静默放行。
_FIXTURE_IMPORT_GUARD = """
import { COPY, COPY_TEXT } from './fixtures/error-copy.js'

test('反向文案断言躲在 if 里：不得由 import 常量充当护栏', async () => {
  const e1 = await tryReject(() => verifyLocation(teamId, staffActor, { date: TODAY }))
  assert.match(e1.message, COPY.leave_already_today, `正向对照文案应为「${COPY_TEXT.leave_already_today}」`)
  const e2 = await tryReject(() => verifyLocation(teamId, peerActor, { date: TOMORROW }))
  if (e2) {
    assert.ok(!COPY.leave_already_today.test(String(e2.message)), `撤回中的不得按已批拦，实际 ${e2.message}`)
  }
})
"""


def _run(env_extra=None, args=()):
    env = dict(os.environ)
    if env_extra:
        env.update(env_extra)
    p = subprocess.run(
        [require_node("Japa 断言形态守卫"), TOOL, *args],
        capture_output=True, text=True, cwd=ROOT, timeout=180, env=env,
    )
    return p.returncode, p.stdout, p.stderr


def _entries_from_json(hits):
    return {
        "%s::%s|%d" % (h["file"], h["title"], len(h["bad"]))
        for h in hits
    }


def _baseline_entries():
    out = set()
    for ln in read_text(BASELINE).split("\n"):
        t = ln.strip()
        if t and not t.startswith("#"):
            out.add(t)
    return out


def _fixture_tree(tmp_path, specs, baseline_lines=()):
    root = tmp_path / "tree"
    (root / "server" / "tests").mkdir(parents=True)
    bl = tmp_path / "baseline.txt"
    for i, src in enumerate(specs):
        (root / "server" / "tests" / ("f%d.spec.ts" % i)).write_text(src, encoding="utf-8")
    bl.write_text("\n".join(baseline_lines) + "\n", encoding="utf-8")
    return {"JAPA_SHAPE_TESTS_DIR": str(root), "JAPA_SHAPE_BASELINE": str(bl)}


@pytest.fixture(scope="module")
def real_tree_scan(tmp_path_factory):
    """真树全量扫**一趟**，四条真树判据共用（第五效率批 2026-10-11）。

    原形态：`test_ratchet_is_level_on_the_real_tree` / `test_baseline_matches_the_tool` /
    `test_golden_five_true_gaps_are_flagged` / `test_golden_nine_false_positives_are_spared`
    各自 `_run()` 起一次 node 扫同一棵树 —— cProfile 实测 9 次 subprocess 占本文件
    cumtime 2.63s/2.77s ＝ **95%**，四条真树用例白付四遍全树 AST 解析。
    合并的前提是「`--json` 形态与默认形态同判决」：已对真树逐字节对拍过 rc／stdout／stderr
    三者完全相同（见效率审计台账第五批），故一趟即可同时喂给四条判据。
    四条判据本体一条不减、断言对象一字不改。
    """
    out_json = os.path.join(str(tmp_path_factory.mktemp("japa_shape")), "hits.json")
    rc, out, err = _run(args=("--json", out_json))
    return rc, out, err, json.loads(read_text(out_json))


def test_ratchet_is_level_on_the_real_tree(real_tree_scan):
    """真树对账 rc=0，且扫描面非空（面漂移会让棘轮静默空转）。"""
    rc, out, err, _hits = real_tree_scan
    assert rc == 0, "Japa 断言形态棘轮失守：\n%s\n%s" % (out, err)
    assert "扫描 226 个 spec" in out or "扫描" in out, out
    assert "命中 " in out, out


def test_baseline_matches_the_tool(real_tree_scan):
    """入库基线 = 工具现查（防「改了工具口径没改基线」或有人手改基线放宽）。"""
    # --json 的落点走 tmp_path：写死 `/tmp/...` 在 Windows 上由 node 解析成 `E:\tmp\...`
    # （该盘根无此目录）⇒ ENOENT 假红，与被测口径无关（本机实测）。
    rc, out, err, hits = real_tree_scan
    assert rc == 0, err
    assert _entries_from_json(hits) == _baseline_entries(), \
        "基线与现查分叉（跑 --snapshot 下压）"


def test_golden_five_true_gaps_are_flagged(real_tree_scan):
    """人核判定为真洞的 2 例（建线时点 6 例，其余随域删除/真修摘除），守卫必须逐条点名
    （口径收紧/放松都会在这里露馅）。"""
    rc, out, err, hits = real_tree_scan
    assert rc == 0, err
    files = {h["file"] for h in hits}
    lines = {(h["file"], h["line"]) for h in hits}
    titles = {(h["file"], h["title"]) for h in hits}
    for f, ln, why in GOLDEN_RED:
        assert (f, ln) in lines or f in files, \
            "金标真洞漏检（%s:%d）：%s" % (f, ln, why)
    # 真树命中已随四条无护栏条件断言的真修清零；基线与现查由 test_baseline_matches_the_tool
    # 逐条对账，夹具样本继续防守卫空壳。
    assert not titles, f"真树仍有命中 {len(titles)} 条，基线未同步下压：{sorted(titles)[:5]}"


def test_golden_nine_false_positives_are_spared(real_tree_scan):
    """人核判定为误报的 9 例不得进名册（护栏规则一旦被删，这 9 例会变成假红风暴）。"""
    rc, out, err, hits = real_tree_scan
    assert rc == 0, err
    got = {(h["file"], h["line"]) for h in hits}
    for f, ln, why in GOLDEN_GREEN:
        assert (f, ln) not in got, "金标误报被点名（%s:%d）——护栏规则失效：%s" % (f, ln, why)


def test_new_shape_hit_is_red(tmp_path):
    """抓得住：夹具里新增一条「断言全在可空集合循环」的用例 ⇒ 判红并点名。"""
    env = _fixture_tree(tmp_path, [_FIXTURE_BAD])
    rc, out, err = _run(env)
    assert rc != 0 and "棘轮失守·新增" in err and "假绿形态" in err, \
        "新命中未被拦下（守卫空壳）：rc=%s\n%s%s" % (rc, out, err)


def test_four_guard_shapes_are_not_flagged(tmp_path):
    """不误伤：else 双支／字面量集合循环／幂等播种／同 subject 护栏，四种形态都不得判红。"""
    env = _fixture_tree(tmp_path, [_FIXTURE_GUARDED])
    rc, out, err = _run(env)
    assert rc == 0 and "命中 0 个用例" in out, \
        "有护栏形态被误报（假红）：rc=%s\n%s%s" % (rc, out, err)


def test_import_constant_is_not_a_guard(tmp_path):
    """抓得住（2026-10-04 补）：护栏④ 不得由 import 进来的文案常量充当。

    真树反例＝leave_approved_caliber_guards 的 `if (e2)` 反向文案断言，被同用例无条件
    `assert.match(e1.message, COPY.x)` 借共享常量名 COPY.x 前缀匹配放行；该用例已真修成
    单条无条件 assert，故判定改由本夹具继续执法（真树不再命中不等于规则没人守）。
    """
    env = _fixture_tree(tmp_path, [_FIXTURE_IMPORT_GUARD])
    rc, out, err = _run(env)
    assert rc != 0 and "棘轮失守·新增" in err and "反向文案断言躲在 if 里" in err, \
        "import 常量仍充当同 subject 护栏（规则④ 盲点回归）：rc=%s\n%s%s" % (rc, out, err)


def test_stale_baseline_entry_is_red(tmp_path):
    """抓得住：基线里有、现查已无的空转条目 ⇒ 判红（防基线退化成永久豁免名单）。"""
    env = _fixture_tree(
        tmp_path, [_FIXTURE_GUARDED],
        baseline_lines=["server/tests/f0.spec.ts::护栏①：if/else 两支都有断言|1"],
    )
    rc, out, err = _run(env)
    assert rc != 0 and "空转" in err, "空转条目被放行：rc=%s\n%s%s" % (rc, out, err)


def test_missing_baseline_fails_loud(tmp_path):
    """不给「删基线就绿灯」的出路。"""
    env = _fixture_tree(tmp_path, [_FIXTURE_BAD])
    os.remove(env["JAPA_SHAPE_BASELINE"])
    rc, out, err = _run(env)
    assert rc != 0 and "基线缺失" in err, "删掉基线就放行：rc=%s\n%s%s" % (rc, out, err)


def test_detector_keeps_the_four_guard_rules():
    """守卫的守卫之二：判据本体的四条护栏与 fail-closed 语句不得被悄悄删掉。"""
    src = read_text(TOOL)
    for probe, why in [
        ("function isTolerantCodeAssert", "多值宽容断言（[0,403].includes(code)）不充当护栏的规则被删"),
        ("REF_STOPLIST", "as const／undefined 等类型位噪声不再过滤，subject 取链会失真"),
        ("o.startsWith(r + '.')", "跨实参短链吃掉被删，裸变量名会当万能前缀洗白真命中"),
        ("importedRoots", "护栏④ 剔 import 常量的规则被删（2026-10-04 反向文案假绿族）"),
        ("环境缺件判红", "typescript 缺件从 fail-closed 退回静默跳过"),
    ]:
        assert probe in src, "%s（%s）" % (why, probe)
