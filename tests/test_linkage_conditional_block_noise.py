# -*- coding: utf-8 -*-
r"""联动闸「条件式条目无相关性锚点」降噪收窄守卫（2026-10-02 建 01 节，2026-10-06 扩 02/07/08）。

背景：`scripts/check_change_linkage.py` 的规则源是 `docs/checklist/*.md`，语义为
「节内任一触发文件被改 → 该节所有条目进待办面」。而清单里不少条目写的是**条件式**要求
（「若新增业务集合…」「新 seed 数据…」「新增数据库字段…」）——条件本身在节级触发面上
判不出来，于是**任何**同节批都被这些条目判红／记入账。实证三族：

    01.2 若新增业务集合 → 登记 BACKUP_COLLECTIONS      （触发面 = canon.d/data.*.yaml）
    01.3 若新增 action  → 动词归类（A7）               （同上，canon 面判不了 action）
    02.2/02.3/02.8      注册面／契约／A7 白名单        （触发面含 server/app/services/*.ts）
    07.2/07.3           新 seed／改 rules.yaml         （触发面含 server/tests/*.spec.ts）
    08.S.fieldsdoc      新增数据库字段先改字段口径     （触发面含 server/app/services/*.ts）
    02.7/02.10/02.11    E2E 故事登记／小程序覆盖棘轮／店围栏登记（同上，service 内部改动判不出条件）
    07.1                改测试 → E2E 故事映射同步      （触发面含根 pytest 治理档 `tests/*.py`）

01 节由「待办 L99」批收口（下方既有五档）；02 节的 BLOCK 那半边由
`tests/test_mp_page_registration.py::test_02*` 五档双向钉；2026-10-06 又按
`scripts/audit_no_verify_linkage_debt.py` 现查出同族的 **WARN 半边**在跳门欠账审计里
把对端一笔纯转码档位改动（`bf770fa81`：q90→q85e6，零新 action／零新字段／零新 seed）
记成 6 项欠账，并把账转嫁给承接它的追平合并头 `ce07957aa`。修法与 01/02 那批同一条路：
给条目挂 `when` 相关性锚点（判据本体一字不动），禁删条目消音。

本守卫双向钉死（禁把闸拆成永真）：
  · 机制锁：01 节凡 BLOCK 条目必挂 `when` 相关性锚点；首批再加 02/07/08 六枚条件式条目
    必挂 `when`（锚点被删＝形状复发）；第二批 02.7/02.10/02.11/07.1 同族尾巴四枚亦必挂；
  · 正形：只改 `data.rules.yaml`（非 collections）→ 01 节零阻断；只改 service 内部逻辑
    或测试文件 → 首批六枚条目一项都不入账；第二批四枚同样不入账；
  · 反形：改 `data.collections.yaml` 而不同步 `test_structural_governance.py`
    → 01.2 **仍须**阻断（新增业务集合未在盘点白名单表态＝登记缺口形状，这条不许被降噪降掉）；
    改注册面／seeder／migration 而漏同步 → 02.2/02.3/02.8、07.2、S.fieldsdoc **仍须**入账；
  · 防空壳：01.3 降为非阻断，但条目本身与两个登记目标（`A7_NONWRITE_VERBS` /
    `write-verbs.js`）必须仍在，禁「为消音而删条目」；历批收窄条目（含第二批四枚）的同步目标同理必仍在。
  · 呈报钉两枚（禁静默消音，形状一变当场红）：`07.6` 的条件落在「本批有没有新建测试文件」
    这一语义面，而 07 节触发面是任何测试面改动＝挂 07 内锚点都判不出该条件；`07` 节触发面不含
    根 `tests/*.test.js`／`admin-web/tests/*.test.js`＝R2 自己的 `EXPECTED_TEST_PATTERN` 认这两型、
    清单面不认（缺口在节级触发面，本批锚点未扩大也未收窄）。

`02.11` 另记一枚既存形状缺陷：其 `patterns` 三枚里含 `canon\.d/guards\.yaml::no_team_fence_actions`，
`_match` 取 any 而真实路径永不含 `::`＝这一枚**从不成立**（放行面还剩同条那支反向完备守卫档与
那份改清单踩坑件，见 `test_注册面同步齐了尾巴三项即放行`）。
"""
import functools
import importlib.util
import pathlib
import sys

from _arch_util import ROOT

_SCRIPT = str(pathlib.Path(ROOT) / "scripts" / "check_change_linkage.py")
_CHECKLIST = pathlib.Path(ROOT) / "docs" / "checklist" / "01-canon-ssot.md"


@functools.lru_cache(maxsize=1)
def _mod():
    # 必须在 sys.modules 注册模块名，否则 dataclass 装饰器取不到 __module__ 的 __dict__
    name = "check_change_linkage_01"
    spec = importlib.util.spec_from_file_location(name, _SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


@functools.lru_cache(maxsize=1)
def _rules_01():
    rules = _mod().load_rules(pathlib.Path(ROOT), only="01")
    assert len(rules) == 1, f"01 清单解析异常：{[r.id for r in rules]}"
    return rules[0]


def _blocking_missing(changed):
    """跑 01 规则评估，返回「BLOCK 且未同步」条目 id 集合。"""
    mod = _mod()
    findings = mod.evaluate([_rules_01()], changed)
    return {
        f.require.id
        for f in findings
        if not f.done and f.require.severity == mod.BLOCK
    }


def test_01全部BLOCK条目必挂when锚点():
    """机制锁：01 节凡 BLOCK 级条目必须有 when 相关性锚点（无条件全量触发＝L99 复发）。"""
    mod = _mod()
    unanchored = [
        f"{q.id}:{q.desc[:24]}"
        for q in _rules_01().requires
        if q.severity == mod.BLOCK and not q.when
    ]
    assert not unanchored, (
        "01 清单出现无 when 锚点的 BLOCK 条目（任何 canon 批都会被它判红）："
        f"{unanchored}"
    )


def test_01非集合面canon改动零阻断():
    """正形：改 rules / enums / rbac 等 canon 域档（不新增集合）→ 01 节不得产生阻断。"""
    for f in (
        "canon.d/data.rules.yaml",
        "canon.d/data.enums.yaml",
        "canon.d/data.rbac.yaml",
        "canon.d/data.business.yaml",
    ):
        got = _blocking_missing([f])
        assert got == set(), f"只改 {f} 仍被 01 节误判阻断：{sorted(got)}"


def test_01新增业务集合仍抓BACKUP_COLLECTIONS():
    """反形（闸没拆）：改 data.collections.yaml 而未同步登记册 → 01.2 仍须阻断。"""
    got = _blocking_missing(["canon.d/data.collections.yaml"])
    assert "01.2" in got, f"新增业务集合漏登记 BACKUP_COLLECTIONS 未被抓：{sorted(got)}"


def test_01同步了登记册即放行():
    """反形的对照组：同一改动集里带上登记册文件，01.2 应判已同步（防恒红）。"""
    got = _blocking_missing([
        "canon.d/data.collections.yaml",
        "tests/test_structural_governance.py",
    ])
    assert "01.2" not in got, f"已同步登记册仍被判阻断：{sorted(got)}"


def test_013降级但条目与登记目标仍在():
    """防空壳：01.3 只降严重度，禁删条目、禁丢掉两个登记目标（消音式删除＝把提醒也弄丢）。"""
    req = next(
        (q for q in _rules_01().requires if q.id == "01.3"), None
    )
    assert req is not None, "01.3 条目消失——降噪音应改判据，不是删条目"
    assert req.severity != _mod().BLOCK, "01.3 又变回 BLOCK（canon 触发面判不了新增 action）"
    raw = _CHECKLIST.read_text(encoding="utf-8")
    for token in ("A7_NONWRITE_VERBS", "write-verbs.js", "registry.ts"):
        assert token in raw, f"01.3 正文丢了判据/落点 {token}：{req.desc[:60]}"


# ======================================================================
# 02/07/08 节条件式条目的 when 锚点（跳门欠账形状误报收窄）
# ======================================================================
# 背景见模块 docstring：一笔纯 service 档位常量改动（对端 `bf770fa81`）在
# `scripts/audit_no_verify_linkage_debt.py` 里被记成 6 项跨面欠账，并随追平合并头
# `ce07957aa` 的第一父差分转嫁给本链。02.2/02.3/02.8、07.4/07.5、08.S.fieldsdoc 六枚
# 条目写的都是条件式要求（新增 action／新 seed／改 rules／新增字段），节级触发面
# （含 server/app/services/*.ts、server/tests/*.spec.ts）判不出条件本身。
# 与 01 节同一条修法：挂 `when` 相关性锚点，判据本体一字不动。

_CHECKLISTS = pathlib.Path(ROOT) / "docs" / "checklist"

# 六枚收窄条目：清单号 → (条目 id, 正文必须仍在的同步目标关键词)
_NARROWED = {
    "02": {
        "02.2": ("ACTION_TO_MODULE",),
        "02.3": ("gen_action_contract.py",),
        "02.8": ("A7_NONWRITE_VERBS",),
    },
    "07": {
        "07.2": ("data.coverage.yaml",),
        "07.3": ("gen_rules_js.py",),
    },
    "08": {
        "S.fieldsdoc": ("字段口径.md",),
    },
}


@functools.lru_cache(maxsize=8)
def _rules_only(only: str):
    rules = _mod().load_rules(pathlib.Path(ROOT), only=only)
    assert len(rules) == 1, f"{only} 清单解析异常：{[r.id for r in rules]}"
    return rules[0]


def _debt_ids(only: str, changed) -> set[str]:
    """按跳门欠账审计口径复算：kind=file 且未同步、档位 BLOCK/WARN 的条目 id。"""
    mod = _mod()
    return {
        f.require.id
        for f in mod.evaluate([_rules_only(only)], changed)
        if not f.done
        and f.require.kind == "file"
        and f.require.severity in (mod.BLOCK, mod.WARN)
    }


def _fired_ids(only: str, changed) -> set[str]:
    """命中触发面即出现的条目（含已同步），用来验「条目仍在评估面上」而非被删掉。"""
    return {f.require.id for f in _mod().evaluate([_rules_only(only)], changed)}


def test_六枚条件式条目必挂when锚点():
    """机制锁：六枚条目缺 `when` 即形状复发（任何 service/测试批都会被记成跨面欠账）。"""
    for only, ids in _NARROWED.items():
        reqs = {q.id: q for q in _rules_only(only).requires}
        for rid in ids:
            assert rid in reqs, f"{only} 清单丢了条目 {rid}（消音式删除）"
            assert reqs[rid].when, f"{rid} 无 when 锚点：{reqs[rid].desc[:40]}"


def test_纯service与纯测试改动六项零入账():
    """正形：复现那笔债的真实文件面（service 常量 + 其 spec）→ 六枚条目一项都不欠。"""
    changed = [
        "server/app/services/xprj-doc-images.ts",
        "server/tests/xprj_doc_image_webp_policy.spec.ts",
    ]
    for only, ids in _NARROWED.items():
        got = _debt_ids(only, changed) & set(ids)
        assert not got, f"只改 {changed} 仍被 {only} 节判跨面欠账：{sorted(got)}"


def test_真注册面改动仍抓action联动():
    """反形一（闸没拆）：动 registry 而不同步 controller 映射／契约类型／A7 白名单 → 三项仍须入账。"""
    got = _debt_ids("02", ["server/app/api/registry.ts"])
    assert {"02.2", "02.3", "02.8"} <= got, f"注册面漏同步未被抓：{sorted(got)}"


def test_注册面同步齐了即放行():
    """反形一的对照组：同批带上三个同步件 → 三项消失（防恒红）。"""
    got = _debt_ids("02", [
        "server/app/api/registry.ts",
        "server/app/controllers/Item.ts",
        "miniprogram/utils/request.ts",
        "tests/test_architecture.py",
    ])
    assert not ({"02.2", "02.3", "02.8"} & got), f"已同步仍被判欠账：{sorted(got)}"


def test_真seed改动仍抓coverage派生():
    """反形二：新增 seeder 而未重生成 coverage.yaml → 07.2 仍须入账；带上即放行。"""
    seed = "server/database/seeders/XprjDocImageSeeder.ts"
    got = _debt_ids("07", [seed])
    assert "07.2" in got, f"新 seed 未派生覆盖表未被抓：{sorted(got)}"
    got2 = _debt_ids("07", [seed, "canon.d/data.coverage.yaml"])
    assert "07.2" not in got2, f"已带覆盖表仍被判欠账：{sorted(got2)}"


def test_改rules源仍在评估面上():
    """反形三：07.3 的触发前提就是改 rules 源本身——收窄后必须仍命中该条（不能被降成从不出现）。"""
    fired = _fired_ids("07", ["canon.d/data.rules.yaml"])
    assert "07.3" in fired, f"改 rules 源未命中 07.3：{sorted(fired)}"
    assert "07.3" not in _fired_ids("07", ["server/tests/foo.spec.ts"]), "测试面改动仍牵出 07.3"


def test_migrations改动仍抓字段口径():
    """反形四：新增 migration 而未改字段口径文档 → S.fieldsdoc 仍须入账；带上即放行。"""
    mig = "server/database/migrations/173_add_xprj_doc_image_meta.ts"
    got = _debt_ids("08", [mig])
    assert "S.fieldsdoc" in got, f"结构变更漏字段口径未被抓：{sorted(got)}"
    got2 = _debt_ids("08", [mig, "docs/data/字段口径.md"])
    assert "S.fieldsdoc" not in got2, f"已改字段口径仍被判欠账：{sorted(got2)}"


def test_收窄不删条目本体与同步目标():
    """防空壳：六枚条目正文里的同步目标关键词必须仍在（降噪改判据，不是把清单删短）。"""
    for only, ids in _NARROWED.items():
        raw = (_CHECKLISTS / next(
            p.name for p in _CHECKLISTS.glob(f"{only}-*.md")
        )).read_text(encoding="utf-8")
        reqs = {q.id: q for q in _rules_only(only).requires}
        for rid, tokens in ids.items():
            for token in tokens:
                assert token in raw, f"{rid} 所在清单丢了同步目标 {token}"
            assert reqs[rid].patterns, f"{rid} 同步目标判据被清空"


# ======================================================================
# 第二批·同族尾巴四枚（§9.66：本链自己的收口头 `64ded2713` 也被点出一项）
# ======================================================================
# 上一批收口那六枚之后，`scripts/audit_no_verify_linkage_debt.py --rev 64ded2713` 现查仍报
# 1 项＝`07.2`（改测试 → E2E 故事映射同步），点火文件＝`tests/test_structural_governance.py`——
# 那是**根 pytest 治理守卫档**，而 R2 联动守卫自己（`scripts/check_e2e_mapping_sync.py`）的
# 文件头逐字写着「不触发：tests/helpers/**、tests/miniprogram/_shims/**、docs/archive/**、
# *.py / *.md 等非测试文件」，其常量 `EXPECTED_TEST_PATTERN` 只认 `*.test.js` 与
# `page-driven-helpers.js`。⇒ 清单条目比它守护的闸更宽，形状误报同根（条件式条目未挂 `when`）。
# 同族另三枚 02.7／02.10／02.11 的条件（action 变更影响用户故事／新 action 的 MP 覆盖／
# ACTION_META 的 auth 围栏步）全在**注册面**才可判，节触发面却含 `server/app/services/*.ts`。
# 修法与上一批同一条路：挂 `when` 锚点收到语义触发面，条目正文与同步目标一字不动。

_NARROWED_TAIL = {
    "02": {
        "02.7": ("canon.d/data.us.yaml",),
        "02.10": ("test_coverage_family",),
        "02.11": ("no_team_fence_actions",),
    },
    "07": {
        "07.1": ("canon.d/data.us.yaml",),
    },
}


def test_尾巴四枚条件式条目必挂when锚点():
    """机制锁：锚点被删＝形状复发（任何 service 批／治理 pytest 批都会被记成跨面欠账）。"""
    for only, ids in _NARROWED_TAIL.items():
        reqs = {q.id: q for q in _rules_only(only).requires}
        for rid in ids:
            assert rid in reqs, f"{only} 清单丢了条目 {rid}（消音式删除）"
            assert reqs[rid].when, f"{rid} 无 when 锚点：{reqs[rid].desc[:40]}"


def test_纯service与纯治理py改动尾巴四项零入账():
    """正形：复现两枚实测文件面（service 常量档＋根 pytest 治理守卫档）→ 四项一项都不欠。"""
    got02 = _debt_ids("02", ["server/app/services/xprj-doc-images.ts"]) & set(_NARROWED_TAIL["02"])
    assert not got02, f"只改 service 内部仍被 02 节尾巴判跨面欠账：{sorted(got02)}"
    got07 = _debt_ids("07", ["tests/test_structural_governance.py"]) & set(_NARROWED_TAIL["07"])
    assert not got07, (
        "只改根 pytest 治理守卫档仍被 07.1 记欠账——R2 守卫自己明记 *.py 不触发，"
        f"条目比闸宽即形状复发：{sorted(got07)}"
    )


def test_真注册面改动仍抓尾巴三项():
    """反形一（闸没拆）：动 registry 而未同步用户故事落点／MP 覆盖／店围栏登记 → 三项仍须入账。"""
    got = _debt_ids("02", ["server/app/api/registry.ts"])
    assert {"02.7", "02.10", "02.11"} <= got, f"注册面漏同步未被抓：{sorted(got)}"


def test_注册面同步齐了尾巴三项即放行():
    """反形一的对照组：同批带上三枚同步件 → 三项消失（防恒红；02.11 的可达放行面＝那档反向完备守卫）。"""
    got = _debt_ids("02", [
        "server/app/api/registry.ts",
        "canon.d/data.us.yaml",
        "tests/miniprogram/coverage-item.test.js",
        "tests/test_no_team_fence_actions.py",
    ])
    assert not ({"02.7", "02.10", "02.11"} & got), f"已同步仍被判欠账：{sorted(got)}"


def test_MP用户故事面仍抓07_1而治理py面不抓():
    """反形二：07.1 的锚点逐字取 R2 自己的常量——`*.test.js` 与 page-driven 设施必仍入账，
    根 pytest 与 shim 面不入账（收窄不是把 R2 的原始职责降成从不出现）。"""
    for f in (
        "tests/miniprogram/coverage-item.test.js",
        "tests/miniprogram/page-driven-helpers.js",
    ):
        got = _debt_ids("07", [f])
        assert "07.1" in got, f"用户故事面 {f} 改动漏同步 US test_loc 未被抓：{sorted(got)}"
        got2 = _debt_ids("07", [f, "canon.d/data.us.yaml"])
        assert "07.1" not in got2, f"已同步 US test_loc 仍判欠账（恒红）：{f}"
    for f in ("tests/test_structural_governance.py", "tests/miniprogram/harness.js"):
        assert "07.1" not in _debt_ids("07", [f]), f"非用户故事面 {f} 仍牵出 07.1"


def test_尾巴收窄不删条目本体与同步目标():
    """防空壳：四枚条目正文里的同步目标关键词与 `patterns` 判据必须仍在。"""
    for only, ids in _NARROWED_TAIL.items():
        raw = (_CHECKLISTS / next(
            p.name for p in _CHECKLISTS.glob(f"{only}-*.md")
        )).read_text(encoding="utf-8")
        reqs = {q.id: q for q in _rules_only(only).requires}
        for rid, tokens in ids.items():
            for token in tokens:
                assert token in raw, f"{rid} 所在清单丢了同步目标 {token}"
            assert reqs[rid].patterns, f"{rid} 同步目标判据被清空"


def test_在册缺口07_6仍未收窄():
    """呈报钉（禁顺手静默消音）：`07.6`「新增测试文件＝五本账要同批跟着走」的条件落在
    「本批有没有新建测试文件」这一语义面，而 07 节触发面是 `tests/*.py`／`server/tests/*.spec.ts`
    等**任何**测试面改动——挂 07 内任何锚点都判不出「新增」这层条件，只会把该提醒一并降成从不出现。
    故本条只呈报不擅动。该形状一旦被收窄、被删或被换成别的 id，本钉当场红，逼后来人重写判据。"""
    assert "07.6" in _debt_ids("07", ["tests/test_architecture.py"]), (
        "07.6 的形状已变（被锚定／被删／触发面改写）——须同步改写本钉与 §9.66 呈报段"
    )


def test_在册缺口07节触发面不含根与admin_web的test_js():
    """呈报钉（缺口在节级触发面，不在本批锚点）：R2 自己的 `EXPECTED_TEST_PATTERN` 认
    `tests/*.test.js`（根）与 `admin-web/tests/*.test.js`，而 07 清单触发面只有 `tests/*.py`／
    `tests/miniprogram/*`／`server/tests/*.spec.ts` 等——`when` 只在「已命中节级 trigger」的集合上
    判定，所以这两型文件改动连 07 待办面都进不来，07.2 自然不报。本批锚点既没扩大也没收窄它
    （今日仓内根级 `tests/*.test.js` 实测 0 枚，纯假设形状）；若日后把触发面扩到这两型，本钉当场红。"""
    import re

    mod = _mod()
    reqs = {q.id: q for q in _rules_only("07").requires}
    assert reqs["07.1"].when, "07.1 的 when 锚点被清空"
    when = re.compile(reqs["07.1"].when)
    assert when, "07.1 的 when 锚点被清空"
    for f in ("tests/legacy-node-test.sample.test.js", "admin-web/tests/story-a.test.js"):
        assert when.search(f), f"锚点形状已变，须复核本钉：{f}"
        hits = [t for t in _rules_only("07").triggers if mod._match(f, (t,))]
        assert not hits, (
            f"07 触发面新增 {hits} 覆盖 {f}——R2 侧现在会经清单报 07.1 了，"
            "须同步改写本钉＋§9.66 呈报段"
        )
        assert "07.1" not in _debt_ids("07", [f])


if __name__ == "__main__":
    import pytest

    pytest.main([__file__, "-v"])
