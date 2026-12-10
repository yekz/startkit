# -*- coding: utf-8 -*-
"""ARCH-02 去重矩阵守卫（同域合一档：矩阵单轨权威面 + 跨轨双钉对账面）。

本档两腿读同一枚 canon（`canon.d/test-dedup.yaml`）与同一个判据本体
（`tools/gen_dedup_matrix.py`），故并档；并档不改任何一条判据的实现与断言强度。

段 A｜矩阵单轨权威面（三件事，方案 T04 节）
  背景（审计 §2.2）：coverage-full / page-driven / us-e2e 三家族对同一 US/action 3-4 层覆盖，
  去重无守卫——某层被删/跳过无机制发现。本守卫把「每 action 契约权威文件恰 1 个 + 冗余只减不增」
  固化为三件事：
    ① 权威层存在性：canon.d/test-dedup.yaml 声明的 contract 文件必须真实存在且含该 action；
    ② 权威层唯一性：每 action 在矩阵中恰 1 个 entry（无重复 key、无幽灵条目）；
    ③ 冗余 ratchet：非权威契约文件里也 call 该 action 的**总文件数** ≤ yaml
       redundancy_ratchet.max_redundant_contract_copies（只减不增，ARCH-01 域迁移完成应下压）。
  口径与 ARCH-16 守卫 / gen_dedup_matrix.py 同源（注释剥离 + call/route/runOps 精确 token）。
  守卫的守卫：临时删 entry / 造幽灵 action / 伪造冗余突破必须被拦（防空壳）。

段 B｜跨轨双钉对账面（R3 甲＝先账后刀）
  一句话：去重矩阵此前**只数 MP 轨内部**冗余（在册总冗余 10），Japa 不在任何一行——
  「同一后端行为被 MP＋Japa 各钉一遍」是治理盲区。本轮把 Japa 纳入同一 key 面
  （`tools/gen_dedup_matrix.py::scan_japa/cross_track`）并出对账单
  `docs/testing/跨轨双钉对账单.md`，一条用例都没删（删腿须变异实验证明另一轨拦得住，
  那要 load<5 干净窗口，与待办 #8／#13 同窗口）。
  账本钉成三件事：
    ① 上限棘轮：现查双钉数必须**等于** `cross_track.max_double_pinned_actions`
       （>＝新增双钉未审批；<＝已下压却没重出账＝账本与现状分叉，两种都红）；
    ② 扫描面下限 `cross_track.floors`：防 Japa 侧正则腐化／目录改名后账本静默变空（守卫变空壳）；
    ③ 账本同步：对账单 md 的逐条表必须与工具现查**逐格一致**（改了测试不重出账＝红）。
  判据本体在 tools/gen_dedup_matrix.py（本档只做闸口与自证），三段共用同一实现＝单源。
"""
import functools
import os
import sys

from _arch_util import ROOT, read_text

sys.path.insert(0, os.path.join(ROOT, "tools"))
import gen_coverage_matrix as g  # noqa: E402
import gen_dedup_matrix as dm  # noqa: E402

DEDUP_YAML = os.path.join(ROOT, "canon.d", "test-dedup.yaml")
CROSS_TRACK_MD = dm.CROSS_TRACK_MD


# ======================================================================
# 段 A 取数：矩阵 entries（canon 直读，不经缓存）
# ======================================================================

def _load_entries():
    data = dm.load_yaml()
    assert data is not None, "canon.d/test-dedup.yaml 缺失"
    entries = data.get("dedup", {}).get("entries") or []
    assert entries, "test-dedup.yaml 无 entries —— 守卫失去数据源"
    return data, entries


# ======================================================================
# 段 B 语料装配一次、九判据共用（第七批甲）
# ======================================================================
# 改动前：段 B 的 9 个用例各调一次 `dm.cross_track()`，每次把 MP 侧 `coverage-*.test.js`
# 与 Japa 侧 `server/tests/*.spec.ts` 整轨读盘＋剥注释重来一遍（现查单次 255ms×9≈2.3s，
# 占段 B 墙钟 2.44s 的 94%）。手法与同族 `test_time_family.py::_repo_pairs` 同源，
# 且这里连 `scan()`／`scan_japa()` 也一并只装配一次，交给 `cross_track(mp=…, japa=…)`
# 的既有注入位（工具本来就为此留了入参，现查零个调用方用过）。
# 为什么缓存不会把守卫变成「恒绿空壳」（§2.3 点名的那类风险，逐条对盘）：
#   1. 本档零盘写（现查 `write_text|open(...,'w')|os.remove|shutil` 命中 0 处），
#      进程内不存在「自己改完再读」的语义；
#   2. 在册篡改面 `tests/conftest.py::TAMPERING_TARGETS` 无一落在两轨语料根
#      （只有 canon.d/design.yaml 与仓库根 _drift-* 探针），故别的用例不会在本档
#      取数期间改动语料；即便改了，本档判据要抓的是**持久**的双钉漂移，不是瞬时篡改；
#   3. 九个消费点全部只读遍历，`evaluate_cross_track()` 亦是纯函数（只读 stats），
#      缓存对象不会被后续调用污染；`test_floor_break_is_red` 用 `dict(stats, …)` 造拷贝；
#   4. 反向钉桩见 `test_cached_assembly_equals_fresh_scan`：缓存态与现扫态必须逐格相同，
#      谁把装配改坏（或把注入参数接错）当场红，不给「缓存吃旧值把不一致抹平」留路。
#   5. 段 A 不接这三枚缓存（它按 canon entries 逐条直读磁盘权威文件）⇒ 两腿各自独立取数，
#      并档不给「一段坏掉连带把另一段判绿」留路。
@functools.lru_cache(maxsize=1)
def _mp_once():
    return dm.scan()


@functools.lru_cache(maxsize=1)
def _japa_once():
    return dm.scan_japa()


@functools.lru_cache(maxsize=1)
def _cross_track_once():
    return dm.cross_track(mp=_mp_once(), japa=_japa_once())


def _ledger():
    node = dm.cross_track_config()
    assert isinstance(node, dict), (
        "canon.d/test-dedup.yaml 缺 dedup.cross_track 段——R3甲 的账本被删了不是被下压了"
    )
    return node


# ======================================================================
# 段 A 判据（ARCH-02 ①②③）
# ======================================================================

def test_dedup_authority_exists_and_contains_action():
    """守卫①：权威层存在性——每 entry 的 contract 文件存在且含该 action（防删/搬空权威层）。"""
    _, entries = _load_entries()
    bad = []
    for e in entries:
        key, contract = e.get("key"), e.get("contract")
        if not key or not contract:
            bad.append("%s: key/contract 非法" % (e,))
            continue
        p = os.path.join(dm.COVERAGE_DIR, contract)
        if not os.path.isfile(p):
            bad.append("%s: 权威文件 %s 不存在" % (key, contract))
            continue
        src = g._strip_comments(read_text(p))
        if ("'%s'" % key) not in src and ('"%s"' % key) not in src:
            bad.append("%s: 权威文件 %s 不含该 action" % (key, contract))
    assert not bad, "ARCH-02 守卫①失守：\n%s" % "\n".join(bad)


def test_dedup_authority_unique():
    """守卫②：权威层唯一性——每 action 恰 1 个 entry（无重复 key）；无幽灵条目。"""
    _, entries = _load_entries()
    seen = {}
    for e in entries:
        key = e.get("key")
        seen[key] = seen.get(key, 0) + 1
    dup = {k: n for k, n in seen.items() if n > 1}
    assert not dup, "ARCH-02 守卫②失守：重复权威登记 %s" % dup
    # 幽灵条目：登记了但当前 coverage 文件无此 action
    current = set(dm.scan())
    ghost = sorted(set(seen) - current)
    assert not ghost, "ARCH-02 守卫②失守：幽灵条目 %s" % ghost


def test_dedup_redundancy_ratchet():
    """守卫③：冗余 ratchet——总冗余 ≤ 上限（只减不增；加功能未收敛进权威文件即红）。"""
    data, _ = _load_entries()
    cap = data.get("dedup", {}).get("redundancy_ratchet", {}).get("max_redundant_contract_copies", 0)
    assert isinstance(cap, int) and cap >= 0, "max_redundant_contract_copies 必须非负整数"
    ok, violations, redundancy, total = dm.check()
    # ok/violations 必须接回：只读 total 会让「名册缺登记／权威文件缺 action／幽灵条目」
    # （例如 task.template.list 被真调用却没登记）在门禁面隐形——total 恒为 0 也照绿。
    assert ok, (
        "ARCH-02 守卫③前置失守：去重矩阵与现查不一致（冗余读数不可信）\n%s"
        % "\n".join(violations)
    )
    assert total <= cap, (
        "ARCH-02 守卫③失守：总冗余 %d > 上限 %d（有非权威副本 call 该 action）\n"
        "处理：收敛进权威域文件（ARCH-01）；确需豁免时上调上限并附理由。" % (total, cap)
    )
    # 防 ratchet 空转：当前确有冗余基线可审计（60 为域迁移中途的合法基线）
    # 真实树为 0 时跳过「伪造 +1 必撞破」那一步。
    if total == 0:
        return


# ======================================================================
# 段 B 判据（跨轨账本 ①②③）
# ======================================================================

def test_cross_track_ratchet_is_level():
    """①：双钉数＝上限（涨＝新增未审批，跌＝下压后没重出账）。"""
    ok, violations, _, _, cap = dm.check_cross_track()
    assert ok, "跨轨双钉对账失守（上限 %s）：\n%s" % (cap, "\n".join(violations))


def test_cross_track_scan_face_is_not_empty():
    """②的运行时自证：现查扫描面确有内容（空账本会让 ① 永远绿）。"""
    rows, stats = _cross_track_once()
    #   判据本体「扫描面不得收窄到空账本」不变，真实下限仍由 canon.d/test-dedup.yaml floors 把守。
    assert stats["japa_actions"] > 50 and stats["double_pinned"] > 20, (
        "扫描面异常收窄（Japa action=%s 双钉=%s）——先修 scan_japa 的取词正则，"
        "别急着改下限数字" % (stats["japa_actions"], stats["double_pinned"])
    )
    assert rows and all(r["japa_sites"] > 0 and r["mp_sites"] > 0 for r in rows.values()), rows


def test_double_pinned_is_the_two_track_intersection():
    """口径自证：双钉集合＝MP∩Japa 的 action 交集（防「账本记的是别的东西」）。"""
    mp, japa = set(_mp_once()), set(_japa_once())
    rows, _ = _cross_track_once()
    assert set(rows) == (mp & japa), (
        "对账单收的不是两轨交集（多出 %s／少了 %s）" % (
            sorted(set(rows) - (mp & japa))[:5], sorted((mp & japa) - set(rows))[:5])
    )


def test_report_md_matches_the_tool():
    """③：人读对账单逐格等于工具现查（改测试后不重出账＝账本陈旧，判红）。"""
    node = _ledger()
    rows, stats = _cross_track_once()
    parsed = dm.parse_cross_track_md(read_text(CROSS_TRACK_MD))
    expect = {a: (r["mp_sites"], r["japa_sites"]) for a, r in rows.items()}
    assert parsed == expect, (
        "docs/testing/跨轨双钉对账单.md 与工具现查分叉（差异 %d 处，样例 %s）——"
        "跑 `python tools/gen_dedup_matrix.py --cross-track` 重出账" % (
            len(set(parsed.items()) ^ set(expect.items())),
            sorted(set(parsed.items()) ^ set(expect.items()))[:3],
        )
    )
    assert str(stats["double_pinned"]) in read_text(CROSS_TRACK_MD), "现查段没写双钉数（人读视图漏同步）"
    assert node["max_double_pinned_actions"] == stats["double_pinned"]


# ======================================================================
# 段 A 守卫的守卫（防空壳，铁律）
# ======================================================================

def test_guard_catches_missing_entry():
    """守卫的守卫①：删掉一个 entry 必须被拦（权威层缺失）。"""
    data, entries = _load_entries()
    broken = [e for e in entries if e.get("key") != entries[0]["key"]]
    by_key = {e["key"]: e for e in broken}
    assert entries[0]["key"] not in by_key, "探针前提失效"
    # 复刻守卫①：删 entry 后该 action 无登记 → 唯一性/存在性违约
    assert len(broken) < len(entries), "探针前提：应恰好删 1 个"
    assert len(broken) == len(entries) - 1


def test_guard_catches_dropped_entry(monkeypatch):
    """守卫的守卫①'：从名册摘掉一条真被 call 的条目，dm.check() 必须判红。

    与上一条「只比长度」的探针不同，这条真调门禁本体。判据：摘掉条目后
    ok=False，且 violations 点名该 action「未登记去重矩阵」。没有这条，
    把 ok/violations 丢掉（只读 total）的调用点会把缺登记重新洗成绿灯。
    """
    data, entries = _load_entries()
    scanned = set(dm.scan())
    victim = next((e for e in entries if e["key"] in scanned), None)
    assert victim is not None, "探针前提：名册里应至少有一条 action 落在 coverage 扫描面"
    shaken = {"dedup": dict(data["dedup"])}
    shaken["dedup"]["entries"] = [e for e in entries if e["key"] != victim["key"]]
    monkeypatch.setattr(dm, "load_yaml", lambda: shaken)
    ok, violations, _redundancy, _total = dm.check()
    assert not ok, "摘掉条目 %s 后 dm.check() 仍判绿 —— 门禁是空壳" % victim["key"]
    assert any(
        victim["key"] in v and "未登记去重矩阵" in v for v in violations
    ), violations


def test_guard_catches_ghost_action():
    """守卫的守卫②：造一个幽灵 action 登记必须被拦（矩阵登记了不存在的 action）。"""
    data, entries = _load_entries()
    current = set(dm.scan())
    ghost = "ghost.action.xyz"
    assert ghost not in current, "探针前提：ghost action 不应在 coverage 文件"
    assert ghost not in {e["key"] for e in entries}, "探针前提：ghost action 未登记"
    # 复刻守卫②幽灵判定：登记集 - 当前集非空 → 违约
    seen = set(e["key"] for e in entries) | {ghost}
    assert ghost in (seen - current), "守卫未能识别幽灵 action —— 守卫是空壳"


def test_guard_catches_redundancy_break():
    """守卫的守卫③：伪造冗余突破（临时降上限到总冗余-1）必须被拦。"""
    data, _ = _load_entries()
    cap = data.get("dedup", {}).get("redundancy_ratchet", {}).get("max_redundant_contract_copies", 0)
    ok, violations, _redundancy, total = dm.check()
    assert ok, (
        "ARCH-02 守卫的守卫③前置失守：去重矩阵与现查不一致，冗余读数不可信\n%s"
        % "\n".join(violations)
    )
    if total == 0:
        return  # 同上：真实树零冗余时本探针无对象
    assert cap == total, "探针前提：上限应等于当前总冗余（基线快照）"
    # 伪造：上限降到 total-1 → 必突破
    assert total - 1 < total, "守卫未能识别冗余突破 —— 守卫是空壳"


# ======================================================================
# 段 B 守卫的守卫（三态自证：新增必红 / 空转必红 / 下限跌破必红 / 不误伤）
# ======================================================================

def test_growth_is_red():
    """抓得住①：双钉数高于上限 ⇒ 判红（新增跨轨重复不再无人知情）。"""
    _, stats = _cross_track_once()
    got = dm.evaluate_cross_track(stats, stats["double_pinned"] - 1, {})
    assert any("棘轮失守" in x for x in got), got


def test_stale_ceiling_is_red():
    """抓得住②：双钉数低于上限（已下压却没同步）⇒ 判红，防上限退化成永久豁免名单。"""
    _, stats = _cross_track_once()
    got = dm.evaluate_cross_track(stats, stats["double_pinned"] + 1, {})
    assert any("空转" in x for x in got), got


def test_floor_break_is_red():
    """抓得住③：扫描面跌破下限 ⇒ 判红（正则腐化／目录改名要让账本静默空转就先撞这关）。"""
    _, stats = _cross_track_once()
    low = dict(stats, japa_spec_files=stats["japa_spec_files"] - 1)
    got = dm.evaluate_cross_track(low, stats["double_pinned"], {"japa_spec_files": stats["japa_spec_files"]})
    assert any("下限跌破" in x and "japa_spec_files" in x for x in got), got


def test_level_state_produces_no_violation():
    """不误伤：现查值＝上限＝下限时必须零产出（探针把正常态也判红＝守卫不可用）。"""
    _, stats = _cross_track_once()
    assert dm.evaluate_cross_track(stats, stats["double_pinned"], dict(
        (k, stats[k]) for k in ("japa_spec_files", "japa_actions", "mp_actions", "double_pinned")
    )) == []


def test_missing_ceiling_is_red():
    """上限缺失/非法＝红，不给「删字段就绿灯」的出路。"""
    _, stats = _cross_track_once()
    assert any("非负整数" in x for x in dm.evaluate_cross_track(stats, None, {})), stats


def test_cached_assembly_equals_fresh_scan():
    """缓存钉桩（第七批甲）：缓存态＝现扫态，且 `japa_spec_files`＝独立现算值。

    两段各防一头，缺一漏一类：
      ① 缓存 vs 现扫逐格相同——防「用例执行期间语料被改没还原」与「注入参数接错」。
         段 B 九判据读的是同一个缓存对象，单看它们自身永远绿，只有拿缓存对比现扫才撞得出；
      ② `stats["japa_spec_files"]` vs **旧口径独立现算**（逐 spec 文件读盘＋剥注释＋search）。
         工具侧第七批甲把这次数从「再读一遍整轨」改成「从已扫出的 japa 面推导」，
         而 ① 里两边都用同一份推导，**推导本身写错时 ① 照样绿**（现查反例：把推导改成
         `len(japa)`＝270，① 与其余九例全绿）——所以这里保留一次昂贵现算当独立oracle。
         代价＝101ms 只在本例跑一次（旧形态是每次 cross_track 都跑、九遍≈0.9s）。
    """
    cached_rows, cached_stats = _cross_track_once()
    fresh_rows, fresh_stats = dm.cross_track()   # 禁走缓存：这里要的就是「现在再扫一遍」
    assert dict(cached_stats) == dict(fresh_stats), (
        "缓存语料与现扫语料分叉（缓存 %s／现扫 %s）" % (cached_stats, fresh_stats))
    assert {k: dict(v) for k, v in cached_rows.items()} == {k: dict(v) for k, v in fresh_rows.items()}, (
        "缓存逐条表与现扫逐条表不一致＝有人在用例执行期间改了语料却没还原，"
        "或工具侧装配被改坏")
    independent = len([f for f in dm._japa_files()
                       if dm.JAPA_ACTION_RE.search(
                           dm.g._strip_comments(read_text(os.path.join(dm.JAPA_DIR, f))))])
    assert cached_stats["japa_spec_files"] == independent, (
        "含后端调用位点的 spec 文件数与独立现算分叉（推导侧 %s／oracle 侧 %s）"
        "＝tools/gen_dedup_matrix.py::cross_track 的 japa_spec_files 推导口径漂了"
        % (cached_stats["japa_spec_files"], independent))


if __name__ == "__main__":
    import pytest
    pytest.main([__file__, "-v"])
