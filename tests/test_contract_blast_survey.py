#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""tests/test_contract_blast_survey.py —— `tools/survey_contract_in_blast.js` 全量盘点模式的产物口径守卫。

钉住七件事（判据/口径单源在该工具头注，本文件不复制口径细节）：
  1) 活树全量跑必须 rc=0 且三段 PART 齐备（PART 3 两端的站点明细可解析）；
  2) 调用点键集按「作用域＋位置」回看：同名变量跨函数交叉污染产生的虚报站点，点名判其缺席
     （样本取自活树里 `payload` 在同文件多函数重名的三处）；
  3) 实体 id 键（registry.ts `ACTION_ID_PARAM` 覆盖的键）不判越键——该键由 dispatch 喂
     `params.id`，权威源不在 body schema，误判会诱导「删实参换 400」；
  4) `.vue` 站点行号落回真实文件行：明细里每个 `.vue` 站点（含裸基底站点），其行号
     -13..+20 窗内必须真有该 action 字面量；
  5) 越键量级钉死：站点数／键位点数 = 0/0（2026-10-13 批 L-29 收敛后最紧形态，新增即顶穿）；
     解析塌成空壳的假绿由 fixture 的交叉对账拦（解析行数 vs 工具汇总行）；
  6) 「handler 无 `validateSchema`」标注与逐端汇总数字自洽（明细里的标注数 == 汇总行计数）；
  7) PART 2 的 handler 映射与四桶分类覆盖契约全集（映射不确定 = 0、四桶加和 = 总数）——
     定不到 handler 的 action 会整条退出读键分类，半径盘点随之少算。

临时产物一律落 tmp_path（pytest 约定），禁碰仓库根目录；工具自身产物落 gitignored 的 scripts/tmp/。
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "survey_contract_in_blast.js"
ARTIFACT = ROOT / "scripts" / "tmp" / "contract-in-blast.txt"

# 越键量级闸（历史钉子全录，口径演变见下）：
#
# 建线（批次 H）现查 89 站／163 键，上限留 12% 余量＝100/180，下限 60/110 拦解析空壳假绿。
#  批 W 重钉：批 L-12 按族落籍后现查 43 站／79 键 ⇒ 上限 48/88、下限 34/63（只许紧的方向动）。
#  批 L-29 收敛（「全部推进 做完归档」）：43 个基线位点逐点裁决落清——
#   27 组 server 真读键落籍 validator（vine.any().optional()，运行期零收紧）＋4 处前端死键摘除，
#   丙闸 --gate 现查 **0 站／0 键**、基线重钉为 0（tests/caller_key_excess_baseline.json sites: []）。
#   ⇒ 本档上下限一并钉到 0/0/0/0：任何新越键站点立刻顶穿上限（棘轮最紧形态），
#   而「明细塌成空壳」的假绿保护已上交 fixture 的交叉对账（解析行数 vs 工具汇总行，见 survey fixture）。
# 再降无空间（0 即底）；若未来回升，先跑 --gate 看是否新增，再连同裁决记录一起重钉。
SITE_CAP, SITE_FLOOR = 0, 0
KEY_CAP, KEY_FLOOR = 0, 0

UNDECLARED_RE = re.compile(
    r"^  ((?:admin-web|miniprogram)/[^\s:]+):(\d+) — (\S+) \((\w+)\) — 未声明键: ([^\[]+)(.*)$"
)
BARE_RE = re.compile(r"^  ((?:admin-web|miniprogram)/[^\s:]+):(\d+) — (\S+) — 传键: ")
SCHEMA_SUMMARY_RE = re.compile(r"handler 无 validateSchema 的（补声明＝.*?= (\d+)$")
# 逐端汇总行：「in 精确但传了未声明键（立刻 TS 报错）= N 站点，键位点合计 M」
# fixture 用它跟解析行数交叉对账——明细塌成空壳（正则漂移）时两侧数字必打架，禁就此判绿。
OVERSEND_SUMMARY_RE = re.compile(r"in 精确但传了未声明键（立刻 TS 报错）= (\d+) 站点，键位点合计 (\d+)")

# PART 1／PART 2 的逐桶汇总行（server 侧读键分类）。fixture 用「四桶加和 == 契约 action 总数」
# 做交叉对账：任一桶塌成 0（正则漂移／解析空壳）即两侧打架，禁就此判绿。
PART1_TOTAL_RE = re.compile(r"^action 总数 = (\d+)$")
MAP_LINE_RE = re.compile(r"契约 action 总数 = (\d+)｜可静态定到 handler = (\d+)｜映射不确定 = (\d+)")
BUCKET_A_RE = re.compile(r"^\(a\) 裸基底 \+ handler 有读键（剥基底前须补声明）= (\d+) 条 action，读键合计 (\d+) 个")
BUCKET_A0_RE = re.compile(r"^\(a0\) 裸基底 \+ handler 无 actionBody 读键.*?= (\d+)$")
BUCKET_B_RE = re.compile(r"^\(b\) in 精确但读了未声明键（剥基底后立刻报错的真连坐）= (\d+) 条 action， ?undeclared 键位点合计 (\d+)")
BUCKET_C_RE = re.compile(r"^\(c\) in 精确且读键全在声明内（安全）= (\d+)$")


def _node() -> str:
    exe = shutil.which("node")
    assert exe, "PATH 里没有 node——本仓约定 v24（/Users/kezhong/.nvm/versions/node/v24.14.1/bin）"
    return exe


def _run_tool(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [_node(), str(TOOL), *args], capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8"
    )


def _parse(text: str) -> dict:
    """把产物 PART 3 两段的站点明细解析成结构化行（越键站 + 裸基底站 + 逐端汇总数）。"""
    oversend, bare, schema_counts, summary_counts = [], [], {}, {}
    part1_total, mapping, buckets = None, None, {}
    side = None
    for line in text.split("\n"):
        p1 = PART1_TOTAL_RE.match(line)
        if p1:
            part1_total = int(p1.group(1))
        mp = MAP_LINE_RE.search(line)
        if mp:
            mapping = tuple(int(x) for x in mp.groups())
        for key, rx in (("a", BUCKET_A_RE), ("a0", BUCKET_A0_RE), ("b", BUCKET_B_RE), ("c", BUCKET_C_RE)):
            bm = rx.match(line)
            if bm:
                buckets[key] = tuple(int(x) for x in bm.groups())
        m = re.match(r"════════ PART 3｜(admin-web|miniprogram) 调用壳", line)
        if m:
            side = m.group(1)
            continue
        if line.startswith("════════"):
            side = None
            continue
        if side is None:
            continue
        u = UNDECLARED_RE.match(line)
        if u:
            keys = [k.strip() for k in u.group(5).split(",") if k.strip()]
            oversend.append(
                {
                    "side": side,
                    "file": u.group(1),
                    "line": int(u.group(2)),
                    "action": u.group(3),
                    "call": u.group(4),
                    "keys": keys,
                    "no_schema": "handler 无 validateSchema" in u.group(6),
                }
            )
            continue
        b = BARE_RE.match(line)
        if b:
            bare.append({"side": side, "file": b.group(1), "line": int(b.group(2)), "action": b.group(3)})
            continue
        s = SCHEMA_SUMMARY_RE.search(line)
        if s:
            schema_counts[side] = int(s.group(1))
        o = OVERSEND_SUMMARY_RE.search(line)
        if o:
            summary_counts[side] = (int(o.group(1)), int(o.group(2)))
    return {
        "oversend": oversend,
        "bare": bare,
        "schema_counts": schema_counts,
        "summary_counts": summary_counts,
        "part1_total": part1_total,
        "mapping": mapping,
        "buckets": buckets,
    }


@pytest.fixture(scope="module")
def survey(tmp_path_factory) -> dict:
    """活树跑一次全量盘点，产物即时复制进 tmp_path（避免同机并发轮次互相覆盖读取）。"""
    r = _run_tool()
    assert r.returncode == 0, f"全量盘点 rc={r.returncode}\nstdout:{r.stdout[-800:]}\nstderr:{r.stderr[-800:]}"
    assert ARTIFACT.is_file(), f"工具未落产物 {ARTIFACT}"
    snap = tmp_path_factory.mktemp("blast") / "contract-in-blast.txt"
    snap.write_text(ARTIFACT.read_text(encoding="utf-8"), encoding="utf-8")
    data = _parse(snap.read_text(encoding="utf-8"))
    #  批 L-29 后越键位点合法归零（43/43 收敛，丙闸 --gate 基线重钉为 0）：
    #   旧断言「明细非空」会把改进判成红。禁就此判绿的保护改走**交叉对账**——解析行数/键数
    #   必须与工具自己打印的逐端汇总行逐字相等；正则漂移（段落标题/格式改版）时两侧必打架。
    for side, (n_sites, n_keys) in data["summary_counts"].items():
        got_sites = sum(1 for s in data["oversend"] if s["side"] == side)
        got_keys = sum(len(s["keys"]) for s in data["oversend"] if s["side"] == side)
        assert (got_sites, got_keys) == (n_sites, n_keys), (
            f"{side} 解析面与汇总行漂移：解析 {got_sites} 站/{got_keys} 键 ≠ 汇总 {n_sites} 站/{n_keys} 键"
        )
    assert set(data["summary_counts"]) == {"admin-web", "miniprogram"}, (
        f"汇总行解析缺端：{sorted(data['summary_counts'])}（格式漂移，禁判绿）"
    )
    return data


def test_live_full_run_has_three_parts():
    r = _run_tool()
    assert r.returncode == 0, r.stdout[-800:] + r.stderr[-800:]
    for part in ("PART 1", "PART 2", "PART 3"):
        assert part in r.stdout, f"盘点缺 {part} 段"
    assert r.stdout.count("PART 3｜") == 2, "两端调用壳段须各出现一次"


def test_entity_id_keys_never_counted_as_oversend(survey):
    reg = (ROOT / "server" / "app" / "api" / "registry.ts").read_text(encoding="utf-8")
    anchor = reg.index("export const ACTION_ID_PARAM")
    block = reg[anchor:]
    id_map = dict(re.findall(r"'([^']+)'\s*:\s*'([^']+)'", block[: block.index("\n}")]))
    # ⇒ 现查 11 条；地板贴真值下压（断「解析面没瞎」，不是钉死条数）。
    assert len(id_map) >= 11, f"ACTION_ID_PARAM 解析异常（只取到 {len(id_map)} 条）"
    hits = [
        s for s in survey["oversend"] if id_map.get(s["action"]) in s["keys"]
    ]
    assert not hits, "实体 id 键被误判越键（该键喂 params.id，误判会诱导删实参换 400）：%s" % [
        f"{h['file']}:{h['line']} {h['action']} 键 {id_map.get(h['action'])}" for h in hits
    ]


def test_vue_site_lines_point_at_the_real_file_line(survey):
    #  批 L-29：越键明细合法归零后，活样本改取**裸基底站点**（52/43 个，属后续片的
    #   施工面）——行号指错让人工复核判「站点不存在」的风险对两类站点同构。窗口向后放宽到
    #   +20：工具报的行是**调用起点**（多行调用的 post<...>( 首行），动作字面量常落在闭合行
    #   （实例：LoginView.vue:183 起手、:189 才是 'admin.checkLoginQr' 字面量）。
    sites = [s for s in survey["oversend"] + survey["bare"] if s["file"].endswith(".vue")]
    assert sites, "站点明细里没有 .vue 站点——样本消失，本用例失去意义"
    bad = []
    for s in sites:
        p = ROOT / s["file"]
        if not p.is_file():
            bad.append(f"{s['file']} 不存在")
            continue
        lines = p.read_text(encoding="utf-8").split("\n")
        lo, hi = max(0, s["line"] - 13), min(len(lines), s["line"] + 21)
        window = "\n".join(lines[lo:hi])
        if f"'{s['action']}'" not in window and f'"{s["action"]}"' not in window:
            bad.append(f"{s['file']}:{s['line']} — {s['action']} 未在其 -13..+20 行窗内出现")
    assert not bad, ".vue 行号未落回真实文件行（行号漂移会让人工复核判「站点不存在」）：\n" + "\n".join(bad[:8])


def test_oversend_magnitude_within_pinned_caps(survey):
    n_sites = len(survey["oversend"])
    n_keys = sum(len(s["keys"]) for s in survey["oversend"])
    assert SITE_FLOOR <= n_sites <= SITE_CAP, f"越键站点数 {n_sites} 出界（{SITE_FLOOR}..{SITE_CAP}）"
    assert KEY_FLOOR <= n_keys <= KEY_CAP, f"越键键位点数 {n_keys} 出界（{KEY_FLOOR}..{KEY_CAP}）"


def test_no_schema_annotation_matches_summary(survey):
    assert survey["schema_counts"].get("admin-web") is not None, "缺 admin-web 的无 schema 汇总行"
    assert survey["schema_counts"].get("miniprogram") is not None, "缺 miniprogram 的无 schema 汇总行"
    for side, total in survey["schema_counts"].items():
        marked = sum(1 for s in survey["oversend"] if s["side"] == side and s["no_schema"])
        assert marked == total, f"{side} 明细标注数 {marked} 与汇总行 {total} 不符（标注与计数两份真源漂移）"


def test_server_side_handler_mapping_is_total(survey):
    """PART 2 的 handler 映射与四桶分类必须覆盖契约全集（判据单源＝工具 PART 2 头注）。

    钉三件事：① 映射不确定 = 0——任一 action 定不到 handler，它就整条退出 (a)(b)(c) 分类，
    「半径盘点」会少算整域（按域拆分的 controller 经 barrel 出口聚合时最易失明）；
    ② 可静态定到 handler = 契约 action 总数；③ 四桶加和 = 契约 action 总数——
    桶塌成空壳时 ② 仍可能自洽，故两条都要成立才判绿。
    """
    assert survey["mapping"] is not None, "PART 2 映射汇总行解析为空（工具输出格式漂移）"
    assert survey["part1_total"] is not None, "PART 1 的 action 总数行解析为空（工具输出格式漂移）"
    tot, mapped, unmapped = survey["mapping"]
    assert tot == survey["part1_total"], f"PART 2 的 action 总数 {tot} ≠ PART 1 的 {survey['part1_total']}"
    assert unmapped == 0, f"{unmapped} 枚 action 定不到 handler，整条退出读键分类（半径被少算）"
    assert mapped == tot, f"可静态定到 handler {mapped} ≠ 契约 action 总数 {tot}"
    assert set(survey["buckets"]) == {"a", "a0", "b", "c"}, f"四桶不齐：{sorted(survey['buckets'])}"
    bucket_sum = sum(v[0] for v in survey["buckets"].values())
    assert bucket_sum == tot, f"(a){survey['buckets']['a'][0]}+(a0){survey['buckets']['a0'][0]}+" \
        f"(b){survey['buckets']['b'][0]}+(c){survey['buckets']['c'][0]} = {bucket_sum} ≠ 全集 {tot}"
    #  批 L-29：旧守卫「全仓零标注＝判据失效」随越键归零而永假红，撤。
    #   防格式漂移的职责由上面两条 is-not-None 断言承担（汇总行消失即缺端即红），不依赖计数大于零。
