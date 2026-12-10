# -*- coding: utf-8 -*-
"""flush 轮数对拍闸（效率审计 §24.7 条 1 的前置件）的守卫。

守五层：
  1) **旋钮本体**（真起 node 加载 `tests/miniprogram/harness.js`）：未设环境变量时轮数
     ＝在册 4000；`MP_FLUSH_ROUNDS` 设定即生效；设成非正整数在**加载期**抛错。
     为什么必须真跑而不是 grep：这枚旋钮的唯一风险是「候选档静默回落成基线档」，
     那只有把 env 真喂进模块才测得出来。
  2) **轮数语义未动**（只读 harness.js）：快路径仍是「固定 n 轮 `setImmediate` 排空」的单循环，
     分窗路径仍是同一原语切段——§19.7 第 4 条红线要禁动的是语义，不是常量，
     所以把原语形态钉死，任何「换成事件驱动判据」的改法都在本例变红。
  3) **闸的判据不是空壳**（篡改自证）：喂合成 TAP 给 `tools/mp_flush_differential.py` 的纯函数——
     判定翻转／缺枚／多枚／同名第 N 枚 四种差异必须各自报出来；聚合对不上（解析漏读）必须抛错，
     而不是当成「两腿一致」放绿。
  4) **计时判据**（合成腿只喂数字）：同档多趟取均值、同组极差当噪声，repeats 不足或无对照腿时
     禁打印收益表（§27.5 条 3）。
  5) **零改动对照腿＝`--control-rounds`**：腿性质单源 `leg_kind`，对照腿不进候选收益统计、
     判定翻面照样判红、忘喂时表尾与成功尾巴都要点名「报秒数前先补对照腿」。

本文件全部只读＋tmp_path 写，真实文件字节不变 ⇒ 不入 pytest_serial_files.txt 串行清单。
"""

import os
import subprocess
import sys

from _node_util import require_node

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HARNESS = os.path.join(ROOT, "tests", "miniprogram", "harness.js")
TOOL = os.path.join(ROOT, "tools", "mp_flush_differential.py")
REGISTERED_ROUNDS = 4000


def _read(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def _probe_rounds(env_value):
    """加载 harness 并读回「本腿真正生效的轮数」。env_value=None ⇒ 不设该环境变量。"""
    node = require_node("flush 轮数旋钮探针")
    env = dict(os.environ)
    env.pop("MP_FLUSH_ROUNDS", None)
    if env_value is not None:
        env["MP_FLUSH_ROUNDS"] = env_value
    script = (
        "const h = require(%r);"
        "process.stdout.write(String(h._flushRoundsForProbe));" % HARNESS
    )
    proc = subprocess.run([node, "-e", script], capture_output=True, text=True, env=env, cwd=ROOT)
    return proc


def _gate():
    """以模块方式取到对拍闸的纯函数（不起 runner，不碰库）。"""
    sys.path.insert(0, os.path.join(ROOT, "tools"))
    import importlib

    return importlib.import_module("mp_flush_differential")


def _tap(names, statuses=None, tests=None, pass_=None, fail=None, skipped=0, todo=0, duration=1234):
    """造一支扁平 TAP，行形态按真实日志抄（现查 server/tmp/mp-shard-*.log）：
    通过=`ok N - 名`，失败=`not ok N - 名`，跳过=`ok N - 名 # SKIP 理由`，未实现=`not ok N - 名 # TODO 理由`。
    本仓库 `# suites 0`（全仓零 `describe`，现查），所以用例都是顶层行。
    """
    statuses = statuses or ["pass"] * len(names)
    lines = ["TAP version 14"]
    for i, (n, s) in enumerate(zip(names, statuses), start=1):
        lines.append("# Subtest: %s" % n)
        if s == "pass":
            lines.append("ok %d - %s" % (i, n))
        elif s == "fail":
            lines.append("not ok %d - %s" % (i, n))
        elif s == "skip":
            lines.append("ok %d - %s # SKIP 在册理由" % (i, n))
        elif s == "todo":
            lines.append("not ok %d - %s # TODO 在册理由" % (i, n))
        else:
            raise AssertionError("合成 TAP 的判定取值非法：%r" % s)
    total = tests if tests is not None else len(names)
    nfail = fail if fail is not None else sum(1 for s in statuses if s == "fail")
    npass = pass_ if pass_ is not None else sum(1 for s in statuses if s == "pass")
    lines.append("1..%d" % len(names))
    lines.append("# tests %d" % total)
    lines.append("# suites 0")
    lines.append("# pass %d" % npass)
    lines.append("# fail %d" % nfail)
    lines.append("# skipped %d" % skipped)
    lines.append("# todo %d" % todo)
    lines.append("# duration_ms %d" % duration)
    return "\n".join(lines) + "\n"


# ── 1. 旋钮本体：真加载 harness ────────────────────────────────


def test_rounds_default_is_registered_4000():
    proc = _probe_rounds(None)
    assert proc.returncode == 0, proc.stderr[-400:]
    assert proc.stdout.strip() == str(REGISTERED_ROUNDS), (
        "未设 MP_FLUSH_ROUNDS 时轮数必须逐字等于在册的 4000——对拍闸的基线腿就是这一档"
    )


def test_rounds_env_override_is_honoured():
    for value in ("3500", "1", "9000"):
        proc = _probe_rounds(value)
        assert proc.returncode == 0, proc.stderr[-400:]
        assert proc.stdout.strip() == value, "候选档必须真的落到 flush 的默认轮数上"


def test_rounds_empty_env_means_default():
    proc = _probe_rounds("")
    assert proc.returncode == 0, proc.stderr[-400:]
    assert proc.stdout.strip() == str(REGISTERED_ROUNDS), "空串＝未设，禁当成 0 轮（那会把排空整段摘掉）"


@pytest.mark.parametrize("bad", ["abc", "0", "-3", "2.5", "1e3", "0x10", " 4000", "4000 ", "Infinity"])
def test_rounds_bad_env_fails_loud_at_load(bad):
    proc = _probe_rounds(bad)
    assert proc.returncode != 0, (
        "非法 MP_FLUSH_ROUNDS=%r 必须让加载期就红——静默换算或回落会把候选档跑成另一档，对拍结论作废" % bad
    )
    blob = proc.stderr + proc.stdout
    assert "MP_FLUSH_ROUNDS" in blob, "报错须点名这枚旋钮，别让人去查 harness 哪行崩了"


# ── 2. 轮数语义（§19.7 第 4 条红线）：原语形态未动 ──────────────


def test_flush_primitive_is_fixed_round_setimmediate():
    src = _read(HARNESS)
    start = src.index("async function flush(")
    body = src[start:start + 1400]
    assert "n = _FLUSH_ROUNDS" in body.split("\n")[0], "flush 的默认轮数须来自那枚受闸旋钮"
    assert (
        "for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));" in body
    ), "快路径必须是「固定 n 轮 setImmediate 排空」——换成事件驱动判据即顶 §19.7 第 4 条红线"
    assert "Promise.resolve" not in body and "setTimeout" not in body, (
        "排空原语只认 setImmediate：纯 Promise 与定时器都不够把 Lucid/knex 链排干（本文件头在册）"
    )


def test_windowed_path_keeps_total_rounds_equal_n():
    """分窗读数的总轮数须恰等于 n——开窗／不开窗都跑同样的轮，否则观测层自己改了判定。"""
    src = _read(HARNESS)
    start = src.index("async function flush(")
    windowed = src[start:start + 1400]
    assert "const step = Math.ceil(n / _FLUSH_WINDOWS);" in windowed
    assert "const rounds = Math.min(step, n - w * step);" in windowed
    assert windowed.count("await new Promise((r) => setImmediate(r))") == 2, (
        "两条通路各留一枚逐轮原语；多出来一枚＝往 flush 里塞了第二层动作"
    )


# ── 3. 闸的判据不是空壳（篡改自证）────────────────────────


def test_gate_compare_catches_flip_missing_extra():
    gate = _gate()
    base, _ = gate.parse_tap(_tap(["A 断言", "B 断言", "C 断言"]))
    flip, _ = gate.parse_tap(_tap(["A 断言", "B 断言", "C 断言"], ["pass", "fail", "pass"]))
    missing, _ = gate.parse_tap(_tap(["A 断言", "C 断言"], tests=2, fail=0))
    extra, _ = gate.parse_tap(_tap(["A 断言", "B 断言", "C 断言", "D 断言"], tests=4, fail=0))

    assert gate.compare(base, base) == []
    assert any("判定翻转" in m and "B 断言" in m for m in gate.compare(base, flip))
    assert any("缺用例" in m and "B 断言" in m for m in gate.compare(base, missing))
    assert any("多出用例" in m and "D 断言" in m for m in gate.compare(base, extra))
    assert gate.compare(base, flip) and gate.compare(base, missing) and gate.compare(base, extra), (
        "三种差异任一种读空＝闸是空壳，候选档会被判成等价"
    )


def test_gate_same_names_are_positional():
    """同名用例按出现次序编号：只有第 2 枚翻面时必须点出 `#2`，禁被第 1 枚的 pass 掩盖。"""
    gate = _gate()
    base, _ = gate.parse_tap(_tap(["重名", "重名"]))
    flipped, _ = gate.parse_tap(_tap(["重名", "重名"], ["pass", "fail"]))
    msgs = gate.compare(base, flipped)
    assert len(msgs) == 1 and "#2" in msgs[0], msgs
    assert "重名#2" not in "".join(gate.compare(base, base))


def test_gate_fail_loud_when_aggregate_diverges():
    gate = _gate()
    # 解析枚数与 `# tests` 分叉（模拟日后出现嵌套 TAP／解析漏读）⇒ 必须抛，不能当等价
    with pytest.raises(gate.ParseError):
        gate.parse_tap(_tap(["A", "B"], tests=5))
    # 聚合 pass/fail 与逐枚判定对不上 ⇒ 同样抛
    with pytest.raises(gate.ParseError):
        gate.parse_tap(_tap(["A", "B"], ["pass", "fail"], pass_=2, fail=0))
    # 没有 `# tests` 行（腿起跑前就崩）⇒ 抛
    with pytest.raises(gate.ParseError):
        gate.parse_tap("TAP version 14\nok 1 - A\n")


def test_gate_verdict_ignores_wall_clock():
    """耗时不是断言：两腿判定相同、duration_ms 差一个量级 ⇒ 必须判「不变」。"""
    gate = _gate()
    fast, ag_fast = gate.parse_tap(_tap(["A", "B"], duration=900))
    slow, ag_slow = gate.parse_tap(_tap(["A", "B"], duration=91000))
    assert gate.compare(fast, slow) == []
    assert ag_fast["duration_ms"] != ag_slow["duration_ms"], "读数里留着墙钟，报告用，判据不碰"


def test_gate_skip_is_a_distinct_verdict():
    """跳过是一枚独立判定：基线 pass ⇄ 候选 skip 必须报翻转，禁当成「没跑到所以不算差」。"""
    gate = _gate()
    base, _ = gate.parse_tap(_tap(["A", "B"]))
    skipped, _ = gate.parse_tap(_tap(["A", "B"], ["pass", "skip"], pass_=1, skipped=1))
    msgs = gate.compare(base, skipped)
    assert len(msgs) == 1 and "判定翻转" in msgs[0] and "B" in msgs[0], msgs
    # 跳过理由后缀必须从用例名里摘干净（否则理由一改就造出「缺枚＋多出」两条假差异）；
    # 而名字本身含 ` # ` 但不是 SKIP/TODO 标记时须原样保留。
    parsed, _ = gate.parse_tap(_tap(["A", "B 用例"], ["pass", "skip"], pass_=1, skipped=1))
    assert "B 用例" in parsed, parsed
    marked, _ = gate.parse_tap(_tap(["A", "B # 备注里带井号"]))
    assert "B # 备注里带井号" in marked, marked


# ── 4. 载体接线：闸确实经那枚旋钮发腿 ─────────────────────────


def test_gate_drives_candidate_leg_via_env():
    src = _read(TOOL)
    assert 'env["MP_FLUSH_ROUNDS"] = str(rounds)' in src, "候选腿必须经环境变量把轮数交给 harness"
    assert 'env.pop("MP_FLUSH_ROUNDS", None)' in src, "基线腿必须显式摘掉该变量，否则两腿同一档、对拍恒绿"
    assert 'env.pop("DB_DATABASE", None)' in src, "各腿各取新测试库——共库会让两腿互相清数据，差异就不可归因"
    assert 'env["MP_SHARD"] = "1"' in src, "每腿单进程单档：本仓库 TAP 无文件级嵌套，按档跑才是唯一稳的归属姿势"
    assert "run-miniprogram-tests.sh" in src


def test_gate_requires_a_candidate_round():
    """没给候选档就没有对拍对象——CLI 必须拒跑，而不是「基线对自己比」恒绿。"""
    proc = subprocess.run(
        [sys.executable, TOOL, "--files", "tests/miniprogram/page-driven-item.test.js"],
        capture_output=True, text=True, cwd=ROOT,
    )
    assert proc.returncode != 0
    assert "candidate-rounds" in (proc.stderr + proc.stdout)


def test_gate_fails_on_missing_test_file():
    proc = subprocess.run(
        [sys.executable, TOOL, "--files", "tests/miniprogram/nope.test.js", "--candidate-rounds", "1"],
        capture_output=True, text=True, cwd=ROOT,
    )
    assert proc.returncode != 0 and "不存在" in (proc.stderr + proc.stdout)


# ── 第四层：计时判据（§27.5 条 3 的落点）───────────────────────────────
# 存在的理由＝腿墙钟单趟相减不可读。合成腿只喂数字，禁碰真库真档。

def _leg(file_rel, rounds, wall_s, tag=None):
    return {"file": file_rel, "rounds": rounds, "wall_s": wall_s,
            "tag": tag or ("base__x" if rounds is None else "c%s__x" % rounds)}


def test_paired_stats_averages_repeats_and_gives_noise_floor():
    gate = _gate()
    legs = [
        _leg("tests/miniprogram/a.test.js", None, 40.0),
        _leg("tests/miniprogram/a.test.js", 4000, 36.0),
        _leg("tests/miniprogram/a.test.js", 4000, 44.0),
        _leg("tests/miniprogram/a.test.js", 4000, 40.0),
    ]
    st = gate.paired_stats(legs)
    g = st["per_leg_group"][0]
    assert g["mean_s"] == 40.0, "三趟均值＝收益的分子，禁取单趟"
    assert g["spread_s"] == 8.0, "极差＝同档同轮数连跑的自身摆动＝纯噪声量级"
    assert g["delta_s"] == 0.0, "均值与基线相等时 Δ 必须是 0，不得报成收益"
    tot = st["totals"]["4000"]
    assert tot["noise_s"] == 8.0 and tot["delta_s"] == 0.0


def test_paired_stats_keeps_baseline_leg_out_of_candidate_groups():
    gate = _gate()
    legs = [_leg("tests/miniprogram/a.test.js", None, 40.0),
            _leg("tests/miniprogram/a.test.js", 4000, 30.0)]
    st = gate.paired_stats(legs)
    assert [g["rounds"] for g in st["per_leg_group"]] == [4000], "基线腿是被减数，不是候选组"


def test_render_paired_prints_the_noise_rule_next_to_the_gain():
    """只出 Δ 不出噪声＝诱导把噪声读成收益，本例钉「两数同屏」。"""
    gate = _gate()
    legs = [_leg("tests/miniprogram/a.test.js", None, 40.0),
            _leg("tests/miniprogram/a.test.js", 4000, 38.0),
            _leg("tests/miniprogram/a.test.js", 4000, 42.0)]
    rows = gate.render_paired(gate.paired_stats(legs))
    body = "\n".join(rows)
    assert "极差" in body and "Δ" in body, "Δ 与噪声地板必须同屏出现"
    assert "必须大于同组极差" in body


def test_paired_from_reads_existing_json_without_running_legs(tmp_path):
    """`--paired-from` 是「不跑腿复打」：喂一份指向不存在档的读数也必须 rc 0——
       一旦它去跑腿，就会先撞 CLI 的文件存在性闸而 rc!=0。"""
    import json
    import subprocess
    data = {
        "baseline_rounds": None,
        "legs": [_leg("tests/miniprogram/ghost.test.js", None, 40.0, tag="base__ghost"),
                 _leg("tests/miniprogram/ghost.test.js", 4000, 35.0, tag="c4000__ghost__1")],
        "divergences": [],
    }
    src = tmp_path / "legs.json"
    src.write_text(json.dumps(data), encoding="utf-8")
    proc = subprocess.run([sys.executable, TOOL, "--paired-from", str(src)],
                          capture_output=True, text=True, cwd=ROOT)
    assert proc.returncode == 0, proc.stderr
    assert "ghost.test.js" in proc.stdout and "极差" in proc.stdout


def test_timing_table_only_prints_when_repeats_cover_noise():
    """repeats=1 时同组极差不存在 ⇒ 计时表禁打印（单趟 Δ 会被读成收益）。"""
    src = _read(TOOL)
    assert "max(1, args.repeats) >= 2" in src, "打印计时表须以「同一候选组跑满两趟」为前置"


# ── 第五层：零改动对照腿＝`--control-rounds` 一等参数（第二十批·疑点④）────────────
# 病灶＝上一批的「零改动对照腿」是靠手动多喂一枚 `--candidate-rounds 5000` 假出来的：
# 语义上它进了候选收益统计（Δ 被当成收益打印），而且全靠调用方记得喂——忘喂这一腿，
# 同组极差不存在时整张计时表就不出，下批极可能把噪声读成收益。本层把腿的**性质**做成
# 代码事实（`leg_kind` 单源）：对照腿不进收益面、判定仍须与基线腿逐枚等值、忘喂时表尾点名。

def test_leg_kind_is_the_single_source_of_leg_nature():
    """腿性质只有 `leg_kind` 一份实现；`ctrl` 必须先于候选前缀认，否则对照腿混进收益。"""
    gate = _gate()
    assert gate.leg_kind("base__a") == "base"
    assert gate.leg_kind("ctrl5000__a__1") == "control", "ctrl 被当成候选＝对照腿的 Δ 会被读成收益"
    assert gate.leg_kind("ctrld__a__1") == "control", "裸 flag（轮数＝在册档）的对照腿也要认得出"
    assert gate.leg_kind("c4000__a__1") == "candidate"


def test_paired_stats_keeps_control_leg_out_of_candidate_gain():
    """同一轮数既当对照又当候选时，两组统计不得互相污染（均值绝不能把两腿混一起）。"""
    gate = _gate()
    legs = [
        _leg("tests/miniprogram/b.test.js", None, 40.0, tag="base__b"),
        _leg("tests/miniprogram/b.test.js", 5000, 50.0, tag="ctrl5000__b__1"),
        _leg("tests/miniprogram/b.test.js", 5000, 30.0, tag="c5000__b__1"),
    ]
    st = gate.paired_stats(legs)
    assert [g["rounds"] for g in st["per_leg_group"]] == [5000]
    assert st["per_leg_group"][0]["mean_s"] == 30.0, "候选组均值混进了对照腿＝收益被对照腿拉走"
    assert st["totals"]["5000"]["cand"] == 30.0
    c = st["control_groups"][0]
    assert c["mean_s"] == 50.0 and c["delta_s"] == 10.0, "对照腿只出噪声面：Δ 是它相对基线腿的摆动"


def test_control_noise_floor_reads_single_trip_delta():
    """对照腿只跑一趟时极差不存在，但它的 |Δ| 本身已是零改动摆动 ⇒ 地板照样读得出。"""
    gate = _gate()
    legs = [
        _leg("tests/miniprogram/a.test.js", None, 40.0, tag="base__a"),
        _leg("tests/miniprogram/a.test.js", 5000, 46.0, tag="ctrl5000__a__1"),
    ]
    st = gate.paired_stats(legs)
    assert st["control_groups"][0]["spread_s"] == 0.0
    assert st["control_noise_s"] == 6.0, "地板取 |Δ| 与极差的较大者：单趟对照腿也够出地板"


def test_control_noise_floor_prefers_spread_over_delta():
    """多趟对照腿＝极差可能大于 Δ，地板须取大者，禁把摆动低估。"""
    gate = _gate()
    legs = [
        _leg("tests/miniprogram/a.test.js", None, 40.0, tag="base__a"),
        _leg("tests/miniprogram/a.test.js", 5000, 40.0, tag="ctrl5000__a__1"),
        _leg("tests/miniprogram/a.test.js", 5000, 52.0, tag="ctrl5000__a__2"),
    ]
    st = gate.paired_stats(legs)
    assert st["control_noise_s"] == 12.0, "同组极差 12 s > |Δ| 6 s ⇒ 地板取 12 s"


def test_no_control_noise_floor_when_control_absent():
    """没喂对照腿就没有地板数（不得凭空造 0.0，否则「地板 0 s」诱导把任意 Δ 读成收益）。"""
    gate = _gate()
    legs = [_leg("tests/miniprogram/a.test.js", None, 40.0, tag="base__a"),
            _leg("tests/miniprogram/a.test.js", 4000, 36.0, tag="c4000__a__1")]
    assert gate.paired_stats(legs)["control_noise_s"] is None


def test_render_paired_prints_control_floor_and_names_its_absence():
    """有对照腿出「对照噪声地板」并写明候选 Δ 不过地板禁报收益；没有则表尾点名缺哪一腿。"""
    gate = _gate()
    with_ctrl = [_leg("t/a.test.js", None, 40.0, tag="base__a"),
                 _leg("t/a.test.js", 5000, 46.0, tag="ctrl5000__a__1"),
                 _leg("t/a.test.js", 4000, 30.0, tag="c4000__a__1")]
    body = "\n".join(gate.render_paired(gate.paired_stats(with_ctrl)))
    assert "对照噪声地板" in body and "零改动对照腿" in body
    assert "禁把该档写成省了几秒" in body, "地板出了数却不约束收益读法＝等于没出"
    without = [_leg("t/a.test.js", None, 40.0, tag="base__a"),
               _leg("t/a.test.js", 4000, 30.0, tag="c4000__a__1"),
               _leg("t/a.test.js", 4000, 34.0, tag="c4000__a__2")]
    body2 = "\n".join(gate.render_paired(gate.paired_stats(without)))
    assert "无零改动对照腿" in body2, "忘喂对照腿时表里必须点名，不能静默只给极差"


def test_control_leg_flips_are_judged_red_like_candidates():
    """对照腿判定翻面＝环境或夹具本身不稳，同样判红（它是「零改动」，翻了就没有任何借口）。"""
    src = _read(TOOL)
    assert "对照腿判定翻面" in src, "对照腿只打表不进 red 清单＝翻面照样 rc 0"
    assert 'leg_kind(l["tag"]) == "control"' in src, "对照腿统计没有按性质取腿"
    assert 'leg_kind(l["tag"]) == "candidate"' in src, (
        "候选腿仍用「不是 base__」反选＝会把对照腿扫进候选组（上一代的假收益形态）")
    assert 'compare(base["results"], reps[0]["results"], who="对照腿")' in src, (
        "对照腿复用候选腿的比对措辞＝报错把零改动的腿说成候选档，归因必错")
    assert 'who: str = "候选"' in src, "compare 的默认口吻必须是候选腿，否则既有判据读数全改口径"


def test_control_rounds_arg_is_first_class():
    """`--control-rounds` 是一等参数：裸 flag 取基线腿那一档（真零改动），显式值按档出腿。"""
    src = _read(TOOL)
    assert '"--control-rounds"' in src
    assert "or [baseline_rounds]" in src, "裸 flag 必须回落到基线腿档，否则『零改动』不成立"
    assert '"control_rounds": control_rounds' in src, "--out JSON 不记对照档＝--paired-from 复放时失去归属"
    assert "control_rounds" in src and "ctrl_tag" in src, "对照腿标签缺失＝会与候选腿标签相撞"


def test_paired_from_replays_control_legs_from_existing_json(tmp_path):
    """`--paired-from` 复放须把对照腿照样分出来（既有读数 JSON 里没有 control_rounds 键也要不炸）。"""
    import json
    data = {
        "baseline_rounds": None,
        "legs": [_leg("tests/miniprogram/ghost.test.js", None, 40.0, tag="base__ghost"),
                 _leg("tests/miniprogram/ghost.test.js", 5000, 47.0, tag="ctrl5000__ghost__1"),
                 _leg("tests/miniprogram/ghost.test.js", 4000, 33.0, tag="c4000__ghost__1")],
        "divergences": [],
    }
    src = tmp_path / "legs.json"
    src.write_text(json.dumps(data), encoding="utf-8")
    proc = subprocess.run([sys.executable, TOOL, "--paired-from", str(src)],
                          capture_output=True, text=True, cwd=ROOT)
    assert proc.returncode == 0, proc.stderr
    assert "对照噪声地板" in proc.stdout and "ghost.test.js" in proc.stdout


def test_gate_names_missing_control_leg_when_timing_table_prints():
    """没对照腿又只跑一趟时，成功尾巴必须点名「报秒数前先补 --control-rounds」。"""
    src = _read(TOOL)
    assert "报「快了几秒」前须补" in src, "忘喂对照腿只在开发时提醒＝报告里照样把噪声写成收益"
