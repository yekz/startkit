# -*- coding: utf-8 -*-
"""@app/common 双格式（ESM / CJS）单源守卫。

背景（待办 P2③「packages/common 五组双份手写」，2026-11-10 实测为 6 组）：
包里 `cache / error-map / events / logger / validate` 各有两份手写文件 —— `<名>.mjs`（ESM，
server tsx 与 admin-web vite）与 `<名>.js`（CJS，小程序 require）。两份除模块语法外实现体逐字相同，
手写双份必然漂移（改 .mjs 忘改 .js ⇒ 小程序端静默旧行为）。

处置：`<名>.mjs` 是唯一手写源，`packages/common/scripts/gen-cjs.mjs` 确定性产出 `<名>.js`
（`export default` → `module.exports`，按现状位置插 `'use strict';`，顶部加「机器生成 · 禁手改」头注）。
本守卫四条：

  A 现值无漂移：生成器 `--check` exit 0（5 份 .js 与 .mjs 逐字节一致，含头注）
  B 生成物头注在位，且源 `.mjs` 不带生成头注（一眼区分手写源与生成物）
  C 入口 index.js / index.mjs 仍是手写：两份各带**不同**说明注释块（ESM 入口说明 4 行、
    CJS 消费面/构建约束 11 行）与不同导出语法，生成任一侧都会吞掉另一侧注释 ⇒ 不纳入生成。
    入口一致性由 tests/test_common_export_surface.py（三入口导出集合）与
    tests/test_batch_c_guard.py（weekdayOf 实现体逐字）继续钉住。
  D `--check` 真能抓到漂移：在临时目录复制 .mjs，先报 .js 缺失，生成后转绿，篡改一字节复红
    （证明 A 不是恒绿的空闸）。
"""
import os
import shutil
import subprocess

from _arch_util import ROOT
from _node_util import require_node

PKG = os.path.join(ROOT, "packages", "common")
GENERATOR = os.path.join(PKG, "scripts", "gen-cjs.mjs")
GENERATED = ("cache", "error-map", "events", "logger", "validate")
ENTRY_PAIR = ("index",)
HEADER_MARK = "机器生成 · 禁手改"


def _run_generator(*args):
    node = require_node("@app/common 双格式生成器")
    proc = subprocess.run([node, GENERATOR, *args], capture_output=True, timeout=120)
    return (
        proc.returncode,
        proc.stdout.decode("utf-8", "replace"),
        proc.stderr.decode("utf-8", "replace"),
    )


def _read(name):
    with open(os.path.join(PKG, name), encoding="utf-8") as fh:
        return fh.read()


def test_generated_cjs_in_sync_with_mjs():
    rc, out, err = _run_generator("--check")
    assert rc == 0, (
        "生成物与 .mjs 源不同步（重跑 node packages/common/scripts/gen-cjs.mjs）：\n" + out + err
    )
    assert "OK" in out, out


def test_generated_files_carry_header_and_source_does_not():
    for name in GENERATED:
        cjs_head = _read(name + ".js")[:300]
        assert HEADER_MARK in cjs_head, name + ".js 缺「机器生成 · 禁手改」头注"
        assert "gen-cjs.mjs" in cjs_head, name + ".js 头注未指明生成器"
        assert HEADER_MARK not in _read(name + ".mjs"), name + ".mjs 是手写源，不该带生成头注"


def test_entry_pair_stays_hand_written():
    for name in ENTRY_PAIR:
        for ext in (".js", ".mjs"):
            src = _read(name + ext)
            assert src.strip(), name + ext + " 为空"
            assert HEADER_MARK not in src[:300], (
                name + ext + " 被标成机器生成，但入口两份未纳入生成器（会掩盖双份手写漂移）"
            )


def test_check_detects_drift(tmp_path):
    for name in GENERATED:
        shutil.copyfile(os.path.join(PKG, name + ".mjs"), str(tmp_path / (name + ".mjs")))

    # 未生成：.js 缺失必须报红
    rc, out, err = _run_generator("--root", str(tmp_path), "--check")
    assert rc == 1, "缺 .js 时 --check 仍绿，闸失效：\n" + out + err
    assert "DRIFT" in err, err

    # 生成后转绿
    rc, out, err = _run_generator("--root", str(tmp_path))
    assert rc == 0, out + err
    rc, out, err = _run_generator("--root", str(tmp_path), "--check")
    assert rc == 0, "生成后 --check 不绿：\n" + out + err

    # 篡改一字节必须复红（证明逐字节对账）
    cjs = tmp_path / "cache.js"
    data = cjs.read_bytes()
    marker = b"module.exports = {"
    assert marker in data, "cache.js 未找到 module.exports 块（形态变更须同步生成器）"
    cjs.write_bytes(data.replace(marker, b"module.exports =  {", 1))
    rc, out, err = _run_generator("--root", str(tmp_path), "--check")
    assert rc == 1, "篡改后 --check 仍绿，闸失效：\n" + out + err
    assert "cache.js" in (out + err), out + err
