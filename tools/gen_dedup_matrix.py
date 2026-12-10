#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""覆盖去重矩阵生成器 + 校验器（ARCH-02，2026-08-26 建）。

职责：把「每 action 契约权威文件恰 1 个」与「冗余契约副本只减不增」变成机器可校验。
  - SSOT：canon.d/test-dedup.yaml（entries: action → contract 权威文件 + 可选 page_op/flow/render 层）
  - 生成：扫描 tests/miniprogram/coverage-*.test.js 的 call('action')，自动生成/校验 entries
  - 人读视图：docs/testing/覆盖去重矩阵.md（照 gen_rbac_matrix.py 模式）
  - 出账通道：`--write-docs` 一次写 docs/testing/覆盖去重矩阵.md + docs/testing/跨轨双钉对账单.md
    （canon_orchestrator --all 归口用的就是这条；`--generate` 会连 SSOT yaml 一起回写，禁用于归口）
  - 守卫消费：tests/test_dedup_family.py 段 A（① 权威层存在性 ② 唯一性 ③ 冗余 ratchet）

口径（与 ARCH-16 守卫同族）：注释剥离复用 gen_coverage_matrix._strip_comments，
action 提取 = call/route/runOps('action') 精确 quoted token。
"""
import os
import re
import sys
from collections import defaultdict

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import gen_coverage_matrix as g  # noqa: E402

DEDUP_YAML = os.path.join(ROOT, "canon.d", "test-dedup.yaml")
MATRIX_MD = os.path.join(ROOT, "docs", "testing", "覆盖去重矩阵.md")
CROSS_TRACK_MD = os.path.join(ROOT, "docs", "testing", "跨轨双钉对账单.md")
COVERAGE_DIR = os.path.join(ROOT, "tests", "miniprogram")
# Japa 轨（R3甲 纳入同一 key 面）：server/tests/*.spec.ts
JAPA_DIR = os.path.join(ROOT, "server", "tests")

ACTION_RE = re.compile(r"\b(?:call|route|runOps)\(\s*['\"]([a-zA-Z][a-zA-Z0-9_.]*)['\"]")

# Japa 侧的调用形态是 `api(token, 'x.y', data)`——action 是**第二个**实参，故先跳过首参再取
# 首个带点的引号串（action 名恒含 '.'，天然排除 `'Bearer …'`／`'x-api-key'` 这类首参字面量误捕）。
JAPA_ACTION_RE = re.compile(
    r"\b(?:api|call|route|runOps)\(\s*[^'\"()]*?['\"]([a-z][a-zA-Z0-9_]*\.[a-zA-Z0-9_.]*)['\"]"
)


# 契约文件 = coverage-*.test.js（coverage-full-* 与 coverage-<domain> 都是契约层）
def _coverage_files():
    out = []
    for fn in sorted(os.listdir(COVERAGE_DIR)):
        if fn.startswith("coverage-") and fn.endswith(".test.js"):
            out.append(fn)
    return out


def scan():
    """{action: {file: stest_count}}（call 出现次数近似 stest 覆盖度）。"""
    action_files = defaultdict(lambda: defaultdict(int))
    for fn in _coverage_files():
        text = g._strip_comments(open(os.path.join(COVERAGE_DIR, fn), encoding="utf-8").read())
        for a in ACTION_RE.findall(text):
            action_files[a][fn] += 1
    return action_files


def _japa_files():
    return [fn for fn in sorted(os.listdir(JAPA_DIR)) if fn.endswith(".spec.ts")]


def scan_japa():
    """Japa 轨：{action: {spec 文件: 调用位点数}}（口径同 MP 侧 scan()，注释先剥）。"""
    action_files = defaultdict(lambda: defaultdict(int))
    for fn in _japa_files():
        text = g._strip_comments(open(os.path.join(JAPA_DIR, fn), encoding="utf-8").read())
        for a in JAPA_ACTION_RE.findall(text):
            action_files[a][fn] += 1
    return action_files


def cross_track(mp=None, japa=None):
    """跨轨对账：返回 (rows, stats)。rows[action] = MP 权威文件／MP 位点／Japa 文件数／Japa 位点。

    只收「两轨同钉」的 action——R3甲 的账本是给下一刀用的，不是全量清单。

    `japa_spec_files` 从**已扫出的 `japa` 面**推导（第七批甲）：旧实现为算这一个数，把
    `server/tests/*.spec.ts` 整轨**再读一遍再剥一遍注释**（现查该腿 101ms／单次 cross_track
    255ms＝39%），而 `scan_japa()` 刚刚逐文件做过同一件事并按 action 记下了命中文件。
    两种口径等价：`scan_japa` 只在 `JAPA_ACTION_RE` 命中时才把文件名写进 `action_files[a][fn]`
    ⇒ 「出现在 japa 面里的文件名集合」＝「剥注释后正则命中的文件集合」（现查同为 112，
    等价性取证见效率审计台账 §十六 丙）。
    副作用（是修好不是改坏）：调用方显式传入 `japa` 时，该数随传入语料计，不再偷偷重读磁盘。
    """
    mp = scan() if mp is None else mp
    japa = scan_japa() if japa is None else japa
    data = load_yaml()
    entries = {e["key"]: e for e in (data or {}).get("dedup", {}).get("entries") or []}
    rows = {}
    for action in sorted(set(mp) & set(japa)):
        mp_counts = mp[action]
        rows[action] = {
            "contract": (entries.get(action) or {}).get("contract", "—"),
            "mp_sites": sum(mp_counts.values()),
            "mp_files": len(mp_counts),
            "japa_sites": sum(japa[action].values()),
            "japa_files": len(japa[action]),
            "japa_specs": sorted(japa[action]),
        }
    stats = {
        "mp_actions": len(mp),
        "japa_actions": len(japa),
        "japa_sites": sum(sum(v.values()) for v in japa.values()),
        "japa_spec_files": len({fn for counts in japa.values() for fn in counts}),
        "double_pinned": len(rows),
    }
    return rows, stats


def render_cross_track_md(rows, stats, cap):
    ratio = (100.0 * stats["double_pinned"] / stats["japa_actions"]) if stats["japa_actions"] else 0.0
    lines = [
        "# 跨轨双钉对账单（R3甲，机器生成 · 禁手改）",
        "",
        "> 由 `python tools/gen_dedup_matrix.py --cross-track` 生成；SSOT 数据在",
        "> `canon.d/test-dedup.yaml::dedup.cross_track`（上限棘轮 + 扫描面下限）。",
        "> 守卫：`tests/test_dedup_family.py`（段 B）。",
        "",
        "## 现查",
        "",
        "- Japa 轨驱动 action：%d（调用位点 %d，其中 %d 个 spec 文件含后端调用）" % (
            stats["japa_actions"], stats["japa_sites"], stats["japa_spec_files"]),
        "- MP 契约层（coverage-*.test.js）action：%d" % stats["mp_actions"],
        "- **两轨同钉（双钉）：%d 个，占 Japa 侧 %.0f%%**（棘轮上限 %d，只降不升）" % (
            stats["double_pinned"], ratio, cap),
        "",
        "## 这三件事本账**不**证明",
        "",
        "- **不证明哪边断言更强**：位点数≠断言强度，一腿可能只 `assert.ok(res)`，另一腿钉状态机。",
        "  删任何一腿的前置是**变异实验**（改后端行为看另一腿是否变红），须 load<5 干净窗口",
        "  逐例对拍（与待办 #8 分片↔串行对拍、#13 MP 侧改名运行时验证同窗口）。",
        "- **不证明 MP 轨内部可砍**：§5 B-5 已逐条对盘，机器报的同形多为「同形不同义」。",
        "- **不自动放过新增**：新增双钉会顶破上限 ⇒ 本账红，出路只有两条（写清理由并上调上限，",
        "  或把新用例只写在一轨）。",
        "",
        "## 逐条对账（双钉 action）",
        "",
        "| action | MP 权威契约文件 | MP 位点 | Japa 位点 | Japa spec 文件 | 位点较多侧（≠断言强度） |",
        "|---|---|---|---|---|---|",
    ]
    for action in sorted(rows):
        r = rows[action]
        stronger = "MP" if r["mp_sites"] > r["japa_sites"] else ("Japa" if r["japa_sites"] > r["mp_sites"] else "持平")
        specs = "、".join(s.removesuffix(".spec.ts") for s in r["japa_specs"])
        lines.append("| %s | %s | %d | %d | %s | %s |" % (
            action, r["contract"], r["mp_sites"], r["japa_sites"], specs, stronger))
    lines += [
        "",
        "## 统计",
        "",
        "- 双钉 action 数：%d（上限 %d）" % (stats["double_pinned"], cap),
        "- Japa 侧总位点：%d；MP 侧 action 数：%d" % (stats["japa_sites"], stats["mp_actions"]),
        "- 下压口径：删一腿须配变异证明（见上节），不是「看起来重复」就删。",
    ]
    return "\n".join(lines) + "\n"


def pick_authority(file_counts):
    """确定性选权威文件：
    优先 coverage-<domain>（非 coverage-full-*，ARCH-01 重组后的权威域文件）；
    否则选 call 覆盖次数最多者（更全），平局按文件名 lexicographic。
    """
    domain_files = [f for f in file_counts if not f.startswith("coverage-full-")]
    if domain_files:
        return sorted(domain_files)[0]
    return sorted(file_counts.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]


def generate_entries():
    """从当前状态自动生成 entries（初始 SSOT 来源）。"""
    action_files = scan()
    entries = []
    for action in sorted(action_files):
        counts = action_files[action]
        entries.append({"key": action, "contract": pick_authority(counts)})
    return entries


def load_yaml():
    import yaml
    if not os.path.exists(DEDUP_YAML):
        return None
    with open(DEDUP_YAML, encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def check():
    """校验 yaml entries 与当前状态一致 + 计算冗余。返回 (ok, violations, redundancy, redundancy_total)。"""
    import yaml
    data = load_yaml()
    violations = []
    if data is None:
        return False, ["canon.d/test-dedup.yaml 缺失（先 --generate）"], {}, 0
    entries = data.get("dedup", {}).get("entries") or []
    by_key = {e["key"]: e for e in entries}
    action_files = scan()
    # ① ② 每条 action 的权威文件存在且唯一
    for action in sorted(action_files):
        e = by_key.get(action)
        if not e:
            violations.append("action %s 未登记去重矩阵（权威层缺失）" % action)
            continue
        contract = e.get("contract")
        if not isinstance(contract, str) or not contract:
            violations.append("action %s 权威文件缺失/非法" % action)
            continue
        counts = action_files[action]
        if contract not in counts:
            violations.append("action %s 权威文件 %s 不含该 action（存在性失败）" % (action, contract))
    # 反向：登记了但当前不存在的 action（幽灵条目）
    current = set(action_files)
    for key in sorted(set(by_key) - current):
        violations.append("矩阵登记 action %s 已不在 coverage 文件（幽灵条目）" % key)
    # 冗余：非权威契约文件里也 call 该 action 的文件数（同一文件多 call 计 1）
    redundancy = {}
    total = 0
    for action, counts in action_files.items():
        e = by_key.get(action)
        if not e:
            continue
        others = {f: c for f, c in counts.items() if f != e.get("contract")}
        if others:
            n = len(others)
            redundancy[action] = n
            total += n
    return (not violations), violations, redundancy, total


_MD_ROW_RE = re.compile(r"^\| ([a-z][\w.]*) \| (.+?) \| (\d+) \| (\d+) \| (.*) \| (MP|Japa|持平) \|$")


def parse_cross_track_md(text):
    """把人读对账单的逐条表解析回 {action: (mp_sites, japa_sites)}（账本陈旧检测用）。"""
    rows = {}
    for line in text.split("\n"):
        m = _MD_ROW_RE.match(line.strip())
        if m:
            rows[m.group(1)] = (int(m.group(3)), int(m.group(4)))
    return rows


def cross_track_config():
    """canon.d/test-dedup.yaml::dedup.cross_track（缺段即报错——账本不能靠「没登记」逃逸）。"""
    data = load_yaml()
    node = (data or {}).get("dedup", {}).get("cross_track")
    if not isinstance(node, dict):
        return None
    return node


def evaluate_cross_track(stats, cap, floors):
    """跨轨棘轮判定的纯函数（供守卫的守卫喂合成 stats/上限，防空壳）。"""
    violations = []
    if not isinstance(cap, int) or cap < 0:
        violations.append("dedup.cross_track.max_double_pinned_actions 必须非负整数，现为 %r" % (cap,))
    else:
        cur = stats["double_pinned"]
        if cur > cap:
            violations.append(
                "跨轨双钉棘轮失守：现查 %d > 上限 %d（新增双钉要么只写一轨，要么显式上调上限并附理由）"
                % (cur, cap))
        elif cur < cap:
            violations.append(
                "跨轨双钉棘轮空转：现查 %d < 上限 %d（已下压却没同步上限/重出账，账本与现状分叉）"
                % (cur, cap))
    for name in ("japa_spec_files", "japa_actions", "mp_actions", "double_pinned"):
        floor = (floors or {}).get(name)
        if isinstance(floor, int) and stats[name] < floor:
            violations.append(
                "扫描面下限跌破：%s 现查 %d < 下限 %d（扫描器或测试目录结构漂移，账本会静默空转）"
                % (name, stats[name], floor))
    return violations


def check_cross_track():
    """跨轨对账校验：上限棘轮（只降不升）+ 扫描面下限（防正则腐化后账本静默空转）。"""
    node = cross_track_config()
    if node is None:
        return False, ["canon.d/test-dedup.yaml 缺 dedup.cross_track 段（先跑 --cross-track 出账）"], {}, {}, 0
    rows, stats = cross_track()
    cap = node.get("max_double_pinned_actions")
    violations = evaluate_cross_track(stats, cap, node.get("floors"))
    return (not violations), violations, rows, stats, cap


def render_markdown(redundancy, redundancy_total, cap):

    action_files = scan()
    data = load_yaml()
    entries = {e["key"]: e for e in (data or {}).get("dedup", {}).get("entries") or []}
    lines = ["# 覆盖去重矩阵（ARCH-02，机器生成 · 禁手改）", "",
             "> 由 `python tools/gen_dedup_matrix.py` 生成；权威层 = 每 action 的契约文件（恰 1 个）。",
             "> 冗余 = 非权威契约文件里也 call 该 action（只减不增；当前总冗余 %d，上限 %d）。" % (redundancy_total, cap), "",
             "| action | 权威契约文件 | 冗余文件数 |", "|---|---|---|"]
    for action in sorted(action_files):
        e = entries.get(action) or {}
        contract = e.get("contract", "—")
        red = redundancy.get(action, 0)
        flag = " ⚠️" if red > 0 else ""
        lines.append("| %s | %s | %d%s |" % (action, contract, red, flag))
    lines += ["", "## 统计", "- 登记 action 数：%d" % len(entries),
              "- 总冗余（非权威副本文件数）：%d" % redundancy_total,
              "- ratchet 上限：%d（只减不增，ARCH-01 域迁移应下压）" % cap]
    return "\n".join(lines) + "\n"


def write_docs():
    """写两份人读视图（覆盖去重矩阵 + 跨轨双钉对账单）——canon_orchestrator 归口入口。

    与 `--generate` 的区别：本函数**只写 docs/ 人读视图，不回写 canon.d/test-dedup.yaml**
    （safe_dump 会把该文件的段注释全冲掉；棘轮值/下限属人工审批面）。
    判据失守不由本函数执法：`tests/test_dedup_family.py` 的段 A（权威/唯一/冗余）与段 B（跨轨账本）
    各自比对，故这里无条件出账，保证「跑完 orchestrator 工作树零新改动」这条通用判据成立。
    """
    _, violations, red, total = check()
    cap = (load_yaml() or {}).get("dedup", {}).get("redundancy_ratchet", {}).get("max_redundant_contract_copies", 0)
    with open(MATRIX_MD, "w", encoding="utf-8", newline="\n") as f:
        f.write(render_markdown(red, total, cap))
    rows, stats = cross_track()
    ct_cap = cross_track_config() or {}
    cap_ct = ct_cap.get("max_double_pinned_actions") or stats["double_pinned"]
    with open(CROSS_TRACK_MD, "w", encoding="utf-8", newline="\n") as f:
        f.write(render_cross_track_md(rows, stats, cap_ct))
    print("已生成 %s + %s（MP action %d／总冗余 %d／双钉 %d）" % (
        os.path.relpath(MATRIX_MD, ROOT), os.path.relpath(CROSS_TRACK_MD, ROOT),
        stats["mp_actions"], total, stats["double_pinned"]))
    if violations:
        print("⚠️ 去重矩阵仍有 %d 条违规（由 tests/test_dedup_family.py 段 A 执法，本步不出账失败）"
              % len(violations))
    return 0


def main():
    if "--write-docs" in sys.argv:
        return write_docs()
    if "--generate" in sys.argv:
        import yaml
        entries = generate_entries()
        # 冗余 ratchet 基线 = 当前总冗余（只减不增；ARCH-01 域迁移完成应下压）
        _, _, _, cur_total = check()
        doc = {
            "dedup": {
                "note": "覆盖去重矩阵 SSOT：每 action 的权威契约文件（恰 1 个）+ 冗余副本总上限（只减不增）。"
                        "初始由 gen_dedup_matrix.py --generate 从现有 coverage-*.test.js 扫描生成；"
                        "ARCH-01 按域重组后手工把 authority 指向 coverage-<domain> 并下压 ratchet。"
                        "基线=2026-08-26 首次快照（总冗余 %d，域迁移未完成前含跨域 setup call 冗余）。" % cur_total,
                "expires": "2026-10-26",
                "entries": entries,
                "redundancy_ratchet": {"max_redundant_contract_copies": cur_total},
            }
        }
        with open(DEDUP_YAML, "w", encoding="utf-8", newline="\n") as f:
            yaml.safe_dump(doc, f, allow_unicode=True, sort_keys=False)
        # 生成人读视图
        ok, violations, red, total = check()
        cap = (load_yaml() or {}).get("dedup", {}).get("redundancy_ratchet", {}).get("max_redundant_contract_copies", 0)
        with open(MATRIX_MD, "w", encoding="utf-8", newline="\n") as f:
            f.write(render_markdown(red, total, cap))
        print("已生成 %s（%d entries，ratchet 基线 %d）+ %s" % (DEDUP_YAML, len(entries), cur_total, MATRIX_MD))
        if violations:
            print("⚠️ 当前状态仍有违规：")
            for v in violations[:20]:
                print("  -", v)
        return 0
    if "--cross-track" in sys.argv:
        rows, stats = cross_track()
        node = cross_track_config() or {}
        cap = node.get("max_double_pinned_actions") or stats["double_pinned"]
        with open(CROSS_TRACK_MD, "w", encoding="utf-8", newline="\n") as f:
            f.write(render_cross_track_md(rows, stats, cap))
        print("已生成 %s（双钉 %d／Japa action %d／Japa 位点 %d）" % (
            CROSS_TRACK_MD, stats["double_pinned"], stats["japa_actions"], stats["japa_sites"]))
        if "--snapshot" in sys.argv:
            # 刻意**不**回写 yaml：safe_dump 会把 test-dedup.yaml 的段注释全冲掉。
            # 棘轮值/下限属受控审批面，改动=手改 dedup.cross_track 那几个数字（跑本命令拿现查值）。
            print("现查（供手改 canon.d/test-dedup.yaml::dedup.cross_track）：\n  %s" % (
                ", ".join("%s=%s" % (k, v) for k, v in sorted(stats.items()))))
        return 0
    ok, violations, red, total = check()
    if not ok:
        print("❌ 去重矩阵失守：")
        for v in violations:
            print("  -", v)
        return 1
    ct_ok, ct_violations, _, _, _ = check_cross_track()
    if not ct_ok:
        print("❌ 跨轨对账失守（R3甲）：")
        for v in ct_violations:
            print("  -", v)
        print("  处理：跑 `python tools/gen_dedup_matrix.py --cross-track --snapshot` 重新出账并写回棘轮，"
              "同时同步 docs/testing/跨轨双钉对账单.md 与 tests/test_dedup_family.py。")
        return 1
    cap = (load_yaml() or {}).get("dedup", {}).get("redundancy_ratchet", {}).get("max_redundant_contract_copies", 0)
    if total > cap:
        print("❌ 冗余 ratchet 被突破：当前总冗余 %d > 上限 %d（ARCH-01 域迁移应下压，或显式上调并附理由）" % (total, cap))
        return 1
    print("✅ 去重矩阵通过（action %d；总冗余 %d ≤ 上限 %d）" % (len(red), total, cap))
    return 0


if __name__ == "__main__":
    sys.exit(main())
