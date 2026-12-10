#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""tests/test_action_legal_keys_freshness.py — 两端「按键白名单」生成物的漂移闸。

钉住三件事：
  1) `admin-web/src/api/action-keys.generated.ts` 与 `miniprogram/utils/action-keys.generated.ts`
     的磁盘内容 ＝ 生成器在当前源码树上的产出，逐字节相等；
  2) 两端产物彼此逐字节相等（同一份表，禁各生成一次产生口径分裂）；
  3) 表中的 action 面覆盖契约全集（防生成器只写了一半却被判绿）。

判据单源：`tools/survey_contract_in_blast.js --emit-keys`（内部复用 legalKeysOf()：
契约 `in` ∪ registry defaults ∪ 实体 id 键）。整条生成链＝
`python tools/gen_action_contract.py --write` → 上述工具 → 同一份字节落两端。

红时的正确动作＝`python tools/canon_orchestrator.py --all`；产物禁手改。
fail-loud：缺 node／缺 server/node_modules/typescript／生成器非零／退出 0 但产物缺失，
一律抛错点名成因，禁静默判绿（依赖缺失会伪装成代码故障）。
"""

from __future__ import annotations

import difflib
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SURVEY = ROOT / "tools" / "survey_contract_in_blast.js"
CONTRACT = ROOT / "packages" / "common" / "action-contract.d.ts"
OUTS = (
    ROOT / "admin-web" / "src" / "api" / "action-keys.generated.ts",
    ROOT / "miniprogram" / "utils" / "action-keys.generated.ts",
)
ARTIFACT = "action-keys.generated.ts"


def _node() -> str:
    exe = shutil.which("node")
    assert exe, (
        "PATH 里没有 node——本仓约定 v24（server/package.json engines 强制 >=24）。"
        "环境未备齐时先跑 bash scripts/bootstrap-dev.sh"
    )
    return exe


def _emit(out_dir: Path) -> bytes:
    ts = ROOT / "server" / "node_modules" / "typescript"
    if not ts.exists():
        raise RuntimeError(f"缺 {ts}——先跑 bash scripts/bootstrap-dev.sh 补依赖")
    r = subprocess.run(
        [_node(), str(SURVEY), "--emit-keys", str(out_dir)],
        cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", timeout=300,
    )
    if r.returncode != 0:
        raise RuntimeError(
            f"survey --emit-keys rc={r.returncode}\n"
            f"stderr 尾部：{r.stderr[-800:]}\nstdout 尾部：{r.stdout[-800:]}"
        )
    p = out_dir / ARTIFACT
    if not p.exists():
        raise RuntimeError(f"生成器退出 0 但产物缺失：{p}（判据被改动或写入路径换了目录）")
    return p.read_bytes()


def _diff_report(name: str, on_disk: bytes, produced: bytes, max_lines: int = 40) -> str:
    """一致返空串；不一致返可读报告。纯函数，供反证用例直接喂样本。"""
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


def _legal_actions(text: str) -> list[str]:
    """只取 ACTION_LEGAL_KEYS 段的 action 名（保持文件内顺序）。"""
    legal = text.split("export const ACTION_KNOWN_EXCESS", 1)[0]
    return re.findall(r"^  '([^']+)': (?:null|\[)", legal, re.M)


@pytest.fixture(scope="session")
def produced(tmp_path_factory) -> bytes:
    return _emit(tmp_path_factory.mktemp("action-keys-freshness"))


# ---------- 1) 正证：两端磁盘件 ＝ 生成器产出 ----------

@pytest.mark.parametrize("out", OUTS, ids=lambda p: p.relative_to(ROOT).as_posix())
def test_artifact_is_fresh(out: Path, produced: bytes):
    report = _diff_report(out.relative_to(ROOT).as_posix(), out.read_bytes(), produced)
    assert report == "", report


def test_both_ends_are_byte_identical():
    a, b = (p.read_bytes() for p in OUTS)
    assert a == b, (
        "两端白名单产物不一致——同一份表必须按字节同步："
        f"{OUTS[0].relative_to(ROOT)} != {OUTS[1].relative_to(ROOT)}"
    )


# ---------- 2) 覆盖面：契约全集一个不漏 ----------

def test_table_covers_every_contract_action(produced: bytes):
    contract_src = CONTRACT.read_text(encoding="utf-8")
    contract_actions = sorted(re.findall(r"^  '([^']+)': ActionContractEntry", contract_src, re.M))
    emitted = _legal_actions(produced.decode("utf-8"))
    # 空壳自证：契约现网 399 action，解析面失效时下面两条必红，不会假绿
    #  平台化删关注（follow）域·乙案：5 枚（`follow.add`／`follow.remove`／`follow.list`／
    #   下限改钉 `>= 285`：这两条钉的是「解析面没瞎」（空集/正则失配时必红），
    #   不是钉死条数——删域导致的真值下降只贴真值下压，不放宽判据形状。
    assert len(contract_actions) >= 110, f"契约 action 解析面失效，只取到 {len(contract_actions)} 条"
    assert len(emitted) >= 110, f"白名单产物解析面失效，只取到 {len(emitted)} 条"
    assert emitted == sorted(emitted), "ACTION_LEGAL_KEYS 的键未按字典序发射（产物不确定性）"
    assert set(emitted) == set(contract_actions), (
        "白名单 action 面与契约不一致："
        f"缺 {sorted(set(contract_actions) - set(emitted))[:10]}｜多 {sorted(set(emitted) - set(contract_actions))[:10]}"
    )


def test_bare_and_precise_samples_match_contract(produced: bytes):
    """抽两枚样本钉语义：裸基底记 null（跳过），精确 action 记键数组（含实体 id／defaults）。"""
    text = produced.decode("utf-8")
    assert re.search(r"^  'admin\.backupList': null,$", text, re.M), "裸基底 action 应为 null"
    assert re.search(r"^  'task\.list': \[[^\]]*'page'", text, re.M), "精确 action 应发射键数组"
    #   新样本 `task.list.customField.upsert` 的契约 `in` 只有 `team_id`／`field`，`list_id` 不在任何
    #   validator 表里、只可能来自 ACTION_ID_PARAM（dispatch 喂 params.id）——它在列＝三路并集
    #   （契约 in ∪ schema 键 ∪ 实体 id 键）没退化成两路。
    assert re.search(r"^  'task\.list\.customField\.upsert': \[[^\]]*'list_id'", text, re.M), (
        "实体 id 键（ACTION_ID_PARAM）未并入白名单——三路并集退化成两路"
    )


# ---------- 3) 反证（守卫的守卫）：改动必须被抓 ----------

def test_diff_probe_catches_tampering(produced: bytes):
    tampered = produced.replace(b"'task.list':", b"'task.lst':", 1)
    report = _diff_report(ARTIFACT, tampered, produced)
    assert report, "比对逻辑对改名副本判绿＝恒绿假闸"
    assert ARTIFACT in report and "canon_orchestrator" in report, f"报告须点名文件与修复命令：\n{report[:400]}"


# ---------- 4) fail-loud：生成器异常参数不得被吞成绿 ----------

def test_generator_rejects_unknown_arg():
    r = subprocess.run(
        [_node(), str(SURVEY), "--bogus-flag"],
        cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", timeout=120,
    )
    assert r.returncode == 2, f"未知参数应 rc=2 并拒绝，实得 exit={r.returncode}\n{r.stderr[-300:]}"
    assert "--bogus-flag" in r.stderr
