# -*- coding: utf-8 -*-
"""deploy-ecs.sh DB dump 保留裁剪守卫（2026-10-04 磁盘事故驱动，老板裁定「甲：删旧 dump＋脚本清理」的脚本面一半）。

缺陷本体（修复前实码）：
  「归档清理」步骤只 glob *.tar.gz 做 KEEP_ARCHIVE 裁剪，deploy 第 4 步每轮产出的
  archive/db-pre-<ts>.sql **永不回收**——实测 2026-10-04 堆积 135 份、近两天单份达
  1.36 GB，磁盘空闲一度只剩 3.1 GB（发布链自身随时可能因写不下 dump 而断）。

本守卫三层（姿势同 tests/test_deploy_ecs_rollback_guard.py）：
  1. 行为层·裁剪：从真实脚本抽取 prune_db_backups() 函数体，在 tmp 目录造假夹具离线跑
     （env -i 干净 PATH），断言——
        · 只回收严格格式 db-pre-<YYYYMMDD-HHMMSS>.sql（2026-10-05 起新产物为 `.sql.gz`，
          两种后缀与历史明文件**混排同一 keep 队列**，按文件名字面时间戳（非 mtime）保最近 N 删更老；
        · db-live-*.sql / db-live-*.sql.gz（回滚前活库快照）、SQLite 时代遗留 db-pre-*.db.bak、畸形命名 db-pre-*
          与其它文件分毫不动，且畸形件不占 keep 名额；
        · 缺目录 / keep 非法值不炸（不阻断是硬要求）；
  1b. 行为层·容量闸（2026-10-05 老板裁「甲」）：离线真跑 require_disk_headroom()，阈值用字面 MB 压
     三档返回码——够＝0／df 无读数＝1（放行＋warn）／不足＝2（拒做快照）；禁把 1 与 2 混档。
  1c. 行为层·跨会话留底宽限窗（2026-10-13 老板裁「宽限窗内禁裁」）：keep 名额之外，文件名时间戳
     落在 KEEP_DB_GRACE_MINUTES 窗内的 db-pre 本轮禁裁，最多额外留 KEEP_DB_GRACE_MAX 份；上限触发的
     回收必须带哨兵 `db_pre_grace_cap_exceeded` 点名，禁静默（2026-10-05 那枚 1.48 G 留底被对端
     发布 4 分钟后裁走且零提示，就是本层要堵的形状）。宽限同样只信文件名字面 ts、不信 mtime。
  2. 接线层：静态断言 cmd_deploy 真的调用该函数、KEEP_DB_BACKUPS 默认 1 且进 usage()、
     调用点带 `||` 容错（清理失败禁阻断发布主流程）；并断言 db_backup 在 mysqldump **之前**过容量闸、
     cmd_deploy 拿到 rc=2 时 die 在「执行 DB migration」之前，KEEP_ARCHIVE 默认 3、
     DB_BACKUP_MIN_FREE_MB 默认 300 且两者进 usage()。
  3. 接线层·raw 排除（2026-10-05 老板裁「dump 不备份 raw 数据」）：db_backup 主趟 --ignore-table 排掉
     侧表内容、补一趟 --no-data 单表 DDL 保结构（存在性先查，禁在 224 未落地的库上直点名），
     表名与 server/app/services/xprj-raw-side.ts::RAW_SIDE_TABLE 逐字对账；收尾两端 rc 同查不得削弱。

零生产写：不 ssh、不碰 ECS、不跑 deploy——函数是纯文件裁剪逻辑，夹具全部落 pytest tmp 目录。
"""
import os
import re
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _arch_util import ROOT, read_text  # noqa: E402

_SCRIPT = os.path.join(ROOT, "scripts", "deploy-ecs.sh")
_FN_NAME = "prune_db_backups"

# ⚠ `env -i`（下方所有 subprocess 调用）是硬要求，不是洁癖：Host 沙箱会经 BASH_ENV 往每个
# 非交互 bash 注入 PATH 前缀（broker 垫片目录），只写 PATH= 而不 -i 时，子 shell 把垫片目录
# 又插回队首 ⇒ ls/sort 等解析到垫片版、输出为空 ⇒ 裁剪循环一次都不进、夹具「全员幸存」⇒
# 全体用例假红（实测：补 -i 后同夹具立即复绿）。本档 docstring 原话即「env -i
# 干净 PATH」，此前是漏写。
_CLEAN_ENV = {"HOME": os.path.expanduser("~"), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"}


def _extract_fn_named(name):
    """按名字抽函数定义全文（首行顶格至首个顶格 `}`）。抽不到即红（防空壳守卫）。"""
    src = read_text(_SCRIPT)
    m = re.search(r"^%s\(\) \{\n.*?\n\}" % re.escape(name), src, re.S | re.M)
    assert m, "deploy-ecs.sh 未找到 %s() 函数定义——该逻辑被移走或改名，守卫失效" % name
    return m.group(0)


def _extract_fn_src():
    return _extract_fn_named(_FN_NAME)


def _run_prune(tmp_path, files, keep="1", mtimes=None, subdir="archive", grace=None, grace_max=None):
    """在 tmp_path 造假 archive 目录并跑真实函数，返回 {文件名: 是否仍存在}。

    mtimes：{文件名: epoch 秒}，刻意打乱 mtime 与文件名字面 ts 的次序，
            证明裁剪按「文件名时间戳」排序而非 ls 默认 mtime。
    grace／grace_max：显式传第 3／4 实参；不传则走函数内默认（120 分钟／2 份）。
    """
    d = os.path.join(str(tmp_path), subdir)
    os.makedirs(d, exist_ok=True)
    for name in files:
        with open(os.path.join(d, name), "w", encoding="utf-8") as f:
            f.write("x")
    for name, epoch in (mtimes or {}).items():
        p = os.path.join(d, name)
        if os.path.isfile(p):
            os.utime(p, (epoch, epoch))
    args = '"%s" "%s"' % (d, keep)
    if grace is not None or grace_max is not None:
        args += ' "%s"' % ("120" if grace is None else grace)
        if grace_max is not None:
            args += ' "%s"' % grace_max
    sh = os.path.join(str(tmp_path), "fn.sh")
    with open(sh, "w", encoding="utf-8") as f:
        f.write(
            'set -euo pipefail\n'
            'log_info() { echo "INFO $*"; }\n'
            'log_warn() { echo "WARN $*" >&2; }\n'
            'log_error() { echo "ERROR $*" >&2; }\n'
            '%s\n'
            '%s %s\n'
            'echo DONE_RC=$?\n' % (_extract_fn_src(), _FN_NAME, args)
        )
    r = subprocess.run(
        ["env", "-i"] + ["%s=%s" % (k, v) for k, v in _CLEAN_ENV.items()] + ["bash", sh],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    assert r.returncode == 0, "函数必须恒返回 0（不阻断）：\n" + r.stdout + r.stderr
    assert "DONE_RC=0" in r.stdout, r.stdout + r.stderr
    return {name: os.path.isfile(os.path.join(d, name)) for name in files}


def _ts(minutes_ago: int) -> str:
    """本地时钟回推 N 分钟，格式与 deploy 侧 `db-pre-$TIMESTAMP` 逐字同形（含第 9 位连字符）。"""
    return time.strftime("%Y%m%d-%H%M%S", time.localtime(time.time() - minutes_ago * 60))


def _dump(minutes_ago: int, gz=True) -> str:
    return "db-pre-%s.sql%s" % (_ts(minutes_ago), ".gz" if gz else "")


# ---------- 1. 行为层 ----------

def test_keeps_latest_n_by_filename_ts(tmp_path):
    """主判据（任务书夹具）：3 枚合规 db-pre + 1 枚 db-live + 1 枚无关文件，keep=1
    ⇒ 只删文件名时间戳最旧的两枚 db-pre，其余分毫未动。

    mtime 刻意反转（最旧 ts 的 dump mtime 最新）：证明排序只信文件名字面 ts——
    与选取函数 select_db_backup_not_after「不靠 mtime」同一哲学（复制/搬运可改写 mtime）。
    """
    survived = _run_prune(
        tmp_path,
        files=[
            "db-pre-20261001-000000.sql",
            "db-pre-20261003-000000.sql",
            "db-pre-20261004-000000.sql",
            "db-live-20261002-120000.sql",
            "20261004-000000.tar.gz",
        ],
        keep="1",
        mtimes={
            "db-pre-20261001-000000.sql": 1_900_000_000,  # 字面最旧，mtime 却最新
            "db-pre-20261004-000000.sql": 1_600_000_000,  # 字面最新，mtime 却最旧
        },
    )
    assert not survived["db-pre-20261001-000000.sql"], "字面时间戳最旧的 dump 必须被回收"
    assert not survived["db-pre-20261003-000000.sql"], "次旧的 dump 也必须被回收（keep=1 只留最新）"
    assert survived["db-pre-20261004-000000.sql"], "最新一份必须保留（回滚候选面）"
    assert survived["db-live-20261002-120000.sql"], "db-live（回滚前活库快照）绝不能被回收"
    assert survived["20261004-000000.tar.gz"], "非 dump 文件不得被本函数触碰"


def test_keep_two_deletes_only_third(tmp_path):
    """keep=2 边界：3 枚合规 ⇒ 只删最旧一枚；恰好等于 keep ⇒ 一枚不删。"""
    survived = _run_prune(
        tmp_path,
        files=["db-pre-20261001-000000.sql", "db-pre-20261002-000000.sql", "db-pre-20261003-000000.sql"],
        keep="2", subdir="a2",
    )
    assert [k for k, v in survived.items() if not v] == ["db-pre-20261001-000000.sql"], survived
    survived = _run_prune(
        tmp_path,
        files=["db-pre-20261001-000000.sql", "db-pre-20261002-000000.sql"],
        keep="2", subdir="a2b",
    )
    assert all(survived.values()), survived


def test_malformed_and_legacy_never_touched_and_not_counted(tmp_path):
    """严格格式闸：db-pre-bogus.sql（glob 命中但格式非法）与 SQLite 遗留 db-pre-*.db.bak
    都不回收；且畸形件**不占 keep 名额**——否则「1 枚合规 + 1 枚畸形 + keep=1」会误删唯一合规件。
    """
    survived = _run_prune(
        tmp_path,
        files=[
            "db-pre-bogus.sql",
            "db-pre-20260905-08-30.sql",
            "db-pre-20261002-000000.db.bak",
            "db-pre-20261003-000000.sql",
            "db-pre-20261004-000000.sql",
        ],
        keep="1", subdir="b",
    )
    assert survived["db-pre-bogus.sql"], "非 YYYYMMDD-HHMMSS 格式的 db-pre-* 不得回收"
    assert survived["db-pre-20260905-08-30.sql"], "格式闸必须与选取函数同构（8-6 定宽）"
    assert survived["db-pre-20261002-000000.db.bak"], "SQLite 时代遗留件不在本裁剪面（glob 即排除）"
    assert not survived["db-pre-20261003-000000.sql"], "合规件仍按时间戳淘汰最旧"
    assert survived["db-pre-20261004-000000.sql"]


def test_gz_and_legacy_plain_share_one_keep_slot(tmp_path):
    """2026-10-05 dump 改 gzip 落盘后的同轴面：`.sql.gz` 与历史 `.sql` 必须**混排同一队列**，
    按文件名字面 ts 统一淘汰——若分列各留 keep 枚，则 KEEP_DB_BACKUPS=1 会留 2 枚（磁盘账翻倍）。
    另证 db-live-*.sql.gz 与畸形 .sql.gz 分毫不动、且不占名额。
    """
    survived = _run_prune(
        tmp_path,
        files=[
            "db-pre-20261001-000000.sql",        # 历史明文件
            "db-pre-20261002-000000.sql.gz",     # 新形态
            "db-pre-20261005-000000.sql.gz",     # 最新，唯一应保留
            "db-live-20261003-000000.sql.gz",
            "db-pre-bogus.sql.gz",
        ],
        keep="1",
        subdir="gz",
    )
    assert not survived["db-pre-20261001-000000.sql"], "明文旧件同样在回收面"
    assert not survived["db-pre-20261002-000000.sql.gz"], "gzip 件同样按字面 ts 淘汰"
    assert survived["db-pre-20261005-000000.sql.gz"], "最新 gzip 件必须保留（回滚候选面）"
    assert survived["db-live-20261003-000000.sql.gz"], "db-live 压缩快照绝不能被回收"
    assert survived["db-pre-bogus.sql.gz"], "gz 后缀不得豁免严格格式闸"


# ---------- 1a. 行为层：跨会话留底宽限窗----------

def test_grace_window_spares_peer_snapshot_minutes_after(tmp_path):
    """主判据＝2026-10-05 事故形状复现：对端 4 分钟前产的 db-pre 不得被本次发布裁走。

    keep=1 旧语义只留最新一枚 ⇒ 那枚 1.48 G 的留底 4 分钟后消失、且零提示。
    宽限窗内两枚都必须存活。
    """
    peer = _dump(4)
    mine = _dump(0)
    survived = _run_prune(tmp_path, files=[peer, mine], keep="1", subdir="g1")
    assert survived[mine], "本次发布的最新快照照旧保留"
    assert survived[peer], "宽限窗内对端留底被裁＝本行待办的缺陷本体"


def test_grace_cap_prunes_oldest_in_window_with_sentinel(tmp_path):
    """磁盘账上限＝KEEP_DB_GRACE_MAX：窗内第 N+1 枚照裁，但必须点名（哨兵），禁静默。"""
    a, b, c, newest = _dump(6), _dump(3), _dump(1), _dump(0)
    survived = _run_prune(tmp_path, files=[a, b, c, newest], keep="1", grace_max="2", subdir="g2")
    assert survived[newest] and survived[c] and survived[b], survived
    assert not survived[a], "窗内超上限的最旧一枚须被回收（否则宽限＝永不回收，重演 135 份爆盘）"


def test_grace_cap_names_the_recycled_file(tmp_path):
    """上限触发时禁静默：被回收的那枚必须带哨兵 token 落日志（对端凭此知道自己的留底已没）。"""
    a, b = _dump(6), _dump(0)
    d = os.path.join(str(tmp_path), "g2b")
    os.makedirs(d, exist_ok=True)
    for name in (a, b):
        open(os.path.join(d, name), "w").close()
    sh = os.path.join(str(tmp_path), "cap.sh")
    with open(sh, "w", encoding="utf-8") as f:
        f.write(
            'set -euo pipefail\n'
            'log_info() { echo "INFO $*"; }\nlog_warn() { echo "WARN $*" >&2; }\n'
            '%s\n%s "%s" "1" "120" "0"\n' % (_extract_fn_src(), _FN_NAME, d)
        )
    r = subprocess.run(
        ["env", "-i"] + ["%s=%s" % (k, v) for k, v in _CLEAN_ENV.items()] + ["bash", sh],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    out = r.stdout + r.stderr
    assert "db_pre_grace_cap_exceeded" in out, "上限回收须留机器可 grep 的哨兵：" + out
    assert a in out, "哨兵必须点名被回收的那枚：" + out
    assert not os.path.isfile(os.path.join(d, a)), out


def test_grace_zero_reverts_to_count_only(tmp_path):
    """KEEP_DB_GRACE_MINUTES=0＝关闭宽限，退回旧语义（只按 keep 计数）。"""
    peer = _dump(4)
    mine = _dump(0)
    survived = _run_prune(tmp_path, files=[peer, mine], keep="1", grace="0", subdir="g3")
    assert survived[mine] and not survived[peer], survived


def test_grace_uses_filename_ts_not_mtime(tmp_path):
    """宽限窗只信文件名字面 ts：字面新＋mtime 被改写得很旧 ⇒ 仍受保护；
    字面旧＋mtime 很新 ⇒ 仍被裁（复制／搬运改写 mtime 不得换来豁免）。"""
    in_window = _dump(5)
    stale_ts_fresh_mtime = "db-pre-20260101-000000.sql.gz"
    now_epoch = time.time()
    survived = _run_prune(
        tmp_path,
        files=[in_window, stale_ts_fresh_mtime, _dump(0)],
        keep="1",
        mtimes={in_window: now_epoch - 30 * 86400, stale_ts_fresh_mtime: now_epoch},
        subdir="g4",
    )
    assert survived[in_window], "字面 ts 在窗内就受保护，禁因 mtime 被改写而失效"
    assert not survived[stale_ts_fresh_mtime], "字面 ts 出窗就回收，禁因 mtime 新鲜而豁免"


def test_invalid_grace_falls_back_to_default(tmp_path):
    """grace 传垃圾值 ⇒ warn＋按 120 执行，窗内留底仍受保护（禁把垃圾值当 0 关闭保护）。"""
    peer = _dump(10)
    survived = _run_prune(tmp_path, files=[peer, _dump(0)], keep="1", grace="abc", subdir="g5")
    assert survived[peer], survived


def test_guard_catches_degraded_grace_window(tmp_path):
    """守卫的守卫：把宽限比较那行改成恒假，同一「4 分钟前对端留底」夹具必须被裁掉——
    证明保护确实押在该比较上，而非恒真断言。"""
    src = _extract_fn_src()
    degraded = src.replace('[[ "$ts" > "$cutoff" ]]', '[[ "$ts" == "$cutoff" ]]')
    assert degraded != src, "宽限比较锚行未找到——裁剪逻辑已重写，本防空壳用例需随更"
    peer = _dump(4)
    mine = _dump(0)
    d = os.path.join(str(tmp_path), "g6")
    os.makedirs(d, exist_ok=True)
    for name in (peer, mine):
        open(os.path.join(d, name), "w").close()
    sh = os.path.join(str(tmp_path), "degraded-grace.sh")
    with open(sh, "w", encoding="utf-8") as f:
        f.write(
            'set -euo pipefail\n'
            'log_info() { echo "INFO $*"; }\nlog_warn() { echo "WARN $*" >&2; }\n'
            '%s\n%s "%s" "1" "120" "2"\n' % (degraded, _FN_NAME, d)
        )
    r = subprocess.run(
        ["env", "-i"] + ["%s=%s" % (k, v) for k, v in _CLEAN_ENV.items()] + ["bash", sh],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    assert r.returncode == 0, r.stdout + r.stderr
    assert not os.path.isfile(os.path.join(d, peer)), \
        "退化实现本应裁掉窗内留底（证明判据押在比较行上），实际它活下来了＝断言恒真"


def test_invalid_keep_falls_back_to_one(tmp_path):
    """keep 传垃圾值（空/非数字）⇒ 按 1 执行并 warn，禁拿垃圾值当 0 清空回滚候选。"""
    survived = _run_prune(tmp_path, files=["db-pre-20261003-000000.sql", "db-pre-20261004-000000.sql"],
                          keep="abc", subdir="c")
    assert not survived["db-pre-20261003-000000.sql"]
    assert survived["db-pre-20261004-000000.sql"]


def test_missing_archive_dir_and_empty_dir_are_noop(tmp_path):
    """archive 目录不存在 / 目录里一枚 dump 都没有 ⇒ 恒返回 0，不炸（不阻断是硬要求）。"""
    d = os.path.join(str(tmp_path), "no-such-dir")
    sh = os.path.join(str(tmp_path), "fn.sh")
    with open(sh, "w", encoding="utf-8") as f:
        f.write(
            'set -euo pipefail\n'
            'log_info() { echo "INFO $*"; }\nlog_warn() { echo "WARN $*" >&2; }\n'
            '%s\n%s "%s" "1"; echo DONE_RC=$?\n' % (_extract_fn_src(), _FN_NAME, d)
        )
    r = subprocess.run(
        ["env", "-i"] + ["%s=%s" % (k, v) for k, v in _CLEAN_ENV.items()] + ["bash", sh],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    assert r.returncode == 0 and "DONE_RC=0" in r.stdout, r.stdout + r.stderr


def test_guard_catches_degraded_no_format_gate(tmp_path):
    """守卫的守卫：把格式闸那行摘掉（模拟退化实现），同一夹具必须把畸形件/遗留件误删——
    证明「严格格式」判据确实押在该逻辑行上，而非恒真的字符串断言。
    """
    src = _extract_fn_src()
    degraded = src.replace(
        '[[ "$base" =~ ^db-pre-([0-9]{8}-[0-9]{6})\\.sql(\\.gz)?$ ]] || continue',
        '[[ "$base" =~ ^db-pre-.*$ ]] || continue')
    assert degraded != src, "格式闸锚行未找到——裁剪逻辑已重写，本防空壳用例需随更"
    d = os.path.join(str(tmp_path), "archive-dg")
    os.makedirs(d, exist_ok=True)
    open(os.path.join(d, "db-pre-bogus.sql"), "w").close()
    sh = os.path.join(str(tmp_path), "degraded.sh")
    with open(sh, "w", encoding="utf-8") as f:
        f.write(
            'set -euo pipefail\n'
            'log_info() { echo "INFO $*"; }\nlog_warn() { echo "WARN $*" >&2; }\n'
            '%s\n%s "%s" "0"\n' % (degraded, _FN_NAME, d)
        )
    r = subprocess.run(
        ["env", "-i"] + ["%s=%s" % (k, v) for k, v in _CLEAN_ENV.items()] + ["bash", sh],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    assert r.returncode == 0, r.stdout + r.stderr
    assert not os.path.isfile(os.path.join(d, "db-pre-bogus.sql")), \
        "退化实现本应误删畸形件（证明格式闸锚有效），实际它活下来了＝断言恒真"


# ---------- 1b. 行为层：dump 前置容量闸----------

_HEADROOM_FN = "require_disk_headroom"


def _run_headroom(tmp_path, target_dir, need_mb):
    """离线真跑容量闸，返回 (rc, 合并输出)。

    阈值用字面 MB，判据读 `df -P -k` 的真实可用块——夹具不造假读数，
    够/不够两档分别用「0 MB」与「一亿 MB」压边界，禁 mock df。
    """
    sh = os.path.join(str(tmp_path), "headroom.sh")
    with open(sh, "w", encoding="utf-8") as f:
        f.write(
            'set -euo pipefail\n'
            'log_info() { echo "INFO $*"; }\nlog_warn() { echo "WARN $*" >&2; }\n'
            'log_error() { echo "ERROR $*" >&2; }\n'
            '%s\nrc=0\n%s "%s" "%s" || rc=$?\necho RC=$rc\n'
            % (_extract_fn_named(_HEADROOM_FN), _HEADROOM_FN, target_dir, need_mb)
        )
    r = subprocess.run(
        ["env", "-i"] + ["%s=%s" % (k, v) for k, v in _CLEAN_ENV.items()] + ["bash", sh],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    out = r.stdout + r.stderr
    m = re.search(r"RC=(\d+)", out)
    assert m, "容量闸用例没跑到收尾（rc 未打印）：" + out
    return int(m.group(1)), out


def test_headroom_passes_when_threshold_is_satisfied(tmp_path):
    """余量够 ⇒ rc 0，并把现查可用量打出来（运维须能看到判据读数，禁哑判）。"""
    d = os.path.join(str(tmp_path), "archive-hr")
    os.makedirs(d, exist_ok=True)
    rc, out = _run_headroom(tmp_path, d, "0")
    assert rc == 0, "阈值 0 MB 必然放行，实为 rc=%d：%s" % (rc, out)
    assert "avail_kb=" in out, "放行也必须打印现查余量读数：" + out


def test_headroom_refuses_with_two_when_disk_cannot_hold_dump(tmp_path):
    """主判据：阈值压成一亿 MB ⇒ 必须落 **rc=2**（＝「拒做快照」，调用方据此中止迁移），
    绝不能与「df 取不到读数」的 rc=1 混档——后者放行、前者必须拦。
    """
    d = os.path.join(str(tmp_path), "archive-hr2")
    os.makedirs(d, exist_ok=True)
    rc, out = _run_headroom(tmp_path, d, "100000000")
    assert rc == 2, "余量不足必须返回 2（拒做快照），实为 rc=%d：%s" % (rc, out)
    assert "disk_headroom_insufficient" in out, "拒做须带机器可 grep 的哨兵 token：" + out


def test_headroom_fails_open_when_df_gives_no_reading(tmp_path):
    """闸门自身失效（目录不存在 ⇒ df 无读数）⇒ rc=1 并 warn，**不得**伪装成 rc=2 拦下发布：
    清盘与备份是机会性回收，禁因工具/路径问题阻断发布主流程（与 prune_db_backups 同一口径）。
    """
    rc, out = _run_headroom(tmp_path, os.path.join(str(tmp_path), "no-such-dir-hr"), "300")
    assert rc == 1, "取不到读数须落 rc=1（放行档），实为 rc=%d：%s" % (rc, out)
    assert "disk_headroom_unknown" in out, "取不到读数须 warn 留痕：" + out
    assert "disk_headroom_insufficient" not in out, "读数缺失禁被报成「盘不够」，否则会误导清盘处置"


def test_guard_catches_degraded_headroom_no_refuse(tmp_path):
    """守卫的守卫：把「不够即 return 2」那行摘掉（模拟退化实现），同一「一亿 MB」夹具必须不再拦——
    证明 rc=2 判据确实押在该逻辑行上，而非恒真的字符串断言。
    """
    src = _extract_fn_named(_HEADROOM_FN)
    degraded = src.replace("return 2", "return 0")
    assert degraded != src, "容量闸锚行未找到——闸门已重写，本防空壳用例需随更"
    d = os.path.join(str(tmp_path), "archive-hrd")
    os.makedirs(d, exist_ok=True)
    sh = os.path.join(str(tmp_path), "headroom-degraded.sh")
    with open(sh, "w", encoding="utf-8") as f:
        f.write(
            'set -euo pipefail\n'
            'log_info() { echo "INFO $*"; }\nlog_warn() { echo "WARN $*" >&2; }\n'
            'log_error() { echo "ERROR $*" >&2; }\n'
            '%s\nrc=0\n%s "%s" "100000000" || rc=$?\necho RC=$rc\n' % (degraded, _HEADROOM_FN, d)
        )
    r = subprocess.run(
        ["env", "-i"] + ["%s=%s" % (k, v) for k, v in _CLEAN_ENV.items()] + ["bash", sh],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    out = r.stdout + r.stderr
    m = re.search(r"RC=(\d+)", out)
    assert m and int(m.group(1)) != 2, "退化实现本应不再拒做（证明判据押在 return 2 上）：" + out


# ---------- 2. 接线层（防空壳：真脚本真的用上了上面这些语义）----------

def _deploy_src():
    src = read_text(_SCRIPT)
    m = re.search(r"^cmd_deploy\(\) \{.*?\n\}", src, re.S | re.M)
    assert m, "cmd_deploy 抽取失败——本层守卫失效预警"
    return m.group(0)


def test_deploy_wires_prune_with_failure_guard():
    dp = _deploy_src()
    assert 'prune_db_backups "$ARCHIVE_DIR" "$KEEP_DB_BACKUPS" || log_warn' in dp, \
        "cmd_deploy 未经容错调用裁剪函数（缺 `|| log_warn`＝清理异常会阻断发布）"
    assert re.search(r'KEEP_DB_BACKUPS="\$\{KEEP_DB_BACKUPS:-1\}"', read_text(_SCRIPT)), \
        "KEEP_DB_BACKUPS 必须默认 1（老板 2026-10-04 裁定），可 env 覆盖"


def test_usage_documents_keep_db_backups():
    """--help 是运维唯一现场文档：新变量必须进 usage()，禁只在代码里。"""
    src = read_text(_SCRIPT)
    m = re.search(r"^usage\(\) \{.*?\n\}", src, re.S | re.M)
    assert m, "usage() 抽取失败"
    body = m.group(0)
    assert "KEEP_DB_BACKUPS" in body, "usage 环境变量清单缺 KEEP_DB_BACKUPS"
    assert "db-live" in body, "usage 必须点明 db-live-*.sql 不在回收面（否则运维不敢开）"


def test_grace_knobs_are_wired_and_documented():
    """两枚宽限旋钮必须有脚本级默认值并进 usage()——运维现场只读 --help。"""
    src = read_text(_SCRIPT)
    assert re.search(r'KEEP_DB_GRACE_MINUTES="\$\{KEEP_DB_GRACE_MINUTES:-120\}"', src), \
        "宽限窗必须有默认 120 分钟（可 env 覆盖）"
    assert re.search(r'KEEP_DB_GRACE_MAX="\$\{KEEP_DB_GRACE_MAX:-2\}"', src), \
        "窗内额外留底上限必须有默认 2 份"
    body = re.search(r"^usage\(\) \{.*?\n\}", src, re.S | re.M).group(0)
    assert "KEEP_DB_GRACE_MINUTES" in body and "KEEP_DB_GRACE_MAX" in body, \
        "usage 必须写清两枚宽限旋钮与哨兵名"
    assert "db_pre_grace_cap_exceeded" in body, "usage 必须点明上限回收的哨兵 token"


def test_rollback_selector_semantics_untouched():
    """禁改坏回滚选取函数：裁剪收窄候选面属预期，但 select_db_backup_not_after 的
    格式校验与 fail-closed 分档必须原样在场（头注已声明其语义不因本函数改变）。
    """
    src = read_text(_SCRIPT)
    m = re.search(r"^select_db_backup_not_after\(\) \{.*?\n\}", src, re.S | re.M)
    assert m, "选取函数被移走/改名——本守卫与 rollback 链的契约面同时失效"
    body = m.group(0)
    assert '[[ "$ts" =~ ^[0-9]{8}-[0-9]{6}$ ]]' in body, "选取函数格式闸必须在场"
    for anchor in ("return 0", "return 1", "return 2", "return 3"):
        assert anchor in body, "选取函数返回码分档缺 %s（fail-closed 语义被削弱）" % anchor


def test_db_backup_gates_before_writing_dump():
    """接线层：容量闸必须在任何 mysqldump／cp **之前**，且把 rc=2 原样传出给调用方。"""
    bb = _extract_fn_named("db_backup")
    m = re.search(r'require_disk_headroom', bb)
    assert m, "db_backup 未调用容量闸（＝闸门成孤儿函数，第 4 步照旧裸写）"
    assert m.start() < bb.index("mysqldump"), "容量闸必须先于 mysqldump（写半截再拒＝已吃掉余量）"
    assert '[ "$hr_rc" -eq 2 ]' in bb and "return 2" in bb, \
        "db_backup 必须把「余量不足」以 rc=2 传出（吞成 rc=1＝调用方分不清是盘不够还是新库）"


def test_deploy_step4_dies_before_migration_when_refused():
    """接线层：第 4 步拿到 rc=2 必须 **die 在迁移之前**——盘不够还跑 DDL＝无回滚包的裸改库。"""
    dp = _deploy_src()
    m = re.search(r'\[ "\$db_bak_rc" -eq 2 \]', dp)
    assert m, "cmd_deploy 未对容量闸 rc=2 分支做处置（旧写法一律 warn＋DB_BAK 置空＝裸跑迁移）"
    window = "\n".join(dp[m.end():].splitlines()[:8])
    assert re.search(r'\bdie\b', window), "rc=2 分支必须 fail-closed die：" + window
    assert "执行 DB migration" in dp, "cmd_deploy 迁移步骤锚文本缺失——本判据的先后比较失效"
    assert dp.index("执行 DB migration") > m.end(), "容量闸的 die 必须先于迁移步骤"
    assert 'log_warn "DB backup 跳过' in dp, "其它失败档（新库／未配置）须保留原 warn＋置空回落，禁一并拦死"


def test_capacity_gate_defaults_are_wired_and_documented():
    """两个新旋钮必须有默认值并进 usage()；KEEP_ARCHIVE 默认由 10 下调（老板 2026-10-05 裁「乙」）。"""
    src = read_text(_SCRIPT)
    assert re.search(r'KEEP_ARCHIVE="\$\{KEEP_ARCHIVE:-3\}"', src), \
        "KEEP_ARCHIVE 默认须为 3（实测单枚 tar.gz 约 79 MB、10 枚占 781 MB）"
    assert re.search(r'DB_BACKUP_MIN_FREE_MB="\$\{DB_BACKUP_MIN_FREE_MB:-300\}"', src), \
        "容量闸阈值须有默认 300 MB（gzip 后单份实测约 165 MB 的近两倍）"
    body = re.search(r"^usage\(\) \{.*?\n\}", src, re.S | re.M).group(0)
    assert "DB_BACKUP_MIN_FREE_MB" in body, "usage 必须写清容量闸变量与拒做语义"
    assert re.search(r"KEEP_ARCHIVE.*默认 3", body, re.S), "usage 里的 KEEP_ARCHIVE 默认值须随改为 3"


# ---------- 3. 接线层：raw 载体表不进 dump 内容（「dump 不备份 raw 数据」）----------
# 判据本体＝db_backup() 里的两段 mysqldump：
#   主趟 --ignore-table 排掉载体表**内容**；补一趟 --no-data 出 DDL 保结构。
#   只排不给＝恢复出来的库少表，同步腿写载体表才报「表不存在」（错发生在恢复之后，归因极难）；
#   补的那趟必须先查存在性——本函数跑在 migration 之前，正是 224／257 尚未落地、库里无这些表的窗口。
#   脚本里那份是必须与之逐字相等的副本。二期把排除面从一枚扩到三枚（方案 §11.6 末）。
#
# 实测口径：`--ignore-table` 指向**不存在**的表 rc 仍 0（过滤器）⇒ 主趟可无条件列三枚；
#   而点名不存在的表出 DDL 会让 mysqldump 以 rc=6 退出（`Couldn't find table`）⇒ 补趟必须逐表判断存在性。

# `_dump_predicates()` 与 `test_db_backup_excludes_raw_side_content_but_keeps_ddl`／
# `test_guard_catches_degraded_raw_side_dump` 全部整块删除——登记即事实，不留死项。
# 仍保留下面这条：它钉的是 dump 管道**收尾两端 rc 同查**，与 raw 无关，是任何 dump 都该有的判据。


def test_dump_pipeline_still_checks_both_ends():
    """dump 管道收尾：两端退出码逐端查、半截件必删（与 raw 排除腿无关的常驻判据）。"""
    bb = _extract_fn_named("db_backup")
    assert 'local dump_rc="${PIPESTATUS[0]}" gz_rc="${PIPESTATUS[1]}"' in bb, \
        "收尾的两端 rc 同查必须在场（组命令失败时 gzip 仍会正常收尾，末位 $? 只反映 gzip）"
    assert "gzip -1 > \"$out_file\"" in bb, "落盘仍是 gzip -1（老板 2026-10-05 裁「甲」）"
    assert re.search(r'rm -f -- "\$out_file"', bb), "半截件必须删除（否则会经格式闸被当成回滚候选）"


def test_guard_catches_degraded_pipeline_tail():
    """守卫的守卫：逐条摘掉收尾锚行，`test_dump_pipeline_still_checks_both_ends` 的谓词必须翻红。

    2026-10-21 平台化改写：原用例的六条变异锚（排除 raw 内容／补 DDL／存在性现查）随 xprj 域
    与两趟 dump 一并退役，只剩「收尾两端 rc 同查＋半截件必删」这一组常驻判据。本用例按**现存**
    判据重铺变异锚——判据收窄了，但「摘一行必翻红」的强度不变，不留空壳。
    """
    bb = _extract_fn_named("db_backup")

    def _pred(src: str) -> bool:
        return (
            'local dump_rc="${PIPESTATUS[0]}" gz_rc="${PIPESTATUS[1]}"' in src
            and 'gzip -1 > "$out_file"' in src
            and bool(re.search(r'rm -f -- "\$out_file"', src))
        )

    assert _pred(bb), "原实现下谓词应为真，否则下面的变异无意义"
    mutants = {
        "收尾两端 rc 同查": 'local dump_rc="${PIPESTATUS[0]}" gz_rc="${PIPESTATUS[1]}"',
        "gzip -1 落盘": 'gzip -1 > "$out_file"',
        "半截件必删": 'rm -f -- "$out_file"',
    }
    for key, anchor in mutants.items():
        assert anchor in bb, "变异锚文本不在场（实现已重写，本防空壳用例需随更）：" + anchor
        assert not _pred(bb.replace(anchor, "# degraded")), \
            "摘掉 %s 后谓词仍为真＝该条断言恒真" % key

