# -*- coding: utf-8 -*-
"""node 解释器定位单源（2026-10-02 测试用例实现深度审计，老板裁 **R5 甲**）。

一句话：需要**真跑 node** 的守卫一律从 `require_node()` 取解释器，取不到就红，不再静默 skip。

为什么原先是死的（本轮现查）：`shutil.which("node") or os.environ.get("NODE_EXE")` 这半句在
6 个守卫里各抄了一遍（`test_mp_shard_mode.py:46`／`test_japa_load_timeout.py:35`／
`test_contract_nullable_guard.py:75`／`test_shared_upstream_contention.py:238`，另
`test_batch_c_guard.py:46` 连兜底都没有），但**全仓没有任何一处给 `NODE_EXE` 赋值**
（`grep -rn 'NODE_EXE=' --exclude-dir=node_modules .` 现查命中只有本文档与审计档）⇒ 兜底恒空。
于是 GUI 提交／cron／精简 PATH 下 `which("node")` 也落空，6 处运行时探针**集体 skip**：
门禁报告里是「全部通过」，实际是「探针根本没跑」——这正是本轮审计要消灭的假绿形态。

修法两半（缺一不可，本模块只完成第二半）：
  ① `scripts/git-hooks/pre-commit` 收敛完 `$NODE` 后 `export NODE_EXE="$NODE"` ⇒ 兜底复活；
  ② 本模块把「取不到」从 `pytest.skip` 改成红 ⇒ 探针不跑＝防线裸奔，宁可红在提交时，
     也不要绿得没有依据。手工跑本套件若真没 node：先装/切 Node ≥24（nvm 或
     `scripts/bootstrap-dev.sh`），或显式 `export NODE_EXE=$(command -v node)`。
"""
import os
import shutil


def find_node():
    """定位 node 解释器：PATH 优先（人手工跑时的直觉口径），其次 hook 导出的 NODE_EXE。"""
    return shutil.which("node") or os.environ.get("NODE_EXE") or None


def require_node(what):
    """取解释器，取不到即抛 AssertionError（＝用例红），并在消息里写清两条出路。

    参数 `what`＝探针名，用于失败消息点名「哪个面没跑成」，别让下一个人在一堆 skip 里猜。
    """
    node = find_node()
    if not node:
        raise AssertionError(
            "%s：找不到 node 解释器（PATH 无 `node`，且 `NODE_EXE` 未设）。"
            "本例**必须实跑**，不允许静默 skip——探针不跑＝守卫只剩静态接线半边在执法。"
            "出路：① 手工跑先装/切 Node ≥24（nvm 或 scripts/bootstrap-dev.sh）；"
            "② 门禁内由 scripts/git-hooks/pre-commit 收敛 $NODE 后 export NODE_EXE。" % what)
    return node
