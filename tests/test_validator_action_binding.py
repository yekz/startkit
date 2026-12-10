#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""tests/test_validator_action_binding.py — `tools/survey_contract_in_blast.js --check` 对账闸的守卫。

钉住四件事：
  1) 活树跑 `--check` 必须 rc=0（validator `*_ACTIONS` 表所绑 schema 与 handler 运行时 `validateSchema`
     的 schema 全部同源；任何「契约镜像了一张没人跑的 schema」即红）；
  2) 非空现证（守卫的守卫）：tmp_path 造最小样本树——同名 schema 跨文件重导、表绑 A 文件符号而
     handler 运行时用 B 文件同名符号——喂同一入口必须 rc=1 且 stdout 点名该 action 与两侧「文件:行」；
     合格样本（绑对，另含一条「handler 无 validateSchema 调用」的静默绑定）必须 rc=0，防规则写严误伤；
  3) fail-loud：样本树缺 typescript 依赖 / 缺 registry.ts 时必须非零退出并在 stderr 点名缺什么，
     禁静默跳过判绿；
  4) 默认无参数模式照旧跑全量盘点（rc=0，产物落 scripts/tmp/contract-in-blast.txt），`--check` 不写产物。

判据/口径单源在 tools/survey_contract_in_blast.js 的 PART C 头注，本文件不复制口径细节（单一权威源）。
临时产物一律落 tmp_path（pytest 约定），禁碰仓库根目录。
"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

from _arch_util import link_or_mirror

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "survey_contract_in_blast.js"

REGISTRY_TS = """\
import * as AlphaCtrl from '../controllers/AlphaController.js'

export const ACTION_TO_MODULE: Record<string, any> = {
  alpha: AlphaCtrl,
}
"""

ALPHA_VALIDATOR_TS = """\
import vine from '@vinejs/vine'

export const updateThingSchema = vine.object({ version: vine.number() })

export const deleteThingSchema = vine.object({ id: vine.number() })

export const ALPHA_ACTIONS = {
  'alpha.update': updateThingSchema,
  'alpha.remove': deleteThingSchema,
} as const
"""

# 与 alpha.ts 同名不同形的 schema（复刻 role.update 事故形态）；合格树里此文件只放 schema 不放表
BETA_SCHEMA_ONLY_TS = """\
import vine from '@vinejs/vine'

export const updateThingSchema = vine.object({ member_id: vine.number(), role: vine.string() })
"""

# 违规形态：beta.ts 的表把 'alpha.update' 绑到 beta 自己的同名 schema
BETA_BAD_ACTIONS_TS = BETA_SCHEMA_ONLY_TS + """
export const BETA_ACTIONS = {
  'alpha.update': updateThingSchema,
} as const
"""

CONTROLLER_TS = """\
import { validateSchema } from '../validators/validate.js'
import { updateThingSchema } from '../validators/alpha.js'

export async function update(ctx: any) {
  const body = ctx.request.body() as Record<string, unknown>
  await validateSchema(updateThingSchema, body, {})
  return body
}

export async function remove(ctx: any) {
  const body = ctx.request.body() as Record<string, unknown>
  return body
}
"""


def _node() -> str:
    exe = shutil.which("node")
    assert exe, "PATH 里没有 node——本仓约定 v24（/Users/kezhong/.nvm/versions/node/v24.14.1/bin）"
    return exe


def _run_tool(*args: str, cwd: Path | str = ROOT) -> subprocess.CompletedProcess:
    return subprocess.run(
        [_node(), str(TOOL), *args],
        capture_output=True, text=True, cwd=str(cwd), encoding="utf-8",
    )


def _make_tree(tmp_path: Path, beta_ts: str | None, *, link_node_modules: bool = True,
               registry: bool = True) -> Path:
    """最小样本树：registry + controller + validator（beta_ts=None 则不放 beta 文件）。"""
    root = tmp_path
    (root / "server" / "app" / "api").mkdir(parents=True)
    (root / "server" / "app" / "controllers").mkdir(parents=True)
    (root / "server" / "app" / "validators").mkdir(parents=True)
    if registry:
        (root / "server" / "app" / "api" / "registry.ts").write_text(REGISTRY_TS, encoding="utf-8")
    (root / "server" / "app" / "controllers" / "AlphaController.ts").write_text(CONTROLLER_TS, encoding="utf-8")
    (root / "server" / "app" / "validators" / "alpha.ts").write_text(ALPHA_VALIDATOR_TS, encoding="utf-8")
    if beta_ts is not None:
        (root / "server" / "app" / "validators" / "beta.ts").write_text(beta_ts, encoding="utf-8")
    if link_node_modules:
        # typescript 是「解析器依赖」不是样本数据：挂活树副本，产物不复制。
        # only=("typescript"） 只管镜像形态（整棵 node_modules＝705 包，镜像会把搭树
        # 拖成分钟级），符号链接形态下工具同样只 require 到这一包，两者等价。
        link_or_mirror(ROOT / "server" / "node_modules", root / "server" / "node_modules",
                       only=("typescript",))
    return root


# ---------- 1) 活树全绿 ----------

def test_live_tree_check_green():
    r = _run_tool("--check")
    assert r.returncode == 0, (
        "契约绑定 × 运行时 validateSchema 对账判红（*_ACTIONS 表绑的 schema ≠ handler 实际校验的 schema）：\n"
        f"stdout={r.stdout}\nstderr={r.stderr}\n"
        "逐条纠 validator 绑定（改 server/app/validators/*.ts 的表）后复跑；判据见工具 PART C 头注"
    )
    assert "✅" in r.stdout, f"全绿须打印一行结论：\n{r.stdout}"


# ---------- 2) 非空现证：违规样本树必须被抓并点名 ----------

def test_fixture_wrong_binding_caught_and_named(tmp_path):
    root = _make_tree(tmp_path, BETA_BAD_ACTIONS_TS)
    r = _run_tool("--check", "--root", str(root))
    assert r.returncode == 1, f"同名跨文件错绑样本必须判红，实得 exit={r.returncode}\n{r.stdout}\n{r.stderr}"
    assert "alpha.update" in r.stdout, f"判红须点名 action：\n{r.stdout}"
    assert "契约侧" in r.stdout and "运行时侧" in r.stdout, f"判红须给出两侧「文件:行」：\n{r.stdout}"
    assert "validators/beta.ts:" in r.stdout, f"契约侧应指到 beta.ts 的表行：\n{r.stdout}"
    assert "controllers/AlphaController.ts:" in r.stdout, f"运行时侧应指到 controller 调用行：\n{r.stdout}"
    assert "[违规]" in r.stdout and "❌" in r.stdout, f"判红输出形态：\n{r.stdout}"


def test_fixture_correct_binding_green(tmp_path):
    # 合格树：表绑 alpha.ts 自己的 schema（与运行时同源）；
    # beta.ts 仅存在同名 schema 未被任何表绑定 → 不构成违规；
    # 'alpha.remove' 的 handler 无 validateSchema 调用 → 计入「无运行时消费方」，不判红。
    root = _make_tree(tmp_path, BETA_SCHEMA_ONLY_TS)
    r = _run_tool("--check", "--root", str(root))
    assert r.returncode == 0, f"合格样本必须判绿（防规则写严误伤）：\n{r.stdout}\n{r.stderr}"
    assert "✅" in r.stdout
    assert "无运行时 validateSchema" in r.stdout, f"静默绑定须单独计数：\n{r.stdout}"


# ---------- 3) fail-loud：缺依赖 / 缺文件禁静默判绿 ----------

def test_missing_typescript_fails_loud(tmp_path):
    root = _make_tree(tmp_path, BETA_SCHEMA_ONLY_TS, link_node_modules=False)
    r = _run_tool("--check", "--root", str(root))
    assert r.returncode != 0, f"缺 typescript 依赖必须非零退出，实得 0：\n{r.stdout}"
    assert "typescript" in r.stderr, f"stderr 须点名缺 typescript：\n{r.stderr}"


def test_missing_registry_fails_loud(tmp_path):
    root = _make_tree(tmp_path, BETA_SCHEMA_ONLY_TS, registry=False)
    r = _run_tool("--check", "--root", str(root))
    assert r.returncode != 0, f"样本树缺 registry.ts 必须非零退出，实得 0：\n{r.stdout}"
    assert "registry.ts" in r.stderr, f"stderr 须点名缺 registry.ts：\n{r.stderr}"


def test_unknown_arg_rejected():
    r = _run_tool("--nope")
    assert r.returncode == 2, f"未知参数应 rc=2 并点名，实得 exit={r.returncode}\n{r.stderr}"
    assert "--nope" in r.stderr


# ---------- 4) 默认盘点模式照旧 + --check 不落产物 ----------

def test_default_inventory_still_runs():
    r = _run_tool()
    assert r.returncode == 0, f"默认全量盘点模式回归（rc≠0）：\nstderr={r.stderr}"
    assert "PART 1" in r.stdout and "PART 4" in r.stdout, "四组输出缺一：默认模式口径被改动"
    assert str(Path("scripts", "tmp", "contract-in-blast.txt")) in r.stdout, \
        f"产物路径不得改变：\n{r.stdout}"


def test_check_mode_writes_no_artifact(tmp_path):
    root = _make_tree(tmp_path, BETA_SCHEMA_ONLY_TS)
    r = _run_tool("--check", "--root", str(root))
    assert r.returncode == 0, r.stdout
    assert not (root / "scripts").exists(), "--check 禁写任何产物文件（明细自落仅属全量盘点模式）"
