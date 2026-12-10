#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""tests/test_caller_key_gate.py —— 两端调用壳「越键位点」防增量闸（`tools/survey_contract_in_blast.js --gate`）。

钉住六件事（判据/口径单源在该工具 PART G 头注，本文件不复制口径细节）：
  1) 活树 `--gate` 必须 rc=0（零新增越键位点）——这是本闸的门禁语义；
  2) 基线件 `tests/caller_key_excess_baseline.json` 形态自洽（version/sites 齐、身份唯一、
     每站点 file/action/keys/n 齐且 keys 升序无重复、asOf 为 YYYY-MM-DD、身份里禁行号）；
     ⚠️ 批 L-29 收尾（2026-10-18）：片 3 把 43 个越键位点全部收敛后基线为 **0 站是合法终态**
     （空基线＝最严基线：树上新出任何位点即判红），原「sites 非空」前提随收敛消解；
  3) 反证「假绿」：删掉一个真实身份 → 必须 rc=1 并点名；把某身份的重数减 1（＝现查多出一处
     同形态调用点）→ 也必须 rc=1（首版比较走 Set 时这一维是漏的，由本文件的身份唯一性断言当场抓出）。
     ⚠️ 批 L-29 收尾：真基线 0 站后这两条反证改走**合成基线＋探针 root**（`_probe_root` 范式，
     同第 6 件事），不再依赖真树上存在 ≥2 个越键站点；
  4) 反证「棘轮方向」：往临时基线副本塞一个不存在的身份 → 判「已收敛」并 rc=0（改进向放行、
     只提示重钉，绝不为登记而放宽）；
  5) fail-loud：基线件缺失／不是合法 JSON／缺 sites 数组／参数误用（--baseline 或 --write 未与
     --gate 联用、--check 与 --gate 同时给、未知参数）皆非零，并在 stderr 点名原因；
  6) 反证「闸自身失明」（批 L-29）：`{…} as T` 断言包裹与 `params.k = …` 逐键赋值两形态的越键
     必须进现查位点（探针走临时 root＋空基线，判红后再逐条入基线证可绿），且契约 out 段里名为
     `in` 的成员不得被误读成入参段（现成反例＝`ai.ask`）。

临时基线副本与探针 root 一律落 tmp_path（禁碰仓库件）；`--baseline`／`--root` 通道就是为这些反证开的。
"""

from __future__ import annotations

import copy
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from _arch_util import link_or_mirror

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "survey_contract_in_blast.js"
BASELINE = ROOT / "tests" / "caller_key_excess_baseline.json"


def _node() -> str:
    exe = shutil.which("node")
    assert exe, "PATH 里没有 node——本仓约定 v24（/Users/kezhong/.nvm/versions/node/v24.14.1/bin）"
    return exe


def _run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [_node(), str(TOOL), *args],
        capture_output=True, text=True, cwd=str(ROOT), encoding="utf-8",
    )


def _baseline_payload() -> dict:
    return json.loads(BASELINE.read_text(encoding="utf-8"))


def _write(tmp_path: Path, name: str, payload: dict) -> str:
    f = tmp_path / name
    f.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return str(f)


# ---------- 1) 活树门禁语义 ----------

def test_gate_green_on_current_tree():
    r = _run("--gate")
    assert r.returncode == 0, (
        "两端越键位点防增量闸判红——出现基线外的新越键站点：\n"
        f"stdout={r.stdout}\nstderr={r.stderr}\n"
        "正确动作见 stdout 点名段：确属前端多传就删实参（先逐条读 handler 判有无读点），"
        "server 侧确有读点则补 validator 声明或走实体 id／auth 围栏并入口径。"
    )
    assert "零新增" in r.stdout, f"绿态须给出结论行：\n{r.stdout}"


# ---------- 2) 基线件形态 ----------

def test_baseline_shape_and_identity_unique():
    assert BASELINE.exists(), f"基线件缺失：{BASELINE}（跑 `node tools/survey_contract_in_blast.js --gate --write` 现查重钉）"
    data = _baseline_payload()
    assert data.get("version") == 1, "基线件 version 须为 1"
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(data.get("asOf"))), f"asOf 须为 YYYY-MM-DD：{data.get('asOf')}"
    assert isinstance(data.get("sites"), list), "sites 必须是数组"
    # 批 L-29 收尾：sites 为空＝片 3 全收敛后的合法终态（空基线最严：
    # 树上任何新位点都判红），不再是「闸没装」的失效形态；逐条形态校验空数组时 vacuously 通过。
    ids: set[str] = set()
    for s in data["sites"]:
        assert set(s) == {"file", "action", "keys", "n"}, f"站点字段须恰为 file/action/keys/n：{s}"
        assert re.match(r"^(admin-web|miniprogram)/", s["file"]), f"站点文件须落在两端之一：{s}"
        assert "." in s["action"], f"action 须为域.动作形态：{s}"
        assert not re.search(r":\d+", s["file"]), f"file 里不得带行号（站点身份禁含行号）：{s['file']}"
        assert isinstance(s["keys"], list) and s["keys"], f"keys 非空（空键站点不该入基线）：{s}"
        assert s["keys"] == sorted(s["keys"]), f"keys 须升序（身份稳定性）：{s}"
        assert len(s["keys"]) == len(set(s["keys"])), f"keys 不得重复：{s}"
        assert isinstance(s["n"], int) and s["n"] >= 1, f"n 须为正整数（该身份的调用点重数）：{s}"
        ident = f"{s['file']}|{s['action']}|{','.join(s['keys'])}"
        assert ident not in ids, f"同一身份出现两条目（重数须合进 n，禁另起一条）：{ident}"
        ids.add(ident)


def test_baseline_covers_both_ends():
    # 批 L-29 收尾：基线 0 站（全收敛）时两端自然都空 ⇒ 空态改断 gate 输出里的
    # 两侧读数（证明 admin-web／miniprogram 都在现查范围内），非空态仍逐侧断言。
    sites = _baseline_payload()["sites"]
    if sites:
        sides = {s["file"].split("/")[0] for s in sites}
        assert sides == {"admin-web", "miniprogram"}, f"基线须两端都在闸内，实得 {sides}"
    else:
        r = _run("--gate")
        assert r.returncode == 0, f"空基线态活树门禁应绿：\n{r.stdout}{r.stderr}"
        assert "admin-web 0" in r.stdout and "miniprogram 0" in r.stdout, \
            f"空基线态须证明两端仍在现查范围内（输出缺侧读数＝有一端被漏扫）：\n{r.stdout}"


# ---------- 3) 反证：假绿必须被抓 ----------

def test_removed_baseline_site_turns_gate_red(tmp_path):
    """批 L-29 收尾（2026-10-18）改写：真基线 0 站（片 3 全收敛）后，反证不再依赖真树上
    存在 ≥2 个越键站点，改走合成基线＋探针 root（`_probe_root` 范式同第 6 件事）：
    探针文件带一个真越键 → 如实入基线（正向对照：绿）→ 从基线删掉该条（＝现查多出
    一处基线外位点）→ 必须 rc=1 并点名，证明「新增位点判不出来」这条真被闸拦着。
    """
    root = _probe_root(tmp_path)
    (root / "admin-web" / "src" / "probe_drop.ts").write_text(
        "declare function post<T>(a: string, d?: unknown): Promise<T>\n"
        "export async function p() {\n"
        "  return post('task.list', { team_id: 1, ghost_drop: 'x' })\n"
        "}\n",
        encoding="utf-8",
    )
    baseline = {"version": 1, "asOf": "2026-10-18", "sites": [
        {"file": "admin-web/src/probe_drop.ts", "action": "task.list", "keys": ["ghost_drop"], "n": 1},
    ]}
    # 正向对照：基线含该位点 ⇒ 绿（证明探针不是「怎么跑都红」的死红）
    r0 = _run("--gate", "--root", str(root), "--baseline", _write(tmp_path, "baseline-kept.json", baseline))
    assert r0.returncode == 0 and "零新增" in r0.stdout, f"逐条对齐后须判绿：\n{r0.stdout}{r0.stderr}"
    # 反证：删掉该真实位点 ⇒ 现查多出它 ⇒ 红并点名
    dropped = copy.deepcopy(baseline)
    dropped["sites"] = []
    r = _run("--gate", "--root", str(root), "--baseline", _write(tmp_path, "baseline-dropped.json", dropped))
    assert r.returncode == 1, (
        f"删掉一个真实位点后闸仍 rc={r.returncode}——新增位点判不出来，闸等于没装：\n{r.stdout}"
    )
    assert "task.list" in r.stdout and "ghost_drop" in r.stdout, \
        f"红态须点名被丢掉的位点动作名与键名：\n{r.stdout}"
    assert "新增越键位点" in r.stdout, f"红态须给出成因标题：\n{r.stdout}"


def test_extra_call_site_of_same_shape_turns_gate_red(tmp_path):
    """计数维度必须真在闸里：同一越键形态在探针里出现两处、基线只记 n=1（＝现查多出
    一处同形态调用点），须判红并给出两侧重数。

    首版比较走 Set，同形态第二／三处站点会被静默去重后溜过（由本文件身份唯一性断言当场抓出），
    故这一条是闸自身失效形态的反证，不是装饰。批 L-29 收尾起改走探针 root（真基线 0 站后
    无从「减 1」，合成 n=1 对现查 2 是同一失效形态的更精确复刻）。
    """
    root = _probe_root(tmp_path)
    (root / "admin-web" / "src" / "probe_count.ts").write_text(
        "declare function post<T>(a: string, d?: unknown): Promise<T>\n"
        "export async function p1() {\n"
        "  return post('task.list', { team_id: 1, ghost_count: 'x' })\n"
        "}\n"
        "export async function p2() {\n"
        "  return post('task.list', { team_id: 1, ghost_count: 'y' })\n"
        "}\n",
        encoding="utf-8",
    )
    skewed = {"version": 1, "asOf": "2026-10-18", "sites": [
        {"file": "admin-web/src/probe_count.ts", "action": "task.list", "keys": ["ghost_count"], "n": 1},
    ]}
    r = _run("--gate", "--root", str(root), "--baseline", _write(tmp_path, "baseline-n-minus-one.json", skewed))
    assert r.returncode == 1, (
        f"同形态调用点重数增加（task.list 于 admin-web/src/probe_count.ts）仍判绿＝计数没进闸：\n{r.stdout}"
    )
    assert "task.list" in r.stdout and "ghost_count" in r.stdout, f"红态须点名该身份：\n{r.stdout}"
    assert "现 " in r.stdout and "基线 " in r.stdout, f"红态须给出两侧重数：\n{r.stdout}"
    # 正向对照：n=2 如实入基线 ⇒ 绿（重数对齐后放行）
    full = copy.deepcopy(skewed)
    full["sites"][0]["n"] = 2
    r2 = _run("--gate", "--root", str(root), "--baseline", _write(tmp_path, "baseline-n-full.json", full))
    assert r2.returncode == 0 and "零新增" in r2.stdout, f"重数逐条对齐后须判绿：\n{r2.stdout}{r2.stderr}"


# ---------- 4) 反证：棘轮方向（改进向放行，不为登记而放宽） ----------

def test_phantom_baseline_site_only_reports_converged(tmp_path):
    data = _baseline_payload()
    skewed = copy.deepcopy(data)
    skewed["sites"].append({
        "file": "admin-web/src/__no_such_site_for_guard_probe__.vue",
        "action": "probe.ghost",
        "keys": ["ghost_key"],
        "n": 1,
    })
    r = _run("--gate", "--baseline", _write(tmp_path, "baseline-phantom.json", skewed))
    assert r.returncode == 0, f"基线里多出一个不存在的身份属「已收敛」，不该判红：\n{r.stdout}{r.stderr}"
    # 收敛数**不钉死为 1**：活树上基线内已有位点被并行批次真收口，计数随树动（钉死＝把别人的
    # 改进判成守卫红）。本例要证的只是「幻影身份被如实列入收敛明细且放行」，故按身份点名断言。
    assert "已收敛" in r.stdout, f"改进向须报出收敛计数：\n{r.stdout}"
    assert "__no_such_site_for_guard_probe__.vue|probe.ghost|ghost_key" in r.stdout, \
        f"幻影身份须逐条点名（只给数字＝黑盒）：\n{r.stdout}"
    assert "--gate --write" in r.stdout, f"改进向须点名重钉命令：\n{r.stdout}"


# ---------- 5) fail-loud ----------

@pytest.mark.parametrize("args,needle", [
    (("--baseline", "/tmp/whatever.json"), "--baseline 只与 --gate 联用"),
    (("--write",), "--write 只与 --gate 联用"),
    (("--check", "--gate"), "--check 与 --gate 互斥"),
    (("--gate", "--root"), "--root 需要一个目录参数"),
    (("--gate", "--baseline"), "--baseline 需要一个文件参数"),
    (("--gate", "--nope"), "未知参数"),
])
def test_usage_errors_are_loud(args, needle):
    r = _run(*args)
    assert r.returncode == 2, f"参数误用须 rc=2，实得 {r.returncode}：{args}\n{r.stdout}{r.stderr}"
    assert needle in r.stderr, f"stderr 须点名原因「{needle}」：\n{r.stderr}"


def test_missing_and_malformed_baseline_exit_two(tmp_path):
    r = _run("--gate", "--baseline", str(tmp_path / "absent.json"))
    assert r.returncode == 2 and "基线件缺失" in r.stderr, f"基线件缺失须 rc=2 并点名：\n{r.stderr}"

    bad = tmp_path / "broken.json"
    bad.write_text("{ not json", encoding="utf-8")
    r = _run("--gate", "--baseline", str(bad))
    assert r.returncode == 2 and "不是合法 JSON" in r.stderr, f"非法 JSON 须 rc=2：\n{r.stderr}"

    nosites = tmp_path / "nosites.json"
    nosites.write_text(json.dumps({"version": 1}), encoding="utf-8")
    r = _run("--gate", "--baseline", str(nosites))
    assert r.returncode == 2 and "缺 sites 数组" in r.stderr, f"缺 sites 数组须 rc=2（禁当空基线放行）：\n{r.stderr}"


# ---------- 6) 批 L-29：闸自身两形态失明的反证（`as` 断言包裹／逐键赋值） ----------

def _probe_root(tmp_path: Path) -> Path:
    """搭一个临时 root：server／packages 走挂载（判据地基取真树，禁在副本里重造契约），
    两端调用目录只放探针文件——越键位点因此完全由本函数决定，可精确断言。

    工具自带 `--root`，本就是给这类反证开的（`--baseline` 同理）。挂载不写回真树：
    POSIX 与有权限的 Windows＝符号链接，无权限的 Windows＝硬链接镜像（口径单源
    `_arch_util.link_or_mirror`，禁在此自写 symlink／目录联接）。

    批 L-29 收尾（2026-10-18）：ignore 加 `shared`/`tmp`——`server/shared/uploads` 是
    11G 运行时上传件（契约闸只读 `packages/common/action-contract.d.ts`，永不碰它），
    `server/tmp` 是 japa 日志；跨卷时镜像退化全量复制，不排除会把 C: 临时盘写爆
    （WinError 112 实证）。判据地基（packages/common + server/node_modules/typescript）
    不受影响。
    """
    root = tmp_path / "probe-root"
    root.mkdir()
    modes = {name: link_or_mirror(ROOT / name, root / name,
                                  ignore=("node_modules", "shared", "tmp"))
             for name in ("server", "packages")}
    # 镜像面按约定刨掉了 node_modules（705 包会把搭树拖成分钟级），而工具
    # require(<root>/server/node_modules/typescript) 需要它——只有走了镜像才补接这一包；
    # 符号链接形态下它本就在，再补会往真 server/ 里写东西。
    if modes["server"] == "mirror":
        link_or_mirror(ROOT / "server" / "node_modules" / "typescript",
                       root / "server" / "node_modules" / "typescript")
    (root / "scripts" / "tmp").mkdir(parents=True)
    (root / "admin-web" / "src").mkdir(parents=True)
    (root / "miniprogram").mkdir()
    return root


def test_as_wrapped_payload_and_assigned_keys_are_no_longer_muted(tmp_path):
    """断言包裹（`{…} as T`）与逐键赋值（`params.k = …`）两形态的越键必须进现查位点。

    批 L-13 登记 L② 的实证代价＝对端给 `box.create` 载荷加一枚 `as BoxCreateIn`，
    该格当场无声退出基线（服务端 `BoxService.createBox` 一直真读 `name`）；
    `TaskView.vue` 的 `params.date = …` 同理由＝键从静态可见性里消失。
    三枚探针：ghost_a 走断言包裹、ghost_b 走逐键赋值、status 是**已声明**键（反证过度判定）。
    """
    root = _probe_root(tmp_path)
    (root / "admin-web" / "src" / "probe_assert.ts").write_text(
        "declare function post<T>(a: string, d?: unknown): Promise<T>\n"
        "export async function p() {\n"
        "  return post('task.list', { team_id: 1, ghost_a: 'x' } as unknown as Record<string, unknown>)\n"
        "}\n",
        encoding="utf-8",
    )
    (root / "admin-web" / "src" / "probe_assign.ts").write_text(
        "declare function post<T>(a: string, d?: unknown): Promise<T>\n"
        "export async function p() {\n"
        "  const params: Record<string, unknown> = { team_id: 1 }\n"
        "  params.ghost_b = 'y'\n"
        "  params.status = 'pending'\n"
        "  return post('task.list', params)\n"
        "}\n",
        encoding="utf-8",
    )
    empty = _write(tmp_path, "baseline-empty.json", {"version": 1, "asOf": "2026-10-04", "sites": []})
    r = _run("--gate", "--root", str(root), "--baseline", empty)
    assert r.returncode == 1, (
        f"两形态探针竟判绿＝断言包裹／逐键赋值仍能把越键静音：\n{r.stdout}{r.stderr}"
    )
    # 红态明细行的格式＝`文件 — action — 键名 — 现 N 处｜基线 M 处`（逐条点名，禁黑盒数字）
    assert "admin-web/src/probe_assert.ts — task.list — ghost_a" in r.stdout, \
        f"断言包裹形态须点名 ghost_a：\n{r.stdout}"
    assert "admin-web/src/probe_assign.ts — task.list — ghost_b" in r.stdout, \
        f"逐键赋值形态须点名 ghost_b：\n{r.stdout}"
    # 反证过度判定：`status` 在契约 in 侧已声明，不得进位点（明细行里出现 status＝判据过宽、基线虚高）
    assert not [l for l in r.stdout.splitlines() if l.startswith("  ") and "—" in l and "status" in l], \
        f"已声明键被误判成越键（过度判定）：\n{r.stdout}"
    assert "现查越键位点 2" in r.stdout, f"应恰 2 枚位点（ghost_a／ghost_b）：\n{r.stdout}"

    # 正向对照：把这两枚如实入基线 → 必须判绿（证明探针不是「怎么跑都红」的死红）
    green = _write(tmp_path, "baseline-probe.json", {
        "version": 1, "asOf": "2026-10-04",
        "sites": [
            {"file": "admin-web/src/probe_assert.ts", "action": "task.list", "keys": ["ghost_a"], "n": 1},
            {"file": "admin-web/src/probe_assign.ts", "action": "task.list", "keys": ["ghost_b"], "n": 1},
        ],
    })
    r2 = _run("--gate", "--root", str(root), "--baseline", green)
    assert r2.returncode == 0 and "零新增" in r2.stdout, f"逐条对齐后须判绿：\n{r2.stdout}{r2.stderr}"


def test_ternary_function_return_and_param_pass_are_no_longer_muted(tmp_path):
    """批 X2 三族扩面的反证：三元两支／本文件内函数返回值／同文件跨函数传参各自的越键必须进现查位点。

    待办行 55 的 ①②③ 三族在批 L-29 之后仍全落「data 非字面量」分支＝键集根本不参与判定
    （实证代价＝`miniprogram/utils/capture.ts:93` 的 `item.create` 八枚未声明键被静音整族）。
    五枚探针：ghost_ternary（三元真支）、ghost_fn（函数返回腿）、ghost_param（形参回看调用点）、
    `status`（已声明键＝反证过度判定，不得进位点）、`external_factory()`（本文件零定义＝
    跨文件构造，仍须如实落「不可静态判定」并点名形态，禁当成空键集放行）。
    """
    root = _probe_root(tmp_path)
    (root / "admin-web" / "src" / "probe_shapes.ts").write_text(
        "declare function post<T>(a: string, d?: unknown): Promise<T>\n"
        "declare function external_factory(): Record<string, unknown>\n"
        "function buildPick(c: boolean): Record<string, unknown> {\n"
        "  if (c) return { team_id: 1, ghost_fn: 1 }\n"
        "  return { team_id: 1 }\n"
        "}\n"
        "function passThrough(p: Record<string, unknown>) {\n"
        "  return post('task.list', p)\n"
        "}\n"
        "export async function run(cond: boolean) {\n"
        "  const lit = { team_id: 1, page: 1 }\n"
        "  await post('task.list', cond ? { ghost_ternary: 1 } : lit)\n"
        "  await post('task.list', buildPick(cond))\n"
        "  await passThrough({ ghost_param: 1 })\n"
        "  await post('task.list', { team_id: 1, status: 'pending' })\n"
        "  return post('task.list', external_factory())\n"
        "}\n",
        encoding="utf-8",
    )
    empty = _write(tmp_path, "baseline-empty-shapes.json", {"version": 1, "asOf": "2026-10-07", "sites": []})
    r = _run("--gate", "--root", str(root), "--baseline", empty)
    assert r.returncode == 1, (
        f"三族探针竟判绿＝三元／函数返回值／跨函数传参仍能把越键静音：\n{r.stdout}{r.stderr}"
    )
    for key in ("ghost_ternary", "ghost_fn", "ghost_param"):
        assert f"admin-web/src/probe_shapes.ts — task.list — {key}" in r.stdout, \
            f"三族形态须逐枚点名 {key}：\n{r.stdout}"
    assert not [l for l in r.stdout.splitlines() if l.startswith("  ") and "—" in l and "status" in l], \
        f"已声明键被误判成越键（过度判定）：\n{r.stdout}"
    assert "现查越键位点 3" in r.stdout, f"应恰 3 枚位点（三元／返回腿／传参各一）：\n{r.stdout}"

    # 残余失明面须可查验：跨文件构造的载荷在本文件确实取不到键集 ⇒ 报告模式点名形态，禁静默跳过
    rep = _run("--root", str(root))
    assert rep.returncode == 0, f"报告模式跑红：\n{rep.stderr}"
    assert "probe_shapes.ts" in rep.stdout, \
        f"不可静态判定明细须点名本文件零定义的调用点：\n{rep.stdout}"
    assert "external_factory" in rep.stdout, \
        f"残余失明点位名须带标识符／形态名（供人工复核）：\n{rep.stdout}"

    green = _write(tmp_path, "baseline-probe-shapes.json", {
        "version": 1, "asOf": "2026-10-07",
        "sites": [
            {"file": "admin-web/src/probe_shapes.ts", "action": "task.list", "keys": ["ghost_fn"], "n": 1},
            {"file": "admin-web/src/probe_shapes.ts", "action": "task.list", "keys": ["ghost_param"], "n": 1},
            {"file": "admin-web/src/probe_shapes.ts", "action": "task.list", "keys": ["ghost_ternary"], "n": 1},
        ],
    })
    r2 = _run("--gate", "--root", str(root), "--baseline", green)
    assert r2.returncode == 0 and "零新增" in r2.stdout, f"逐条对齐后须判绿：\n{r2.stdout}{r2.stderr}"


def test_out_member_named_in_is_not_mistaken_for_in_block():
    """契约条目里 out 段中名为 `in` 的成员，不得被 `extractInBlock` 当成入参段（批 L-13 登记 L④）。

    现成反例＝`ai.ask`：它的 out 里有 `in: "aftersale" | "approval" | …`。旧写法
    （`rest.indexOf('in:')`）会切到那枚出参成员并把该 action 计入「in 精确声明」（注记
    `in non-object`）；改判「override 块首成员＝in」后它须如实落回裸基底／仅 out override。
    本条只钉「不得再出现该注记」，不钉总数（总数随并行批次的落码漂移）。
    """
    src = TOOL.read_text(encoding="utf-8")
    # 只扫代码行：本文件与工具注释里都会逐字出现 `rest.indexOf('in:')`（写清旧写法是取证的一部分），
    # 按整文件包含判＝自家注释骗红（同款教训见批 L-13 的 tests/test_japa_execution_guard.py docstring）。
    code = "\n".join(l for l in src.splitlines() if not l.strip().startswith(("//", "*", "/*")))
    assert "rest.indexOf('in:')" not in code, \
        "extractInBlock 里不得再用 indexOf('in:')——out 段中同名成员会被误读为入参段"
    assert "startsWith('in:')" in code, "extractInBlock 须按「override 块首成员＝in」定位"

    r = _run("--root", str(ROOT))
    assert r.returncode == 0, f"报告模式跑红：\n{r.stderr}"
    out = r.stdout
    assert "in non-object" not in out, \
        "出现 `in non-object` 注记＝又有条目被 out 段的 in 成员骗成入参声明：\n" + \
        "\n".join(l for l in out.splitlines() if "in non-object" in l)
    m = re.search(r"in 精确声明（含.*?）= (\d+)", out)
    assert m, f"PART 1 的精确声明计数行缺失（判据失效则本条失去意义）：\n{out[:400]}"

