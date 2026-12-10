#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""凭据随机源守卫：`server/app/` 生产码禁 `Math.random()`（2026-09-30 建）。

缘起＝`8d6c8e35` 把 `util.ts::genCode` 换到 crypto 随机源时，同族的成员邀请口令
`TeamMembersController.genInviteCode()` 仍是 `Math.random()`，且撞码 5 次后兜底
`String(Date.now()).slice(-12)`——可预测 PRNG 生成的口令 + 可推的时间戳兜底，
等于「凭据随机源」这件事只在被点名的那一处修过。本闸把「修一处」换成「不许再有第二处」。

判据口径（为何整目录禁、而非只禁凭据函数）：`Math.random()` 在 `server/app/` 的合法用途
= 抖动/打散/装饰，此类需求可无损改写为 `crypto.randomInt`（代价一行）；反过来「是不是凭据」
需要人读上下文，机器判不了 ⇒ 让所有调用点显式表态，比维护一份「哪些算凭据」的启发式可靠。
豁免只在确凿的非凭据场景，且必须写理由。
"""
from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
APP_DIR = REPO_ROOT / "server" / "app"
MARKER = "Math.random("

# 豁免清单（相对 posix 路径 → 理由）。当前为空： 现查 `server/app/` 命中 0。
EXEMPT: dict[str, str] = {}


def _scan() -> list[str]:
    hits: list[str] = []
    for path in sorted(APP_DIR.rglob("*.ts")):
        rel = path.relative_to(REPO_ROOT).as_posix()
        if rel in EXEMPT:
            continue
        for lineno, line in enumerate(
            path.read_text(encoding="utf-8", errors="replace").splitlines(), 1
        ):
            stripped = line.strip()
            if MARKER not in stripped or stripped.startswith(("*", "//", "/*")):
                continue
            hits.append(f"{rel}:{lineno}: {stripped}")
    return hits


def test_no_math_random_in_server_app():
    hits = _scan()
    assert not hits, (
        "server/app/ 出现 Math.random()（可预测 PRNG，禁用于任何凭据/业务随机源，"
        "一律改 crypto.randomInt / randomBytes）：\n" + "\n".join(hits)
        + "\n确属非凭据用途（抖动/打散）→ 加进 tests/test_credential_random_source.py "
        "的 EXEMPT 并写明理由。"
    )


def test_exempt_list_is_not_stale():
    """豁免不得留僵尸：登记的路径若已不含 Math.random 即须删除（否则清单只会被后来者当挡箭牌）。"""
    dead = [rel for rel in EXEMPT if MARKER not in (REPO_ROOT / rel).read_text(encoding="utf-8")]
    assert not dead, f"EXEMPT 中的僵尸豁免（该文件已无 Math.random）：{dead}"
