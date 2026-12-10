#!/usr/bin/env python3
"""mp_flush_differential.py — flush 轮数候选的「断言不变」对拍闸（第十六批段③，2026-10-12）

回答一个问题：**把 harness 的 `flush()` 固定轮数从在册档降到候选档，用例判定有没有变？**
审计 §19.7 第 4 条把「轮数语义」列为在册禁动项，§24.7 条 1 给的落地前置＝
「先把『断言不变』做成全量对拍门禁」。本件就是那把闸；它**只判等价，不选轮数**——
轮数候选由调用方以 `--candidate-rounds` 喂进来。

第二面＝**计时判据**（`paired_stats`／`render_paired`：`--repeats>=2` 或有零改动对照腿时随判定表
自动打印，或 `--paired-from <既有 --out JSON>` 不跑腿复打）。它堵死「单趟腿墙相减当收益」这条歧路：
同一档同一轮数连跑 K 趟的极差＝不含任何改动的纯噪声量级，Δ 不压过它就不许说「快了 N 秒」。
噪声地板另有第二条更直的来源＝`--control-rounds`：不给轮数（裸 flag）时它跑的就是在册档原样，
代码与档面都不动，于是它的 Δ 直接是这套计时法的摆动量级，单趟也可读。判据出数，裁数归人（§27.5 条 3 的落点）。

判据（全部 fail-closed，任一条不满足即整体 rc=1）：
  ① 逐档逐文件比「用例名 → 判定」集合：基线腿有的候选腿必须有，且判定同为 pass／同为 fail；
     多出或缺失一枚即红（缺失＝该用例在候选档下根本没跑到，同样是断言面收缩）。
  ② 解析自证：从 TAP 收到的用例判定枚数须等于该腿 `# tests` 聚合行，且 skipped+fail+pass 对得上。
     对不上＝解析漏读（例如仓库日后出现 `describe` 嵌套），当场判红而不是静默少比几枚。
  ③ 抖动检测：`--repeats K` 时同一候选腿连跑 K 趟，K 趟集合须逐枚一致；
     任一趟翻面即判「候选档不稳定」——断言时而成立时而不是，同样不许落地。
  ④ 对照腿判据：`--control-rounds` 的每条腿与基线腿逐枚比集合，翻面即红（判语点名「对照腿判定翻面」）。
     对照腿统计只进 `control_groups`／`control_noise_s`，禁混进候选收益面（腿性质单源＝`leg_kind`）。

用法（node 须在 PATH 里满足 server/package.json 的 engines，本机＝v24）：

    export PATH=/path/to/node/v24/bin:$PATH
    # 小样本：两支档，候选 4000 轮，另跑一趟查抖动，并喂一枚在册档零改动对照腿量噪声地板
    python3 tools/mp_flush_differential.py \
        --files tests/miniprogram/page-driven-item.test.js \
        --files tests/miniprogram/page-driven-workbench.test.js \
        --candidate-rounds 4000 --control-rounds --repeats 2

    python3 tools/mp_flush_differential.py --all --candidate-rounds 4500 3500 --control-rounds 5000 --jobs 8

`--all` 取 `tests/miniprogram/*.test.js` 全集。每支档单独起一次 runner（一腿一 TAP 流），
因为本仓库的 TAP 是扁平的、没有文件级嵌套（见 scripts/run-miniprogram-tests.sh 头部对两条
已证伪通路的说明），按档跑才是唯一稳的归属姿势。`--jobs>1` 时各腿各取新的 test_japa_* 库
（runner 自己在 DB_DATABASE 未设时分配），互不共库。
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

REPO_ROOT = Path(__file__).resolve().parent.parent
TAP_RESULT_RE = re.compile(r"^(not ok|ok)\s+\d+\s+-\s+(.*?)\s*(?:#\s*(SKIP|TODO)\b.*)?$")
TAP_AGG_RE = re.compile(r"^#\s+(tests|pass|fail|skipped|todo|duration_ms)\s+(\d+)\s*$")


class ParseError(Exception):
    """TAP 读不通／聚合对不上——判红用，绝不当「没差异」放过。"""


def parse_tap(text: str) -> tuple[dict[str, str], dict[str, str]]:
    """扁平 TAP → （用例名 → 判定，聚合读数）。判定取 `pass`／`fail`／`skip`。

    同名用例按出现次序编号（`名字#2`），禁把两枚同名判成一枚——本仓库确有跨档重名的用例名。
    """
    results: dict[str, str] = {}
    aggs: dict[str, str] = {}
    seen: dict[str, int] = {}
    for raw in text.splitlines():
        line = raw.strip()
        m = TAP_AGG_RE.match(line)
        if m:
            aggs[m.group(1)] = m.group(2)
            continue
        m = TAP_RESULT_RE.match(line)
        if not m:
            continue
        marker, name, flag = m.group(1), m.group(2).strip(), m.group(3)
        # 真实形态（现查于 server/tmp/mp-shard-*.log）：跳过＝`ok N - 名 # SKIP 理由`，
        # 未实现＝`not ok N - 名 # TODO 理由`。名字里的 ` # SKIP` 必须摘掉再比，
        # 否则理由文案一改就把等价腿判成「缺枚＋多出枚」两条假差异。
        if flag == "SKIP":
            status = "skip"
        elif flag == "TODO":
            status = "todo"
        else:
            status = "fail" if marker == "not ok" else "pass"
        seen[name] = seen.get(name, 0) + 1
        key = name if seen[name] == 1 else f"{name}#{seen[name]}"
        if key in results:
            raise ParseError(f"TAP 用例键重复：{key}")
        results[key] = status
    if "tests" not in aggs:
        raise ParseError("TAP 里没有 `# tests` 聚合行——该腿多半在起跑前就崩了")
    if len(results) != int(aggs["tests"]):
        raise ParseError(
            f"解析枚数 {len(results)} ≠ TAP 聚合 `# tests` {aggs['tests']}："
            "解析面与聚合面分叉（禁按少读的那几枚判等价）"
        )
    npass = sum(1 for v in results.values() if v == "pass")
    nfail = sum(1 for v in results.values() if v == "fail")
    nskip = sum(1 for v in results.values() if v == "skip")
    ntodo = sum(1 for v in results.values() if v == "todo")
    for field, got in (("pass", npass), ("fail", nfail), ("skipped", nskip), ("todo", ntodo)):
        want = int(aggs.get(field, "0"))
        if want != got:
            raise ParseError(
                f"聚合 {field} 对不上：TAP={want} 解析={got}（总枚数={len(results)}）"
            )
    return results, aggs


def compare(baseline: dict[str, str], candidate: dict[str, str], who: str = "候选") -> list[str]:
    """两条腿的判定集合差异清单；空清单＝断言不变。

    `who`＝被检那条腿的性质名（候选／对照腿）。零改动对照腿复用了同一把比对，若不改口，
    报错会把它写成「候选」——那是假陈述（它不含任何改动），判读时会把环境抖动归因给轮数档。
    """
    msgs: list[str] = []
    for key, want in baseline.items():
        got = candidate.get(key)
        if got is None:
            msgs.append(f"{who}腿缺用例「{key}」（基线判定={want}）")
        elif got != want:
            msgs.append(f"判定翻转「{key}」：基线 {want} → {who} {got}")
    for key, got in candidate.items():
        if key not in baseline:
            msgs.append(f"{who}腿多出用例「{key}」（判定={got}，基线无此枚）")
    return msgs


def leg_kind(tag: object) -> str:
    """按腿标签认腿的性质：`base__`＝基线腿，`ctrl`＝零改动对照腿，其余＝候选腿。

    判序固定＝先 base、再 ctrl。`ctrl` 必须先于候选前缀 `c` 认，否则 `ctrl4000__…`
    会被当成候选腿混进收益统计——对照腿的全部意义就是当噪声地板，进收益即反向失真。
    """
    t = str(tag or "")
    if t.startswith("base__"):
        return "base"
    if t.startswith("ctrl"):
        return "control"
    return "candidate"


def paired_stats(legs: list[dict]) -> dict:
    """同窗交错腿的**计时**读数（纯函数，只吃腿记录，不跑腿）。

    存在的理由＝§27.5 条 3 在册的「单腿计时判据」：判定集合对拍只回答「断言变没变」，
    不回答「到底快了几秒」。而腿墙钟在没有噪声地板对照时读不得——同一档同一轮数连跑几趟
    本身就有几十秒量级的摆动（并发争用、模板克隆、磁盘），拿单趟相减当收益会把噪声报成成果。
    本函数因此按「同档多趟取均值 ＋ 同组极差当噪声」出数，禁只比单趟。

    腿分三种性质（`leg_kind` 单源），统计各归各：
      · 基线腿＝未设 `MP_FLUSH_ROUNDS`，只作被减数，不进任何组；
      · 候选腿＝改了在册档的那档，进 `per_leg_group` 与 `totals`（收益面）；
      · 零改动对照腿＝轮数与基线腿相同、代码与在册档都不动，进 `control_groups`
        （噪声面）。它的 Δ 不含任何改动，所以它就是这套计时法自身的摆动量级。

    每组（kind, file, rounds）出：mean／min／max／spread(=max-min)／delta(=mean − 该档基线腿墙钟)。
    """
    buckets: dict[tuple[str, str, int | None], list[float]] = {}
    for l in legs:
        buckets.setdefault((leg_kind(l["tag"]), l["file"], l["rounds"]), []).append(float(l["wall_s"]))

    base_of = {l["file"]: float(l["wall_s"]) for l in legs if leg_kind(l["tag"]) == "base"}

    def rows_for(kind: str) -> list[dict]:
        out: list[dict] = []
        for (k, f, r), walls in buckets.items():
            if k != kind:
                continue
            mean = sum(walls) / len(walls)
            out.append({
                "file": f,
                "rounds": r,
                "n": len(walls),
                "mean_s": round(mean, 1),
                "min_s": round(min(walls), 1),
                "max_s": round(max(walls), 1),
                "spread_s": round(max(walls) - min(walls), 1),
                "base_s": round(base_of[f], 1) if f in base_of else None,
                "delta_s": round(mean - base_of[f], 1) if f in base_of else None,
            })
        out.sort(key=lambda d: (d["rounds"] if d["rounds"] is not None else -1,
                                d["delta_s"] if d["delta_s"] is not None else 0.0))
        return out

    out = rows_for("candidate")
    ctrl = rows_for("control")

    # 对照腿的噪声地板＝每枚 |Δ| 与同组极差取大者的均值。极差只在连跑两趟以上存在，
    # 而单趟对照腿的 |Δ| 本身就已是零改动摆动，因此两式取大＝趟数多少都读得出地板。
    control_noise_s: float | None = None
    if ctrl:
        mags = []
        for d in ctrl:
            cand = [d["spread_s"]]
            if d["delta_s"] is not None:
                cand.append(abs(d["delta_s"]))
            mags.append(max(cand))
        control_noise_s = round(sum(mags) / len(mags), 1)

    totals: dict[str, dict[str, float]] = {}
    for d in out:
        if d["base_s"] is None:
            continue
        t = totals.setdefault(str(d["rounds"]), {"base": 0.0, "cand": 0.0, "spread": 0.0, "n": 0})
        t["base"] += d["base_s"]
        t["cand"] += d["mean_s"]
        t["spread"] += d["spread_s"]
        t["n"] += 1
    for v in totals.values():
        v["delta_s"] = round(v["cand"] - v["base"], 1)
        v["pct"] = round(100.0 * (v["cand"] - v["base"]) / v["base"], 1) if v["base"] else 0.0
        v["noise_s"] = round(v["spread"] / v["n"], 1) if v["n"] else 0.0
    return {"per_leg_group": out, "totals": totals, "control_groups": ctrl,
            "control_noise_s": control_noise_s}


def render_paired(stats: dict, baseline_rounds: int | None = None) -> list[str]:
    """把 `paired_stats` 打成直白秒数表（一句一个事实，禁派生成「枚/请求」一类单位）。"""
    rows: list[str] = []
    rows.append("═" * 78)
    rows.append("同窗交错腿计时（只读秒数，不判等价）· 基线腿轮数=%s" % fmt_rounds(baseline_rounds))
    rows.append("═" * 78)
    rows.append("%-46s %6s %7s %7s %8s %8s" % ("档", "轮数", "基线s", "候选均值s", "Δs", "同组极差s"))
    for d in stats["per_leg_group"]:
        rows.append("%-46s %6s %7s %9.1f %+8.1f %8.1f" % (
            str(d["file"]).replace("tests/miniprogram/", ""),
            d["rounds"], d["base_s"] if d["base_s"] is not None else "-",
            d["mean_s"], d["delta_s"] if d["delta_s"] is not None else 0.0, d["spread_s"]))
    rows.append("-" * 78)
    for r, t in sorted(stats["totals"].items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else 0):
        rows.append("轮数 %s 汇总｜基线合计 %.1f s → 候选合计 %.1f s｜Δ %+0.1f s（%.1f%%）"
                    "｜噪声地板＝每档同组极差均值 %.1f s（覆盖 %s 支档）"
                    % (r, t["base"], t["cand"], t["delta_s"], t["pct"], t["noise_s"], int(t["n"])))
    ctrl = stats.get("control_groups") or []
    if ctrl:
        rows.append("-" * 78)
        rows.append("零改动对照腿（轮数＝在册档，代码与档面都不动）· 它的 Δ 只可能是计时法自身的摆动")
        rows.append("%-46s %6s %7s %9s %8s %8s" % ("档", "轮数", "基线s", "对照均值s", "Δs", "同组极差s"))
        for d in ctrl:
            rows.append("%-46s %6s %7s %9.1f %+8.1f %8.1f" % (
                str(d["file"]).replace("tests/miniprogram/", ""),
                fmt_rounds(d["rounds"]), d["base_s"] if d["base_s"] is not None else "-",
                d["mean_s"], d["delta_s"] if d["delta_s"] is not None else 0.0, d["spread_s"]))
        floor = stats.get("control_noise_s")
        rows.append("对照噪声地板＝%.1f s（%s 枚对照腿的 |Δ| 与同组极差取大者均值）"
                    % (floor if floor is not None else 0.0, len(ctrl)))
        rows.append("读法：候选 Δ 小于对照噪声地板＝读不出收益，只能记「落在噪声内」；禁把该档写成省了几秒。")
    else:
        rows.append("（无零改动对照腿：`--control-rounds` 未喂，噪声地板只剩同组极差，"
                    "候选组不足两趟时禁把 Δ 读成收益。）")
    rows.append("读法：Δ 的绝对值必须大于同组极差均值才叫真的变快／变慢；否则该档读数落在噪声里。")
    rows.append("      极差来自同一档同一轮数连跑多趟，因此它不含任何改动，是纯噪声的量级。")
    return rows


def run_leg(file_rel: str, rounds: int | None, log_dir: Path, leg_tag: str) -> dict:
    """跑一腿：单支档 + 可选 `MP_FLUSH_ROUNDS`，返回（判定集合、聚合、墙钟）。"""
    env = dict(os.environ)
    env["MP_SHARD"] = "1"
    env.pop("DB_DATABASE", None)  # 各腿各取新库，禁与同机其它会话／并行腿共库
    env.pop("MP_SKIP_CLONE", None)
    if rounds is None:
        env.pop("MP_FLUSH_ROUNDS", None)
    else:
        env["MP_FLUSH_ROUNDS"] = str(rounds)
    log_path = log_dir / f"{leg_tag}.log"
    env["_REG_LOG_PATH"] = str(log_path)
    t0 = time.monotonic()
    proc = subprocess.run(
        ["bash", str(REPO_ROOT / "scripts" / "run-miniprogram-tests.sh"), file_rel],
        cwd=REPO_ROOT, env=env, capture_output=True, text=True,
        encoding="utf-8", errors="replace",
    )
    wall = round(time.monotonic() - t0, 3)
    text = proc.stdout
    if not text.strip():
        try:
            text = log_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            pass
    results, aggs = parse_tap(text)
    return {
        "tag": leg_tag,
        "file": file_rel,
        "rounds": rounds,
        "rc": proc.returncode,
        "wall_s": wall,
        "results": results,
        "aggregates": aggs,
        "log": str(log_path),
    }


def fmt_rounds(rounds: int | None) -> str:
    return "缺省(取 harness.js 在册档)" if rounds is None else str(rounds)


def main() -> int:
    ap = argparse.ArgumentParser(description="flush 轮数候选的断言不变对拍闸")
    # required=False 的唯一理由＝`--paired-from` 那条腿不跑腿、没有档可给；
    # 「没有参与对拍的测试档」那道闸仍在下面，禁把「缺 --files」当成合法输入。
    src = ap.add_mutually_exclusive_group(required=False)
    src.add_argument("--files", action="append", default=[], metavar="PATH",
                     help="参与对拍的测试档，可重复")
    src.add_argument("--all", action="store_true",
                     help="取 tests/miniprogram/*.test.js 全集（耗时长，按 --jobs 并发）")
    ap.add_argument("--candidate-rounds", type=int, nargs="+", default=[], metavar="N",
                    help="候选轮数档（可一次给多枚），与基线腿（未设 MP_FLUSH_ROUNDS）逐档对拍")
    ap.add_argument("--baseline-rounds", type=int, default=None, metavar="N",
                    help="显式指定基线腿轮数（缺省＝未设环境变量，即在 harness.js 的在册档）")
    ap.add_argument("--control-rounds", type=int, nargs="*", default=None, metavar="N",
                    help="零改动对照腿轮数档（可给多枚）。裸 flag＝取基线腿那一档，即在册档原样重跑，"
                         "量的是计时法自身的摆动；对照腿不进候选收益统计，判定必须与基线腿逐枚等值")
    ap.add_argument("--repeats", type=int, default=1, metavar="K",
                    help="每个候选档连跑 K 趟查抖动，K 趟集合须逐枚一致")
    ap.add_argument("--jobs", type=int, default=1, metavar="J",
                    help="并发腿数（每腿独立测试库，>1 时禁共库）")
    ap.add_argument("--out", metavar="PATH", help="把逐腿读数写成 JSON，供报告引用")
    ap.add_argument("--paired-from", metavar="PATH",
                    help="不跑腿，只读既有 `--out` JSON 打「同窗交错腿计时」表（§27.5 条 3 的判据面）")
    args = ap.parse_args()

    if args.paired_from:
        data = json.loads(Path(args.paired_from).read_text(encoding="utf-8"))
        print("\n".join(render_paired(paired_stats(data["legs"]), data.get("baseline_rounds"))))
        return 0

    files = list(args.files)
    if args.all:
        files = sorted(str(p.relative_to(REPO_ROOT)) for p in (REPO_ROOT / "tests" / "miniprogram").glob("*.test.js"))
    if not files:
        ap.error("没有参与对拍的测试档")
    for f in files:
        if not (REPO_ROOT / f).is_file():
            ap.error(f"测试档不存在：{f}")

    candidates = list(args.candidate_rounds)
    if not candidates:
        ap.error("至少要一枚 --candidate-rounds（对拍的对象就是候选档）")
    bad = [n for n in candidates if n <= 0] + ([args.baseline_rounds] if args.baseline_rounds and args.baseline_rounds <= 0 else [])
    if bad:
        ap.error(f"轮数须为正整数：{bad}")

    baseline_rounds = args.baseline_rounds
    # `--control-rounds` 给空（裸 flag）＝要一枚「跟基线腿同档」的对照腿＝在册档原样重跑，
    # 这是真零改动；显式给轮数则按给的档出对照腿（用于「同一档换趟数」的抖动量级）。
    control_rounds: list[int | None] = []
    if args.control_rounds is not None:
        control_rounds = list(args.control_rounds) or [baseline_rounds]
    bad_ctrl = [n for n in control_rounds if n is not None and n <= 0]
    if bad_ctrl:
        ap.error(f"轮数须为正整数：{bad_ctrl}")

    log_dir = REPO_ROOT / "scripts" / "tmp" / "mp_flush_diff"
    log_dir.mkdir(parents=True, exist_ok=True)
    for stale in log_dir.glob("*.log"):
        stale.unlink()

    legs: list[dict] = []
    jobs = max(1, args.jobs)

    def spec_to_task(spec):
        file_rel, rounds, tag = spec
        return run_leg(file_rel, rounds, log_dir, tag)

    def ctrl_tag(rounds: int | None, base_slug: str, k: int) -> str:
        return f"ctrl{'d' if rounds is None else rounds}__{base_slug}__{k}"

    tasks: list[tuple[str, int | None, str]] = []
    slug = lambda i: i.replace("/", "_").replace(".test.js", "")  # noqa: E731
    for f in files:
        tasks.append((f, baseline_rounds, f"base__{slug(f)}"))
        for r in control_rounds:
            for k in range(max(1, args.repeats)):
                tasks.append((f, r, ctrl_tag(r, slug(f), k + 1)))
        for r in candidates:
            for k in range(max(1, args.repeats)):
                tasks.append((f, r, f"c{r}__{slug(f)}__{k + 1}"))

    t0 = time.monotonic()
    if jobs == 1:
        for t in tasks:
            legs.append(spec_to_task(t))
    else:
        with concurrent.futures.ThreadPoolExecutor(max_workers=jobs) as pool:
            for leg in pool.map(spec_to_task, tasks):
                legs.append(leg)

    base_of = {l["file"]: l for l in legs if leg_kind(l["tag"]) == "base"}
    print("═" * 78)
    print(f"flush 断言不变对拍 · 档 {len(files)} 支 · 基线腿轮数={fmt_rounds(baseline_rounds)} "
          f"· 候选档={candidates} · 对照档={[fmt_rounds(r) for r in control_rounds]} "
          f"· repeats={max(1, args.repeats)} · jobs={jobs}")
    print(f"腿数={len(legs)} · 合计墙钟={round(time.monotonic() - t0, 1)}s（并发时是腿重叠后的总窗）")
    print("═" * 78)

    red: list[str] = []
    rows: list[str] = []
    for f in files:
        base = base_of[f]
        if base["rc"] != 0:
            rows.append(f"  {f}  基线腿 rc={base['rc']}（{len(base['results'])} 枚判定）")
        for r in control_rounds:
            reps = [l for l in legs
                    if l["file"] == f and l["rounds"] == r and leg_kind(l["tag"]) == "control"]
            if not reps:
                red.append(f"{f}：对照 {fmt_rounds(r)} 腿缺失")
                continue
            msgs = compare(base["results"], reps[0]["results"], who="对照腿")
            for k in range(1, len(reps)):
                msgs += compare(reps[0]["results"], reps[k]["results"], who="对照腿")
            delta = round(reps[0]["wall_s"] - base["wall_s"], 1)
            verdict = "✅ 与基线腿逐枚等值" if not msgs else f"❌ {len(msgs)} 处差异"
            rows.append(
                f"  {f:<58} 对照 {fmt_rounds(r):>18} · {verdict} · 腿墙 {reps[0]['wall_s']}s（基线 {base['wall_s']}s，Δ{delta:+}s）"
            )
            for m in msgs[:8]:
                rows.append(f"      · 对照腿判定翻面：{m}")
            red += [f"[{f} / 对照 {fmt_rounds(r)}] 对照腿判定翻面：{m}" for m in msgs]
        for r in candidates:
            reps = [l for l in legs
                    if l["file"] == f and l["rounds"] == r and leg_kind(l["tag"]) == "candidate"]
            if not reps:
                red.append(f"{f}：候选 {r} 腿缺失")
                continue
            msgs = compare(base["results"], reps[0]["results"])
            for k in range(1, len(reps)):
                msgs += compare(reps[0]["results"], reps[k]["results"])
            delta = round(reps[0]["wall_s"] - base["wall_s"], 1)
            verdict = "✅ 断言不变" if not msgs else f"❌ {len(msgs)} 处差异"
            rows.append(
                f"  {f:<58} 候选 {r:>5} 轮 · {verdict} · 腿墙 {reps[0]['wall_s']}s（基线 {base['wall_s']}s，Δ{delta:+}s）"
            )
            for m in msgs[:12]:
                rows.append(f"      · {m}")
            if len(msgs) > 12:
                rows.append(f"      ·（另有 {len(msgs) - 12} 处同类差异）")
            red += [f"[{f} / 候选 {r}] {m}" for m in msgs]

    print("\n".join(rows))
    if max(1, args.repeats) >= 2 or control_rounds:
        # 两趟以上才有「同组极差」，此时计时表才读得出口（单趟的 Δ 无法与噪声区分，禁打印成收益）。
        # 例外＝有零改动对照腿：它的 Δ 本身就不含任何改动，单趟也已量出噪声地板。
        print("\n".join(render_paired(paired_stats(legs), baseline_rounds)))
    if args.out:
        Path(args.out).write_text(json.dumps({
            "baseline_rounds": baseline_rounds,
            "candidates": candidates,
            "control_rounds": control_rounds,
            "repeats": max(1, args.repeats),
            "legs": [{**l, "results": l["results"]} for l in legs],
            "divergences": red,
        }, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"逐腿读数 → {args.out}")

    if red:
        print(f"\n❌ 对拍判红：{len(red)} 处差异——本档不得落地（§19.7 第 4 条前置未满足）。"
              "对照腿翻面＝零改动的腿都不稳，与轮数无关，同样不许把候选档读成已验证。")
        return 1
    print("\n✅ 全档断言不变：候选档在集合层面与基线腿逐枚等值。")
    print("   注意：本闸只证「判定集合不变」，不证时序稳定；落地前仍须 `--repeats` 覆盖到"
          "足以抓到抖动的趟数，并按 §19.7 走受控层审批。")
    if not control_rounds:
        print("   计时缺零改动对照腿：报「快了几秒」前须补 `--control-rounds`（裸 flag＝在册档重跑一趟），"
              "否则 Δ 无法与计时法自身摆动区分（§27.5 条 3）。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
