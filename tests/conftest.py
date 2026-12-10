# -*- coding: utf-8 -*-
"""篡改型测试的 autouse 快照还原兜底（ARCH-07，2026-08-25）。

背景：tests/ 下 7 个测试文件（清单单源＝scripts/git-hooks/pytest_serial_files.txt）
会临时篡改仓库跟踪文件（canon.d/*.yaml、server 生成物、
miniprogram 源码、docs 生成物等），靠各自 try/finally 还原；用例崩溃/被杀即污染
工作区（pytest.ini 已实证并行 4 failed）。本 conftest 在**测试函数**级对该清单做
字节级快照，teardown 时无条件还原/删除，兜住 try/finally 之外的崩溃残留。
（2026-10-02 效率审计 P2 甲试点：`test_coverage_ratchet.py` 的「守卫的守卫」探针改在
 tmp_path 副本上伪造，本文件不再写仓库跟踪文件 ⇒ 同批出组，进 xdist 并行组。
 同形态已扩至 `test_structural_governance.py`：G-2① 生成物探针改 tmp_path 副本，
 G-2④ 整包 migration 探针改 copytree 目录副本 + monkeypatch 生成器目录常量。）

设计约束（重要）：
- 只处理本清单（篡改型测试实际会碰的已知文件），**不得全仓库扫描**，避免动到
  并行会话的改动（xdist 并行组只写 tmp_path，与串行组隔离）。
- 判定「当前测试是否篡改型」：按 request.node 的 fspath 文件名匹配本清单；
  非篡改型测试零开销跳过（不读文件、不建快照）。
- 不纳入 scripts/tmp/ 与 .pytest_cache/：二者均 gitignored（残留不污染 git status），
  且 scripts/tmp/ 被并行组 test_components.py 使用，整体快照删除会误伤并行会话。
- 目录条目（当前无）：若未来新增动态探针目录，按 _snapshot_target 的 dict 分支扩展。

维护规则：新增篡改型测试文件 → 同步加入 TAMPERING_TEST_FILES（与
pytest_serial_files.txt 一致）；新增篡改目标 → 同步加入 TAMPERING_TARGETS。

**登记判据（2026-09-15 补齐，Q2）**：凡篡改型测试用 `open(..., "w")` / `write_text` /
`os.remove` 写到的、位于仓库内且**未被 gitignore** 的路径，一律必须登记在
TAMPERING_TARGETS 内。gitignored 路径（`scripts/tmp/`、`tests/.pytest_cache/`）与
pytest `tmp_path` 不在其列（前者见上方「不纳入」约束，后者在仓库外）。
已跟踪生成物的残留最重——它会让对应新鲜度闸门确定性假红，比未跟踪探针残留更难查。
因此本清单的完整性由机器闸强制：
`tests/test_tamper_lists_sync.py::test_tampering_write_paths_all_registered`
静态扫描上述测试文件的写/删调用点，漏登即红（新增豁免条目须在该文件里显式登记理由）。
"""
import os
import subprocess

import pytest

# ── ambient GIT_* 指向性变量清理（，P0 事故）─────────────────────────
# 本仓测试一律用 __file__ 反推仓库根，不需要 GIT_DIR/GIT_WORK_TREE；但 git hook 会自带
# GIT_DIR／GIT_INDEX_FILE，人工绕行（`export GIT_DIR=… 再跑 pytest`）更会把它们带进来。
# 夹具里的 `git init`／`git add` 一继承，写操作就打到**主仓**而非 tmp_path：
# 实测主树 `.git/config` 被写成 `core.worktree=<scripts/tmp/pytest-tmp 夹具目录>`（主树裸跑
# `git status` 假报 3194 条变更），同族另一次把主树索引污染成 85 条假删除＋3 条假新增。
# 回归面＝tests/test_git_config_integrity.py（现状层测 config＋成因层测本段是否还在）。
for _git_pointer_key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"):
    os.environ.pop(_git_pointer_key, None)

# ── 子进程编码单源化（，Windows 机迁移存量问题）──────────────────────
# 症状签名（两种都见过，且会互相掩盖）：
#   ① `UnicodeDecodeError: 'gbk' codec can't decode byte 0xab` → pytest 读线程炸 →
#      `p.stdout` 落 None → 下游 `TypeError: argument of type 'NoneType' is not iterable`；
#   ② 换成 `-X utf8` 只跑父进程后，失败搬家成 `'utf-8' codec can't decode byte 0xc6`
#      ——因为子进程侧两套默认：node 子进程恒 UTF-8，python 子进程（tools/*.py 造产物）
#      随 Windows locale 走 GBK。⇒ 父侧无论按哪一种解，都必有一半守卫炸，不是回归。
# 修法＝两端都归到 UTF-8，且只在测试进程树内生效（不改生产脚本、不改 63 处调用点）：
#   甲 env `PYTHONUTF8=1`：子 python 的 stdio 与 `open()` 缺省编码一并转 UTF-8；
#   乙 给 `text` 模式且未显式给 `encoding` 的 subprocess 调用补 `encoding="utf-8"`。
#      字节模式（未要 text）一律不插手——调用方自己解字节，插 encoding 反而改语义。
# Popen 是 run/check_output/check_call/call 的唯一汇聚点（它们最终都调模块级 Popen），
# 故单点替换即覆盖全族；`errors="replace"` 是刻意的：守卫只断言子串，真遇到第三方
# 工具输出非 UTF-8 字节时宁可留噪音，不能再把读线程炸成 None（None 才是不可诊断的那种坏）。
os.environ.setdefault("PYTHONUTF8", "1")

_original_popen = subprocess.Popen


def _utf8_text_popen(*args, **kwargs):
    if kwargs.get("encoding") is None and (
        kwargs.get("text") or kwargs.get("universal_newlines")
    ):
        kwargs["encoding"] = "utf-8"
        kwargs.setdefault("errors", "replace")
    return _original_popen(*args, **kwargs)


subprocess.Popen = _utf8_text_popen

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _abs(*parts):
    """仓库根相对路径 → 绝对路径。"""
    return os.path.join(ROOT, *parts)


# 篡改型测试文件（与 scripts/git-hooks/pytest_serial_files.txt 同步维护）。
TAMPERING_TEST_FILES = {
    "test_design_canon.py",
}

# 上述测试会临时篡改的仓库文件（写后 try/finally 还原；崩溃残留即污染）。
# 覆盖：canon 源 / 仓库根探针。
# 完整性不靠自觉：漏登由 tests/test_tamper_lists_sync.py 的机器闸拦下。
#
# ：test_wxml_handlers.py 出组（效率审计 §9.13 候选 A）——它的两个反证用例
# 原靠真写 miniprogram 源码塞幽灵 handler，现改 `--ghost=` 内存注入（见
# tools/check_wxml_handlers.py 与 scripts/check-wxml-handlers.js），对仓库全程只读，
# 故本清单随之删掉三条 miniprogram 目标（留着只会让快照夹具每轮白读文件）。
TAMPERING_TARGETS = [
    # canon.d 源（test_design_canon 篡改 design.yaml 后 finally 还原）
    _abs("canon.d", "design.yaml"),
    # 仓库根探针（test_design_canon 写后 os.remove；崩溃残留 = untracked 污染）
    _abs("_drift-自证.md"),
    _abs("_drift-版本自证-ghost.md"),
    _abs("_drift-版本自证-history.md"),
    _abs("_drift-code-自证.ts"),
]


def _snapshot_target(target):
    """对单个目标做字节快照。

    - 文件：存在 → bytes；不存在 → None。
    - 目录：{相对路径: bytes}（当前清单无目录，预留扩展）。
    """
    if os.path.isdir(target):
        snap = {}
        for dirpath, _dirnames, filenames in os.walk(target):
            for fn in filenames:
                fp = os.path.join(dirpath, fn)
                rel = os.path.relpath(fp, target)
                try:
                    with open(fp, "rb") as f:
                        snap[rel] = f.read()
                except OSError:
                    snap[rel] = None
        return snap
    if os.path.isfile(target):
        try:
            with open(target, "rb") as f:
                return f.read()
        except OSError:
            return None
    return None


def _restore_target(target, snap):
    """teardown 还原目标：内容不同 → 还原字节；快照时不存在 → 删除新建。"""
    if isinstance(snap, dict):
        # 目录：先删除测试新增文件，再还原被改文件（当前清单无目录，防御性实现）
        if os.path.isdir(target):
            for dirpath, _dirnames, filenames in os.walk(target):
                for fn in filenames:
                    fp = os.path.join(dirpath, fn)
                    if os.path.relpath(fp, target) not in snap:
                        try:
                            os.remove(fp)
                        except OSError:
                            pass
        for rel, content in snap.items():
            if content is None:
                continue
            fp = os.path.join(target, rel)
            current = None
            if os.path.isfile(fp):
                try:
                    with open(fp, "rb") as f:
                        current = f.read()
                except OSError:
                    current = None
            if current != content:
                try:
                    os.makedirs(os.path.dirname(fp), exist_ok=True)
                    with open(fp, "wb") as f:
                        f.write(content)
                except OSError:
                    pass
        return
    if snap is None:
        # 快照时不存在 → 测试若新建则删除
        if os.path.isfile(target):
            try:
                os.remove(target)
            except OSError:
                pass
        return
    current = None
    if os.path.isfile(target):
        try:
            with open(target, "rb") as f:
                current = f.read()
        except OSError:
            current = None
    if current != snap:
        try:
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with open(target, "wb") as f:
                f.write(snap)
        except OSError:
            pass


@pytest.fixture(autouse=True)
def _arch07_snapshot_restore(request):
    """篡改型测试的 autouse 快照还原兜底（ARCH-07）。

    仅对篡改清单内测试文件生效；其余测试零开销跳过（不读文件、不建快照）。
    """
    node_path = getattr(request.node, "fspath", None)
    if node_path is None:
        yield
        return
    fname = os.path.basename(str(node_path))
    if fname not in TAMPERING_TEST_FILES:
        yield
        return
    snaps = {}
    for target in TAMPERING_TARGETS:
        try:
            snaps[target] = _snapshot_target(target)
        except OSError:
            snaps[target] = None
    try:
        yield
    finally:
        for target, snap in snaps.items():
            try:
                _restore_target(target, snap)
            except OSError:
                # 兜底失败不掩盖原测试结果（还原是尽力而为）
                pass


# ── K4 工程流程域降档（，「默认面变快」）───────────────────────
# F7 工程流程族（git hooks／部署／nginx／待办／bootstrap）退出**默认全量面**：
# 目录口径（`pytest tests/`、`pytest` 走 testpaths）采集时默认 deselect
# canon.d/test-domains.yaml `domains.process.pytest_extra` 名册（名册单源在域表，此处不抄件数）。
# 两条回全量口径（默认降档只作用于目录口径，全量入口不被削弱）：
#   ① 显式点名文件参数（含 ::nodeid 形态）不受降档影响——run-domain-tests.sh
#      --domain process／--staged 命中域、门禁 FULL 显式列表都走这条路；
#   ② 环境变量 TEST_FULL_FACE=1 整面回全量——run-domain-tests.sh --all 消费此开关。
# fail-soft：解释器缺 pyyaml／域表读不到＝不降档（跑全量）。宁多跑不少跑，
# 降档失效表现为「变慢」，静默丢档才是不可接受的失败形态。
# 判据守卫：tests/test_test_domains_fresh.py（名册在册且件件在盘）。
_DOMAINS_YAML = _abs("canon.d", "test-domains.yaml")
_process_demote_cache = None


def _process_domain_paths():
    """工程流程域 pytest_extra 名册 → 绝对路径集合（normcase，供采集期对账）。"""
    global _process_demote_cache
    if _process_demote_cache is None:
        paths = set()
        try:
            import yaml  # type: ignore
            with open(_DOMAINS_YAML, encoding="utf-8") as f:
                data = yaml.safe_load(f) or {}
            spec = ((data.get("domains") or {}).get("process") or {})
            extra = spec.get("pytest_extra") or []
            for rel in extra:
                paths.add(os.path.normcase(os.path.abspath(os.path.join(ROOT, *rel.split("/")))))
        except Exception:
            paths = set()  # fail-soft：读不到就不降档
        _process_demote_cache = paths
    return _process_demote_cache


def pytest_collection_modifyitems(config, items):
    """目录口径下 deselect 工程流程域（显式点名与 TEST_FULL_FACE=1 不降档）。"""
    if os.environ.get("TEST_FULL_FACE") == "1":
        return
    demoted = _process_domain_paths()
    if not demoted:
        return
    explicit = set()
    for arg in list(getattr(config, "args", None) or []):
        head = str(arg).split("::")[0]
        if not head:
            continue
        ap = os.path.normcase(os.path.abspath(head))
        if os.path.isfile(ap):
            explicit.add(ap)
    keep, drop = [], []
    for item in items:
        try:
            fp = os.path.normcase(str(item.path))
        except Exception:
            keep.append(item)
            continue
        if fp in demoted and fp not in explicit:
            drop.append(item)
        else:
            keep.append(item)
    if drop:
        config.hook.pytest_deselected(items=drop)
        items[:] = keep
