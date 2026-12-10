# -*- coding: utf-8 -*-
"""ARCH-16 / ARCH-19：action↔routes 一致性守卫 + node 侧 action 覆盖 ratchet 守卫。

背景（审计报告 §2.5）：
  - 小程序 `call('<action>')` 与 server 端 action 注册表**无自动一致性守卫**。
    现有 test_architecture.py A8 只校验「已注册 action → handler 存在」（代码侧向），
    不校验「测试调用的 action 是否都已注册」（测试侧向）——后端重命名 route →
    前端测试静默 404（dispatch 返回 404 但测试只断言 res.code，可能假绿）。
  - ratchet（test_coverage_family.py 的 ratchet 腿）只约束 Python 侧/覆盖率债务，node 侧 83 文件
    （测试主体）无等价 ratchet——新增小程序 action 可零测试过闸。

本文件两个硬闸（口径与 SSOT 扫描器 test_ssot_coverage.py / gen_coverage_matrix.py 对齐）：
  ARCH-16（正向一致性）：测试调用的每个 action 必须 ∈ index.js routes 注册表
    （防「后端重命名/删除 route → 测试静默 404」）。反向（注册必被覆盖）由
    ARCH-19 ratchet + 既有 L2 覆盖率 ratchet（coverage.ratchet.max_l2_backend_uncovered）
    承接，此处不再重复硬断。
  ARCH-19（node 侧 ratchet，只进不退）：registered − called（未覆盖 action）必须 ⊆
    guards.yaml node_ratchet.baseline 基线；且基线不得残留已不存在的 action。
    —— 新增 action 未配测试 → 未覆盖且不在基线 → FAIL；补测后可从基线移除（收紧）。

守卫的守卫：每条硬闸配必失败探针（铁律：守卫是空壳比没有守卫更危险）。
"""
import glob
import os
import re
import sys
from functools import lru_cache

from _arch_util import ROOT, read_text

sys.path.insert(0, os.path.join(ROOT, "tools"))
import gen_coverage_matrix as g  # noqa: E402  （复用 _strip_comments，与 L2 覆盖扫描同一口径）
from canon_schema import load_guards  # noqa: E402

TEST_GLOB = os.path.join(ROOT, "tests", "miniprogram", "*.test.js")

# U-P0-12：Japa 集成测试（server/tests/**/*.spec.ts）同为「已覆盖」证据源。
#
# 背景（结构性错位）：ARCH-19 原本只认 tests/miniprogram/*.test.js 的 call/route/runOps。
# 但 approval_flow.* / form_schema.* / notify_point.* 等是**后台/服务端能力**——
# 小程序根本没有 UI 入口，结构上永远不可能被 miniprogram 测试 call。于是这些 action
# 只能永久躺在 baseline 里「豁免」，即便 Japa 已真实覆盖也移除不掉，基线只增不减，
# 与「ratchet 只进不退」的设计初衷（加功能必须配测试）背道而驰。
#
# 故把 Japa spec 纳入 ARCH-19 的覆盖证据：Japa 走真 dispatch（POST /api + action），
# 比静态字面量更强。判据 = 注册 action 名以字符串字面量出现在**已剥离注释**的 spec 中。
SERVER_SPEC_GLOB = os.path.join(ROOT, "server", "tests", "**", "*.spec.ts")

# ARCH-19 基线所在段（guards.yaml，守卫配置单一事实源）
NODE_RATCHET_SECTION = "node_ratchet"
NODE_RATCHET_KEY = "baseline"

# 与 SSOT 扫描器（test_ssot_coverage.py _TEST_ACTION_CALL_RE）同族：
# call/route/runOps + 单双引号；注释剥离复用 gen_coverage_matrix._strip_comments
_ACTION_CALL_RE = re.compile(r"\b(?:call|route|runOps)\(\s*['\"]([a-zA-Z][a-zA-Z0-9_.]*)['\"]")

_ACTION_CALL_RE = re.compile(r"\b(?:call|route|runOps)\(\s*['\"]([a-zA-Z][a-zA-Z0-9_.]*)['\"]")

# 负例白名单：这些 action **本就应当未注册**，测试刻意调用它以断言 dispatch 返回 404。
# 典型：SEC-1「admin.login 直登入口已移除」——原为读路由表的静态检查，升级为
# 直打新后端的行为断言（比静态查表更强），于是代码里出现了真实的 call('admin.login')。
# ARCH-16 的意图是防「测试静默 404 假绿」，而这类调用恰恰断言了 404，故不属于违规。
#
# 单一事实源 = canon.d/guards.yaml 的 expected_unregistered_actions.actions
# （三处消费方共用：本文件 ARCH-16、tools/gen_action_index.py 文档生成、
#   tests/test_structural_governance.py ARCH-01 一致性校验）。
#
# 防开洞：白名单不是免检牌——test_arch16_negative_allowlist_is_asserted 另立硬闸，要求
# 每条白名单调用点在其后 NEGATIVE_ASSERT_WINDOW 行内必须出现 404 断言；只调不断言 = 逃票。
NEGATIVE_ASSERT_WINDOW = 15


def _expected_unregistered():
    """刻意未注册的 action 集合（单一事实源：canon.d/guards.yaml）。"""
    gcfg = load_guards()
    node = (gcfg.get("expected_unregistered_actions") or {}).get("actions") or {}
    return set(node.get("values") or [])


EXPECTED_UNREGISTERED = _expected_unregistered()


# ======================================================================
# 数据源（与 SSOT/L2 扫描器同口径）
# ======================================================================

def _registered_actions():
    """ARCH-16 判定用「已注册」集合 = scripts/lib/route_actions.py 的注册并集。

    并集覆盖所有生产可调用 action。只注册在一侧的 action（admin.userList 等）
    不得误判为「测试调用了未注册 action」——任一侧提供即不构成静默 404 风险。
    """
    sys.path.insert(0, os.path.join(ROOT, "scripts", "lib"))
    from route_actions import scan_registered_actions_union  # noqa: E402
    actions = scan_registered_actions_union()
    assert actions, "action 注册表为空 —— 守卫失去数据源"
    return actions


def _arch19_registered_actions():
    """ARCH-19 判定用「已注册」集合 = scripts/lib/route_actions.py 的注册并集。

    并集口径覆盖所有生产可调用 action；admin.devQuickLogin 等 admin-web 专用
    action 通过 guards.yaml baseline 豁免。
    """
    sys.path.insert(0, os.path.join(ROOT, "scripts", "lib"))
    from route_actions import scan_registered_actions_union  # noqa: E402
    actions = scan_registered_actions_union()
    assert actions, "action 注册表为空 —— 守卫失去数据源"
    return actions


def _iter_test_files():
    """tests/miniprogram/*.test.js（测试主体，与 L2 覆盖扫描同范围）。"""
    return sorted(glob.glob(TEST_GLOB))


@lru_cache(maxsize=1)
def _mp_test_docs():
    """[(文件路径, 注释剥离后文本)] —— 一次读盘供本模块全部 MP 侧扫描复用。

    本模块此前有三处（called / call_sites / call_count）各自把 145 个测试文件
    重新读盘 + 重新剥注释一遍，叠加 Japa 侧的逐 action 正则，整文件实测占
    GUARD_SUITE 可见耗时 61.9%（54.7s / 88.3s）。缓存只做「同样的读法只读一次」，
    不改变任何判据。
    """
    return tuple((p, g._strip_comments(read_text(p))) for p in _iter_test_files())


def _test_called_actions():
    """测试中被 call/route/runOps 调用的 action 集合（注释已剥离，防注释冒充）。"""
    called = set()
    for _, text in _mp_test_docs():
        called.update(_ACTION_CALL_RE.findall(text))
    return called


def _call_sites():
    """每个 action 的调用点 → [(文件绝对路径, 行号)]（负例白名单核验用）。"""
    sites = {}
    for p, text in _mp_test_docs():
        for lineno, line in enumerate(text.splitlines(), 1):
            for a in _ACTION_CALL_RE.findall(line):
                sites.setdefault(a, []).append((p, lineno))
    return sites


def _call_count_map():
    """每个 action 被小程序测试 call 的次数（ARCH-19 覆盖计数，报告用）。"""
    counts = {}
    for _, text in _mp_test_docs():
        for a in _ACTION_CALL_RE.findall(text):
            counts[a] = counts.get(a, 0) + 1
    return counts


# ======================================================================
# U-P0-12：Japa 覆盖证据源（ARCH-19 专用；ARCH-16 口径不变）
# ======================================================================

def _iter_server_spec_files():
    """server/tests/**/*.spec.ts（Japa 集成测试，含子目录）。"""
    return sorted(glob.glob(SERVER_SPEC_GLOB, recursive=True))


@lru_cache(maxsize=1)
def _japa_spec_text():
    """全部 Japa spec 的注释剥离后文本（一次读取，供多处复用）。"""
    return tuple((p, g._strip_comments(read_text(p))) for p in _iter_server_spec_files())


# spec 里出现的全部字符串字面量内容。用于把「逐 action 全量正则」换成「一次抽取 + 集合求交」：
# 原实现对每个注册 action 编译一次正则并扫遍全部 spec（实测 334 action × 224 spec ≈ 7.5 万次
# 大文本搜索），是本守卫耗时的主因。两者判据等价——action 被覆盖 ⇔ 它的完整引用形态
# （带引号的字面量）出现在已剥离注释的代码里。
_SPEC_LITERAL_RE = re.compile(r"['\"]([^'\"\n]{1,80})['\"]")


@lru_cache(maxsize=1)
def _japa_spec_literals():
    out = set()
    for _, text in _japa_spec_text():
        out.update(_SPEC_LITERAL_RE.findall(text))
    return frozenset(out)


def _japa_covered_actions(registered=None):
    """被 Japa spec 覆盖的 action 集合。

    判据：注册 action 名作为**字符串字面量**出现在已剥离注释的 spec 代码里
    （`'approval_flow.create_custom'` / `"..."`）。只匹配注册表中的 action，
    故不会把任意 `a.b` 形态的普通字符串误计为覆盖；注释先剥离，防注释冒充。

    `registered` 可传入以缩小匹配面（调用方通常已有该集合，避免全量正则）。
    """
    literals = _japa_spec_literals()
    if registered is None:
        # 独立调用（如探针/报告）：回退到并集注册表
        registered = _arch19_registered_actions()
    covered = set()
    for action in registered:
        if action in literals:
            covered.add(action)
    return covered


def _arch19_covered_actions(registered):
    """ARCH-19 的「已覆盖」口径 = 小程序测试 call ∪ Japa spec 覆盖。"""
    return _test_called_actions() | _japa_covered_actions(registered)


# ======================================================================
# ARCH-16：测试调用 ⊆ 注册表（正向一致性，硬闸）
# ======================================================================

def _arch16_violations(registered, called):
    """测试调用但未注册、且不属于负例白名单的 action 清单（空 = 通过）。"""
    return sorted(called - registered - set(EXPECTED_UNREGISTERED))


def test_arch16_test_called_actions_all_registered():
    """ARCH-16：测试调用的每个 action 必须 ∈ action 注册表（负例白名单除外）。

    防「后端重命名/删除 route → 测试静默 404」：A8 只保证注册→导出，本闸补
    「测试→注册」方向，两向闭合。
    """
    registered = _registered_actions()
    called = _test_called_actions()
    missing = _arch16_violations(registered, called)
    assert not missing, (
        "ARCH-16 失守：以下 action 被测试调用但未注册到 action 注册表"
        "（后端重命名/删除 route → 测试静默 404）：\n  %s\n"
        "处理：若 action 合法 → 后端补注册；若 action 已更名 → 同步修改测试调用；\n"
        "若 action 本就应不存在（如安全入口已移除）→ 登记 EXPECTED_UNREGISTERED 并断言 404。"
        % "\n  ".join(missing)
    )


def test_arch16_negative_allowlist_is_asserted():
    """白名单防开洞：负例调用必须在其后若干行内断言 404，否则白名单名存实亡。

    同时反向兜底：白名单里的 action 若已被注册（后端又把它加回来了），
    说明「该 action 应不存在」的前提已失效，须同步清理白名单与用例。
    """
    registered = _registered_actions()
    sites = _call_sites()

    for action in EXPECTED_UNREGISTERED:
        assert action not in registered, (
            "guards.yaml expected_unregistered_actions 中的 %s 已被注册 ——「应不存在」的"
            "前提失效，请从清单移除并改为正向用例" % action
        )
        assert action in sites, (
            "guards.yaml expected_unregistered_actions 中的 %s 在测试中已无调用点 —— "
            "清单项失效，请清理" % action
        )
        for path, lineno in sites[action]:
            lines = g._strip_comments(read_text(path)).splitlines()
            window = lines[lineno:lineno + NEGATIVE_ASSERT_WINDOW]
            assert any("404" in ln for ln in window), (
                "负例白名单 %s 的调用点 %s:%d 后 %d 行内未断言 404 —— 只调不断言 = 逃票，"
                "ARCH-16 对该 action 将彻底失明"
                % (action, os.path.basename(path), lineno, NEGATIVE_ASSERT_WINDOW)
            )


def test_arch16_guard_catches_violation():
    """守卫的守卫：喂「测试调用未注册 action」集合必须产生违规（防空壳）。"""
    registered = _registered_actions()
    victim = next(iter(sorted(registered)))
    fake_called = set(registered) | {victim + ".renamed"}
    violations = _arch16_violations(registered, fake_called)
    assert victim + ".renamed" in violations, "ARCH-16 未能识别未注册 action —— 守卫是空壳"


# ======================================================================
# ARCH-19：node 侧 ratchet（未覆盖 ⊆ 基线；基线无残留；只进不退）
# ======================================================================

def _load_node_ratchet_baseline():
    """guards.yaml node_ratchet.baseline 未覆盖基线（{note, values}）。

    结构校验与本文件自持（load_guards 已按 _list_containers 强校验 note/values/expires，
    此处再断言语义，防解析漂移）。
    """
    gcfg = load_guards()
    node = gcfg.get(NODE_RATCHET_SECTION)
    bl = (node or {}).get(NODE_RATCHET_KEY)
    if not isinstance(bl, dict) or not bl.get("note"):
        raise AssertionError("guards.yaml node_ratchet.baseline 必须含 note（基线须说明理由）")
    values = bl.get("values")
    if not isinstance(values, list) or not all(isinstance(v, str) for v in values):
        raise AssertionError("guards.yaml node_ratchet.baseline.values 必须是字符串 list")
    return set(values)


def _arch19_violations(registered, called, baseline):
    """ARCH-19 ratchet 违规（(new_uncovered, stale) 均空 = 通过）。

    new_uncovered：registered − called 中不在基线的 action（新增未配测试 → FAIL）。
    stale：基线条目已不在 registered（action 已删/更名 → 基线须清理，只进不退）。
    """
    uncovered = registered - called
    new_uncovered = sorted(uncovered - baseline)
    stale = sorted(baseline - registered)
    return new_uncovered, stale


def test_arch19_node_ratchet_uncovered_within_baseline():
    """ARCH-19：未覆盖 action ⊆ 基线，且基线无残留（新增 action 必须配测试）。

    覆盖口径（U-P0-12 起）= 小程序测试 call ∪ Japa spec 覆盖——后者让「后台/服务端
    专属 action」也能凭 Japa 集成测试出清豁免（它们结构上不可能被小程序调用）。
    """
    registered = _arch19_registered_actions()
    called = _arch19_covered_actions(registered)
    baseline = _load_node_ratchet_baseline()
    new_uncovered, stale = _arch19_violations(registered, called, baseline)
    problems = []
    if new_uncovered:
        problems.append(
            "新增未覆盖 action（已注册，但 tests/miniprogram/*.test.js 零 call 且"
            " server/tests/**/*.spec.ts 零覆盖，未登记豁免）：\n  %s\n"
            "处理：补测试（小程序 call 或 Japa spec，推荐）；或确需豁免时登记"
            " guards.yaml node_ratchet.baseline（人工承认欠账，附理由）。"
            % "\n  ".join(new_uncovered)
        )
    if stale:
        problems.append(
            "基线残留（action 已不在 routes 注册表，应清理——ratchet 只进不退）：\n  %s"
            % "\n  ".join(stale)
        )
    assert not problems, "ARCH-19 node 侧 ratchet 失守：\n" + "\n".join(problems)


def test_arch19_guard_catches_new_uncovered():
    """守卫的守卫①：伪造「新增未覆盖 action」必须被拦下（防空壳）。"""
    registered = _arch19_registered_actions()
    called = _arch19_covered_actions(registered)
    baseline = _load_node_ratchet_baseline()
    # 取一个当前已覆盖、且不在基线的 action，从 called 中移除 → 变成「未覆盖且不在基线」
    victims = sorted(called - baseline)
    assert victims, "探针前提失效：找不到「已覆盖且不在基线」的 action"
    victim = victims[0]
    fake_called = called - {victim}
    new_uncovered, _ = _arch19_violations(registered, fake_called, baseline)
    assert victim in new_uncovered, "ARCH-19 未能识别新增未覆盖 action —— 守卫是空壳"


def test_arch19_guard_catches_stale_baseline():
    """守卫的守卫②：伪造「基线残留已不存在的 action」必须被拦下（防空壳）。"""
    registered = _arch19_registered_actions()
    called = _arch19_covered_actions(registered)
    baseline = _load_node_ratchet_baseline()
    fake_baseline = baseline | {"ghost.removed.action"}
    _, stale = _arch19_violations(registered, called, fake_baseline)
    assert "ghost.removed.action" in stale, "ARCH-19 未能识别基线残留 —— 守卫是空壳"


# ======================================================================
# U-P0-12：Japa 覆盖证据源的「守卫的守卫」
# ======================================================================

def test_arch19_japa_source_is_wired_and_not_spoofable():
    """Japa 覆盖证据必须真实接线、且注释不能冒充覆盖。

    ① 接线：至少有一个注册 action 是靠 Japa spec（而非小程序测试）被认定为覆盖的——
       否则说明该证据源根本没生效，豁免永远出不清（U-P0-12 的结构性病灶）。
    ② 防冒充：写有 action 字面量的**纯注释**不得被算作覆盖——判据必须先剥离注释。
    """
    registered = _arch19_registered_actions()
    mini = _test_called_actions()
    japa = _japa_covered_actions(registered)
    assert japa, (
        "Japa 覆盖证据源未生效：server/tests/**/*.spec.ts 中未命中任何注册 action —— "
        "ARCH-19 将永远只能靠小程序测试，后台专属 action 的豁免无法出清"
    )
    only_japa = sorted(japa - mini)
    assert only_japa, (
        "Japa 证据源虽命中，但没有任何 action 是「仅靠 Japa」覆盖的 —— "
        "无法证明它对小程序覆盖不到的 action 起作用（接线形同虚设）"
    )

    # 防注释冒充：构造一段只含注释的代码，字面量不得被计为覆盖
    probe_doc = "// call('approval_flow.create_custom') 只是注释里的说明\nconst x = 1\n"
    pat = re.compile(r"['\"]approval_flow.create_custom['\"]")
    assert pat.search(probe_doc), "探针前提失效：注释里应能搜到该字面量"
    assert not pat.search(g._strip_comments(probe_doc)), (
        "注释未被剥离 → 注释里的 action 字面量会冒充真实覆盖，ratchet 形同虚设"
    )


def test_arch19_japa_probe_catches_missing_coverage():
    """守卫的守卫③：把 Japa 覆盖从证据中抽掉，对应 action 必须重新变回「未覆盖」。"""
    registered = _arch19_registered_actions()
    japa = _japa_covered_actions(registered)
    mini = _test_called_actions()
    only_japa = sorted(japa - mini)
    assert only_japa, "探针前提失效：没有「仅 Japa 覆盖」的 action 可供抽除"
    victim = only_japa[0]
    baseline = _load_node_ratchet_baseline()
    # 模拟「Japa 证据源失效」：覆盖集合退回只剩小程序口径
    new_uncovered, _ = _arch19_violations(registered, mini, baseline - {victim})
    assert victim in new_uncovered, (
        "抽掉 Japa 覆盖后 %s 未重新变回未覆盖 —— Japa 证据源未被真正消费（空壳）" % victim
    )


# ======================================================================
# ARCH-21（U-P0-01 · ）：ACTION_META fail-closed 结构守卫
#
# 背景：POST /api 可达性 = 显式表 ACTION_TO_HANDLER ∪ 约定（ACTION_TO_MODULE 前缀 ×
#   Controller **任意**导出函数名）。checkActionAuth 原对零 META 名 return 跳过鉴权
#   （fail-open），实测可达 434 / 登记 323 / 零 META 别名 111，匿名可写库
#   （红线取证：client.errorReport 匿名返回 code 0）。修复＝零 META → 404（候选 A）。
#
# 修复后「可执行面 ⊆ META」由四道互不成环的硬闸钉死（违规恒 0、不设 baseline 豁免）：
#   G1 死登记=0：META ⊆ 可解析（显式表 ∪ 前缀+导出函数）——登记了却分发不到的名字，
#      客户端永远 404，属「生成正确、注释说谎」同族漂移。
#   G2 显式表 ⊆ META：唯一还能绕开鉴权登记的入口（零 META 的显式条目会被鉴权闸 404 成死链）。
#   G3 应用消费面 ⊆ META：miniprogram/ + admin-web/src 源码调用的 action 若不在 META，
#      fail-closed 下必为线上 404 死链——本闸把 §二·2「111 条零真实调用方」的结论焊成持续监控。
#   G4 fail-closed 接线钉：checkActionAuth 的 !meta 分支必须是 throw ApiError(404)，
#      回退成 return 即红（G1–G3 全部依赖它兜住约定别名面；与 Japa 红线 T1 互为动静双保险）。
# 守卫的守卫：G1/G2 的解析器与判据函数逐一配变异探针（铁律：守卫是空壳比没有更危险）。
# ======================================================================

REGISTRY_TS = os.path.join(ROOT, "server", "app", "api", "registry.ts")
CONTROLLER_EXPORT_RE = re.compile(r"^export\s+(?:async\s+)?function\s+(\w+)", re.M)
CONTROLLER_EXPORT_CONST_RE = re.compile(r"^export\s+const\s+(\w+)", re.M)
# 兼容 AdminController.ts 这类 re-export 桶：export { a, b, c as d }（导出名取 as 右侧）
CONTROLLER_EXPORT_BLOCK_RE = re.compile(r"export\s*\{([^}]*)\}", re.S)
CONSUME_CALL_RE = re.compile(
    r"\b(?:call|post|route|runOps)\(\s*['\"]([a-z][a-zA-Z0-9_.]*\.[a-zA-Z0-9_.]+)['\"]")
CONSUME_ACTION_FIELD_RE = re.compile(
    r"\baction:\s*['\"]([a-z][a-zA-Z0-9_.]*\.[a-zA-Z0-9_.]+)['\"]")
_APP_SCAN_DIRS = ("miniprogram", os.path.join("admin-web", "src"))


def _top_object_keys(lines, start_prefix):
    """`export const X ... = { ... }` 顶层字符串键（与 test_action_meta_guard 同族解析）。"""
    start = None
    for i, line in enumerate(lines):
        if line.startswith(start_prefix):
            start = i
            break
    assert start is not None, "registry.ts 里找不到 %s——本守卫解析前提失效" % start_prefix
    end = start + 1
    while end < len(lines) and lines[end].strip() != "}":
        end += 1
    assert end < len(lines), "%s 的对象字面量没有顶格 }（结构变化，解析器需升级）" % start_prefix
    return set(re.findall(r"'([a-z][a-zA-Z0-9_.]*)'\s*:", "\n".join(lines[start:end])))


def _registry_tables():
    """(ACTION_META keys, ACTION_TO_HANDLER keys, 前缀→Controller 路径)。"""
    text = g._strip_comments(read_text(REGISTRY_TS))
    lines = text.split("\n")
    meta = _top_object_keys(lines, "export const ACTION_META")
    explicit = _top_object_keys(lines, "export const ACTION_TO_HANDLER")
    imports = dict(re.findall(r"import \* as (\w+) from '([^']+)'", text))
    seg_start = text.index("export const ACTION_TO_MODULE")
    seg_end = text.index("export const ACTION_TO_HANDLER")
    entries = re.findall(r"^\s+([a-z_][a-zA-Z0-9_]*)\s*:\s*(\w+)\s*[,}]",
                         text[seg_start:seg_end], re.M)
    prefix_to_file = {}
    for prefix, alias in entries:
        assert alias in imports, "ACTION_TO_MODULE 引用了未知 import 别名 %s（解析器需升级）" % alias
        # ESM import 用 .js 后缀，源文件是 .ts
        prefix_to_file[prefix] = os.path.normpath(os.path.join(
            ROOT, "server", "app", "api", imports[alias].replace(".js", ".ts")))
    return meta, explicit, prefix_to_file


def _controller_exports(path):
    """Controller 模块的全部导出函数名（function / const / re-export 桶三形态）。"""
    text = g._strip_comments(read_text(path))
    names = set(CONTROLLER_EXPORT_RE.findall(text))
    names |= set(CONTROLLER_EXPORT_CONST_RE.findall(text))
    for block in CONTROLLER_EXPORT_BLOCK_RE.findall(text):
        for item in block.split(","):
            item = item.strip()
            if item:
                names.add(re.split(r"\s+as\s+", item)[-1].strip())
    return names


def _convention_reachable(prefix_to_file):
    """约定面可达名 = 前缀 × Controller 导出函数名（与 ApiController 分发逻辑同构）。"""
    out = set()
    for prefix, path in prefix_to_file.items():
        assert os.path.exists(path), "ACTION_TO_MODULE 指向不存在的文件 %s" % path
        for fn in _controller_exports(path):
            out.add("%s.%s" % (prefix, fn))
    return out


def _app_consumed_actions():
    """应用源码（剥注释、剔测试/d.ts）里出现的 action 字符串集合。"""
    consumed = set()
    for base in _APP_SCAN_DIRS:
        for dirpath, dirs, files in os.walk(os.path.join(ROOT, base)):
            if "node_modules" in dirpath:
                continue
            for fn in files:
                if not fn.endswith((".ts", ".js", ".vue")):
                    continue
                if fn.endswith((".d.ts", ".test.ts", ".spec.ts")):
                    continue
                text = g._strip_comments(read_text(os.path.join(dirpath, fn)))
                consumed.update(CONSUME_CALL_RE.findall(text))
                consumed.update(CONSUME_ACTION_FIELD_RE.findall(text))
    return consumed


def _checkactionauth_failopen_block(registry_text):
    """返回 checkActionAuth 中 `!meta` 分支体源码；分支缺失或已是 throw 则返回 None。"""
    idx = registry_text.find("export async function checkActionAuth")
    assert idx >= 0, "registry.ts 里找不到 checkActionAuth——G4 解析前提失效"
    m = re.search(r"if\s*\(\s*!meta\s*\)\s*\{(.*?)\}", registry_text[idx:], re.S)
    if not m:
        return None
    body = m.group(1)
    return body if "throw" not in body else None


def _arch21_violations(meta, explicit, raw, consumed):
    """(dead_meta, explicit_no_meta, consumed_no_meta) 三组违规（均空 = 通过）。"""
    return (sorted(meta - raw), sorted(explicit - meta), sorted(consumed - meta))


def test_arch21_meta_names_all_resolvable():
    """G1 死登记=0：每个 ACTION_META 名必须可解析（显式表 ∪ 前缀+导出函数）。"""
    meta, explicit, p2f = _registry_tables()
    raw = explicit | _convention_reachable(p2f)
    consumed = _app_consumed_actions()
    assert consumed, "应用侧未扫到任何 action 字面量——消费面解析器失联（守卫变空壳）"
    dead, _, _ = _arch21_violations(meta, explicit, raw, consumed)
    assert not dead, (
        "以下 action 已登记 ACTION_META 但分发解析不到（客户端永远 404 的死登记）：\n  %s\n"
        "处理：补 ACTION_TO_HANDLER 显式映射，或对齐 Controller 导出函数名。" % "\n  ".join(dead))


def test_arch21_explicit_entries_all_have_meta():
    """G2 显式表 ⊆ META：ACTION_TO_HANDLER 的键不得逃开鉴权登记面。

    fail-closed 后零 META 的显式条目 = 分发得到、鉴权必死 → 「保存即 404」死链。
    （同族既有闸：test_action_meta_guard 独立解析双表——两张网眼口径不同的守卫，防单点失修。）
    """
    meta, explicit, _ = _registry_tables()
    _, missing, _ = _arch21_violations(meta, explicit, set(), set())
    assert not missing, (
        "以下 action 已登记可执行但未登记 ACTION_META（fail-closed 下=保存即 404 的死链）：\n  %s"
        % "\n  ".join(missing))


def test_arch21_app_consumed_actions_all_have_meta():
    """G3 应用消费面 ⊆ META：产品源码调用的 action 必须已登记鉴权。

    fail-closed 下调用零 META 名必 404——本闸把「111 条别名零真实调用方」的一次性
    取证（方案 §二·2）焊成持续监控：新增调用未登记名 = 提交前即红，而非线上坏链。
    """
    meta, explicit, p2f = _registry_tables()
    consumed = _app_consumed_actions()
    _, _, missing = _arch21_violations(meta, explicit, set(), consumed)
    assert not missing, (
        "以下 action 被小程序/后台源码调用却未登记 ACTION_META，"
        "fail-closed 上线后即线上 404 死链：\n  %s" % "\n  ".join(missing))


def test_arch21_checkactionauth_is_fail_closed_wired():
    """G4 接线钉：checkActionAuth 的 !meta 分支必须是拒绝（throw），禁回退静默 return。

    G1–G3 之所以不必把「约定面 111 条别名」钉成违规恒 0，全靠本分支拒绝——
    回退即整组守卫的语义地基塌陷，故源级 pin + 探针双保险（行为级见 Japa 红线 T1）。
    """
    text = g._strip_comments(read_text(REGISTRY_TS))
    block = _checkactionauth_failopen_block(text)
    assert block is None, (
        "checkActionAuth 的零 META 分支不含 throw —— U-P0-01 fail-open 回退，"
        "约定别名面重新免鉴权可达。违规分支体：%s" % block.strip()[:120])


def test_arch21_probes_catch_violations():
    """守卫的守卫：三类集合注入 + fail-open 回退样例，判据函数必须全部报违规（防恒绿空壳）。"""
    meta, explicit, p2f = _registry_tables()
    raw = explicit | _convention_reachable(p2f)
    consumed = _app_consumed_actions()
    assert meta and explicit and raw >= meta, "registry 解析异常——探针前提失效"

    # ① 死登记：META 注入不可解析名
    dead, _, _ = _arch21_violations(meta | {"ghost.reg"}, explicit, raw, consumed)
    assert "ghost.reg" in dead, "G1 探针失敏：死登记未被识别"
    # ② 显式表注入零 META 名（≈「新增导出/映射未登记鉴权」）
    _, missing, _ = _arch21_violations(meta, explicit | {"ghost.entry"}, raw, consumed)
    assert "ghost.entry" in missing, "G2 探针失敏：零 META 显式条目未被识别"
    # ③ 消费面注入未登记名（≈「产品调用了别名/未登记 action」）
    _, _, c_missing = _arch21_violations(meta, explicit, raw, consumed | {"ghost.consumed"})
    assert "ghost.consumed" in c_missing, "G3 探针失敏：幽灵消费未被识别"
    # ④ G4：把 throw 分支还原成 fail-open 原文，接线钉必须报违规
    fail_open_snippet = (
        "export async function checkActionAuth() {\n"
        "  const meta = ACTION_META[action]\n"
        "  if (!meta) {\n    // 未知 action \u2192 跳过鉴权\n    return\n  }\n}\n")
    assert _checkactionauth_failopen_block(fail_open_snippet) is not None, (
        "G4 探针失敏：fail-open 样例未被识别——接线钉是空壳")
    fixed_snippet = fail_open_snippet.replace("    return", "    throw new ApiError(404, 'x')")
    assert _checkactionauth_failopen_block(fixed_snippet) is None, "G4 反向误报"


# ======================================================================
# 报告辅助（直接跑本文件时打印覆盖统计，供基线审查）
# ======================================================================

def _print_snapshot():
    """打印当前 action 覆盖快照（--snapshot 用，类比 tools/coverage_ratchet.py）。

    ⚠️ 口径必须与 ARCH-19 硬闸**完全一致**（含 Japa 证据源）——否则报告会显示一批
    「其实已被 Japa 覆盖」的假未覆盖项，误导基线审查（U-P0-12 的 note 失真正源于此类漂移）。
    """
    registered = _registered_actions()
    called = _arch19_covered_actions(registered)
    japa = _japa_covered_actions(registered)
    counts = _call_count_map()
    uncovered = sorted(registered - called)
    print("注册 action %d / 覆盖 %d（小程序 call %d ∪ Japa spec %d）/ 未覆盖 %d"
          % (len(registered), len(called), len(_test_called_actions()), len(japa), len(uncovered)))
    print("未覆盖 action（ARCH-19 基线审查）：")
    for a in uncovered:
        print("  - %s" % a)
    print("已覆盖 action（call 次数）示例：")
    for a in sorted(counts)[:10]:
        print("  %s: %d" % (a, counts[a]))


if __name__ == "__main__":
    if "--snapshot" in sys.argv:
        _print_snapshot()
        sys.exit(0)
    import pytest
    pytest.main([__file__, "-v"])
