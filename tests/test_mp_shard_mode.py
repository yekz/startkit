# -*- coding: utf-8 -*-
"""miniprogram 分片模式（效率审计 §4 P0）的守卫。

守两层：
  1) **规划器行为**（真起 node 跑 `scripts/mp_shard_plan.mjs` 的 CLI）：覆盖/去重、确定性、
     按**实测 ms** 装箱而不是按静态量、成本过期（内容哈希不匹配）⇒ 退化为轮转、
     片数 > 文件数 ⇒ 夹紧、`backfill` 的解析/跳过/坏表自愈。
     这一条是 P0 的判据核心：审计 §2.4 实测「静态用例数/文件大小 ↔ 墙钟」相关系数仅 0.449
     （偏差 −39%~−69%，用例由 harness 循环动态展开），所以**按用例数均分本身就是错的**，
     必须钉住「均衡只认成本表里的 ms」。
  2) **载体接线**（只读 `scripts/run-miniprogram-tests.sh`）：缺省＝按待跑文件数自适应
     （≥3 件走分片、否则串行；老板 2026-10-10 授权改缺省，前置＝逐例对拍已过）；
     片数再按**平台分档**——macOS 8 片／其余 4 片（老板 2026-10-12 裁「缺省保留 4，本系统 macos 改为 8」），
     且回填必须把本轮片数声明成成本表槽位（--n-shards，v2 分槽 by_n[N]，跨口径值互不套用）、
     主进程先预编译再起片（否则冷缓存下 N 片同撞 withBuildLock 会假红）、
     子片必须清空 DB_DATABASE（各自取新库）与 SUITE_ISOLATION_STRICT（否则兄弟片互判抢跑、
     严格模式整轮 91 自杀）、MP_SKIP_CLONE 只在分片模式导出并在派发前 unset、
     汇总把真实判定写回 MP_EXIT 且回填失败不改变结果、**没有**「分片失败自动整轮重跑」
     （归档版 scripts/archive/test_mp_shard.sh 有；12 分钟量级重跑会把门禁拖成 2 倍）。

篡改自证（守卫不得是空壳）：把脚本拷到 tmp_path 后摘掉一处接线，断言判据真的变红；
真实文件全程只读且字节不变 ⇒ 本文件不入 scripts/git-hooks/pytest_serial_files.txt 串行清单。
"""

import hashlib
import json
import os
import re

from _node_util import require_node
import subprocess

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PLANNER = os.path.join(ROOT, "scripts", "mp_shard_plan.mjs")
CARRIER = os.path.join(ROOT, "scripts", "run-miniprogram-tests.sh")
HARNESS = os.path.join(ROOT, "tests", "miniprogram", "harness.js")
COST_MARK = os.path.join(ROOT, "tests", "miniprogram", "cost-mark.mjs")
HELPERS = os.path.join(ROOT, "tests", "miniprogram", "page-driven-helpers.js")
BRIDGE = os.path.join(ROOT, "server", "tests", "bridge", "adonis-bridge.mts")
GITIGNORE = os.path.join(ROOT, ".gitignore")
SCHEMA_ID = "mp-shard-cost/v2"
LEGACY_FLAT = True  # v1 扁平表（无 schema 字段）仍可被 readCost 读入并迁移
HASH_LEN = 12


def _read(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def _node():
    return require_node("分片规划器/backfill 行为探针")


def _sha(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()[:HASH_LEN]


def _touch(tmp_path, name, body="x\n"):
    p = tmp_path / name
    p.write_text(body, encoding="utf-8")
    return str(p)


def _write_cost(tmp_path, entries, n=None, name="cost.json"):
    """entries: {文件路径: (ms, sha 或 None＝按当前内容哈希（新鲜）)}

    n＝这批成本所属的**并行度槽位**（v2 分槽，2026-10-16）：plan 只读 `by_n[String(N)].files`。
      传 n=N ⇒ 写 v2 分槽形态（`by_n: {"N": {files}}`，条目带 n 自描述）；
      传 None ⇒ 写 v1 扁平旧形态（无 schema 字段），用于钉 readCost 的旧表迁移路与
      「旧表缺旗标条目被丢弃」的语义（v2 下没有「不带口径的活条目」这一形态）。
    name＝落盘文件名。**必须显式给不同名**的同表对照用例（如新鲜／过期／空三态）：
      本函数原名固定 cost.json，同一 tmp_path 里连调三次会互相覆盖，
      「三份不同表」实为同一份（末次写入胜出）——那会把对照判据悄悄变成空转，2026-10-12 现查发现。
    """
    if n is None:
        # v1 扁平旧形态（readCost 的 LEGACY 分支输入）：不带 schema，逐条不带 n
        doc = {"unit": "ms", "files": {}}
        for f, (ms, sha) in entries.items():
            doc["files"][f] = {"sha": sha if sha else _sha(f), "ms": ms, "at": "2026-10-02"}
    else:
        doc = {"schema": SCHEMA_ID, "unit": "ms", "n_shards": n,
               "by_n": {str(n): {"files": {}}}}
        for f, (ms, sha) in entries.items():
            doc["by_n"][str(n)]["files"][f] = {
                "sha": sha if sha else _sha(f), "ms": ms, "at": "2026-10-02", "n": n,
            }
    path = tmp_path / name
    path.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
    return str(path)


def _slot_files(doc, n):
    """v2 表取槽：返回 by_n[str(n)].files（缺槽＝空 dict），并先验 schema。"""
    assert doc.get("schema") == SCHEMA_ID, "成本表 schema 漂移：分片侧读不到：%r" % doc.get("schema")
    return doc.get("by_n", {}).get(str(n), {}).get("files", {})


def _run_plan(args):
    node = _node()
    res = subprocess.run([node, PLANNER] + args, capture_output=True, text=True, timeout=60)
    return res.returncode, res.stdout, res.stderr


def _plan_rows(files, n, cost):
    rc, out, err = _run_plan(["plan", str(n), cost] + list(files))
    assert rc == 0, "规划器非 0 退出：%s%s" % (out, err)
    rows = {}
    for line in out.strip().splitlines():
        shard, path = line.split("\t", 1)
        assert path not in rows, "同一文件被分到多片：%s" % path
        rows[path] = int(shard)
    return rows


# ══════════════════════════════════════════════════════════════════════
# 1) 规划器行为（真跑 node CLI）
# ══════════════════════════════════════════════════════════════════════

def test_plan_covers_every_file_once_and_round_robins_when_cost_unknown(tmp_path):
    files = [_touch(tmp_path, "t%02d.test.js" % i) for i in range(7)]
    cost = _write_cost(tmp_path, {})  # 空表 ⇒ 全部未知
    rows = _plan_rows(files, 3, cost)
    assert set(rows) == set(files), "规划结果没有覆盖全部输入文件"
    assert set(rows.values()) <= {0, 1, 2}, "片号越界：%s" % rows
    counts = [sum(1 for v in rows.values() if v == s) for s in range(3)]
    assert max(counts) - min(counts) <= 1, "无成本时应纯轮转均分，实际每片文件数 %s" % counts


def test_plan_is_deterministic(tmp_path):
    files = [_touch(tmp_path, "d%s.test.js" % c) for c in "abcde"]
    cost = _write_cost(tmp_path, {files[1]: (900, None)}, n=2)
    rc1, out1, _ = _run_plan(["plan", "2", cost] + files)
    rc2, out2, _ = _run_plan(["plan", "2", cost] + list(reversed(files)))
    assert (rc1, rc2) == (0, 0)
    # 输入顺序被打乱也必须得同一结果（内部先按名字典序排）——门禁可复现的前提。
    assert out1 == out2, "同一批文件换个输入顺序结果就变了：\n%s\n---\n%s" % (out1, out2)


def test_plan_balances_by_measured_ms_not_static_size(tmp_path):
    """成本表的判据核心：最**大**（字节数）的文件实测最便宜，装箱必须跟着 ms 走。"""
    big_cheap = _touch(tmp_path, "a_big_cheap.test.js", "// 5000 字节但只跑 1ms\n" + "x" * 5000 + "\n")
    small_mid = _touch(tmp_path, "b_small_mid.test.js", "y\n")
    small_last = _touch(tmp_path, "c_small_last.test.js", "z\n")
    files = [big_cheap, small_mid, small_last]
    cost = _write_cost(tmp_path, {
        big_cheap: (1, None),      # 体积最大、耗时最小
        small_mid: (50, None),
        small_last: (49, None),
    }, n=2)
    rows = _plan_rows(files, 2, cost)
    # LPT：50→片0，49→片1，1→更空的片1。按字节均分则会把 a 单独关进一片。
    assert rows[small_mid] == 0 and rows[small_last] == 1, "LPT 装箱结果不符：%s" % rows
    assert rows[big_cheap] == 1, "最便宜的件被丢给了最忙的片：%s" % rows
    alone = [s for s in range(2) if sum(1 for v in rows.values() if v == s) == 1]
    assert 0 in alone, "体积判据混进来了：a 应按 ms 并进片 1，而不是自己占一片"


def test_unknown_cost_enters_at_the_emptiest_shard(tmp_path):
    """未知成本不得一律砸回片 0——否则已知成本把片 0 压满时，轮转反成最不均衡的来源。"""
    heavy = _touch(tmp_path, "h.test.js")
    ghost = str(tmp_path / "u.test.js")  # 盘上不存在 ⇒ 哈希取不到 ⇒ 未知成本
    cost = _write_cost(tmp_path, {heavy: (100000, None)}, n=2)
    rows = _plan_rows([heavy, ghost], 2, cost)
    assert rows[heavy] == 0 and rows[ghost] == 1, "未知成本件没有补到最空的片：%s" % rows


def test_stale_sha_cost_degrades_to_round_robin(tmp_path):
    """内容哈希不匹配＝过期成本 ⇒ 当未知；同口径新鲜成本必须真走 LPT。

    2026-10-12 顺手修掉两枚空转（本探针此前一直在自比）：
      ① 三态夹具原本都叫 cost.json（`_write_cost` 文件名写死），同一 tmp_path 连调三次
         ＝互相覆盖，「新鲜／过期／空」其实是同一份表（末次写入胜出）；
      ② 原末行把 `_plan_rows` 的 dict 与 `_read_plan` 的原始 stdout 字符串放一起比 `!=`，
         类型不同⇒恒真，从没真正判过 sha。
    形状也从「3 文件 3 片」改成「4 文件 2 片」——前者 LPT 与轮转同形，夹具修对了也测不出差别。
    """
    files = [_touch(tmp_path, "s%s.test.js" % c) for c in "abcd"]
    weights = {files[0]: (1000, None), files[1]: (10, None),
               files[2]: (10, None), files[3]: (10, None)}
    fresh = _write_cost(tmp_path, weights, n=2, name="fresh.json")
    stale = _write_cost(tmp_path, {f: (ms, "0" * HASH_LEN) for f, ms in zip(files, (1000, 10, 10, 10))},
                        n=2, name="stale.json")
    empty = _write_cost(tmp_path, {}, name="empty.json")
    by_ms = _plan_rows(files, 2, fresh)
    sha_wrong = _plan_rows(files, 2, stale)
    no_cost = _plan_rows(files, 2, empty)
    assert sha_wrong == no_cost, "内容哈希不匹配的成本没被当作未知（拿了过期 ms 去装箱）"
    assert by_ms != no_cost, "新鲜成本与无成本表同形 ⇒ 本探针没真正走 LPT（空壳）"


def test_cost_caliber_flag_decides_lpt_or_round_robin(tmp_path):
    """口径旗标（第十二批·§20.10 方向②）：实测墙钟随并行度膨胀，跨口径值不得参与本轮装箱。

    现查依据（审计档 §20.7 发现①）：同一棵树同批文件，N=4 口径表合计 486.5s ↔ N=8 口径 660.5s
    （＋36%）⇒ 拿 8 片的膨胀值去装 4 片的箱＝整体抬高权重后再比大小，装箱判据失真。
    缺旗标（历史表／手工表）同判＝口径未知＝当未知。
    """
    files = [_touch(tmp_path, "c%s.test.js" % c) for c in "abcd"]
    weights = {files[0]: (1000, None), files[1]: (10, None),
               files[2]: (10, None), files[3]: (10, None)}
    same = _write_cost(tmp_path, weights, n=2, name="same.json")
    other = _write_cost(tmp_path, weights, n=8, name="other.json")
    nostamp = _write_cost(tmp_path, weights, name="nostamp.json")
    empty = _write_cost(tmp_path, {}, name="empty.json")
    base = _plan_rows(files, 2, empty)
    assert _plan_rows(files, 2, other) == base, "N=8 口径的成本被拿去装 2 片的箱（跨口径混用）"
    assert _plan_rows(files, 2, nostamp) == base, "不带旗标的成本被当真值用了（缺旗标＝口径未知）"
    assert _plan_rows(files, 2, same) != base, "同口径也没走 LPT ⇒ 口径判据把装箱打死成轮转（空壳）"


def _read_plan(files, n, cost):
    rc, out, err = _run_plan(["plan", str(n), cost] + list(files))
    assert rc == 0, "规划器非 0 退出：%s%s" % (out, err)
    return out


def test_shard_count_above_file_count_clamps(tmp_path):
    f1 = _touch(tmp_path, "one.test.js")
    f2 = _touch(tmp_path, "two.test.js")
    cost = _write_cost(tmp_path, {})
    rows = _plan_rows([f1, f2], 5, cost)
    assert set(rows.values()) == {0, 1}, "5 片只有 2 个文件时不该出现空片号：%s" % rows


def test_plan_rejects_non_positive_or_non_integer_shards(tmp_path):
    f = _touch(tmp_path, "only.test.js")
    cost = _write_cost(tmp_path, {})
    for bad in ("0", "-1", "2.5", "abc", ""):
        rc, out, err = _run_plan(["plan", bad, cost, f])
        assert rc != 0, "片数 %r 竟被接受（会静默起 0 片或 NaN 片）" % bad
        assert "整数" in err, "非法片数没有说明原因：%s" % err
    rc, out, err = _run_plan(["plan", "2", cost])
    assert rc != 0 and "没有待分片的测试文件" in err, "空文件清单必须 fail-loud：%s%s" % (out, err)


def test_backfill_records_max_duration_and_skips_missing_files(tmp_path):
    """**回落兼容路径**（非生产形态）：文件级 `# Subtest:` TAP。

    保留理由：`parseTapCosts` 仍在代码里当 TSV 缺失时的回落。但必须说清——本配置下
    node --test 输出的是**扁平** TAP（subtest 名是用例名，无文件级嵌套，§9.10 实测），
    这个夹具喂的形态**生产不产**。真正的生产通路＝下面两条（TSV + 真跑样本）。
    """
    live = _touch(tmp_path, "live.test.js")
    gone = str(tmp_path / "gone.test.js")
    log = tmp_path / "shard.tap"
    log.write_text(
        "TAP version 13\n"
        "# Subtest: %s\nok 1 - a\n  ---\n  duration_ms: 1200.5\n  ...\n" % live +
        "# Subtest: %s\nok 1 - b\n  ---\n  duration_ms: 3400.7\n  ...\n" % live +  # 同名多次 ⇒ 取最大
        "# Subtest: %s\nnot ok 1 - c\n  ---\n  duration_ms: 900\n  ...\n" % gone +
        "1..3\n",
        encoding="utf-8",
    )
    cost = _write_cost(tmp_path, {}, n=4)
    node = _node()
    res = subprocess.run([node, PLANNER, "backfill", cost, "--n-shards=4", str(log)],
                         capture_output=True, text=True, timeout=60)
    assert res.returncode == 0, res.stderr
    doc = json.loads(open(cost, encoding="utf-8").read())
    files = _slot_files(doc, 4)
    assert set(files) == {live}, "已不在盘上的文件不该写进成本表：%s" % sorted(files)
    assert files[live]["ms"] == 3401, "同名多次应取最大值：%s" % files[live]
    assert files[live]["sha"] == _sha(live), "回填的哈希与当前内容不符 ⇒ 下轮会被当过期"
    assert files[live]["n"] == 4, "回填条目没进声明的槽（自描述 n 缺失）：%s" % files[live]


def test_backfill_prefers_reporter_tsv_and_sums_per_case(tmp_path):
    """生产通路：成本来自 mp_shard_cost_reporter 落盘的 TSV（每行一条用例 ⇒ 同文件**求和**）。

    与上面兼容路径的口径差异要钉住：TAP 路径「同名取最大」（把文件当一个整体），
    TSV 路径「同文件求和」（逐条用例累加）。均衡只用作相对权重，两者都够用，
    但**必须**取 TSV——扁平 TAP 在本配置下解析恒空（§9.10）。
    """
    live = _touch(tmp_path, "live.test.js")
    log = tmp_path / "shard-0.log"
    log.write_text("TAP version 13\nok 1 - a\n  ---\n  duration_ms: 5\n  ...\n# pass 1\n", encoding="utf-8")
    t0 = 1_700_000_000_000
    (tmp_path / "shard-0.log.cost.tsv").write_text(
        "S\t%s\t%d\nE\t%s\t%d\n" % (live, t0, live, t0 + 2200) +
        "S\t%s\t%d\nE\t%s\t%d\n" % (live, t0 + 5000, live, t0 + 6200),  # 同文件两次 ⇒ 取最大
        encoding="utf-8")
    cost = _write_cost(tmp_path, {}, n=4)
    node = _node()
    res = subprocess.run([node, PLANNER, "backfill", cost, "--n-shards=4", str(log)],
                         capture_output=True, text=True, timeout=60)
    assert res.returncode == 0, res.stderr
    doc = json.loads(open(cost, encoding="utf-8").read())
    files = _slot_files(doc, 4)
    assert set(files) == {live}, "已不在盘上的文件不该写进成本表：%s" % sorted(files)
    assert files[live]["ms"] == 2200, "同一文件多次出现应取最大值：%s" % files[live]
    assert files[live]["sha"] == _sha(live), "回填的哈希与当前内容不符 ⇒ 下轮会被当过期"


def test_cost_mark_pair_parses_into_wall_clock(tmp_path):
    """生产形状端到端：harness 写的 S/E 标记对 → backfill → 成本表。

    形状来自真跑（4 文件 / 4 分片实测落盘的就是 `S\\t<相对路径>\\t<ts>` / `E\\t…`），
    不是拍脑袋的合成形态——§9.10 的教训正是「守卫测了一个生产不存在的形状」，
    所以成本表恒空、LPT 从未生效，而守卫一直绿。本用例钉住：
      ① S/E 配对取差（精确墙钟）；
      ② 只有 S 没有 E（进程被强杀）时回落到「下一行 S 的时间」差分；
      ③ 最后一个孤立 S 不产出（宁当未知走轮转，不许拿估算值当实测）。
    """
    a = _touch(tmp_path, "a.test.js")
    b = _touch(tmp_path, "b.test.js")
    orphan = _touch(tmp_path, "orphan.test.js")
    log = tmp_path / "shard-0.log"
    log.write_text("TAP version 13\nok 1 - x\n# pass 1\n", encoding="utf-8")
    t0 = 1_700_000_000_000
    (tmp_path / "shard-0.log.cost.tsv").write_text(
        "S\t%s\t%d\n" % (a, t0) +
        "E\t%s\t%d\n" % (a, t0 + 1500) +          # ① 配对 ⇒ 1500
        "S\t%s\t%d\n" % (b, t0 + 1600) +          # ② 无 E ⇒ 用下一行 S 差分
        "S\t%s\t%d\n" % (orphan, t0 + 3100),      # ③ 最后一个孤立 S ⇒ 丢弃
        encoding="utf-8")
    cost = _write_cost(tmp_path, {}, n=4)
    node = _node()
    res = subprocess.run([node, PLANNER, "backfill", cost, "--n-shards=4", str(log)],
                         capture_output=True, text=True, timeout=60)
    assert res.returncode == 0, res.stderr
    doc = json.loads(open(cost, encoding="utf-8").read())
    files = _slot_files(doc, 4)
    assert set(files) == {a, b}, "孤立 S 不该产出成本（宁缺勿估算）：%s" % sorted(files)
    assert files[a]["ms"] == 1500, "S/E 配对应取差：%s" % files[a]
    assert files[b]["ms"] == 1500, "无 E 行应回落到下一个 S 的时间差：%s" % files[b]
    assert files[a]["sha"] == _sha(a), "回填哈希与内容不符 ⇒ 下轮被当过期"


def test_backfill_without_any_match_does_not_touch_the_table(tmp_path):
    cost = tmp_path / "cost.json"
    node = _node()
    log = tmp_path / "quiet.tap"
    log.write_text("TAP version 13\nok 1 - nothing\n# pass 1\n", encoding="utf-8")
    res = subprocess.run([node, PLANNER, "backfill", str(cost), "--n-shards=4", str(log)],
                         capture_output=True, text=True, timeout=60)
    assert res.returncode == 0, "解析不到耗时属于质量问题，不该让整轮失败：%s" % res.stderr
    assert not cost.exists(), "一条都没解析出来却写了表（会把成本表清空成假未知）"
    assert "未从日志解析到" in res.stderr, "零解析必须告警：%s" % res.stderr


def test_backfill_without_declaration_writes_nothing(tmp_path):
    """v2 分槽（2026-10-16）：未声明 --n-shards ⇒ 无归属槽，整轮回填**不写表**＋必须出声。

    v1 的「静默写一条不带旗标的」正是宁缺勿误用要禁的形态：v2 下没有归属槽，
    落笔即撒谎（写了却永远读不到）。判据＝既有表字节不变＋stderr 点名「不写表」。
    """
    live = _touch(tmp_path, "b.test.js")
    log = tmp_path / "b.log"
    log.write_text("TAP version 13\nok 1 - a\n# pass 1\n", encoding="utf-8")
    t0 = 1_700_000_000_000
    (tmp_path / "b.log.cost.tsv").write_text(
        "S\t%s\t%d\nE\t%s\t%d\n" % (live, t0, live, t0 + 900), encoding="utf-8")
    cost = tmp_path / "cost.json"
    cost.write_text(json.dumps(
        {"schema": SCHEMA_ID, "unit": "ms", "n_shards": 4,
         "by_n": {"4": {"files": {live: {"sha": _sha(live), "ms": 500, "at": "2026-10-02", "n": 4}}}}},
        indent=2) + "\n", encoding="utf-8")
    before = cost.read_text(encoding="utf-8")
    res = subprocess.run([_node(), PLANNER, "backfill", str(cost), str(log)],
                         capture_output=True, text=True, timeout=60)
    assert res.returncode == 0, res.stderr
    assert cost.read_text(encoding="utf-8") == before, "未声明口径却改写了表（v2 禁止落笔）"
    assert "不写表" in res.stderr, "缺口径回填没有出声（静默丢弃＝下一轮白跑）：%s" % res.stderr


def test_corrupt_cost_table_self_heals_on_backfill(tmp_path):
    live = _touch(tmp_path, "heal.test.js")
    cost = tmp_path / "cost.json"
    cost.write_text("{ this is not json", encoding="utf-8")
    log = tmp_path / "a.tap"
    log.write_text("# Subtest: %s\nok 1 - a\n  ---\n  duration_ms: 77\n  ...\n" % live, encoding="utf-8")
    node = _node()
    res = subprocess.run([node, PLANNER, "backfill", str(cost), "--n-shards=4", str(log)],
                         capture_output=True, text=True, timeout=60)
    assert res.returncode == 0, "坏成本表必须退化成重建而不是卡死门禁：%s" % res.stderr
    assert "不可解析" in res.stderr, "坏表必须说一声（否则静默丢成本）"
    doc = json.loads(cost.read_text(encoding="utf-8"))
    assert _slot_files(doc, 4)[live]["ms"] == 77


def test_missing_cost_table_is_not_an_error(tmp_path):
    """表不存在（新机器/清了缓存）⇒ plan 只能退化成轮转，不能非 0 退出卡死门禁。"""
    live = _touch(tmp_path, "cold.test.js")
    rows = _plan_rows([live], 2, str(tmp_path / "nope" / "cost.json"))
    assert rows == {live: 0}


# ══════════════════════════════════════════════════════════════════════
# 2) 载体接线（只读 run-miniprogram-tests.sh）
# ══════════════════════════════════════════════════════════════════════

def _fn_body(text, name):
    """取 `name() {` 起到首个顶格 `}` 的函数体（本脚本函数一律顶格闭合）。"""
    m = re.search(r"^%s\(\) \{$" % re.escape(name), text, re.M)
    assert m, "找不到函数 %s（载体结构漂移，判据无法静态核验）" % name
    rest = text[m.end():]
    close = re.search(r"^\}", rest, re.M)
    assert close, "函数 %s 没有顶格闭合大括号" % name
    return rest[: close.start()]


_PRECOMPILE = "require('./tests/miniprogram/harness.js').compile()"
# 标记源的**命令行形态**（不是裸文件名——文件名在 runner 注释里也出现，钉文件名会被注释喂饱）
_COST_MARK_IMPORT = '--import "file:///${REPO_ROOT_WIN}/tests/miniprogram/cost-mark.mjs"'
_PLAN_CALL = 'mp_shard_plan.mjs" plan'
_SPAWN = "env -u DB_DATABASE -u MP_SKIP_CLONE -u SUITE_ISOLATION_STRICT"
_BACKFILL = 'mp_shard_plan.mjs" backfill'
# 平台分档的**代码形态**（含缩进与分支顺序）：注释里也写「8 片／4 片」，钉值或钉数字都会被注释喂饱。
_PLATFORM_TIER = (
    '  elif [ "$(uname -s)" = "Darwin" ]; then\n'
    "    MP_SHARD=8\n"
    "  else\n"
    "    MP_SHARD=4\n"
    "  fi\n"
)
# 回填必须把本轮并行度声明给规划器（v2 下它是**写表的唯一钥匙**：不带 ⇒ 不写表）。
_BACKFILL_CALIBER = '--n-shards="$MP_SHARD"'


def _violations(text):
    """分片载体的接线判据（_check 与篡改探针共用，保证自证走同一判据）。"""
    v = []
    body = _fn_body(text, "_mp_shard_main")

    # ① 缺省＝按待跑文件数自适应（授权改缺省；前置＝逐例对拍已过，见审计档 §9.3）。
    if 'MP_SHARD="${MP_SHARD:-}"' not in text:
        v.append("MP_SHARD 缺省不再走自适应分支（显式赋值会绕过文件数阈值）")
    if "_MP_SHARD_MIN_FILES=3" not in text:
        v.append("分片自适应的文件数阈值不再是 3（实测盈亏平衡点；降到 1 会让单件提交白付约 1.6s 主进程开销）")
    if "逐例对拍" not in text:
        v.append("分片开关旁没写「缺省变更的前置＝逐例对拍已过」（口径依据只能靠记忆）")

    # ①b 平台分档（第十二批·「缺省保留 4，本系统 macos 改为 8」）。
    #     钉**整段代码形态**而不是裸 `MP_SHARD=8`：单个赋值会被注释里的读数喂饱。
    if _PLATFORM_TIER not in text:
        v.append("分片缺省不再按平台分档（macOS 8／其余 4＝老板 2026-10-12 裁定，实测依据见脚本旁注）")

    # ② 顺序：预编译 → 规划 → 起片。编译锁是 mkdir O_EXCL＋180s 等满即 fail-loud，
    #    不预编译就是 N 片同撞一把锁。
    if _PRECOMPILE not in body:
        v.append("分片主进程没有预编译 .build（冷缓存下各片同撞 withBuildLock）")
    if _PLAN_CALL not in body:
        v.append("分片主进程没有调规划器（退化成按文件数均分＝§2.4 已否定的静态判据）")
    if _SPAWN not in body:
        v.append("子片没有清 DB_DATABASE/SUITE_ISOLATION_STRICT（会共用一把测试库、或兄弟片互判抢跑而整轮 91）")
    if "MP_SHARD=1" not in body:
        v.append("子片没有把 MP_SHARD 钉回 1（每片会再分一层 ⇒ 片数指数爆炸）")
    # 顺序判据要求三处标记都在场（缺哪一处已由上面各条分别点名，这里绝不许自己抛 ValueError）。
    if _PRECOMPILE in body and _PLAN_CALL in body and _SPAWN in body:
        if not body.index(_PRECOMPILE) < body.index(_PLAN_CALL) < body.index(_SPAWN):
            v.append("分片主进程里 预编译→规划→起片 的顺序被打乱"
                     "（首片会带旧 .build 起跑，或起片时还没有分片计划可消费）")

    # ③ MP_SKIP_CLONE 只在分片模式导出、并在派发前收回——否则串行路径也走早退，没人建测试库。
    if "process.env.MP_SKIP_CLONE === \"1\"" not in text:
        v.append("内嵌建库段没有 MP_SKIP_CLONE 早退分支（主进程会给自己建一个没人用的库，白付 24s）")
    dispatch = re.search(
        r'if \[ "\$MP_SHARD" -gt 1 \]; then export MP_SKIP_CLONE=1; fi\n'
        r'_mp_prepare_db \|\| exit 1\n'
        r'unset MP_SKIP_CLONE', text)
    if not dispatch:
        v.append("派发段不再是「仅分片模式导出 ⇒ 建库 ⇒ 立刻 unset」（MP_SKIP_CLONE 会漏进串行路径）")

    # ④ 判定与汇总：真实退出码必须回写注册表；回填只是质量项，不得改判；不得整轮自动重跑。
    if 'MP_EXIT="$_rc"' not in body:
        v.append("分片真实判定没回写 MP_EXIT（注册表会记成与门禁不同的 exit_code）")
    if "_rc=1" not in body:
        v.append("任一分片失败不再置 _rc（全红也能绿＝假绿）")
    if _BACKFILL not in body or "|| echo" not in body.split(_BACKFILL, 1)[1][:200]:
        v.append("成本表回填没有做成「只告警」（回填抖动会把绿的一轮判红）")
    if _BACKFILL_CALIBER not in body:
        v.append("回填没有声明本轮并行度口径（--n-shards=\"$MP_SHARD\"）⇒ v2 下无归属槽不写表，"
                 "成本表恒空，LPT 永远退化成轮转")
    # ④b 成本采集通路：扁平 TAP 里没有文件级耗时（§9.10），
    #     必须额外挂 cost reporter 并给 MP_COST_MARK 指到「片日志 + .cost.tsv」，
    #     否则 backfill 永远解析为空、LPT 永不生效（退回轮转）。
    # 注意：这两条判的是**单进程执行段**（子片与主进程共用的那一处 node --test 调用），
    # 不在 _mp_shard_main 函数体内 ⇒ 一律按全文 text 判，不能写 body。
    if 'MP_COST_MARK="$_MP_LOG.cost.tsv"' not in text:
        v.append("MP_COST_MARK 没有指向「片日志 + .cost.tsv」（backfill 按该后缀找文件，对不上就白跑）")
    # ④c 标记源接线（第十一批）：S/E 改由 cost-mark.mjs 经 --import 预加载产生。
    #     摘掉这一枚 ⇒ 全链没人写 S/E ⇒ 成本表恒空、LPT 静默退回轮转（与 §9.10 同症状）。
    #     判据钉的是**命令行形态**而非裸文件名：文件名在注释里也出现，钉文件名会被注释喂饱。
    if _COST_MARK_IMPORT not in text:
        v.append("node --test 不再预加载 tests/miniprogram/cost-mark.mjs（S/E 标记断源，成本表恒空 ⇒ LPT 退回轮转）")
    if "mp_shard_cost_reporter.mjs" in text:
        v.append("还挂着已作废的 mp_shard_cost_reporter（它的 data.file 恒为 harness.js，真跑已证伪）")
    if "--test-reporter=tap" not in text:
        v.append("TAP 不再是主 reporter（# pass/# fail 汇总依赖它，摘掉会让分片汇总读到空值）")
    if "--test-concurrency" in body:
        v.append("分片主进程里出现了整轮重跑（12 分钟量级自动重跑会把门禁拖成 2 倍）")
    if "[ ${#_PIDS[@]} -eq 0 ]" not in body and "-eq 0" not in body:
        v.append("起片数为 0 时没有 fail-loud（空结果会被当成全绿）")

    # ⑤ 成本表落机器本地 gitignored 缓存：耗时随机器/负载变，入库反而误导，
    #    且门禁中途重写跟踪文件会脏暂存面。
    if '_MP_COST_CACHE="${MP_SHARD_COST_CACHE:-$REPO_ROOT/scripts/tmp/' not in text:
        v.append("成本表默认路径不再落在 scripts/tmp/（入库会让每轮门禁改写跟踪文件）")
    return v


def _check(path):
    return _violations(_read(path))


def test_mp_shard_carrier_wiring():
    assert _check(CARRIER) == [], "分片载体接线被破坏：\n" + "\n".join(_check(CARRIER))


def test_cost_mark_preload_wiring():
    """成本标记的**落点**接线：唯一标记源＝cost-mark.mjs，且它必须真被预加载。

    为什么单独立一条：这条标记是 per-file 耗时的**唯一**来源（扁平 TAP 无文件级信息、
    reporter 的 data.file 恒为 harness.js，两者都已真跑证伪）。它一旦被摘掉，
    症状是「成本表恒空、LPT 静默退回轮转」——不红、不报错、只是分片永远不均衡，
    正是 §9.10 那枚真缺陷藏了那么久的原因。故必须钉死且双向自证。

    为什么从 harness 挪到独立预加载件（第十一批）：标记打在 harness 顶层 ⇒ 成本面
    ＝「require harness.js 的文件」全集；现查实证盘上 159 支、表内只有 156 支活条目，
    缺的 3 支（component-modal-nesting／modal-exit-motion／workbench-punch-form-variant）
    不 require harness，**永远不会被回填**，每轮都按未知成本进装箱。
    """
    text = _read(COST_MARK)
    assert "process.env.MP_COST_MARK" in text, "标记源不再读 MP_COST_MARK（成本标记不会落盘 ⇒ 成本表恒空）"
    # 静默性：未设环境变量时必须整段跳过，否则串行手跑也会写盘。
    assert re.search(r"if\s*\(MARK(?:\s|&&|\))", text), "标记段不再受 MP_COST_MARK 开关保护"
    # 归属判据：只在 node 为每个测试文件 fork 出的子进程里打（探针实测 NODE_TEST_CONTEXT=child-v8，
    # 主进程不加载本模块）；不许父进程或直跑 node 冒充某支文件的墙钟。
    assert "NODE_TEST_CONTEXT" in text, "缺少子进程判定（非隔离上下文也会写标记＝墙钟归属失真）"
    assert "process.argv[1]" in text, "缺少被测文件归属来源（标记打在哪个文件上无从判定）"
    # 形状逐字钉死（与 parseCostMark 的在册约定一致；\t 是模板串里的转义两字符）
    assert r"`${kind}\t${rel}\t${Date.now()}\n`" in text, "S/E 行的制表符形状漂移（parseCostMark 会整行丢弃）"
    assert "write('S')" in text, "缺少 S 行标记（起跑时间没有记录点）"
    assert "process.on('exit'" in text and "write('E')" in text, "缺少退出钩子 E 行（只能靠下一文件差分兜底）"
    # 载体侧：这枚预加载必须挂在串行执行段上（子片复用同一段，故分片路径同样生效）。
    carrier = _read(CARRIER)
    assert _COST_MARK_IMPORT in carrier, "runner 不再预加载标记源（成本断源）"
    assert carrier.index('--import "$TSX_LOADER"') < carrier.index(_COST_MARK_IMPORT), \
        "预加载顺序漂移（tsx loader 须先就位，否则 .ts/.mts 解析受影响）"


def test_cost_mark_source_is_single():
    """反向自证：harness.js 不得再写 S/E——两处同写会让墙钟退化成两次 require 的空隙。

    parseCostMark 的配对规则是「E 配该文件最近一次未闭合的 S」（读码定的判据）。
    若 cost-mark.mjs 先写 S、harness 顶层再写 S，则 E 配到 harness 那枚 S 上，
    ms ＝「预加载 → require 到 harness」的耗时（毫秒级），成本表全体塌成 0 ⇒
    LPT 拿到一组「都很便宜」的假实测，比没有成本更糟（它不再走轮转兜底）。
    """
    text = _read(HARNESS)
    for pat, what in ((r"`S\\t", "S 行"), (r"`E\\t", "E 行")):
        assert not re.search(pat, text), "harness.js 仍在写 %s（与 cost-mark.mjs 双写 ⇒ 成本塌成空隙）" % what
    assert "MP_COST_MARK" in text, "harness 不再读 MP_COST_MARK（位级计时的落盘开关丢了）"


def test_phase_timing_wiring():
    """位级计时（第十一批·落地乙）接线：热点必须真被重绑定，且 P 行有落盘开关。

    立这条的原因与 §19.2 辛 同源：此前 MP 腿只有腿级读数（153.292s），拆不到函数位，
    「每用例 resetDb 值多少」只能估算。计时一旦被人摘掉，症状同样不红不报错，
    只是下批又回到估算 ⇒ 就地钉死。
    """
    text = _read(HARNESS)
    for name in ("resetDb", "setupApp", "seedWorld", "flush", "waitFor", "compile", "loadPage", "call", "ensureBridgeReady",
                 # 页面侧请求腿（callFunction / wx.request 两入口共用一条桥）：第十三批补上。
                 # 此前 `bridgeReady` 位 n=0，因为页面驱动的用例走 _invokeEnvelope 而非 call()，
                 # 那一整段桥调用不在位级榜上（§20.10 方向④ 的归属问题就是它）。
                 "_invokeEnvelope"):
        assert re.search(r"^%s = _time" % re.escape(name), text, re.M), \
            "%s 没有被计时重绑定（该位又没有别的读数来源＝MP 腿拆不到函数位）" % name
    assert "P\\t" in text, "位级计时不再写 P 行"
    # 重绑定必须发生在 module.exports 之前，否则导出面拿到的是未包装原函数（内部计数全丢）。
    assert text.index("compile = _timeSync") < text.index("module.exports ="), \
        "计时重绑定挪到了 module.exports 之后（导出的是未包装版本）"
    assert text.index("process.env.MP_COST_MARK") < text.index("compile = _timeSync"), \
        "P 行的退出钩子注册晚于计时重绑定（钩子里读不到计数器）"


def _node_probe(script, env=None):
    """真起 node 跑一段探针（cwd＝仓库根，harness 以相对路径 require），只在子进程侧读被测件。

    环境里先摘掉成本标记两枚开关，再由 env 显式回注 ⇒ 「开窗／不开窗」是受控变量，
    不受调用方（门禁、手工跑）残留环境影响。
    """
    e = dict(os.environ)
    for k in ("MP_COST_MARK", "MP_WAITFOR_PROBE"):
        e.pop(k, None)
    if env:
        e.update(env)
    res = subprocess.run([_node(), "-e", script], capture_output=True, text=True,
                         timeout=120, cwd=ROOT, env=e)
    assert res.returncode == 0, "探针子进程非 0 退出：%s\n%s" % (res.stdout, res.stderr)
    return res.stdout.strip()


def _p_rows(path):
    """读标记 TSV 里的 P 行 ⇒ {位名: (累计 ms, 次数)}。S/E 行与非法行忽略。"""
    out = {}
    for line in _read(path).splitlines():
        cols = line.split("\t")
        if len(cols) < 4 or cols[0] != "P":
            continue
        out[cols[1]] = (int(cols[2]), int(cols[3]))
    return out


def test_flush_windowed_probe_keeps_round_count(tmp_path):
    """分窗计时（第十三批·方向③）只把一次 flush 切成 10 段观测，排空量一字不许变。

    §19.7 第 4 条把「减轮数」钉成红线：轮数＝排空量，砍轮数就是砍等待。本条守另一侧
    ——**加观测不得改变排空量**：包一层 setImmediate 计数，开窗与不开窗两条路径都必须
    恰好 n 轮。分窗一旦写错（步长取整丢尾轮、break 提前），这里立刻红，而全量套件的
    症状是「偶发时序假绿」，代价远高于这条守卫。
    """
    text = _read(HARNESS)
    assert "const _flushWindowed = !!process.env.MP_COST_MARK;" in text, \
        "分窗不再由 MP_COST_MARK 开关门控（快路径也走观测分支＝串行手跑多花时间且无落点）"
    assert text.index("if (_flushWindowed) {") < text.index("for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));"), \
        "观测分支挪到了单循环之后（快路径永远不会命中分窗，P 行恒缺 flushW）"

    script = (
        "const si = setImmediate; let c = 0; global.setImmediate = (f) => { c++; return si(f) };\n"
        "const h = require('./tests/miniprogram/harness');\n"
        "h.flush(1234).then(() => console.log('rounds=' + c));\n"
    )
    assert _node_probe(script) == "rounds=1234", "未开窗路径的轮数不再是 n（flush 快路径被动过）"

    mark = str(tmp_path / "flush.tsv")
    assert _node_probe(script, {"MP_COST_MARK": mark}) == "rounds=1234", \
        "开窗路径轮数 != n（分窗把排空量改了：步长取整或提前 break）"
    names = [k for k in _p_rows(mark) if k.startswith("flushW")]
    assert names == ["flushW%d" % i for i in range(10)], "窗口段号不是连续 10 段：%s" % names
    assert all(n == 1 for _, n in (_p_rows(mark)[k] for k in names)), \
        "一次 flush(1234) 应给每段各记 1 次（次数 inflate＝分段被重复计）"


def test_waitfor_phase_rows_and_control_flow(tmp_path):
    """waitFor 拆 wpre/wsleep（第十三批·方向③）：观测不得改判据四条控制流。

    四条各管一处历史语义：立即就绪返 true、迟到就绪靠轮询追上、谓词恒假**超时抛错**、
    谓词抛错**继续等到超时**（catch 分支，2026-09 为「db 表不存在」加的）。改动最容易
    把第 3、4 条变成提前抛错或静默返 true ⇒ 全量套件从「红」变「假绿」，最难查。
    """
    script = (
        "const h = require('./tests/miniprogram/harness');\n"
        "(async () => {\n"
        "  const out = [];\n"
        "  out.push('ready=' + await h.waitFor(() => true, 200, 5));\n"
        "  let n = 0;\n"
        "  out.push('late=' + await h.waitFor(() => ++n > 3, 500, 5));\n"
        "  try { await h.waitFor(() => false, 60, 10); out.push('BAD-fast'); }\n"
        "  catch (e) { out.push('timeout=' + /超时/.test(e.message)); }\n"
        "  try { await h.waitFor(() => { throw new Error('boom'); }, 60, 10); out.push('BAD-throw'); }\n"
        "  catch (e) { out.push('thrower=' + /超时/.test(e.message)); }\n"
        "  console.log(out.join(' '));\n"
        "})();\n"
    )
    mark = str(tmp_path / "wf.tsv")
    got = _node_probe(script, {"MP_COST_MARK": mark})
    assert got == "ready=true late=true timeout=true thrower=true", "waitFor 控制流漂移：%s" % got

    rows = _p_rows(mark)
    assert rows.get("wReady", (0, 0))[1] == 2, "wReady 次数应为 2（两次就绪）：%s" % rows.get("wReady")
    assert rows.get("wTimeout", (0, 0))[1] == 2, "wTimeout 次数应为 2（两次超时）：%s" % rows.get("wTimeout")
    # ms 列＝该次等待实际买下的墙钟（不是占位 1）；两枚 60ms 预算的超时合计应 ≥100ms。
    assert rows.get("wTimeout", (0, 0))[0] >= 100, \
        "wTimeout 的 ms 列不再是等待时长（全腿「死等多少」又要靠 sleep 反算）：%s" % rows.get("wTimeout")
    assert rows.get("wReady", (0, 0))[0] > 0, "wReady 的 ms 列不是等待时长：%s" % rows.get("wReady")
    assert rows.get("wpre", (0, 0))[1] >= 12, "wpre 没盖到谓词腿（轮询次数读不到＝谓词成本仍无从拆分）：%s" % rows.get("wpre")
    assert rows.get("wsleep", (0, 0))[1] >= 10, "wsleep 没盖到间隔腿（地板成本仍无从归因）：%s" % rows.get("wsleep")
    # 间隔地板次数必须**不超过**谓词次数（每轮先跑谓词）；反过来意味着 sleep 被计了两遍。
    assert rows["wsleep"][1] <= rows["wpre"][1], "wsleep 次数 > wpre（每轮多记了一次间隔）"

    text = _read(HARNESS)
    assert "const _probe = !!process.env.MP_WAITFOR_PROBE;" in text, \
        "逐次取证输出改挂到了别的开关上（默认跑会往 stderr 灌 [b13-waitFor]）"
    assert "throw new Error(`[waitFor] 超时" in text, "超时抛错这句话没了（超时会被当成就绪静默通过）"


# ══════════════════════════════════════════════════════════════════════
# 3b) 拒绝腿收口（第十四批·乙）：等「回包」而不是等「永不落地的行」
# ══════════════════════════════════════════════════════════════════════
# 现场（§23.6 实测）：page-driven-item／workbench／member 三档里，perm 矩阵的**无权限腿**
# 拿「某行落地／某个 UI 身份出现」型谓词做 5 s 定窗轮询——该腿按权限矩阵必然 403，谓词恒假，
# 于是每腿白睡满窗（三档合计 wTimeout=50.2s/n10，谓词腿自身只 0.4 ms）。
# 修法不是砍等待，而是换判据：拒绝腿等「在途请求全部回包」（harness 计数器），
# 断言的裁判仍是 ok/deny 两处（「不落库」一条没放宽）。
# 风险面正好在「放宽」这两个字上，故四处接线各钉一条、并给篡改自证。

_INFLIGHT_DEF = (
    "let _inflight = 0;",
    "function inflightCount() { return _inflight; }",
    "function beginInflight() { _inflight += 1; }",
    "function endInflight() { if (_inflight > 0) _inflight -= 1; }",
    "  return waitFor(() => _inflight === 0, timeoutMs, intervalMs);",
)


def test_inflight_counter_is_the_only_settle_source():
    """计数器本体（第十四批·乙）接线：进出各一处、只由请求漏斗写、归零判据复用 waitFor。

    四条各挡一种静默失效：
      · 定义被删/改名 ⇒ 导出面拿不到函数，helpers 那侧 require 时是 undefined，
        拒绝腿的收口调用直接 TypeError（红得起来）；更坏的是有人「就地 sleep 兜底」，永不红。
      · 少了负值地板 ⇒ 一次多余 endInflight 把计数压成 −1，谓词 `_inflight === 0` 恒假
        ⇒ 每条拒绝腿又回到睡满窗（回到本批要修的症状，且不报错）。
      · 自造轮询而不走 waitFor ⇒ 第十三批刚钉死的 wpre/wsleep/wTimeout 三段读数对它失明。
      · 第二处赋值（复位）⇒「在途数」不再可信，回包判据退化成「看起来归零」。
    """
    text = _read(HARNESS)
    for line in _INFLIGHT_DEF:
        assert line in text, "计数器定义/归零判据漂移：%s" % line
    # 归零必须走 waitFor（超时抛错与三段读数是它给的）
    assert "async function waitForInflight(" in text, "waitForInflight 不再是一个函数（拒绝腿没有收口原语）"
    # 导出面：helpers 只能经 require 拿到，漏一枚就是运行时 undefined
    for name in ("inflightCount", "beginInflight", "endInflight", "waitForInflight"):
        assert re.search(r"module\.exports = \{[^}]*\b%s\b" % name, text, re.S), \
            "%s 没进 module.exports（helpers 拿到 undefined）" % name
    # 唯一写点：除声明行外不得再给 _inflight 赋初值（复位/多写＝在途数不可信）。
    # `===` 不会被这条正则命中（等号链第二枚就断言失败），故命中数只该有声明那一枚。
    assigns = re.findall(r"_inflight\s*=[^=]", text)
    assert assigns == ["_inflight = "], "计数器出现第二处赋值（复位会让「回包」判据失真）：%s" % assigns


def _invoke_body_violations(text):
    """`_invokeEnvelope` 里计数进出的位置判据（真实件与篡改副本共用）。"""
    v = []
    try:
        body_start = text.index("async function _invokeEnvelope(")
        body = text[body_start:text.index("// wx mock（默认方法为 no-op", body_start)]
    except ValueError:
        return ["请求漏斗 _invokeEnvelope 或它的下一段锚点没了（计数无从归属）"]
    if "if (hit) return { code: 0, msg: 'ok', data: hit };" not in body:
        v.append("ai.* 拦截块被挪走（mock 命中语义变了）")
    if "if (hit) return" in body and "beginInflight();" in body and body.index("if (hit) return") > body.index("beginInflight();"):
        v.append("beginInflight 挪到了 ai.* 拦截之前（命中 mock 也被计在途 ⇒ 拒绝腿白等）")
    if "} finally {\n    endInflight();" not in body:
        v.append("回包/抛错不再统一经 finally 减计数（桥抛错会永久悬挂）")
    if "beginInflight();" in body and "} finally {" in body and body.index("beginInflight();") > body.index("} finally {"):
        v.append("beginInflight 落到了 try 之后（异常腿没有配对）")
    return v


def test_inflight_counter_counts_only_the_bridge_leg():
    """计数必须打在请求漏斗 `_invokeEnvelope` 的**桥腿**上：mock 命中不计数、异常也必减。

    两处方向相反都致命：
      · 计数早于 ai.* 拦截 ⇒ 命中 mock 的用例（不调后端）也记一笔在途，而没人减 ⇒
        拒绝腿等 3 s 超时，比原来的 5 s 好不了多少，且把「mock 用例零请求」这条既有约定打穿。
      · 只成功 return 才减 ⇒ 桥抛错（403 走信封、真异常走 throw）时计数永久悬挂，同一条腿长红。
    """
    v = _invoke_body_violations(_read(HARNESS))
    assert v == [], "请求漏斗计数位置异常：\n" + "\n".join(v)


def test_inflight_counter_guard_not_shell(tmp_path):
    """篡改自证（守卫的守卫）：两种写法各挪一刀，判据必须点名，真实 harness 字节不变。

    ① 把 `endInflight()` 从 finally 换成成功分支里的裸减 ⇒ 「桥抛错永久悬挂」那条应红；
    ② 把 `beginInflight()` 提到 ai.* 拦截块之前 ⇒ 「mock 命中不计数」那条应红。
    两刀都在**内存副本**上做（harness 是 1100 行共用基座，落盘副本会让 require 路径判到假件）。
    """
    real_before = open(HARNESS, "rb").read()
    src = _read(HARNESS)
    assert _invoke_body_violations(src) == [], "真实 harness 已红，本探针失去基准"

    a = src.replace("  } finally {\n    endInflight();\n  }", "  }\n  endInflight();\n  return undefined;", 1)
    assert a != src and _invoke_body_violations(a), "摘掉 finally 减计数未被拦下（桥抛错会永久悬挂）"

    b = src.replace("async function _invokeEnvelope(action, payload, impToken) {\n",
                   "async function _invokeEnvelope(action, payload, impToken) {\n  beginInflight();\n", 1)
    b = b.replace("  beginInflight();\n  try {", "  try {", 1)
    assert b != src and _invoke_body_violations(b), "计数挪到 mock 拦截之前未被拦下"
    assert open(HARNESS, "rb").read() == real_before, "探针写到了真实文件"


def test_inflight_counter_probe_settles_times_out_and_floors(tmp_path):
    """行为探针（真起 node）：归零即解、不归零必超时抛错、减到 0 停住、mock 命中不进计数。

    静态钉只保证「代码写着这些」，本条保证「跑起来是这些」。判据四条各对应上面一条红线，
    其中 `timeout=true` 是最要紧的一枚：计数器若被写成「等不到就返 true」，拒绝腿的
    「不落库」断言会在请求仍在途时读库 ⇒ 偶发假红/假绿，全量套件里最难复现。
    """
    script = (
        "const h = require('./tests/miniprogram/harness');\n"
        "(async () => {\n"
        "  const out = [];\n"
        "  out.push('start=' + h.inflightCount());\n"
        "  h.beginInflight(); h.beginInflight();\n"
        "  out.push('two=' + h.inflightCount());\n"
        "  const settled = h.waitForInflight(2000, 10);\n"
        "  setTimeout(() => h.endInflight(), 20);\n"
        "  setTimeout(() => h.endInflight(), 40);\n"
        "  out.push('settled=' + await settled);\n"
        "  out.push('zero=' + h.inflightCount());\n"
        "  for (let i = 0; i < 3; i++) h.endInflight();\n"
        "  out.push('floor=' + h.inflightCount());\n"
        "  h.beginInflight();\n"
        "  try { await h.waitForInflight(60, 10); out.push('BAD-fast'); }\n"
        "  catch (e) { out.push('timeout=' + /超时/.test(e.message)); }\n"
        "  h.endInflight();\n"
        "  console.log(out.join(' '));\n"
        "})();\n"
    )
    got = _node_probe(script)
    assert got == "start=0 two=2 settled=true zero=0 floor=0 timeout=true", "计数器行为漂移：%s" % got

    # mock 命中腿：走 callFunction 但不碰桥 ⇒ 进出都不该发生（起桥要真后端，探针里绝不能起）
    mock_script = (
        "const h = require('./tests/miniprogram/harness');\n"
        "(async () => {\n"
        "  h.setAiMock({ 'ai.echo': { ok: 1 } });\n"
        "  const r = await global.wx.cloud.callFunction({ data: { action: 'ai.echo', data: {} } });\n"
        "  h.clearAiMock();\n"
        "  console.log('code=' + r.result.code + ' data=' + JSON.stringify(r.result.data) +\n"
        "              ' inflight=' + h.inflightCount());\n"
        "})();\n"
    )
    assert _node_probe(mock_script) == 'code=0 data={"ok":1} inflight=0', \
        "ai.* mock 命中腿不再零在途计数（或信封形状变了）"


def _deny_leg_violations(text):
    """runSpec 拒绝腿收口的判据（真实件与篡改副本共用）。"""
    v = []
    if "flush, waitForInflight, waitPageReady" not in text:
        v.append("helpers 没有从 harness 取 waitForInflight（拒绝腿没有收口原语）")
    if "await spec.act(page, w, role, { denied: holds === false });" not in text:
        v.append("act 不再收第 4 枚 ctx＝{ denied }（页面侧无从区分必拒腿，落库死等会回来）")
    if "if (holds === false) await waitForInflight(3000).catch(() => {});" not in text:
        v.append("拒绝腿没有 waitForInflight 收口（403 还在途就让 deny() 读库＝判据看运气）")
    # 收口必须仍在 try 内、act 之后：挪到 finally 之后会跑在 unhandledRejection 摘钩之后，
    # 挪到 act 之前等于没收口。
    try:
        if not (text.index("await spec.act(page, w, role") < text.index("if (holds === false) await waitForInflight")
               < text.index("assert.strictEqual(unhandled, null")):
            v.append("拒绝腿收口的语句顺序漂移（须在 act 之后、unhandled 判定之前）")
    except ValueError as exc:
        v.append("收口锚点语句缺失（act/unhandled 判定任一枚没了）：%s" % exc)
    if "assert.strictEqual(unhandled, null" not in text:
        v.append("「不得产生未处理拒绝」这条判定没了（拒绝腿放宽判据的第一处缺口）")
    return v


def test_deny_leg_settle_wiring_in_runspec():
    """执行器接线（第十四批·乙）：权限矩阵的必拒腿统一改成「等在途归零」，判据不放宽。"""
    v = _deny_leg_violations(_read(HELPERS))
    assert v == [], "拒绝腿收口接线被破坏：\n" + "\n".join(v)


def test_deny_leg_settle_guard_not_shell(tmp_path):
    """篡改自证：副本上摘掉收口语句 ⇒ 判据必须指名，真实文件字节不变。"""
    real_before = open(HELPERS, "rb").read()
    copy = tmp_path / "helpers-copy.js"
    copy.write_bytes(real_before)
    src = _read(str(copy))
    tampered = src.replace("    if (holds === false) await waitForInflight(3000).catch(() => {});\n", "", 1)
    assert tampered != src, "伪造没写入副本（探针空转）"
    copy.write_text(tampered, encoding="utf-8")
    hits = _deny_leg_violations(_read(str(copy)))
    assert any("waitForInflight" in s for s in hits), "摘掉收口未被拦下：%s" % hits
    assert _deny_leg_violations(_read(HELPERS)) == [], "真实 helpers 已红，本探针失去基准"
    assert open(HELPERS, "rb").read() == real_before, "探针写到了真实文件"


def test_page_driven_specs_gate_their_landing_waits():
    """各档死等点的在册数（第十四批·乙）：两档共 3 处落库等待须仍在 `ctx.denied` 门后。

    为什么按「枚数」钉（而不是逐行锚）：这四处是 §23.6 实测点名的全部死等（wTimeout=50.2s/n10），
    枚数与所在文件就是这本账。有人**新加**一处无权限腿死等，本条不会红——那种情况由成本表的
    wTimeout 行兜（下一批读数一聚合就露），本条只兜另一种更常见的退化：把已有的门拆掉或整块删了，
    收益当场回吐 50 s 而三档照样全绿。
    """
    #   空集也必须与现盘一致——谁新加一处 `if (!ctx.denied)` 门，就得同时登记到这里。
    registered = {}
    actual = {}
    for fn in sorted(os.listdir(os.path.join(ROOT, "tests", "miniprogram"))):
        if not fn.endswith(".test.js"):
            continue
        n = _read(os.path.join(ROOT, "tests", "miniprogram", fn)).count("if (!ctx.denied)")
        if n:
            actual[fn] = n
    assert actual == registered, (
        "拒绝腿门数与在册不符（现盘 %s ／ 在册 %s）＝有人新加或拆掉 ctx.denied 门，"
        "须同批更新本登记表并复核死等成本" % (actual, registered))
    for name, count in registered.items():
        text = _read(os.path.join(ROOT, "tests", "miniprogram", name))
        assert text.count("if (!ctx.denied)") == count, \
            "%s 的拒绝腿门数在册 %d、实际 %d（拆门＝死等回来，删门＝该腿不再验可见行为）" \
            % (name, count, text.count("if (!ctx.denied)"))
        assert text.count("async act(page, w, role, ctx)") == count, \
            "%s 带 ctx 的 act 与门数不配对（门写在了不收 ctx 的 act 里＝denied 恒 undefined）" % name
        for m in re.finditer(r"if \(!ctx\.denied\)", text):
            assert "await waitFor(" in text[m.end():m.end() + 400], \
                "%s 有一处 ctx.denied 门后面没有落库等待（空门＝该腿什么都不等）" % name


def test_bridge_truncate_phases_are_observation_only():
    """桥侧清库分段（第十三批·方向⑤）：四段计时只包在外面，判定语句一字不许改。

    `resetDb` 的位级均次 27–42ms 远大于 119 枚 DELETE 的净 SQL（约 7ms），差额只可能
    在清库事务内部——活读 information_schema / DELETE 全表 / 条件 ALTER / 事务与配置
    三段各自多少，靠这四组读数回答。风险面是这段代码同时是**判据本体**（删哪些表、
    何时发 ALTER），故本条把三句 SQL 与过滤规则逐字钉住。
    """
    v = _bridge_violations(_read(BRIDGE))
    assert v == [], "桥侧清库分段接线异常：\n" + "\n".join(v)


def test_bridge_truncate_guard_not_shell(tmp_path):
    """篡改自证：副本上摘掉 MP_COST_MARK 门控 ⇒ 判据必须指名，真实文件字节不变。"""
    real_before = open(BRIDGE, "rb").read()
    copy = tmp_path / "bridge-copy.mts"
    copy.write_bytes(real_before)
    tampered = _read(str(copy)).replace(
        "const _bpEnabled = !!process.env.MP_COST_MARK", "const _bpEnabled = true", 1)
    assert tampered != _read(str(copy)), "伪造没写入副本（探针空转）"
    copy.write_text(tampered, encoding="utf-8")
    hits = _bridge_violations(_read(str(copy)))
    assert any("MP_COST_MARK" in s for s in hits), "摘掉开关未被拦下：%s" % hits
    assert _bridge_violations(_read(BRIDGE)) == [], "真实桥文件本身已红，本探针失去基准"
    assert open(BRIDGE, "rb").read() == real_before, "探针写到了真实文件"


def _bridge_violations(text):
    """桥侧清库分段的判据（真实件与篡改副本共用）。"""
    v = []
    if "const _bpEnabled = !!process.env.MP_COST_MARK" not in text:
        v.append("清库分段不再受 MP_COST_MARK 开关保护（Japa 侧与生产侧也会计时落盘）")
    for name in ("truncate.total", "truncate.isRead", "truncate.delete", "truncate.alter"):
        if "_bpAdd('%s'" % name not in text:
            v.append("缺少 %s 分段计数（该段成本又回到估算）" % name)
    if r"P\tbrg:" not in text:
        v.append("桥侧读数丢了 brg: 前缀（与 harness 位同名＝两份榜串榜）")
    if "appendFileSync" not in text:
        v.append("P 行改成覆盖写（同进程多段读数只留最后一段）")
    for must in ("await trx.rawQuery(`DELETE FROM \\`${r.t}\\``)",
                 "await trx.rawQuery(`ALTER TABLE \\`${r.t}\\` AUTO_INCREMENT = 1`)",
                 "targets = listed.filter((r) => !KEEP_TABLES.has(r.t))",
                 "raise = targets.filter((r) => r.ai !== null && r.ai > 1)"):
        if must not in text:
            v.append("清库判定语句被改写：%s" % must)
    anchors = {
        "_tAll": "const _tAll = process.hrtime.bigint()",
        "_tRead": "const _tRead = process.hrtime.bigint()",
        "_tDel": "const _tDel = process.hrtime.bigint()",
        "_tAlter": "const _tAlter = process.hrtime.bigint()",
        "_tTotal": "_bpAdd('truncate.total'",
    }
    missing = [k for k, a in anchors.items() if a not in text]
    if missing:
        v.append("分段计时锚点缺失：%s" % missing)
    else:
        pos = {k: text.index(a) for k, a in anchors.items()}
        if not (pos["_tAll"] < pos["_tRead"] < pos["_tDel"] < pos["_tAlter"] < pos["_tTotal"]):
            v.append("分段计时的先后不是「总起→活读→DELETE→ALTER→总收」（段间成本会被挪进别的段）")
    return v


def test_cost_mark_guard_not_shell(tmp_path):
    """篡改自证：副本上摘掉 cost-mark 的预加载 ⇒ 判据必须指名，真实脚本字节不变。"""
    real_before = open(CARRIER, "rb").read()
    copy = tmp_path / "carrier-costmark.sh"
    copy.write_bytes(real_before)
    tampered = _read(str(copy)).replace(
        '  --import "file:///${REPO_ROOT_WIN}/tests/miniprogram/cost-mark.mjs" \\\n', "", 1)
    assert tampered != _read(str(copy)), "伪造没写入副本（探针空转）"
    copy.write_text(tampered, encoding="utf-8")
    assert any("cost-mark" in s for s in _check(str(copy))), "摘掉预加载未被拦下：%s" % _check(str(copy))
    assert _check(CARRIER) == [], "真实载体本身已红，本探针失去基准"
    assert open(CARRIER, "rb").read() == real_before, "探针写到了真实脚本"


def test_backfill_ignores_phase_rows(tmp_path):
    """P 行（位级计时）绝不许进成本表：它是跨进程累计量，误当 per-file 墙钟会带偏装箱。

    判据本体＝parseCostMark 只收 kind S/E。这里同时喂「同名的 P 行 ms 远大于真墙钟」，
    一旦有人把过滤放宽成「任意 kind」，断言立刻红。
    """
    live = _touch(tmp_path, "p.test.js")
    log = tmp_path / "shard-1.log"
    log.write_text("TAP version 13\nok 1 - a\n# pass 1\n", encoding="utf-8")
    t0 = 1_700_000_000_000
    (tmp_path / "shard-1.log.cost.tsv").write_text(
        "S\t%s\t%d\n" % (live, t0) +
        "P\tflush\t999999\t1200\t%s\n" % live +
        "P\tresetDb\t888888\t300\t%s\n" % live +
        # 第十三批新增的两族：harness 分窗/等待分段与桥侧清库分段，同 kind 同判据。
        "P\tflushW0\t777777\t300\t%s\n" % live +
        "P\tbrg:truncate.delete\t666666\t300\t%s\n" % live +
        # 第十五批新增的三族：请求腿拆段、按动作名的请求榜、语句级计数。
        # 动作榜的名字里带 `.`、计数行的 ms 列放的是**枚数**不是毫秒——两种形似越界的
        # P 行都得被同一条「只收 S/E」的判据挡掉，放宽过滤即红。
        "P\tbrg:invoke.handle\t555555\t300\t%s\n" % live +
        "P\tbrg:act:task.list\t444444\t204\t%s\n" % live +
        "P\tbrg:db.queries\t333333\t30498\t%s\n" % live +
        # 第十六批段①：名字里带两枚 `:`、ms 列放枚数的按动作往返榜行，同判据。
        "P\tbrg:actq:approval.center\t222222\t213\t%s\n" % live +
        "E\t%s\t%d\n" % (live, t0 + 1400),
        encoding="utf-8")
    cost = _write_cost(tmp_path, {}, n=4)
    node = _node()
    res = subprocess.run([node, PLANNER, "backfill", cost, "--n-shards=4", str(log)],
                         capture_output=True, text=True, timeout=60)
    assert res.returncode == 0, res.stderr
    doc = json.loads(open(cost, encoding="utf-8").read())
    files = _slot_files(doc, 4)
    assert files[live]["ms"] == 1400, "P 行的累计 ms 混进了成本：%s" % files[live]
    assert set(files) == {live}, "P 行被当成一个文件写进表里：%s" % sorted(files)


def test_backfill_prunes_dead_entries(tmp_path):
    """死条目剪枝（第十一批·落地丙配套）：已不在盘上的测试文件不得永久留在成本表。

    上一版只在写入侧过滤「日志里的路径不在盘上」，旧表条目从不删 ⇒
    改名/删除的件会以最后一次实测成本永久留存（现查实证：coverage-form-data.test.js
    已不在盘上、表内仍在）。危害是让「表条目数 ↔ 盘上文件数」这条体检口径失真，
    排查时会被当成缺成本。
    """
    live = _touch(tmp_path, "kept.test.js")
    gone = str(tmp_path / "gone.test.js")
    log = tmp_path / "shard-2.log"
    log.write_text("TAP version 13\nok 1 - a\n# pass 1\n", encoding="utf-8")
    t0 = 1_700_000_000_000
    (tmp_path / "shard-2.log.cost.tsv").write_text(
        "S\t%s\t%d\nE\t%s\t%d\n" % (live, t0, live, t0 + 900), encoding="utf-8")
    cost = _write_cost(tmp_path, {live: (5000, "0" * HASH_LEN), gone: (700, "1" * HASH_LEN)}, n=4)
    node = _node()
    res = subprocess.run([node, PLANNER, "backfill", cost, "--n-shards=4", str(log)],
                         capture_output=True, text=True, timeout=60)
    assert res.returncode == 0, res.stderr
    doc = json.loads(open(cost, encoding="utf-8").read())
    files = _slot_files(doc, 4)
    assert "剪除死条目 1 条" in res.stdout, "死条目没有被剪枝（也没被报出来）：%s" % res.stdout
    assert set(files) == {live}, "死条目仍留在成本表里：%s" % sorted(files)
    assert files[live]["ms"] == 900, "活条目应被本轮实测覆盖：%s" % files[live]
    # note 每次都写规范文案（旧文案会把「谁写标记」这句话永久停在过时机制上）
    assert "cost-mark.mjs" in doc["note"], "note 仍指向已迁走的标记源：%s" % doc["note"]


def test_backfill_stamps_caliber(tmp_path):
    """回填口径（v2 分槽，2026-10-16）：声明的 `--n-shards=<N>` 决定写入槽位——
    条目落 `by_n[String(N)]`（自带 n 自描述）＋顶层 `n_shards` 自描述；
    不声明则**宁缺勿误用**＝整轮不写表（v2 下没有「不带口径的活条目」形态）。

    为什么分槽：v1 扁平表换并行度跑一轮就把上一档实测冲掉，再换回来 LPT 全部重学。
    v2 各槽独立 ⇒ 换档再换回，旧学习成果还在（§20.7 发现①：同树同批 N=4 486.5s ↔ N=8 660.5s）。
    """
    live = _touch(tmp_path, "b.test.js")
    log = tmp_path / "b.log"
    log.write_text("TAP version 13\n", encoding="utf-8")
    t0 = 1_700_000_000_000
    (tmp_path / "b.log.cost.tsv").write_text(
        "S\t%s\t%d\nE\t%s\t%d\n" % (live, t0, live, t0 + 1234), encoding="utf-8")

    def back(cost, extra):
        res = subprocess.run([_node(), PLANNER, "backfill", cost] + extra + [str(log)],
                             capture_output=True, text=True, timeout=60)
        return res

    # ① 声明口径 ⇒ 进 by_n["8"] 槽（条目 n 自描述）＋顶层 n_shards + 自报家门
    c1 = _write_cost(tmp_path, {}, n=4, name="c1.json")
    res = back(c1, ["--n-shards=8"])
    assert res.returncode == 0, res.stderr
    doc = json.loads(open(c1, encoding="utf-8").read())
    assert doc.get("n_shards") == 8, "顶层口径自描述没写：%s" % doc.get("n_shards")
    slot8 = _slot_files(doc, 8)
    assert slot8[live]["n"] == 8, "条目没进声明的槽/缺 n 自描述：%s" % slot8.get(live)
    assert "口径 N=8" in res.stdout, "回填输出没声明本轮口径：%s" % res.stdout
    # 别的槽原样保留：换档不冲账（v1 的整表覆盖正是第 68 行待办要修的丢失）
    assert _slot_files(doc, 4) == {}, "N=4 旧槽被本轮 N=8 回填动过（分槽语义破坏）"

    # ② 不声明 ⇒ 不写表（表字节不变）＋必须出声
    c2 = _write_cost(tmp_path, {live: (500, None)}, n=4, name="c2.json")
    before = open(c2, encoding="utf-8").read()
    res = back(c2, [])
    assert res.returncode == 0, res.stderr
    assert open(c2, encoding="utf-8").read() == before, "未声明口径却改写了表（v2 禁止落笔）"
    assert "不写表" in res.stderr, "缺口径回填没有告警：%s" % res.stderr

    # ③ 非法值 ⇒ fail-loud，且不得把表写坏（die 在落盘之前）
    c3 = _write_cost(tmp_path, {live: (999, None)}, n=4, name="c3.json")
    before = open(c3, encoding="utf-8").read()
    for bad in ("--n-shards=0", "--n-shards=abc", "--n-shards"):
        res = back(c3, [bad])
        assert res.returncode != 0, "--n-shards=%r 被当成合法口径接受了" % bad
        assert "--n-shards" in res.stderr, "报错没点名旗标：%s" % res.stderr
    assert open(c3, encoding="utf-8").read() == before, "非法口径把成本表写坏了"


def test_backfill_slots_are_independent(tmp_path):
    """v2 分槽核心承诺（待办 P3 第 68 行）：不同 N 互不覆盖——先 N=4 再 N=8 回填，
    两槽各自持有自己口径的实测值；再回 N=4 时旧学习成果原样在场。

    v1 的整表覆盖式合并正是这行待办点名的丢失：「挡住的是误用而不是丢失」——
    误用那一半 v1 已挡（口径旗标），丢失这一半由本条钉死。
    """
    live = _touch(tmp_path, "s.test.js")
    log = tmp_path / "s.log"
    log.write_text("TAP version 13\n", encoding="utf-8")
    t0 = 1_700_000_000_000
    (tmp_path / "s.log.cost.tsv").write_text(
        "S\t%s\t%d\nE\t%s\t%d\n" % (live, t0, live, t0 + 900), encoding="utf-8")
    cost = tmp_path / "cost.json"

    def back(extra_n):
        res = subprocess.run(
            [_node(), PLANNER, "backfill", str(cost), "--n-shards=%d" % extra_n, str(log)],
            capture_output=True, text=True, timeout=60)
        assert res.returncode == 0, res.stderr

    # 第一轮 N=4 ⇒ 槽 4 有 900
    back(4)
    doc = json.loads(cost.read_text(encoding="utf-8"))
    assert _slot_files(doc, 4)[live]["ms"] == 900
    # 第二轮 N=8（同日志同文件，模拟另一档实测）⇒ 槽 8 有 900，槽 4 原样
    back(8)
    doc = json.loads(cost.read_text(encoding="utf-8"))
    assert _slot_files(doc, 8)[live]["ms"] == 900, "N=8 槽没写进去"
    assert _slot_files(doc, 4)[live]["ms"] == 900, "N=4 旧槽被 N=8 回填冲掉（整表覆盖回潮）"
    assert set(doc["by_n"]) == {"4", "8"}, "槽集合不是恰好两档：%s" % sorted(doc["by_n"])
    # 第三轮回 N=4 ⇒ 覆盖自己槽（ms 更新），N=8 槽仍原样
    back(4)
    doc = json.loads(cost.read_text(encoding="utf-8"))
    assert _slot_files(doc, 4)[live]["ms"] == 900 and _slot_files(doc, 4)[live]["n"] == 4
    assert _slot_files(doc, 8)[live]["ms"] == 900 and _slot_files(doc, 8)[live]["n"] == 8


def test_v1_cost_table_migrates_on_read(tmp_path):
    """v1 旧表迁移（readCost LEGACY 分支）：扁平 files＋逐条 n 旗标按旗标分诊进槽；
    不带旗标的条目**丢弃**（v1 时代 plan 就不用它们，留着会让「迁移保留了数据」撒谎）；
    迁移后写回＝v2 形态（schema + by_n），旧扁平形状不再出现。
    """
    fresh = _touch(tmp_path, "m.test.js")
    nostamp = _touch(tmp_path, "nostamp.test.js")
    cost = tmp_path / "cost.json"
    cost.write_text(json.dumps({
        "schema": "mp-shard-cost/v1", "unit": "ms", "files": {
            fresh: {"sha": _sha(fresh), "ms": 700, "at": "2026-10-02", "n": 4},
            nostamp: {"sha": _sha(nostamp), "ms": 999, "at": "2026-10-02"},  # 无旗标 ⇒ 迁移时丢弃
        }}, indent=2) + "\n", encoding="utf-8")
    # plan N=4：槽 4 里有 fresh ⇒ 走 LPT（700ms 全表唯一已知成本）
    rows = _plan_rows([fresh, nostamp], 4, str(cost))
    assert rows[fresh] == 0 and rows[nostamp] == 1, "v1 迁移后的同口径值没参与 LPT：%s" % rows
    # plan N=2：无槽 2 ⇒ 全轮转（迁移不跨槽套用）
    rows2 = _plan_rows([fresh, nostamp], 2, str(cost))
    assert rows2[fresh] != rows2[nostamp], "槽 2 缺失时却用了槽 4 的值（跨槽套用）"
    # backfill --n-shards=4 ⇒ 写回 v2：无旗标旧条目被丢弃、schema 升 v2
    log = tmp_path / "m.log"
    log.write_text("TAP version 13\n", encoding="utf-8")
    t0 = 1_700_000_000_000
    (tmp_path / "m.log.cost.tsv").write_text(
        "S\t%s\t%d\nE\t%s\t%d\n" % (fresh, t0, fresh, t0 + 800), encoding="utf-8")
    node = _node()
    res = subprocess.run([node, PLANNER, "backfill", str(cost), "--n-shards=4", str(log)],
                         capture_output=True, text=True, timeout=60)
    assert res.returncode == 0, res.stderr
    doc = json.loads(cost.read_text(encoding="utf-8"))
    assert doc["schema"] == SCHEMA_ID, "迁移后 schema 没升 v2：%s" % doc.get("schema")
    files4 = _slot_files(doc, 4)
    assert set(files4) == {fresh}, "无旗标旧条目没被丢弃（迁移谎称保留了数据）：%s" % sorted(files4)
    assert files4[fresh]["ms"] == 800, "同口径活条目没被本轮实测覆盖"


def test_cost_cache_stays_gitignored():
    ignored = _read(GITIGNORE)
    assert re.search(r"^/?scripts/tmp/$", ignored, re.M), "scripts/tmp/ 不再被 gitignore（成本表会入库）"


def test_mp_shard_carrier_guard_not_shell(tmp_path):
    """篡改自证：副本上摘掉子片的 SUITE_ISOLATION_STRICT 清理 ⇒ 判据必须指名；
    真实脚本全程只读、字节不变。"""
    real_before = open(CARRIER, "rb").read()
    copy = tmp_path / "run-miniprogram-tests.sh"
    copy.write_bytes(real_before)
    tampered = _read(str(copy)).replace(
        "-u DB_DATABASE -u MP_SKIP_CLONE -u SUITE_ISOLATION_STRICT \\",
        "-u DB_DATABASE -u MP_SKIP_CLONE \\", 1)
    assert tampered != _read(str(copy)), "伪造没写入副本（探针空转）"
    copy.write_text(tampered, encoding="utf-8")
    hits = [s for s in _check(str(copy)) if "SUITE_ISOLATION_STRICT" in s or "抢跑" in s]
    assert hits, "摘掉子片严格模式清理未被拦下，闸是空壳：%s" % _check(str(copy))

    # 再证一条反向：把缺省钉回固定值（丢掉自适应阈值）也必须被指名。
    copy2 = tmp_path / "carrier2.sh"
    copy2.write_text(_read(CARRIER).replace('MP_SHARD="${MP_SHARD:-}"',
                                            'MP_SHARD="${MP_SHARD:-1}"', 1), encoding="utf-8")
    assert any("自适应" in s for s in _check(str(copy2))), "缺省被钉回固定值未被拦下"

    # 第三枚反向：摘掉 MP_COST_MARK 的赋值 ⇒ 必须被指名（否则 harness 整段静默、
    # 成本表恒空、LPT 静默退回轮转——正是 §9.10 那枚真缺陷藏了那么久的复现路径）。
    copy3 = tmp_path / "carrier3.sh"
    copy3.write_text(_read(CARRIER).replace('MP_COST_MARK="$_MP_LOG.cost.tsv" ', '', 1), encoding="utf-8")
    assert any("MP_COST_MARK" in s for s in _check(str(copy3))), "摘掉 MP_COST_MARK 未被指名"

    # 第四枚反向：抹掉平台分档（macOS 也退回 4 片）⇒ 必须被指名。
    #   摘的是**分支段**而不是数字：只改 8→4 会让形态判据与「其余 4」同时命中，测不出闸有没有效。
    copy4 = tmp_path / "carrier4.sh"
    copy4.write_text(
        _read(CARRIER).replace(_PLATFORM_TIER, '  else\n    MP_SHARD=4\n  fi\n', 1),
        encoding="utf-8")
    assert _read(str(copy4)) != _read(CARRIER), "伪造没写进副本（探针空转）"
    assert any("平台分档" in s for s in _check(str(copy4))), "抹掉平台分档未被拦下：%s" % _check(str(copy4))

    # 第五枚反向：回填丢掉口径声明 ⇒ 必须被指名（否则整表恒不带 n，LPT 永不自证生效）。
    copy5 = tmp_path / "carrier5.sh"
    copy5.write_text(
        _read(CARRIER).replace('--n-shards="$MP_SHARD" ', '', 1), encoding="utf-8")
    assert _read(str(copy5)) != _read(CARRIER), "伪造没写进副本（探针空转）"
    assert any("并行度口径" in s for s in _check(str(copy5))), "丢口径声明未被拦下：%s" % _check(str(copy5))

    assert _check(CARRIER) == [], "真实载体本身已红，本探针失去基准"
    assert open(CARRIER, "rb").read() == real_before, "探针写到了真实脚本，本文件不再具备进并行组的只读前提"


# ══════════════════════════════════════════════════════════════════════
# 4) 请求腿下钻（第十五批拆腿／第十六批段①按动作归枚数）：invoke 两腿 ＋ 第二道闸 ＋ 动作栈守恒
# ══════════════════════════════════════════════════════════════════════
# 本批零施工判据，落的全是**观测面**（`invoke` 位此前只有一条总账，拆不到腿就没法立项）。
# 观测面的失效形状与判据面一样致命，而且更隐蔽：
#   · 拆腿锚点被挪位＝读数不报错，只会把成本记到错误的腿上（下一批据此做裁＝裁错）；
#   · 语句级计数丢了第二道闸＝每趟门禁多付 1.7%↔2.6%（runner 恒设 MP_COST_MARK，
#     两对同档背靠背实测 13699↔13938ms 与 13536↔13895ms）；
#   · 请求深度只加不减＝清库/seed 的语句全被记进「请求账」，榜整体虚高且看不出来。
# 故四组判据都配篡改自证，且**判定语句逐字钉住**（`await handle(ctx)` 那三句）。

def _bridge_invoke_body(text):
    """桥的 invoke 函数体（拆腿判据只在体内取序，避免与 truncateAll 的同名锚点串位）。"""
    start = text.index("export async function invoke(")
    end = text.index("/** 收尾：release Lucid", start)
    return text[start:end]


def _bridge_request_leg_violations(text):
    v = []
    body = _bridge_invoke_body(text) if "export async function invoke(" in text else None
    if body is None:
        return ["invoke 函数签名漂移（请求腿读数的锚点全失）"]
    for name in ("invoke.actor", "invoke.handle", "invoke.total", "invoke.actorQuery"):
        if "_bpAdd('%s'" % name not in body:
            v.append("缺少 %s 计数（该腿成本又回到估算）" % name)
    if "_bpAdd('act:' + action" not in body:
        v.append("按动作名的请求榜缺失（brg:act:<action>）——只能看到档位均值，点不出该动哪个 action")
    for must in ("const authUser = await resolveActor(actor)",
                 "await handle(ctx)",
                 "const result = ctx.__result().payload"):
        if must not in body:
            v.append("invoke 的判定语句被改写：%s" % must)
    anchors = {
        "_tAll": "const _tAll = process.hrtime.bigint()",
        "_tActor": "const _tActor = process.hrtime.bigint()",
        "actorCall": "await resolveActor(actor)",
        "addActor": "_bpAdd('invoke.actor'",
        "_tHandle": "const _tHandle = process.hrtime.bigint()",
        "handleCall": "await handle(ctx)",
        "addHandle": "_bpAdd('invoke.handle'",
        "addTotal": "_bpAdd('invoke.total'",
    }
    missing = [k for k, a in anchors.items() if a not in body]
    if missing:
        v.append("拆腿计时锚点缺失：%s" % missing)
    else:
        pos = {k: body.index(a) for k, a in anchors.items()}
        if not (pos["_tAll"] < pos["_tActor"] < pos["actorCall"] < pos["addActor"]
                < pos["_tHandle"] < pos["handleCall"] < pos["addHandle"] < pos["addTotal"]):
            v.append("拆腿计时先后不是「总起→身份查询→记身份腿→控制器→记控制器腿→记总账」"
                     "（段间成本会被挪进别的腿，读数照出、只是错）")
    # 请求深度必须配对：只加不减 ⇒ 清库/seed 的语句也记进请求账（榜虚高、不报错）
    if "_INV.depth += 1" not in body:
        v.append("请求深度不再自增（语句级归属的 `_INV.depth > 0` 恒假 ⇒ 请求账恒 0）")
    finally_win = _bridge_finally_window(body)
    if finally_win is None or "_INV.depth -= 1" not in finally_win:
        v.append("请求深度没有在 finally 里递减（抛错的请求会把深度永久留在 >0，之后的清库语句全算进请求）")
    # 第十六批段①：动作栈进出必须配对，且 push 早于第一条语句归属点。
    if finally_win is None or "_ACT_STACK.pop()" not in finally_win:
        v.append("动作栈没有在 finally 里出栈（抛错的请求会让之后的语句全记到它名下，动作榜串味且不报错）")
    if "_ACT_STACK.push(action)" not in body:
        v.append("动作栈不再入栈（`brg:actq:*` 恒 0，往返枚数又回到只有均值一个数）")
    if body.find("_ACT_STACK.push(action)") > body.find("try {"):
        v.append("动作栈入栈挪到了 try 之后（try 前段抛错时 finally 会 pop 到别人的帧上）")
    if "_ACTQ[action].n += 1" not in body:
        v.append("按动作的请求计数不再自增（`brg:actq` 的 n 列失去分母，均枚/请求算不出来）")
    return v


def _bridge_finally_window(body):
    """取 invoke 的 finally 块本体（动作栈/深度的收尾判据都只在这一小段里查）。"""
    i = body.find("} finally {")
    if i < 0:
        return None
    j = body.find("}", i + len("} finally {"))
    return body[i:j + 1] if j > 0 else None


def _bridge_dbstat_violations(text):
    v = []
    if "const _dbStatEnabled = process.env.MP_DB_STAT === '1' && !!process.env.MP_COST_MARK" not in text:
        v.append("语句级计数的双闸开关漂移（MP_COST_MARK 由 runner 恒设，摘掉 MP_DB_STAT 那一半"
                 "＝每趟门禁都付「每枚 SQL 起 hrtime＋emit」的税，两对背靠背实测 +239↔+358ms／+1.7%↔+2.6%）")
    if "debug: _dbStatEnabled," not in text:
        v.append("FAKE_DB_CONFIG 的 debug 不再由双闸驱动（QueryReporter 的总闸不受控）")
    if "debug: true," in text:
        v.append("debug 被硬编码为真（每一趟跑都付语句级计数成本）")
    for needle in ("on('db:query'", "Array.isArray(q?.duration)", "if (_INV.depth > 0) {"):
        if needle not in text:
            v.append("语句计数监听器接线缺失：%s" % needle)
    # 监听器只准累加，不准判定：一旦在里面抛错/断言，观测面就能把业务用例打死。
    # 窗口取到监听器自身的收尾 `})`（体内唯一的 `if (_INV.depth > 0) {…}` 不含该形态）。
    li = text.index("on('db:query'")
    win = text[li:text.index("})", li) + 2]
    if "_INV.qms += d" not in win:
        v.append("监听器体形状漂移（收尾窗口内取不到累加语句，本判据失去基准）")
    # 第十六批段①：栈顶归属只能在监听器内做，且只准累加（记到别的动作/改成 delta 都会破坏守恒）
    if "_ACT_STACK[_ACT_STACK.length - 1]" not in win:
        v.append("监听器不再取动作栈顶（`brg:actq` 会整榜归到最后一个动作上）")
    if "_ACTQ[top].q += 1" not in win:
        v.append("监听器不再按动作累加枚数（每请求 16.5 枚这个均值点不出是谁贡献的）")
    for forbidden in ("throw ", "assert.", "process.exit"):
        if forbidden in win:
            v.append("语句计数监听器里出现了 %s（观测面不得影响判定）" % forbidden)
    for row in ("brg:db.queries", "brg:db.slowest", "brg:invoke.dbQueries", "brg:invoke.dbMs"):
        if row not in text:
            v.append("缺少 %s 落盘行（该读数没有出口）" % row)
    # （待办 P3「brg:db.slowest 只落毫秒、不落语句名」行）：slowest 行必须带
    #   第 6 列 SQL 前缀，且监听器必须把最慢那枚的语句名记下来——只加落盘行不记值＝
    #   恒空列，同样判不出「最慢一枚值不值得追」。
    if r"P\tbrg:db.slowest\t${Math.round(_DB_STAT.max)}\t1\t${self}\t" not in text:
        v.append("brg:db.slowest 行未带 SQL 前缀列（最慢一枚只有毫秒，判不出值不值得追）")
    if "_DB_STAT.maxSql = _sqlPrefix(" not in win:
        v.append("语句计数监听器不再记最慢语句名（slowest 行第 6 列恒空列）")
    if "_sqlPrefix(q?.sql)" not in text:
        v.append("最慢语句名不经 _sqlPrefix 归一（制表/换行会破坏 P 行 TSV 结构）")
    # 动作榜的出口与守恒行：没有守恒等式，整榜读数无法判真伪（漏计＝静默虚低）
    if '`P\\tbrg:actq:${action}\\t' not in text:
        v.append("缺少 brg:actq:<action> 落盘行（按动作的往返枚数榜没有出口）")
    if "brg:actq.sum" not in text or "Object.values(_ACTQ).reduce" not in text:
        v.append("缺少守恒自证行 brg:actq.sum（各动作枚数之和 ↔ 请求段总枚数不等时，榜读数无法作废）")
    return v


def test_bridge_request_leg_split_is_observation_only():
    """请求段拆两腿（身份腿／控制器腿）＋动作榜接线：只包在外面，判定语句一字不许改。"""
    assert _bridge_request_leg_violations(_read(BRIDGE)) == []


def test_bridge_statement_counter_is_double_gated():
    """语句级计数必须双闸（MP_DB_STAT 且 MP_COST_MARK），且监听器只累加不判定。"""
    assert _bridge_dbstat_violations(_read(BRIDGE)) == []


def test_bridge_request_leg_guard_not_shell(tmp_path):
    """篡改自证：五刀分别拆掉「双闸一半」「finally 整块」「debug 由闸驱动」「只出不进的动作栈」
    「整段动作栈入栈」⇒ 都必须被点名。"""
    real_before = open(BRIDGE, "rb").read()
    src = _read(BRIDGE)
    finally_block = ("  } finally {\n    if (_dbStatEnabled) {\n"
                     "      _INV.depth -= 1\n      _ACT_STACK.pop()\n    }\n  }")
    assert finally_block in src, "finally 块形状与本探针的锚点不符，第三刀会空转"

    copy1 = tmp_path / "b15-harddebug.mts"
    t1 = src.replace("debug: _dbStatEnabled,", "debug: true,", 1)
    assert t1 != src, "第一刀没改到副本（探针空转）"
    copy1.write_text(t1, encoding="utf-8")
    assert any("硬编码为真" in s for s in _bridge_dbstat_violations(_read(str(copy1)))), \
        "debug 被硬编码成 true 未被拦下（每一趟门禁都要付语句级税）"

    copy2 = tmp_path / "b15-nogate.mts"
    t2 = src.replace(
        "const _dbStatEnabled = process.env.MP_DB_STAT === '1' && !!process.env.MP_COST_MARK",
        "const _dbStatEnabled = !!process.env.MP_COST_MARK", 1)
    assert t2 != src, "第二刀没改到副本（探针空转）"
    copy2.write_text(t2, encoding="utf-8")
    assert any("双闸开关漂移" in s for s in _bridge_dbstat_violations(_read(str(copy2)))), \
        "摘掉 MP_DB_STAT 那一半未被拦下"

    copy3 = tmp_path / "b15-nodecrement.mts"
    t3 = src.replace(finally_block, "  } finally {\n  }", 1)
    assert t3 != src, "第三刀没改到副本（探针空转）"
    copy3.write_text(t3, encoding="utf-8")
    assert any("finally" in s for s in _bridge_request_leg_violations(_read(str(copy3)))), \
        "请求深度不再递减未被拦下（清库语句会被算进请求账）"

    # 第四刀＝只摘动作栈出栈（深度照减）：串味形态最隐蔽，榜读数会整体偏到一个动作上
    copy4 = tmp_path / "b15-nostackpop.mts"
    t4 = src.replace("      _INV.depth -= 1\n      _ACT_STACK.pop()\n", "      _INV.depth -= 1\n", 1)
    assert t4 != src, "第四刀没改到副本（探针空转）"
    copy4.write_text(t4, encoding="utf-8")
    assert any("动作栈没有在 finally 里出栈" in s for s in _bridge_request_leg_violations(_read(str(copy4)))), \
        "动作栈不出栈未被拦下（之后的语句会全记在该动作名下）"

    # 第五刀＝只摘动作栈入栈：brg:actq 整榜恒 0，读数消失而不是报错
    copy5 = tmp_path / "b15-nostackpush.mts"
    t5 = src.replace("    _ACT_STACK.push(action)\n", "", 1)
    assert t5 != src, "第五刀没改到副本（探针空转）"
    copy5.write_text(t5, encoding="utf-8")
    assert any("动作栈不再入栈" in s for s in _bridge_request_leg_violations(_read(str(copy5)))), \
        "动作栈不入栈未被拦下（往返枚数又只剩一个均值）"

    # 第六刀＝摘掉 slowest 行的 SQL 前缀列：最慢一枚退回「只有毫秒」，
    #   判不出值不值得追——不红、不报错，正是待办 P3 那一行描述的形态。
    copy6 = tmp_path / "b16-nosqlprefix.mts"
    t6 = src.replace(r"`P\tbrg:db.slowest\t${Math.round(_DB_STAT.max)}\t1\t${self}\t${_DB_STAT.maxSql}\n`",
                     r"`P\tbrg:db.slowest\t${Math.round(_DB_STAT.max)}\t1\t${self}\n`", 1)
    assert t6 != src, "第六刀没改到副本（探针空转）"
    copy6.write_text(t6, encoding="utf-8")
    assert any("SQL 前缀列" in s for s in _bridge_dbstat_violations(_read(str(copy6)))), \
        "摘掉 slowest 行的语句名前缀未被拦下"

    assert _bridge_dbstat_violations(_read(BRIDGE)) == [], "真实桥文件已红，本探针失去基准"
    assert _bridge_request_leg_violations(_read(BRIDGE)) == [], "真实桥文件已红，本探针失去基准"
    assert open(BRIDGE, "rb").read() == real_before, "探针写到了真实文件"


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
