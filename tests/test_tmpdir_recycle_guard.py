# -*- coding: utf-8 -*-
"""门禁夹具根回收器（scripts/git-hooks/tmpdir_recycle.py）的判据回归面。

为什么必须有（2026-10-11 老板令「123 都按你建议的推进」之②，效率审计 §17）：
  门禁把 TMPDIR 统一指到 `<仓库根>/scripts/tmp/pytest-tmp`，本仓现盘实测 45.7 MB / 66 枚顶层
  条目，且**只有写入方、没有任何回收方**——bodyparser 孤儿、python tempfile 残留、pytest
  basetemp 会随提交次数无限增长。但同一目录里还住着两类**删了会让门禁变慢**的东西
  （tsx／node 编译缓存、孤儿库回收节奏戳），所以一条 `find -delete` 是错的，回收器必须
  按类别分别处置；判据一旦写进 shell 内联就没人能测（同 claim↔diff 守卫抽脚本的教训），
  故判据单源在脚本、本文件只加载并钉死它。

本文件钉死的四条判据（缺一条就退化成「随机删文件」）：
  ① 类别白名单：未登记名一律不碰（新增写入方必须先入 TMP_CLASSES，不许靠「看着像垃圾」删）；
  ② 各类 TTL 下限不同：孤儿件 24h、basetemp 72h、缓存 168h、节奏戳永不删；
  ③ 正面指认持有者才收手（同孤儿库回收 §C3 纪律）：命令行／环境量点名本夹具根的活进程存在
     ⇒ 整轮只报不删；进程快照读不到＝UNVERIFIED ⇒ 同样不动手（「证不出有人用」不等于「证得出没人用」）；
  ④ 符号链接只摘链、不追靶（夹具根里出现指向仓库的软链时，删除不得波及靶）。

本文件对仓库跟踪文件只读（所有写入都落在 pytest tmp_path），故进并行组、不入
scripts/git-hooks/pytest_serial_files.txt。
"""
import importlib.util
import json
import os
import subprocess
import sys
import time

import pytest

from _arch_util import ROOT

_RECYCLER = os.path.join(ROOT, "scripts", "git-hooks", "tmpdir_recycle.py")
_HOOK = os.path.join(ROOT, "scripts", "git-hooks", "pre-commit")
_STABILITY = os.path.join(ROOT, "scripts", "lib", "stability_common.py")


def _load():
    spec = importlib.util.spec_from_file_location("app_tmpdir_recycle", _RECYCLER)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture()
def rec(monkeypatch, tmp_path):
    """加载回收器并把进程快照钉成「无持有者」（绝不去扫真机进程）。"""
    mod = _load()
    monkeypatch.setenv("RECYCLE_PROCS", "")
    return mod


def _seed(root, name, *, age_h, kind="file", body="x"):
    root.mkdir(parents=True, exist_ok=True)
    p = root / name
    if kind == "dir":
        p.mkdir()
        (p / "inner.txt").write_text(body, encoding="utf-8")
    else:
        p.write_text(body, encoding="utf-8")
    t = time.time() - age_h * 3600
    os.utime(p, (t, t))
    return p


def test_orphan_classes_are_recycled_and_young_ones_are_kept(tmp_path, rec):
    """①＋②：白名单内的孤儿件被摘，同类的年轻件必须留下。"""
    root = tmp_path / "pytest-tmp"
    _seed(root, "file-1791696393328-y4o3xe", age_h=48)      # bodyparser 孤儿
    _seed(root, "file-1791699999999-abcdef", age_h=1)       # 本轮刚写的，不许碰
    _seed(root, "tmpabcd1234", age_h=48, kind="dir")        # python tempfile 孤儿
    _seed(root, "tmpefgh5678", age_h=2, kind="dir")
    _seed(root, "app-bootstrap-_7gyw300", age_h=48, kind="dir")   # mkdtemp(prefix) 假骨架孤儿
    _seed(root, "app-bootstrap-a1b2c3d4", age_h=1, kind="dir")     # 同族年轻件
    res = rec.recycle(str(root))
    assert res["deleted"] == 3, res
    assert (root / "file-1791699999999-abcdef").exists()
    assert (root / "tmpefgh5678").is_dir()
    assert (root / "app-bootstrap-a1b2c3d4").is_dir()
    assert not (root / "file-1791696393328-y4o3xe").exists()
    assert not (root / "tmpabcd1234").exists()
    assert not (root / "app-bootstrap-_7gyw300").exists()
    assert res["bytes_freed"] > 0 and res["kept_young"] == 3
    # 节奏戳不许被这条新类顺手捞走（classify 先查 TMP_CLASSES 再查 NEVER，故须实测钉住）
    assert rec.classify("app-orphan-gc-51178fb675a3.stamp")[1] is None
    assert rec.classify("app-tmpdir-recycle-20261011142251.stamp")[1] is None


def test_caches_and_stamps_outlive_orphans(tmp_path, rec):
    """②：缓存与节奏戳各有更长下限，节奏戳永不清——把它们当垃圾＝门禁自己变慢。"""
    root = tmp_path / "pytest-tmp"
    _seed(root, "pytest-of-kezhong", age_h=100, kind="dir")   # 72h 过 → 摘
    _seed(root, "tsx-501", age_h=100, kind="dir")             # 168h 未到 → 留
    _seed(root, "node-compile-cache", age_h=200, kind="dir")  # 168h 过 → 摘
    _seed(root, "app-orphan-gc-51178fb675a3.stamp", age_h=9999)
    res = rec.recycle(str(root))
    assert (root / "pytest-of-kezhong").exists() is False
    assert (root / "node-compile-cache").exists() is False
    assert (root / "tsx-501").is_dir(), "tsx 编译缓存未到 168h 就被摘＝下轮白付重编代价"
    assert (root / "app-orphan-gc-51178fb675a3.stamp").exists(), "节奏戳被删＝每轮多扫一次全库"
    assert res["kept_never"] == 1


def test_pytest_top_level_products_are_enumerated_not_wildcarded(tmp_path, rec):
    """②＋扩面纪律：`--basetemp` 直给根时落在顶层的 pytest 产物按**列举基名**入册，禁通配。

    两族现查出处＝tests/test_action_contract_freshness.py（:107 的 mktemp("contract-freshness")
    与 :129 用例的 tmp_path），主仓长期树里躺了 7 天，由本批第一次 --check 巡检当场报出。
    """
    root = tmp_path / "pytest-tmp"
    _seed(root, "test_generator_failure_fails_l0", age_h=100, kind="dir")
    _seed(root, "contract-freshness0", age_h=100, kind="dir")
    _seed(root, "contract-freshness2", age_h=1, kind="dir")     # 同族年轻件
    _seed(root, "who_knows_what_this_is0", age_h=100, kind="dir")  # 未知基名：不许被顺手捞走
    res = rec.recycle(str(root))
    assert not (root / "test_generator_failure_fails_l0").exists()
    assert not (root / "contract-freshness0").exists()
    assert (root / "contract-freshness2").is_dir()
    assert (root / "who_knows_what_this_is0").is_dir()
    assert res["unknown"] == ["who_knows_what_this_is0"], res["unknown"]
    assert rec.classify("contract-freshnesscurrent")[0] == "pytest-mktemp"
    assert rec.classify("test_anything_99current")[0] == "pytest-testpath"


def test_unregistered_names_are_never_touched(tmp_path, rec):
    """①：未登记名即便老到一万年也不动，并且要在报告里点名（新写入方须先入册）。"""
    root = tmp_path / "pytest-tmp"
    p = _seed(root, "someone-elses-workdir", age_h=10_000, kind="dir")
    res = rec.recycle(str(root))
    assert p.is_dir() and res["deleted"] == 0
    assert res["unknown"] == ["someone-elses-workdir"] and res["kept_unknown"] == 1


def test_live_holder_and_unreadable_snapshot_both_block(tmp_path, rec, monkeypatch):
    """③：持有者点名 ⇒ 整轮只报不删；进程快照读不到（UNVERIFIED）⇒ 同样不动手。"""
    root = tmp_path / "pytest-tmp"
    stale = _seed(root, "file-1791696393000-zzzzzz", age_h=480)
    holder = f"4242 /usr/bin/python3 -m pytest -q TMPDIR={os.path.abspath(str(root))}"
    monkeypatch.setenv("RECYCLE_PROCS", holder)
    res = rec.recycle(str(root))
    assert res["deleted"] == 0 and stale.exists()
    assert "只报不删" in res["block"] and res["holders"]

    # 快照读不到：必须先把注入口撤掉（RECYCLE_PROCS 一旦设过——哪怕是空串——
    #   就代表「外部已给权威快照」，legitimately 不会再去碰 ps），只留 ps 抛 OSError 这条分支。
    monkeypatch.delenv("RECYCLE_PROCS", raising=False)
    monkeypatch.setattr(rec.subprocess, "run",
                        lambda *a, **k: (_ for _ in ()).throw(OSError("ps gone")))
    res2 = rec.recycle(str(root))
    assert res2["deleted"] == 0 and res2["ps_readable"] is False
    assert "UNVERIFIED" in res2["block"]


def test_symlink_is_unlinked_not_followed(tmp_path, rec):
    """④：夹具根里的软链只摘链本身，指向的靶必须原样活着。"""
    root = tmp_path / "pytest-tmp"
    root.mkdir()
    target = tmp_path / "precious.txt"
    target.write_text("do not delete", encoding="utf-8")
    link = root / "tmpabcd9999"
    try:
        link.symlink_to(target)
    except (OSError, NotImplementedError) as exc:
        # Windows 未开开发者模式/非管理员＝无 SeCreateSymbolicLinkPrivilege（WinError 1314），
        # 软链语义无从构造；同形态先例＝tests/test_ensure_deps.py::_symlink（禁让守卫在受限平台假红）。
        pytest.skip("本平台不允许创建符号链接（%s）——软链回收语义无从构造" % exc)
    t = time.time() - 480 * 3600
    os.utime(link, (t, t), follow_symlinks=False)
    res = rec.recycle(str(root))
    assert not link.exists() and link.is_symlink() is False
    assert target.read_text(encoding="utf-8") == "do not delete"
    assert res["deleted"] == 1 and res["bytes_freed"] == 0, "软链按 0 字节计，不得把靶的体积算进释放量"


def test_second_pass_is_idempotent(tmp_path, rec):
    root = tmp_path / "pytest-tmp"
    _seed(root, "file-1791696393000-aaaaaa", age_h=48, kind="dir")
    assert rec.recycle(str(root))["deleted"] == 1
    again = rec.recycle(str(root))
    assert again["deleted"] == 0 and again["scanned"] == 0


def test_missing_root_is_not_an_error(tmp_path, rec):
    """夹具根还没建（新克隆／纯文档门禁）＝无物可收，不许把这当成回收腿失败。"""
    res = rec.recycle(str(tmp_path / "not-there-yet"))
    assert res["deleted"] == 0 and "无物可收" in res["block"]


def test_disk_fixture_root_has_no_unregistered_writer(rec):
    """在册对账：真夹具根里的每一枚**残留**顶层条目都得能归类——归不了＝有写入方没入白名单。

    30 分钟下限不是保守，是这条判据的本体：本趟全量正以 `-n auto --dist loadfile` 并发跑，
    兄弟 worker 此刻正在夹具根里造临时件（真门第一趟就是被一枚在途的 `app-bootstrap-_7gyw300`
    判红的——那是 tests/test_bootstrap_dev.py 的正当在途产物，不是新写入方）。
    「未登记写入方」只对**残留**成立；在途件归 TTL 下限管（回收器侧最短 24h，天然不会误摘）。
    """
    root = rec.default_root()
    if not os.path.isdir(root):
        pytest.skip("夹具根尚未生成（新环境），本条对账无对象")
    cutoff = time.time() - 30 * 60
    unknown = []
    for n in os.listdir(root):
        try:
            if os.lstat(os.path.join(root, n)).st_mtime > cutoff:
                continue          # 在途产物：并发兄弟正当在用，不作残留判据
        except OSError:
            continue              # 采集瞬间就被摘掉＝更证明是在途件
        if rec.classify(n)[0] is None:
            unknown.append(n)
    assert not unknown, (
        "scripts/tmp/pytest-tmp 出现未登记残留 %s：新写入方须先入 tmpdir_recycle.py 的 "
        "TMP_CLASSES（写明它是什么、为什么可以按 TTL 摘），禁把它当垃圾直接删" % unknown
    )


def test_hook_wires_the_recycler_after_tmpdir_export():
    """接线自证：钩子必须在 TMPDIR 定稿后调用回收器，且把根传进去（不许两处各自推导路径）。"""
    text = open(_HOOK, encoding="utf-8").read()
    assert 'export TMPDIR="$PWD/scripts/tmp/pytest-tmp"' in text
    assert '--root "$TMPDIR"' in text, "回收器落点退回自行推导＝与钩子的 TMPDIR 会分叉"
    i_export = text.index('export TMPDIR="$PWD/scripts/tmp/pytest-tmp"')
    i_call = text.index("tmpdir_recycle.py")
    assert i_export < i_call, "回收腿排在 TMPDIR 定稿之前＝收的是上一个目录，本轮残留照收不回"
    seg = text[i_call:i_call + 400]
    assert "不阻断" in seg, "回收腿若被判成正确性闸，夹具根一次抖动就会把门禁拦停"


def test_recycler_is_registered_in_controlled_layer():
    """登记自证：它有删除权，改坏＝「把省时间的东西当垃圾清」或「残留无限增长」，须走受控层审批。"""
    sys.path.insert(0, os.path.join(ROOT, "scripts"))
    from lib import stability_common as sc  # noqa: E402
    layer = sc.classify("scripts/git-hooks/tmpdir_recycle.py", sc.load_stability())
    assert layer == sc.LAYER_CONTROLLED, (
        "回收器分层现查＝%s：门禁删除语义必须与 pre-commit 同层（受控层），否则改它不需要审批" % layer)


def test_cli_json_shape(tmp_path):
    """CLI 实跑一遍（不靠函数内调用）：--check --json 必须给出可对账的字段集。"""
    root = tmp_path / "pytest-tmp"
    _seed(root, "file-1791696393000-cli001", age_h=48)
    out = subprocess.run(
        [sys.executable, _RECYCLER, "--root", str(root), "--check", "--json"],
        capture_output=True, text=True,
        env={**os.environ, "RECYCLE_PROCS": ""},
    ).stdout.strip()
    data = json.loads(out)
    assert data["scanned"] == 1 and data["deleted"] == 0, "--check 却删了东西＝只报不删形同虚设"
    assert {"root", "scanned", "deleted", "kept_young", "kept_unknown", "kept_never"} <= set(data)
    # 「见/删」分账是这台器子的可巡检性本体：只报不删时必须看得见每类存量与 TTL，
    #   否则「这轮到底为什么没清」又得靠人肉 ls 回答（台账 §17.3 的立档理由）。
    bc = data["per_class"]["bodyparser"]
    assert bc["seen"] == 1 and bc["n"] == 0 and bc["ttl_h"] == 24.0
    # 48h ＞ 24h TTL ⇒ 它是候选；--check 不删，但候选账必须记账（否则巡检报不出「能收多少」）
    assert data["candidates"] == 1 and bc["cand"] == 1
    assert data["candidate_bytes"] > 0 and data["bytes_freed"] == 0


def test_candidate_account_separates_young_from_orphan(tmp_path, rec):
    """候选账＝只数过 TTL 的那批；年轻条目进 kept_young、不进候选（效率审计 §17.3）。"""
    root = tmp_path / "pytest-tmp"
    _seed(root, "file-1791696393000-old000", age_h=100)
    _seed(root, "file-1791696393000-new000", age_h=1)
    res = rec.recycle(str(root), check_only=True)
    assert res["scanned"] == 2
    assert res["kept_young"] == 1 and res["candidates"] == 1
    assert res["deleted"] == 0 and res["candidate_bytes"] > 0
    bc = res["per_class"]["bodyparser"]
    assert (bc["seen"], bc["cand"], bc["n"]) == (2, 1, 0)
