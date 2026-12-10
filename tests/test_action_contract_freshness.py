#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""tests/test_action_contract_freshness.py — 三端契约文件的内容漂移闸。

钉住一件事：`packages/common/action-contract.d.ts` 与 `packages/common/dtos.d.ts`
的磁盘内容 ＝ 生成器 `server/scripts/gen_action_types.ts` 在当前源码树上的产出，逐字节相等。

为什么需要：这两份产物是三端共享的编译期契约（validator 的 `*_ACTIONS` 表经
`parseActionBindings` 镜像进 `in`，controller 的 `response.json(...)` 实参经 `refineOut`
收敛进 `out`），消费方是 admin-web／miniprogram／server 三侧的 tsc。手改产物、或改完生成器
与输入面却漏重编时，仓库内没有任何守卫能发现——产物照旧被三端消费，直到某人重跑
`canon_orchestrator --all` 才以「意外 diff」暴露，那时已分不清是谁改的。

口径（改判据前先读这段）：
  · 重生成走生成器的 `--out-dir <目录>` 通道（漂移闸专用），两份产物落临时目录，工作树零副作用；
    该模式跳过 `server/scripts/tmp/contract-todo.md`（带时间戳、非可比对内容面）。
  · 比对单位＝整个文件的字节序列；不一致时只打印前 40 行 unified diff 供定位。
  · fail-loud：缺 node／缺 `server/node_modules/tsx`／生成器非零退出／退出 0 但产物缺失，
    四种情形一律抛错点名成因，禁静默跳过判绿（依赖缺失会伪装成代码故障）。
  · 本闸红时的正确动作＝`python tools/canon_orchestrator.py --all`，产物禁手改。
  · 守卫的守卫＝比对逻辑对「人为改动的一份副本」必须报不一致，防判据写成恒绿。
  · 段 4 钉 toolchain 口径＝产物头部记录 typescript 版本＋与本机真解析值对账＋三端声明一致。
    字节比对（段 1）能抓到版本漂移，但它的修复动作在**未对齐的旧 toolchain** 上会把产物静默
    退回旧口径并随即转绿＝被合法化的口径回退，故必须另有「谁在生成」这条判据（理由全文见段 4）。
  · 字节相等能成立的前提＝生成器发射次序确定：TS 打印 union 按成员 typeId 序（＝类型创建
    先后），无关文件的改动会让无关 action 的 `string | number` 换成 `number | string`，
    「手改产物」与「合法重排」在 diff 里不可分。故 `normalizeUnionOrder` 把值位所有 union
    归一为字典序（`null`／`undefined` 置末，含 `=>`／条件类型的成员不重排），并由本文件
    末两条用例用一套独立的 Python 实现复核同一判据（镜像与生成器同错则闸会一起瞎，
    故两条各自反证：一条抓打乱样本、一条抓「只比顶层」的空壳扫描）。
临时产物一律落 pytest 的 tmp 目录（铁律 3.3：仓库侧临时件进 `scripts/tmp/`，本文件不写仓库根）。
"""

from __future__ import annotations

import difflib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SERVER = ROOT / "server"
GEN = SERVER / "scripts" / "gen_action_types.ts"
PKG_COMMON = ROOT / "packages" / "common"
ARTIFACTS = ("action-contract.d.ts", "dtos.d.ts")


def _node() -> str:
    exe = shutil.which("node")
    assert exe, (
        "PATH 里没有 node——本仓约定 v24（server/package.json engines 强制 >=24）。"
        "环境未备齐时先跑 bash scripts/bootstrap-dev.sh"
    )
    return exe


def _run_generator(*args: str) -> subprocess.CompletedProcess:
    """跑生成器；toolchain 缺失在这里响亮报错（单测可 monkeypatch 本函数绕开真子进程）。"""
    if not (SERVER / "node_modules" / "tsx").exists():
        raise RuntimeError(
            f"缺 {SERVER / 'node_modules' / 'tsx'}——先跑 bash scripts/bootstrap-dev.sh 补依赖"
        )
    return subprocess.run(
        [_node(), "--import", "tsx", str(GEN), *args],
        cwd=str(SERVER), capture_output=True, text=True, encoding="utf-8", timeout=300,
    )


def _regenerate(out_dir: Path) -> dict[str, bytes]:
    """在 out_dir 重生成两份契约产物并读回字节；任何异常形态非零即抛错点名（禁吞红）。"""
    r = _run_generator("--out-dir", str(out_dir))
    if r.returncode != 0:
        raise RuntimeError(
            f"gen_action_types rc={r.returncode}\n"
            f"stderr 尾部：{r.stderr[-800:]}\nstdout 尾部：{r.stdout[-800:]}"
        )
    produced: dict[str, bytes] = {}
    for name in ARTIFACTS:
        p = out_dir / name
        if not p.exists():
            raise RuntimeError(f"生成器退出 0 但产物缺失：{p}（判据被改动或写入路径换了目录）")
        produced[name] = p.read_bytes()
    return produced


def _diff_report(name: str, on_disk: bytes, produced: bytes, max_lines: int = 40) -> str:
    """一致返空串；不一致返可读报告（含文件名与差异行）。纯函数，供反证用例直接喂样本。"""
    if on_disk == produced:
        return ""
    a = on_disk.decode("utf-8", "replace").splitlines()
    b = produced.decode("utf-8", "replace").splitlines()
    diff = list(difflib.unified_diff(a, b, fromfile=f"磁盘件 {name}", tofile=f"生成器产出 {name}", lineterm=""))
    shown = "\n".join(diff[:max_lines])
    more = "" if len(diff) <= max_lines else f"\n…（差异行共 {len(diff)} 行，仅示前 {max_lines} 行）"
    return (
        f"{name} 与生成器在当前源码树上的产出逐字节不一致——"
        "产物禁手改，修复＝python tools/canon_orchestrator.py --all\n"
        f"{shown}{more}"
    )


@pytest.fixture(scope="session")
def produced(tmp_path_factory) -> dict[str, bytes]:
    return _regenerate(tmp_path_factory.mktemp("contract-freshness"))


# ---------- 1) 正证：磁盘契约 ＝ 生成器产出 ----------

@pytest.mark.parametrize("artifact", ARTIFACTS)
def test_contract_artifact_is_fresh(artifact: str, produced: dict[str, bytes]):
    on_disk = (PKG_COMMON / artifact).read_bytes()
    assert _diff_report(artifact, on_disk, produced[artifact]) == ""


# ---------- 2) 反证（守卫的守卫）：改动必须被抓 ----------

def test_diff_probe_catches_tampering(produced: dict[str, bytes]):
    tampered = "\n".join(produced["action-contract.d.ts"].decode("utf-8").splitlines()[:-1])
    report = _diff_report("action-contract.d.ts", tampered.encode("utf-8"), produced["action-contract.d.ts"])
    assert report, "比对逻辑对删行的副本判绿＝恒绿假闸"
    assert "action-contract.d.ts" in report and "canon_orchestrator" in report, f"报告须点名文件与修复命令：\n{report[:400]}"


# ---------- 3) fail-loud：生成器异常形态禁被吞成绿 ----------

def test_generator_failure_fails_loud(tmp_path):
    """反证：生成器非零退出必须抛错并带 rc 与输出尾部，禁静默判绿。

    默认走 monkeypatch（零子进程）。原先每轮真跑 blocked-dir，单枚约 4.2 s，是全套最贵的
    「判据自证」；真子进程链路保留成手动探针，门控变量 SLOW_GUARD=1：
        SLOW_GUARD=1 python -m pytest tests/test_action_contract_freshness.py -q -k fails_loud
    本项目不接 CI，故手动探针只按需跑，无定时入口。
    """
    fake = subprocess.CompletedProcess(
        args=["gen_action_types"], returncode=1, stdout="",
        stderr="模拟生成器失败：产物目录不可写\n",
    )
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(sys.modules[__name__], "_run_generator", lambda *a, **k: fake)
        with pytest.raises(RuntimeError) as exc:
            _regenerate(tmp_path / "out")
    msg = str(exc.value)
    assert "rc=1" in msg, f"非零退出须带 rc 与输出尾部：\n{msg}"
    assert "模拟生成器失败" in msg, f"stderr 尾部须进报错，否则定位不到成因：\n{msg}"

    if os.environ.get("SLOW_GUARD") != "1":
        return
    blocked = tmp_path / "blocked"
    blocked.write_text("占位文件", encoding="utf-8")
    with pytest.raises(RuntimeError) as real:
        _regenerate(blocked)
    assert "rc=" in str(real.value), f"真子进程链路的非零退出须带 rc：\n{real.value}"


def test_generator_rejects_unknown_arg():
    r = _run_generator("--bogus-flag")
    assert r.returncode == 2, f"未知参数应 rc=2 并拒绝，实得 exit={r.returncode}\n{r.stderr[-300:]}"
    assert "--bogus-flag" in r.stderr


# ======================================================================
# 发射次序不变量（生成器侧 `normalizeUnionOrder` 的独立复核）
# ======================================================================
# TS checker 打印 union 按成员的内部 typeId 排序，而 typeId 取决于该类型在本轮编译里被创建
# 的先后 ⇒ 改一个无关的 validator 文件，另一条 action 的成员次序会整体换位（实测于
# `request.create` 的 `type`）。生成器因此先做次序归一（成员字典序、`null`／`undefined` 置末）。
# 本段用一份**独立实现**复核入库契约：任一 union 不在规范序即红——同时兜住「归一逻辑回潮」
# 与「有人手改契约文件」。判据只认括号深度 0 处的 `|`，容器内部递归（与生成器同语义、不同代码）。

_OPENERS = "{[("
_CLOSERS = "}])"
_WS_RE = re.compile(r"^(\s*)([\s\S]*?)(\s*)$")


def _split_depth0(text: str, sep: str) -> list[str]:
    out, cur, depth, i = [], "", 0, 0
    while i < len(text):
        c = text[i]
        if c in "\"'`":
            q = c
            cur += c
            i += 1
            while i < len(text):
                cur += text[i]
                if text[i] == "\\":
                    i += 1
                    if i < len(text):
                        cur += text[i]
                elif text[i] == q:
                    break
                i += 1
            i += 1
            continue
        if c in _OPENERS or c == "<":
            depth += 1
            cur += c
        elif c in _CLOSERS or c == ">":
            depth = max(0, depth - 1)
            cur += c
        elif c == "=" and text[i + 1:i + 2] == ">":
            cur += "=>"
            i += 2
            continue
        elif depth == 0 and c == sep:
            out.append(cur)
            cur = ""
            i += 1
            continue
        else:
            cur += c
        i += 1
    out.append(cur)
    return out


def _rank(member: str) -> int:
    if member == "null":
        return 2
    if member == "undefined":
        return 3
    return 0


def _key(member: str) -> tuple:
    return (_rank(member), member)


def _unsafe(member: str) -> bool:
    """顶层 `=>`／顶层 `? … :`（条件类型）不重排；与生成器 hasUnsafeTopShape 同判据。"""
    if len(_split_depth0(member, "=")) > 1:
        return True
    depth, seen_q = 0, False
    i = 0
    while i < len(member):
        c = member[i]
        if c in _OPENERS or c == "<":
            depth += 1
        elif c in _CLOSERS or c == ">":
            depth -= 1
        elif c == "=" and member[i + 1:i + 2] == ">":
            i += 2
            continue
        elif depth == 0 and c == "?":
            seen_q = True
        elif depth == 0 and c == ":" and seen_q:
            return True
        i += 1
    return False


def _canonical(text: str) -> str:
    """把类型串里所有 union 归一成规范序；已是规范序则原样返回。"""
    stripped = text.strip()
    if not stripped:
        return text
    members = [_canonical_nested(m.strip()) for m in _split_depth0(stripped, "|")]
    if len(members) > 1:
        if any(_unsafe(m) for m in members):
            return text
        members = sorted(members, key=_key)
    return " | ".join(members)


def _keep_ws(s: str) -> str:
    """只归一本体，前后空白原样留着（重建容器时不吞分隔符两侧的空格）。"""
    m = _WS_RE.match(s)
    return m.group(1) + _canonical(m.group(2)) + m.group(3)


def _canonical_nested(text: str) -> str:
    out, i = "", 0
    while i < len(text):
        c = text[i]
        if c == "{":
            end = _matching(text, i)
            if end < 0:
                return out + text[i:]
            segs = _split_depth0(text[i + 1:end], ";")
            rebuilt = []
            for seg in segs:
                idx = _colon_at_depth0(seg)
                rebuilt.append(seg[:idx + 1] + _keep_ws(seg[idx + 1:])
                               if idx >= 0 else _keep_ws(seg))
            out += "{" + ";".join(rebuilt) + "}"
            i = end + 1
            continue
        if c in "{[(" or c == "<":
            end = _matching(text, i)
            if end < 0:
                return out + text[i:]
            parts = _split_depth0(text[i + 1:end], ",")
            out += c + ",".join(_keep_ws(p) for p in parts) + text[end]
            i = end + 1
            continue
        out += c
        i += 1
    return out


def _matching(text: str, open_idx: int) -> int:
    pairs = {"{": "}", "[": "]", "(": ")", "<": ">"}
    close = pairs[text[open_idx]]
    opener = text[open_idx]
    depth = 0
    i = open_idx
    while i < len(text):
        c = text[i]
        if c in "\"'`":
            q = c
            i += 1
            while i < len(text):
                if text[i] == "\\":
                    i += 2
                    continue
                if text[i] == q:
                    break
                i += 1
            i += 1
            continue
        if c == opener:
            depth += 1
        elif c == close:
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def _colon_at_depth0(text: str) -> int:
    """第一个「括号深度 0」处的冒号；索引签名 `[key: string]: T` 的键内冒号不得当分界。"""
    depth = 0
    i = 0
    while i < len(text):
        c = text[i]
        if c in "\"'`":
            q = c
            i += 1
            while i < len(text):
                if text[i] == "\\":
                    i += 2
                    continue
                if text[i] == q:
                    break
                i += 1
            i += 1
            continue
        if c in _OPENERS or c == "<":
            depth += 1
        elif c in _CLOSERS or c == ">":
            depth -= 1
        elif c == "=" and text[i + 1:i + 2] == ">":
            i += 2
            continue
        elif depth == 0 and c == ":":
            return i
        i += 1
    return -1


def _scan_unordered(text: str) -> tuple[int, list[str]]:
    """逐行取「键冒号右侧的整段类型值」做归一对账，返回（复核条数，不规范样本）。

    值位取整段不截尾：一旦把尾部的 `}` 削掉，嵌套容器就成了未闭合形态，归一函数会
    原样返回并让整条断言空转（HEAD 版实测就是这样漏掉 148 处重排的）。
    """
    checked, bad = 0, []
    for line in text.splitlines():
        s = line.strip()
        if "|" not in s or s.startswith("//") or s.startswith("import"):
            continue
        idx = _colon_at_depth0(s)
        if idx < 0:
            continue
        value = s[idx + 1:].strip()
        if "|" not in value:
            continue
        checked += 1
        if _canonical(value) != value:
            bad.append("%s\n      规范序应为：%s" % (s[:110], _canonical(value)[:110]))
    return checked, bad


def test_contract_unions_are_in_canonical_order():
    """入库契约的每个 union 须已是规范序（归一回潮或产物被手改即红）。"""
    text = (PKG_COMMON / "action-contract.d.ts").read_text(encoding="utf-8")
    checked, bad = _scan_unordered(text)
    # 空壳自证：现网契约每行都带 in/out 类型值，扫到零星几条＝解析面失效而非「全部规范」
    assert checked >= 55, f"只复核到 {checked} 条 union 值位，解析面失效，本条断言不可信"
    assert bad == [], "契约 union 次序不在规范序（生成器 normalizeUnionOrder 回潮或产物被手改）：\n" + "\n".join(bad[:12])


def test_canonical_order_probe_catches_scrambled_union():
    """反证：打乱成员的样本必须判不规范，且规范后回到字典序（`null` 置末）。"""
    assert _split_depth0("string | number | null", "|") == ["string ", " number ", " null"]
    scrambled = "string | number | null"
    assert _canonical(scrambled) != scrambled
    assert _canonical(scrambled) == "number | string | null"
    nested = '{ a?: string | number; b?: "z" | "a" }'
    assert _canonical(nested) == '{ a?: number | string; b?: "a" | "z" }'
    already = "{ team_id?: number | string }"
    assert _canonical(already) == already, "规范样本被误判＝该守卫会恒红"
    # 扫描面反证：整段值里的嵌套 union 也要抓到（只比顶层会空转）
    checked, bad = _scan_unordered(
        "  'k1': E & { in: { p?: string | number; } }\n"
        "  'k2': E & { in: { p?: number | string; } }"
    )
    assert checked == 2 and len(bad) == 1, "扫描面没咬住嵌套 union＝本条守卫是空壳"

# ---------- 4) toolchain 口径：产物记录的 typescript 版本 ＝ 本机生成器所用版本 ----------
# 为什么需要（批⑧ 实测，禁删本段理由）：生成器驱动 TS 编译器 API，产物的值位 union 成员集、
# 可选位是否并 null／undefined、以及 `vine` 键的必填性渲染，全部由**当时装的 typescript 版本**
# 决定。实测＝三端 typescript 从 5.9.3 换到 6.0.3，生成器一字未动，`action-contract.d.ts`
# 整档 410 行重排，并把 `location.list` 的 `in.team_id` 由可选翻成必填（随即撞红消费方 tsc，
# 真修见 docs/system/待办取证.md「TS strict 渐进⑧」I 段）。
# 段 1 的字节比对确实抓得到这类漂移，但它给的修复动作只有「跑 canon_orchestrator --all」——
# 在**未对齐的 toolchain**（本机还留着旧版 node_modules）上照做，产物就静默回退成旧口径，
# 而段 1 随即转绿＝一次被合法化的口径回退，三端消费方一起换真相源却无人报错。
# 本段把「谁在生成」钉成判据三条：
#   · 两份产物头部必须写 `// Toolchain: typescript X.Y.Z`（由生成器落盘 `ts.version`，禁手涂）；
#   · 该记录值必须等于 server 侧真解析到的 typescript 版本（＝生成器 `import ts from "typescript"`
#     解析到的同一枚，故探针 cwd=SERVER）；
#   · 三端 `package.json` 的 `devDependencies.typescript` 必须逐字相同（三端消费同一份产物，
#     任一端单独换版本＝该端 tsc 看到的契约口径和别人不一样）。
# 红时的正确动作＝先按 `*/package.json` 对齐 toolchain（`npm install --install-links=true`），
# **再** `python tools/canon_orchestrator.py --all`；禁在未对齐的版本上重生成覆盖产物。

_TOOLCHAIN_RE = re.compile(r"^// Toolchain: typescript (\d+\.\d+\.\d+)", re.M)


def _recorded_toolchain(name: str, text: str) -> str:
    """从产物头部取记录的 typescript 版本；缺失或多枚即返回错误文本（空壳自证：判据必须命中）。"""
    found = _TOOLCHAIN_RE.findall(text)
    if not found:
        return f"{name} 头部没有 `// Toolchain: typescript X.Y.Z` 记录——生成器被改或产物被手涂"
    if len(found) > 1:
        return f"{name} 头部有 {len(found)} 枚 Toolchain 记录（{found}）＝产物被拼接或手改"
    return found[0]


def _installed_ts_version() -> str:
    """问 server 侧真解析到的 typescript 版本（与生成器同一枚）；异常形态一律抛错点名，禁吞红。"""
    r = subprocess.run(
        [_node(), "-p", "require('typescript').version"],
        cwd=str(SERVER), capture_output=True, text=True, timeout=120,
    )
    if r.returncode != 0:
        raise RuntimeError(
            f"读 typescript 版本 rc={r.returncode}（cwd=server）：\n{r.stderr[-400:]}\n"
            "先跑 bash scripts/bootstrap-dev.sh 补 server/node_modules"
        )
    v = r.stdout.strip()
    if not re.fullmatch(r"\d+\.\d+\.\d+", v):
        raise RuntimeError(f"typescript 版本读数形态异常：{v!r}（非 X.Y.Z，判据不可信）")
    return v


def test_artifact_headers_record_installed_toolchain(produced: dict[str, bytes]):
    """磁盘与本轮重生成的两份产物，头部记录版本都须等于本机真解析到的 typescript 版本。"""
    installed = _installed_ts_version()
    for name in ARTIFACTS:
        disk = _recorded_toolchain(name, (PKG_COMMON / name).read_text(encoding="utf-8"))
        assert disk == installed, (
            f"{name} 磁盘件记录 toolchain={disk!r}，本机解析到 {installed!r} 不一致——"
            "产物与生成它的编译器不是同一口径。正确动作＝先按 */package.json 对齐 toolchain"
            "（npm install --install-links=true）再 python tools/canon_orchestrator.py --all；"
            "禁在未对齐的版本上重生成覆盖（会把渲染口径整档换掉且看起来『门禁已绿』）"
        )
        regen = _recorded_toolchain(name, produced[name].decode("utf-8"))
        assert regen == installed, f"{name} 本轮重生成记录 {regen!r} != 本机 {installed!r}（生成器未落 ts.version？）"


def test_three_ends_declare_same_typescript():
    """三端声明的 typescript 必须逐字相同——不同端解析到不同版本＝三侧 tsc 消费的契约口径分裂。"""
    declared = {}
    for end in ("server", "admin-web", "miniprogram"):
        pkg = ROOT / end / "package.json"
        assert pkg.is_file(), f"缺 {pkg}——判据无法核对"
        data = json.loads(pkg.read_text(encoding="utf-8"))
        v = (data.get("devDependencies") or {}).get("typescript") or (data.get("dependencies") or {}).get("typescript")
        assert v, f"{end}/package.json 未声明 typescript（版本面失去权威源）"
        declared[end] = v
    assert len(set(declared.values())) == 1, f"三端 typescript 声明分裂：{declared}——对齐到同一枚再重生成契约"


def test_toolchain_record_probe_catches_drift():
    """反证：记录版本被改、头部被摘掉，两种形态都必须被抓（防空壳恒绿）。"""
    text = (PKG_COMMON / "action-contract.d.ts").read_text(encoding="utf-8")
    assert _recorded_toolchain("good", text) != ""
    scrambled = _TOOLCHAIN_RE.sub("// Toolchain: typescript 9.9.9", text, count=1)
    assert _recorded_toolchain("scrambled", scrambled) == "9.9.9", "子串替换失效＝探针是空壳"
    assert _recorded_toolchain("scrambled", scrambled) != _installed_ts_version()
    stripped = text.replace(_TOOLCHAIN_RE.search(text).group(0), "// 头部记录被摘", 1)
    assert "头部没有" in _recorded_toolchain("stripped", stripped), "缺记录必须报错点名，禁返回版本号"
    doubled = text + "\n// Toolchain: typescript 8.8.8"
    assert "枚 Toolchain 记录" in _recorded_toolchain("doubled", doubled), "多条记录必须判红"
