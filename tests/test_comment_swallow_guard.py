# -*- coding: utf-8 -*-
"""注释吞代码守卫——块注释体内不得出现声明（tools/check_comment_swallow.mjs 的 pytest 腿）。

钉的事故：批量改写注释时删掉块注释的收尾行（`*/`），后续 export／function 整体落入注释体内。
TypeScript 与 Node 都不报语法错，被吞的导出只是从导出面消失，调用方到运行时或类型解析才现形。
2026-11-05 批 3660578d1 的注释清档一次造成 5 枚文件受害，其中 `form_mount.resolve` 面向客户端
永远 404（三端 action 契约里都在册），另有两枚 Japa spec 与一枚小程序 page-driven 用例整档空转报绿。

三道判据：
  W1 现役真面零命中（全仓 955 枚源码）。
  W2 检测器自证：合成违规样本必被抓、合法 JSDoc／glob 字符串形态零误伤（--self-test 内建）。
  W3 防退化成空壳：把违规样本落到临时目录再指给工具跑，必须非零退出并点名该行。

环境缺失一律响亮报错（禁 skip）：缺 node 或缺 server/node_modules/typescript 即红，
判据与口径见 AGENTS「依赖与配置缺失的症状一律伪装成代码故障」。
"""
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOL = os.path.join(ROOT, "tools", "check_comment_swallow.mjs")


def _node():
    exe = shutil.which("node")
    assert exe, "PATH 里没有 node——本守卫拒跑即红（禁静默跳过）。先 bash scripts/bootstrap-dev.sh"
    return exe


def _run(args, cwd=ROOT):
    return subprocess.run([_node()] + args, cwd=cwd, capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=300)


def test_w1_repo_surface_is_clean():
    """W1：全仓现役源码零命中（被吞的导出＝线上死接口，必须恒零）。"""
    assert os.path.isfile(TOOL), "工具缺失：%s" % os.path.relpath(TOOL, ROOT)
    res = _run([os.path.relpath(TOOL, ROOT)])
    assert res.returncode == 0, (
        "检出块注释吞掉代码或工具自身失败：\n%s\n%s" % (res.stdout.strip(), res.stderr.strip())
    )


def test_w2_detector_self_proof():
    """W2：内建合成样本——违规必抓、合法不误伤。"""
    res = _run([os.path.relpath(TOOL, ROOT), "--self-test"])
    assert res.returncode == 0, "自证失败（检测器已退化成空壳）：%s %s" % (
        res.stdout.strip(), res.stderr.strip())
    assert "自证通过" in res.stdout, res.stdout


def test_w3_catches_swallowed_export(tmp_path):
    """W3：真指给工具跑一枚违规样本必须非零退出，证明它不是只回显「通过」的壳。"""
    bad = tmp_path / "swallowed.ts"
    bad.write_text(
        "/** 说明文字（收尾行被删）\nexport async function hidden() { return 1 }\n",
        encoding="utf-8",
    )
    res = _run([os.path.relpath(TOOL, ROOT), str(bad)])
    assert res.returncode == 1, (
        "违规样本未被抓到（判据失配）：rc=%s out=%s err=%s" % (res.returncode, res.stdout, res.stderr)
    )
    assert "hidden" in res.stdout, res.stdout
