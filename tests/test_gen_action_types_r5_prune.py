# -*- coding: utf-8 -*-
"""R5「按成员剪枝」生成器层红/绿自证闸（老板 2026-10-13 裁「甲」，待办 行50 子项①）。

现场问题：`gen_action_types.ts::refineOut` 的收敛规则 R5 原为**整段弃投**——推导出的 out
文本里只要出现一枚消费端无法解析的类型名（非 DTO 名册、非内置、闭包收割也救不动），
整个 `{…}` 内联对象判 `{out:null, kind:'loose'}`。一处坏成员拖垮全部好成员，端上整条
action 拿 unknown。裁决＝只摘除不可解析的**顶层成员**，其余成员保留进 out，被摘成员
登记 `server/scripts/tmp/contract-todo.md`，不静默蒸发。

本闸怎么自证（**不复制剪枝逻辑**，避免「两套口径」新债，与可空位量化闸同一探针模式）：
  把真生成器原样拷到 gitignored 的 `server/scripts/tmp/`，打 3 处锚点补丁（ROOT 多上跳一级、
  两枚 `./lib/…` 相对 import 跟着上跳一级——探针落 tmp/ 时 `./lib/` 会指向不存在的 tmp/lib/，
  tsx 必报 ERR_MODULE_NOT_FOUND），再在文末**追加**一段直接调用真 `refineOut` 的红/绿夹具：
    · 绿①（混合成员）：`{ total; items; detail: MysteryShape }` → 部分 out 存活、
      含 total/items、不含 detail 与 MysteryShape、pruned 登记 detail；
    · 红①（全员不可解析）：out 仍为空——绝不产出空对象假契约；
    · 红②（顶层 union）：不可剪形态维持整段弃投；
    · 红③（嵌套坏名）：整枚外层成员被摘、不往层里钻；
    · 绿②（干净对象）：行为与旧一致，不带剪枝痕迹。
  落盘走真生成器自带的 `--out-dir` 通道，影子产物只落 `scripts/tmp/`，入库契约零覆盖风险。
补丁锚点与判据行全部带 `count == 1` 断言：生成器一旦改形状，本闸先红在「探针失效」上，
不会悄悄给出一个假的绿（假绿比红更贵）。
"""
import inspect
import os
import shutil
import subprocess

from _node_util import require_node
import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GENERATOR = os.path.join(ROOT, "server", "scripts", "gen_action_types.ts")
PRUNE_LIB = os.path.join(ROOT, "server", "scripts", "lib", "out_member_prune.ts")
PROBE_SRC = os.path.join(ROOT, "server", "scripts", "tmp", "gen_r5_prune_probe.ts")
# 影子产物整体落独立目录，经真生成器自带的 `--out-dir` 通道写入（入库契约零覆盖风险）
PROBE_OUT_DIR = os.path.join(ROOT, "scripts", "tmp", "contract-r5-prune-probe")
PROBE_OUT = os.path.join(PROBE_OUT_DIR, "action-contract.d.ts")
PROBE_DTOS = os.path.join(PROBE_OUT_DIR, "dtos.d.ts")

# (锚点原文, 替换文, 这一刀在做什么)
_PATCHES = (
    (
        "const ROOT = path.resolve(__dirname, '..', '..')",
        "const ROOT = path.resolve(__dirname, '..', '..', '..')",
        "探针落在 server/scripts/tmp/，多上跳一级才回到仓库根",
    ),
    (
        "from './lib/in_type_guard.js'",
        "from '../lib/in_type_guard.js'",
        "探针落 tmp/ 后 `./lib/…` 会指向不存在的 tmp/lib/ ⇒ tsx 必红；多上跳一级才回到真正的 "
        "server/scripts/lib/（与可空位量化闸同因同治）",
    ),
    (
        "from './lib/out_member_prune.js'",
        "from '../lib/out_member_prune.js'",
        "R5 按成员剪枝的判据单源（2026-10-13 裁「甲」新增的第二枚相对 import），上跳理由同上；"
        "锚点 count==1＝生成器改写法时本闸先红在「探针失效」上",
    ),
)

# 追加在探针文末的红/绿夹具：直接调真 refineOut，任何一条不符即 [R5_PRUNE_FAIL] + exit 1
_PROBE_TAIL = """
// ==== R5 按成员剪枝探针（守卫注入的红/绿自证；见 tests/test_gen_action_types_r5_prune.py）====
{
  const dto = new Set<string>()
  const fail = (msg: string): never => { console.error('[R5_PRUNE_FAIL] ' + msg); process.exit(1) }
  // 绿①（混合成员）：只摘不可解析的顶层成员，其余留在 out，被摘成员有登记
  const g1 = refineOut('{ code: number; msg: string; data: { total: number; items: string[]; detail: MysteryShape } }', dto)
  if (!g1.out) fail('绿①：混合成员应产出部分 out（旧整段弃投回潮）')
  if (!g1.out!.includes('total') || !g1.out!.includes('items')) fail('绿①：其余成员未留在 out')
  if (g1.out!.includes('detail') || g1.out!.includes('MysteryShape')) fail('绿①：被剪成员漏进 out 面')
  if (!(g1.pruned || []).includes('detail')) fail('绿①：pruned 登记缺 detail')
  // 红①（全员不可解析）：out 仍为空——绝不产出空对象假契约
  const r1 = refineOut('{ code: number; msg: string; data: { ghost: MysteryShape } }', dto)
  if (r1.out || r1.pruned) fail('红①：无可留成员时不得出 out')
  if (r1.kind !== 'loose') fail('红①：应照旧 loose 登记待补')
  // 红②（顶层 union）：不可剪形态维持整段弃投
  const r2 = refineOut('{ alpha: number; ghost: MysteryShape } | { beta: string }', dto)
  if (r2.out || r2.pruned) fail('红②：union 形态不得按成员剪')
  // 红③（嵌套坏名）：整枚外层成员被摘、不往层里钻
  const r3 = refineOut('{ code: number; msg: string; data: { ok: number; obj: { x: number; y: MysteryShape } } }', dto)
  if (!r3.out) fail('红③：外层坏成员摘除后 ok 应留在 out')
  if (r3.out!.includes('obj')) fail('红③：嵌套坏名须整枚摘外层成员，不得漏层')
  if (!(r3.pruned || []).includes('obj')) fail('红③：pruned 登记缺 obj')
  // 绿②（干净对象）：与旧行为一致，不带剪枝痕迹
  const g2 = refineOut('{ code: number; msg: string; data: { total: number } }', dto)
  if (!g2.out || g2.pruned) fail('绿②：干净对象不得带上剪枝痕迹')
  console.log('[R5_PRUNE_OK]')
}
"""


def _node_exe():
    return require_node("TS 生成器探针")


def _build_probe_source(gen_src: str) -> str:
    """逐刀打补丁＋文末追加红/绿夹具；任一锚点不是恰好 1 处命中即抛错（探针失效必须显式红）。"""
    out = gen_src
    for old, new, why in _PATCHES:
        n = out.count(old)
        if n != 1:
            raise AssertionError(
                "gen_action_types.ts 探针锚点失配（命中 %d 处，期望 1 处）：%s\n"
                "这一刀的用意：%s\n生成器已改形状，先按新形状更新 _PATCHES，否则探针结果不可信。"
                % (n, old[:70], why)
            )
        out = out.replace(old, new)
    return out + _PROBE_TAIL


def _measure():
    """跑影子生成器探针，返回 (returncode, stdout, stderr)。node/tsx 缺失时 skip。"""
    node = _node_exe()
    server_node_modules = os.path.join(ROOT, "server", "node_modules")
    if not os.path.isdir(server_node_modules):
        pytest.skip("server/node_modules 缺失：探针无法 import typescript/tsx（先跑 scripts/bootstrap-dev.sh）")

    with open(GENERATOR, encoding="utf-8") as fh:
        gen_src = fh.read()
    probe_src = _build_probe_source(gen_src)
    os.makedirs(os.path.dirname(PROBE_SRC), exist_ok=True)
    os.makedirs(PROBE_OUT_DIR, exist_ok=True)
    with open(PROBE_SRC, "w", encoding="utf-8") as fh:
        fh.write(probe_src)
    # tsx 的模块解析按**文件位置**逐级上找 node_modules，故探针必须落在 server/ 子树内
    cmd = [node, "--import", "tsx", os.path.relpath(PROBE_SRC, os.path.join(ROOT, "server")),
           "--out-dir", PROBE_OUT_DIR]
    try:
        res = subprocess.run(
            cmd, cwd=os.path.join(ROOT, "server"), capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=300,
        )
        return res.returncode, res.stdout, res.stderr
    finally:
        for p in (PROBE_SRC, PROBE_DTOS, PROBE_OUT):
            try:
                os.remove(p)
            except OSError:
                pass
        shutil.rmtree(PROBE_OUT_DIR, ignore_errors=True)


def test_probe_patches_apply_cleanly():
    """探针锚点自查：每刀各命中一次，且真生成器确已接入剪枝判据（生成器改形状时本条先红）。"""
    with open(GENERATOR, encoding="utf-8") as fh:
        gen_src = fh.read()
    src = _build_probe_source(gen_src)
    assert "pruneUnresolvedMembers(data, dtoNames)" in gen_src, (
        "refineOut 的 R5 分支不再调用按成员剪枝判据＝整段弃投回潮，裁决流失"
    )
    assert "if (refined.pruned && refined.pruned.length > 0)" in gen_src, (
        "buildFinalOutTypes 不再登记被摘成员＝剪枝静默蒸发，待补清单失明"
    )
    assert "[R5_PRUNE_OK]" in src, "红/绿夹具未追加到探针文末"


def test_prune_lib_registered():
    """判据单源文件存在且导出三件套（BUILTIN_TYPES／hasUnresolvedRefs／pruneUnresolvedMembers）。"""
    assert os.path.isfile(PRUNE_LIB), "缺 server/scripts/lib/out_member_prune.ts（R5 剪枝判据单源）"
    with open(PRUNE_LIB, encoding="utf-8") as fh:
        lib = fh.read()
    for sym in ("export const BUILTIN_TYPES", "export function hasUnresolvedRefs",
                "export function pruneUnresolvedMembers"):
        assert sym in lib, "判据单源缺导出：%s" % sym


def test_r5_prune_probe_passes():
    """生成器层红/绿自证：真 refineOut 对五枚夹具的判定必须与裁决逐条一致（探针 rc==0 且打 OK）。"""
    rc, out, err = _measure()
    assert rc == 0, "R5 剪枝探针跑挂（exit %s）：\n%s\n%s" % (rc, out[-1200:], err[-1200:])
    assert "[R5_PRUNE_OK]" in out, "探针未打出 OK（可能被 fail() 提前截停）：\n%s" % (out[-800:] + err[-800:])


# ======================================================================
# 守卫的守卫：夹具切分逻辑本身防「假绿」
# ======================================================================
def test_probe_tail_fails_when_wholesale_discard_returns():
    """夹具自查：若 refineOut 回潮为整段弃投（绿①无 out），探针必落 [R5_PRUNE_FAIL] 而非静默通过。"""
    tail = _PROBE_TAIL
    assert "if (!g1.out) fail(" in tail and "process.exit(1)" in tail, (
        "夹具缺 fail-fast＝回潮会给出假绿"
    )


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
