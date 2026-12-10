# -*- coding: utf-8 -*-
"""域表与域裁剪解析器的守卫（2026-10-01 建）。

守的是什么：`canon.d/test-domains.yaml` 是「改哪些源码 → 跑哪些业务测试」的单一事实源，
一旦它漂移（死 glob / 域间重叠 / 新页面失联 / 裁剪逻辑自身不被全量验证），
「按域定向回归」就会从「少跑」静默退化成「漏跑」——这正是本守卫要拦的。

分七组：
  A 域表结构：可解析、必填键、类型正确
  B 无死 glob：每条 glob 至少命中一个受控文件（防拼写/改名漂移）
  C 域间不相交：同一测试文件不得被两个域声明（防重复计入与归属歧义）
  D 域非空：每域至少 japa∪mp 之一有成员（空域＝声明了却不跑任何东西）
  E 页面完备：miniprogram/pages/<dir> 每个一级目录必须被某域 triggers 或 fallback_pages 覆盖
    （防新增页面静默失联——那正是本方案要消灭的「页面改动零业务测试」真空）
  F 裁剪逻辑自身受全量保护：改域表/解析器/统一入口时 pytest_scope 必须落 FULL
  G 解析器行为：STAGED_STATUS 注入式断言（含 fail-closed 与并集语义）
"""
import os
import re
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts", "git-hooks"))

import domain_scope as ds  # noqa: E402
import pytest_scope as ps  # noqa: E402

# 编译产物已移出 git（gitignored 但磁盘存在）。域触发面的 glob 指向这些受控产物，
# 仍须判活；故受控文件集＝git 跟踪 ∪ gitignored 且在盘，避免出 git 后误判死 glob。
# 真正删除且非忽略的文件仍不在集合内，判据强度不降。
def _controlled_files():
    import subprocess
    files = set(ds._git_ls_files())
    ignored = subprocess.run(
        ["git", "ls-files", "-o", "-i", "--exclude-standard", "-z"],
        cwd=ROOT, capture_output=True, text=True,
    ).stdout.split('\0')
    for rel in ignored:
        if rel and os.path.isfile(os.path.join(ROOT, rel)):
            files.add(rel)
    return sorted(files)

TRACKED = _controlled_files()
TABLE = ds.load_domains()


def _all_glob_entries():
    """(位置描述, glob) 全量清单，供 B 组逐条验活。"""
    out = []
    for key, spec in TABLE["domains"].items():
        for field in ("triggers", "japa", "mp", "pytest_extra"):
            for g in spec[field]:
                out.append(("%s.%s" % (key, field), g))
    for field in ("always_japa", "contract_triggers", "full_triggers",
                  "mp_base_triggers", "fallback_mp"):
        for g in TABLE[field]:
            out.append((field, g))
    return out


# ───────────────────────── A 域表结构 ─────────────────────────

def test_a_table_loads_and_has_domains():
    assert TABLE["domains"], "域表 domains 不能为空"
    assert TABLE["always_japa"], "always_japa 不能为空（跨域守卫必须常驻）"
    assert TABLE["fallback_mp"], "fallback_mp 不能为空（页面兜底组）"


def test_a_domain_schema_complete():
    for key, spec in TABLE["domains"].items():
        assert spec["label"] and spec["label"] != key, "%s 缺中文 label" % key
        for field in ("triggers", "japa", "mp", "pytest_extra"):
            assert isinstance(spec[field], list), "%s.%s 必须是 list" % (key, field)
        assert spec["triggers"], "%s.triggers 不能为空（无触发面＝永远不被选中）" % key


# ───────────────────────── B 无死 glob ─────────────────────────

@pytest.mark.parametrize("where,pattern", _all_glob_entries())
def test_b_no_dead_glob(where, pattern):
    hits = ds.expand_globs([pattern], TRACKED)
    assert hits, "域表 %s 的 glob 未命中任何受控文件（死 glob）：%s" % (where, pattern)


# ───────────────────────── C 域间不相交 ─────────────────────────

def test_c_japa_sets_disjoint():
    seen = {}
    for key, spec in TABLE["domains"].items():
        for f in ds.expand_globs(spec["japa"], TRACKED):
            assert f not in seen, "spec 被两个域同时声明：%s（%s / %s）" % (f, seen[f], key)
            seen[f] = key


def test_c_mp_sets_disjoint():
    seen = {}
    for key, spec in TABLE["domains"].items():
        for f in ds.expand_globs(spec["mp"], TRACKED):
            assert f not in seen, "小程序测试被两个域同时声明：%s（%s / %s）" % (f, seen[f], key)
            seen[f] = key


def test_c_always_japa_not_in_domains():
    """跨域常驻 spec 不应再被某个域单独声明——否则「常驻」语义与域裁剪重叠、口径分叉。"""
    always = set(ds.expand_globs(TABLE["always_japa"], TRACKED))
    for key, spec in TABLE["domains"].items():
        dup = always & set(ds.expand_globs(spec["japa"], TRACKED))
        assert not dup, "常驻 spec 同时被域 %s 声明：%s" % (key, sorted(dup))


# ───────────────────────── D 域非空 ─────────────────────────

def test_d_every_domain_has_tests():
    """域必须至少声明一样可跑的东西：japa ∪ mp ∪ pytest_extra。

    纯 pytest 域（japa/mp 皆空、pytest_extra 非空，现仅 process＝K4 工程流程域）合法：
    它不进 Node 侧选择，由 run-domain-tests.sh 的 pytest 腿消费。
    """
    for key, spec in TABLE["domains"].items():
        j = ds.expand_globs(spec["japa"], TRACKED)
        m = ds.expand_globs(spec["mp"], TRACKED)
        p = spec["pytest_extra"]
        assert j or m or p, "域 %s 既无 japa/mp 成员也无 pytest_extra——声明了却跑不到任何测试" % key


# ───────────────────────── D2 纯 pytest 域（process）专项 ─────────────────────────

def test_d2_process_domain_is_pytest_only_and_files_exist():
    """工程流程域（K4 降档族）三条腿都钉死：① japa/mp 皆空 ② pytest_extra 非空且件件在盘、
    件件是 tests/ 下守卫 ③ 名册与 conftest 降档消费面同源（conftest 读本表，此处再验形态）。"""
    spec = TABLE["domains"].get("process")
    assert spec, "domains.process 缺失——K4 降档名册单源就是本域，没了它默认面不会变快、定向也无从命中"
    assert not spec["japa"] and not spec["mp"], "process 是纯 pytest 域，japa/mp 必须为空"
    assert spec["pytest_extra"], "process.pytest_extra 不能为空"
    for rel in spec["pytest_extra"]:
        assert rel.startswith("tests/") and rel.endswith(".py"), (
            "pytest_extra 必须是 tests/ 下的 pytest 档（conftest 降档按仓库根相对路径对账）：%s" % rel
        )
        assert os.path.isfile(os.path.join(ROOT, *rel.split("/"))), f"名册指向不存在的守卫：{rel}"
    # 接线自证：conftest 的降档集合与域名册逐字相等（名册改而 conftest 断＝降档静默失效）。
    sys.path.insert(0, os.path.join(ROOT, "tests"))
    from conftest import _process_domain_paths
    expect = {os.path.normcase(os.path.abspath(os.path.join(ROOT, *rel.split("/"))))
              for rel in spec["pytest_extra"]}
    assert _process_domain_paths() == expect, "tests/conftest.py 的降档集合与 domains.process.pytest_extra 分叉"


# ───────────────────────── E 页面完备 ─────────────────────────

def test_e_every_page_dir_covered():
    """miniprogram/pages/<dir> 每个一级目录都必须有归属：某域 triggers，或显式 fallback_pages。

    漏一个 → 改那个页面时 Node 侧业务测试为 0（即本方案要消灭的回归真空）。
    """
    page_root = os.path.join(ROOT, "miniprogram", "pages")
    dirs = sorted(
        "miniprogram/pages/%s" % d for d in os.listdir(page_root)
        if os.path.isdir(os.path.join(page_root, d))
    )
    uncovered = []
    for d in dirs:
        if d in TABLE["fallback_pages"]:
            continue
        if any(ds.match_any(d + "/", s["triggers"]) for s in TABLE["domains"].values()):
            continue
        uncovered.append(d)
    assert not uncovered, (
        "以下页面目录既不在任何域 triggers、也不在 fallback_pages —— 改它们时业务测试为 0：\n  "
        + "\n  ".join(uncovered)
    )


def test_e_fallback_pages_disjoint_from_domains():
    """fallback_pages 只收「不归任何域」的目录；与域 triggers 相交说明归属声明自相矛盾。"""
    for d in TABLE["fallback_pages"]:
        owners = [k for k, s in TABLE["domains"].items() if ds.match_any(d + "/", s["triggers"])]
        assert not owners, "%s 同时被 fallback_pages 与域 %s 声明" % (d, owners)


# ───────────────────────── F 裁剪逻辑自身受全量保护 ─────────────────────────

@pytest.mark.parametrize("path", [
    "canon.d/test-domains.yaml",
    "scripts/git-hooks/domain_scope.py",
    "scripts/git-hooks/pytest_scope.py",
    "scripts/run-domain-tests.sh",
])
def test_f_scope_self_triggers_full(path):
    """改裁剪逻辑自身必须落 pytest 全量：否则「按域裁剪」这件事本身没被全量验证过。"""
    scope = ps.select_tests([("M", path)])
    assert "FULL" in scope.split(), "%s 的 pytest scope 应含 FULL，实得：%r" % (path, scope)


# ───────────────────────── H 接线：域判定必须被无条件调用 ─────────────────────────

def test_h_precommit_runs_resolver_unconditionally():
    """pre-commit 必须**无条件**调用域判定器（有 staged 即判）。

    为什么单列一组：接线处若给判定器加「路径白名单」进入条件，域表里声明的
    `full_triggers` / `mp_base_triggers` / `packages` 等面就变成**死声明**——只有与
    server/页面/MP 测试同时 staged 才生效。实证：2026-10-02 改 `scripts/git-hooks/pre-commit`
    自身的那次提交，门禁只跑 1m36s、Node 侧整段未跑（而它正是 full_triggers 成员）。
    判定该由 `canon.d/test-domains.yaml` 独家决定，接线处只负责「有 staged 就调」。
    """
    src = open(os.path.join(ROOT, "scripts/git-hooks/pre-commit"), encoding="utf-8").read()
    assert "domain_scope.py --staged --emit-dir" in src, "pre-commit 未调用域判定器"
    assert not re.search(r"grep -qE '\^\(miniprogram/pages/", src), (
        "pre-commit 的域判定入口出现了路径白名单条件——会让域表里的 full_triggers/"
        "mp_base_triggers 变成死声明。判定应无条件执行（实测判定器仅约 0.11s）。"
    )


# ───────────────────────── G 解析器行为 ─────────────────────────

def _resolve(*paths):
    return ds.resolve([("M", p) for p in paths], table=TABLE, tracked=TRACKED, use_cache=False)


def test_g_task_service_scopes_to_task_domain():
    """域裁剪有效性：任务域服务改动只带任务域 spec，不拉起其它域。"""
    r = _resolve("server/app/services/TaskService.ts")
    assert r["tier"] == 1, r
    assert r["domains"] == ["task"], r["domains"]
    assert r["japa"]["mode"] == "files"
    assert "server/tests/task_duty_per_person.spec.ts" not in r["japa"]["files"]
    assert any(f.startswith("server/tests/task_") for f in r["japa"]["files"])
    # 裁剪必须真的裁掉别的域
    assert not any(f.startswith("server/tests/approval_") for f in r["japa"]["files"])
    assert r["mp"]["mode"] == "skip", r["mp"]


def test_g_page_change_triggers_domain_mp():
    """反真空：改业务域页面必须带出该域小程序测试（改动前该路径 Node 侧为 0 件）。"""
    r = _resolve("miniprogram/pages/task-detail/index.ts")
    assert r["mp"]["mode"] == "files", r["mp"]
    assert "tests/miniprogram/page-driven-task.test.js" in r["mp"]["files"]
    assert r["japa"]["mode"] == "skip", "纯页面改动不应拉起 Japa"


def test_g_unknown_page_falls_back_not_upgrades():
    """未归域页面 → 通用冒烟兜底，不升档（避免「改一个聚合页付全量」）。"""
    r = _resolve("miniprogram/pages/splash/index.ts")
    assert r["mp"]["mode"] == "files", r["mp"]
    assert "tests/miniprogram/page-render-smoke.test.js" in r["mp"]["files"]
    assert r["tier"] == 1, r


def test_g_contract_surface_forces_japa_full():
    r = _resolve("server/app/auth/extract.ts")
    assert r["japa"]["mode"] == "full", r["japa"]
    assert r["tier"] == 2, r


def test_g_full_trigger_forces_both_full():
    r = _resolve("scripts/git-hooks/domain_scope.py")
    assert r["japa"]["mode"] == "full" and r["mp"]["mode"] == "full", r
    assert r["tier"] == 3, r


def test_g_domain_table_change_does_not_force_node_full():
    """域表是**数据**：改它只重验「表本身」，不该把两侧顶成全量。

    判据：域表改动对「表是否正确」不提供信息量，却要付小程序全量 11–23min；
    把表变成没人敢改的文件，才是本机制真正的失败模式。表自身的正确性由本守卫
    （F 组：pytest 落 FULL 跑本文件）＋ canon.d/ 受控层审批保证。
    """
    r = _resolve("canon.d/test-domains.yaml")
    assert r["japa"]["mode"] != "full", r["japa"]
    assert r["mp"]["mode"] != "full", r["mp"]
    assert r["tier"] == 0, r


def test_g_mp_base_forces_mp_full_but_not_japa():
    """小程序基座改动 → 小程序全量，但不该把 Japa 也顶成全量（两侧爆炸面不同）。"""
    r = _resolve("tests/miniprogram/harness.js")
    assert r["mp"]["mode"] == "full", r["mp"]
    assert r["japa"]["mode"] == "skip", r["japa"]
    assert r["tier"] == 2, r


def test_g_multi_domain_union():
    r = _resolve("server/app/services/TaskService.ts", "server/app/services/CommentsService.ts")
    assert set(r["domains"]) == {"task", "approval"}, r["domains"]
    files = r["japa"]["files"]
    assert any(f.startswith("server/tests/task_") for f in files)
    assert any(f.startswith("server/tests/approval_") for f in files)


def test_g_always_japa_always_present():
    r = _resolve("server/app/services/TaskService.ts")
    assert "server/tests/p4_risk_guards.spec.ts" in r["japa"]["files"]


def test_g_docs_only_is_tier0():
    r = _resolve("docs/system/待办.md", "README.md")
    assert r["tier"] == 0, r
    assert r["japa"]["mode"] == "skip" and r["mp"]["mode"] == "skip", r
    # K4 降档：纯 pytest 域按全 staged 面判命中（.md 不被 relevant 过滤挡掉），
    # 待办文档改动要把 process 域捞进 meta.json["domains"] 供 run-domain-tests.sh 的 pytest 腿消费。
    assert "process" in r["domains"], (
        "docs/system/待办.md 未命中工程流程域＝K4「改待办类才跑该族」的命中判定断了"
    )
    r2 = _resolve("README.md")
    assert "process" not in r2["domains"], "非触发面文档不得命中流程域（族被无端拉起＝降档失效）"


def test_g_unresolvable_server_file_falls_back_to_full():
    """fail-closed：既不在域表、action 反查也无命中的 server 源文件 → Japa 全量并点名。"""
    r = _resolve("server/app/services/thumbnails.ts")
    if r["japa"]["mode"] == "files":
        # 该文件被 S2 反查到了具体 spec 集，属正常收敛路径
        assert r["japa"]["files"]
    else:
        assert r["japa"]["mode"] == "full", r["japa"]
        assert "thumbnails.ts" in r["japa"]["reason"], r["japa"]["reason"]


def test_g_s2_reverse_lookup_returns_tests_for_task_service():
    """S2 有效性：任务域服务经 action 图应反查到测试，而不是只靠 S1 声明。"""
    tests, unresolved = ds.reverse_lookup_tests(
        ["server/app/services/TaskService.ts"], TRACKED, cache=False)
    assert not unresolved, unresolved
    assert tests, "TaskService 的 action 反查为空——action 图接线断了"
