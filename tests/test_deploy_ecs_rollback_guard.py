# -*- coding: utf-8 -*-
"""deploy-ecs.sh 回滚链路守卫（第四期债务 OD-02，P0，老板 2026-09-20 裁先行）。

缺陷本体（修复前实码，报告 §7 OD-02）：
  ① 备份选取 = `ls -1t db-pre-*.sql | head -1` 取「最近任意一次」，与 --to 目标时刻无关——
     选到比目标 release 更新的备份时，restore（内含 DROP DATABASE）＝把新数据灌回旧代码；
  ② 健康检查环 30 次全失败没有失败分支，照样打「🎉 回滚完成」并以 0 退出＝失败报成功。

本守卫两层：
  1. 行为层：从真实脚本抽取 select_db_backup_not_after() 函数体，在 tmp 目录造假夹具离线跑
     （env -i 干净 PATH，姿势同 test_deploy_concurrency_lock.py），逐判据断言返回码分型
     （0 命中 / 1 无可用备份 / 2 全部晚于目标 fail-closed / 3 目标格式非法 fail-closed）；
  2. 接线层：静态断言 cmd_rollback 真的调用该函数、旧缺陷模式（ls -1t 直取 head -1）已消失、
     选取先于软链切换、健康失败分支存在 exit 1、成功横幅仅在通过路径出现。

2026-10-01 续 OD-02 余下两修法（报告 §9 批 A 之 C/D，同批并入本文件而非另建档——
两者押的都是「回滚这条链不能再丢数据 / 不能被第二双手踩」，判据同源）：
  3. C｜回滚前强制快照活库：cmd_rollback 必须在任何不可逆动作（软链切换、含 DROP DATABASE 的
     restore）之前 db_backup 一份，失败即 die；且快照命名 db-live- 前缀，必须永不被选取函数
     当回滚候选（它的时间戳晚于目标，选中即重演缺陷①）。含「守卫的守卫」防接线断言空壳。
  4. D｜ECS 入口互斥：deploy-ecs.sh 复用 scripts/lib/deploy-lock.sh，deploy/rollback 在
     dispatch 前加锁、trap 释放、自更新 re-exec 前显式释放（exec 丢 trap 且沿用同 pid，
     不释放会以自己建的锁把自己 fail-closed）；端到端在 tmp APP_ROOT 上真跑脚本验证。

2026-10-03 同批并入 E｜拉码单一入口（判据同样落在「发出去的是不是我要的那版代码」）：
  三条链（init / deploy / web-only）的 fetch+reset 必须走同一函数，且该函数必须修
  remote.origin.fetch 配置本身（single-branch clone 的根因），而不是只删当次的陈旧 ref
  ——后者是 2026-09-07 的绕法，救得了当次发布、救不了其它读 origin/main 的消费者。

零生产写：不 ssh、不碰 ECS、不跑任何 deploy/rollback 真动作——函数是纯文件选取逻辑，
端到端两例把 APP_ROOT 指到 pytest tmp 目录（缺 releases/ 即在目标选取处失败退出），
锁与快照一律落在 tmp 内，真实 /www/wwwroot 不可达。F 层同理：上游仓库是 tmp 里的本地
clone（无网络），假 APP_ROOT 里那份 shared/.env 是空文件、只喂存在性检查。

2026-10-05 线上事故后并入 F｜自更新 re-exec 丢参（判据同 D 的那句「exec 换进程」，但丢的是
  参数不是锁）：`--skip-migration` 在脚本自身被更新的那一趟会静默清零，migration 于是照跑、
  失败即整库 restore——损害与本次改动无关。F 用「上游先提交 v1、clone 后再提交 v2」真实触发
  守卫，并配一条还原旧写法的负例，证明正例不是空壳。
  〔2026-10-07 批 H 订正：上句里那句事故链描述「失败即整库 restore」是当时的现态，现已不是——
  见下面 G 层。〕

2026-10-07 批 H 并入 G｜迁移失败分诊（老板裁「甲·①＋③叠加」＝停在 pre-deploy 快照等人工 ＋
  失败前先比对「本趟是否已产生 DDL」）：粒度过宽长在**本链自己的失败分支**上——旧实现无条件
  `db_restore()`（内含 `DROP DATABASE`），2026-10-05 切流趟迁移 225 零 DDL 的 fail-closed 也走了
  整库 restore，波及无关业务表并吞掉快照窗口内的写入（可证面＝`xprj_sync_runs` 自增 id
  4391~4394 缺行）。语义权威源＝docs/architecture/系统架构.md §10.2；本层只执法四件事＝
  失败分支骨架里没有 db_restore、前后各取一次结构指纹、三档判定文案齐全（零 DDL／已产生 DDL／
  无法判定）、整库 restore 调用点全仓恰两枚（健康腿＋cmd_rollback）。
  **本批未外推的面**（别读成「整库自动回滚已从发布链根除」）＝健康检查失败腿仍自动 restore，
  且那一刻 DDL 必已产生——同族第二问待老板裁，见待办行 15。
"""
import os
import re
import subprocess
import sys
import time

import pytest  # 2026-10-07 批 H G 层：负例用 pytest.raises 证「判据押在真逻辑上」

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _arch_util import ROOT, posix_path, read_text, resolve_bash  # noqa: E402

# 裸 "bash" 在 Windows 会被解析成 WSL 桩（不换算路径、跨平台守卫恒假红），故钉到实测可用的
# MSYS/Git Bash；非 Windows 下 resolve_bash() 恒为 "bash"，语义逐字不变。
BASH = resolve_bash()

_SCRIPT = os.path.join(ROOT, "scripts", "deploy-ecs.sh")
_FN_NAME = "select_db_backup_not_after"

_CLEAN_ENV = {"HOME": os.path.expanduser("~"), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"}


def _extract_fn_src():
    """从真实脚本抽出函数定义全文（首行 `select_db_backup_not_after() {` 至首个顶格 `}`）。

    抽不到即红——脚本重命名/改写函数会让本守卫静默空转（空壳守卫比没守卫更危险，M4）。
    """
    src = read_text(_SCRIPT)
    m = re.search(r"^%s\(\) \{\n.*?\n\}" % re.escape(_FN_NAME), src, re.S | re.M)
    assert m, "deploy-ecs.sh 未找到 %s() 函数定义——回滚选取逻辑被移走或改名，守卫失效" % _FN_NAME
    return m.group(0)


def _run_select(tmp_path, target_ts, files=None, mtimes=None, subdir="archive"):
    """在 tmp_path 造假 archive 目录并跑真实函数，返回 (rc, stdout)。

    files：文件名列表（可为任意字符串，含畸形名）；
    mtimes：{文件名: epoch 秒}，用 os.utime 刻意打乱 mtime 与文件名字面 ts 的次序，
            证明选取按「文件名时间戳」而非 ls -1t 的 mtime。
    """
    d = os.path.join(str(tmp_path), subdir)
    os.makedirs(d, exist_ok=True)
    for name in files or []:
        open(os.path.join(d, name), "w").close()
    for name, epoch in (mtimes or {}).items():
        p = os.path.join(d, name)
        if os.path.isfile(p):
            os.utime(p, (epoch, epoch))
    sh = os.path.join(str(tmp_path), "fn.sh")
    with open(sh, "w", encoding="utf-8") as f:
        f.write("%s\n" % _extract_fn_src())
    cmd = (
        "source '%s'; out=$(%s '%s' '%s'); rc=$?; "
        "printf 'RC=%%s OUT=%%s\\n' \"$rc\" \"$out\"" % (sh, _FN_NAME, d, target_ts)
    )
    r = subprocess.run(
        ["env"] + ["%s=%s" % (k, v) for k, v in _CLEAN_ENV.items()] + ["bash", "-c", cmd],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    assert r.returncode == 0, r.stdout + r.stderr
    m = re.search(r"RC=(\d+) OUT=(\S*)", r.stdout)
    assert m, "探针未输出 RC=/OUT=（bash 版本兼容或函数报错）：\n" + r.stdout + r.stderr
    return int(m.group(1)), m.group(2)


# ---------- 1. 行为层 ----------

def test_picks_latest_not_after_target_by_filename_ts(tmp_path):
    """主判据：三份备份时间戳 01月/09-01/09-15，目标 09-10 ⇒ 取 09-01（≤目标里最新）。

    mtime 刻意反转（09-01 文件最旧、01 月文件最新）：旧实码 `ls -1t|head -1` 在此夹具下
    会选中时间戳最旧的 01 月备份（回滚到几乎空库）；新逻辑按文件名字面 ts 数值比较。
    """
    rc, out = _run_select(
        tmp_path, "20260910-000000",
        files=["db-pre-20260101-000000.sql", "db-pre-20260901-120000.sql", "db-pre-20260915-000000.sql"],
        mtimes={
            "db-pre-20260915-000000.sql": 1_600_000_000,  # 最旧 mtime
            "db-pre-20260901-120000.sql": 1_700_000_000,
            "db-pre-20260101-000000.sql": 1_800_000_000,  # 最新 mtime（旧实码会选它＝错）
        },
    )
    assert rc == 0, "应命中：rc=%d" % rc
    assert os.path.basename(out) == "db-pre-20260901-120000.sql", \
        "应取「≤目标时刻的最新一份」，实取 %s（含 mtime 反转陷阱测试——取到别的即退化回 ls -1t 语义）" % out


def test_exact_boundary_inclusive(tmp_path):
    """ts == target 可选（deploy 当轮生成的 db-pre-<同TS>.sql 正是回滚到该 release 的配对备份）。"""
    rc, out = _run_select(tmp_path, "20260901-120000", files=["db-pre-20260901-120000.sql"])
    assert rc == 0 and os.path.basename(out) == "db-pre-20260901-120000.sql"


def test_all_newer_than_target_fails_closed_rc2(tmp_path):
    """缺陷①核心反例：只有晚于目标的备份 ⇒ rc=2（fail-closed），stdout 必须为空——
    绝不静默回落取「最近那份」（旧实码在此场景直接 restore 新备份＝丢数据）。"""
    rc, out = _run_select(
        tmp_path, "20260901-000000",
        files=["db-pre-20260910-000000.sql", "db-pre-20260915-000000.sql"],
    )
    assert rc == 2, "全部备份晚于目标必须 rc=2，实为 rc=%d out=%s" % (rc, out)
    assert out == "", "rc=2 时不得输出任何候选路径（防调用方拿到半成品继续 restore）：" + out


def test_no_backup_at_all_rc1(tmp_path):
    """archive 无任何 db-pre-*.sql ⇒ rc=1（纯代码回退语义，restore 不发生、无数据风险）。"""
    rc, out = _run_select(tmp_path, "20260910-000000", files=[])
    assert rc == 1 and out == ""


def test_missing_archive_dir_rc1(tmp_path):
    """archive 目录不存在 ⇒ 同 rc=1（glob 无匹配，不炸 set -u）。"""
    d = os.path.join(str(tmp_path), "no-such-dir")
    sh = os.path.join(str(tmp_path), "fn.sh")
    with open(sh, "w", encoding="utf-8") as f:
        f.write("%s\n" % _extract_fn_src())
    cmd = "%s; out=$(%s '%s' '20260910-000000' 2>/dev/null); echo RC=$? OUT=$out" % (
        "set -u", _FN_NAME, d)
    r = subprocess.run(
        ["env"] + ["%s=%s" % (k, v) for k, v in _CLEAN_ENV.items()] + ["bash", "-c", cmd],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    assert "RC=1" in r.stdout, r.stdout + r.stderr


def test_malformed_names_ignored(tmp_path):
    """畸形文件名（非 YYYYMMDD-HHMMSS）不参与选取：混排时只取合规件；仅畸形件视同无备份 rc=1。"""
    rc, out = _run_select(
        tmp_path, "20260910-000000",
        files=["db-pre-bogus.sql", "db-pre-20260905-08-30.sql", "db-pre-20260901-000000.sql"],
    )
    assert rc == 0 and os.path.basename(out) == "db-pre-20260901-000000.sql", (rc, out)
    rc, out = _run_select(tmp_path, "20260910-000000", files=["db-pre-bogus.sql"], subdir="archive-b")
    assert rc == 1 and out == "", (rc, out)


def test_bad_target_format_rc3(tmp_path):
    """target_ts 非法格式（非 YYYYMMDD-HHMMSS）⇒ rc=3 fail-closed，禁止拿垃圾值比对。"""
    rc, out = _run_select(tmp_path, "latest", files=["db-pre-20260901-000000.sql"])
    assert rc == 3 and out == ""


# ---------- 2. 接线层（防空壳：真脚本真的用上了上面这些语义） ----------

def _rollback_src():
    src = read_text(_SCRIPT)
    m = re.search(r"^cmd_rollback\(\) \{.*?\n\}", src, re.S | re.M)
    assert m, "cmd_rollback 函数体抽取失败——守卫失效预警"
    return m.group(0)


def test_rollback_wiring():
    rb = _rollback_src()
    assert 'select_db_backup_not_after "$ARCHIVE_DIR"' in rb, \
        "cmd_rollback 未经选取函数（回滚仍可能直取任意备份）"
    # 缺陷①旧模式必须消失：db-pre 备份列表不得再按 mtime 直取 head -1
    assert not re.search(r'ls -1t "\$ARCHIVE_DIR"/db-pre-\*\.sql[^\n]*\|\s*head -1', rb), \
        "cmd_rollback 仍在用 ls -1t|head -1 取备份（缺陷①复发）"
    # rc=2（全晚于目标）必须 die，不许 warn 后继续
    assert re.search(r'2\)\s*die', rb), "rc=2 分支必须 die（fail-closed）"
    # 选取必须早于任何变更动作（软链切换）
    assert rb.index("select_db_backup_not_after") < rb.index("ln -sfn"), \
        "备份选取必须在 ln -sfn 切换软链之前——中止时才能保持零副作用"
    # db_restore 只允许 restore 选取结果
    assert 'db_restore "$rollback_db_backup"' in rb, "restore 入参必须是选取结果"


def test_health_check_failure_branch_exists():
    """缺陷②：健康环必须有失败分支——30 次全失败 exit 1，且如实打印已切软链/已 restore 事实。"""
    rb = _rollback_src()
    m = re.search(r"for i in \$\(seq 1 30\); do(.*?)done", rb, re.S)
    assert m, "健康检查环结构变化，守卫需随更"
    loop = m.group(1)
    assert "break" in loop and "health_probe_once" in loop, \
        "健康环必须走共用探针（直写 curl 会两链分叉，见 health_probe_once 头注）"
    tail = rb[m.end():]
    assert 'if [ "$healthy" -ne 1 ]' in tail, "健康环之后必须有失败分支判定"
    fail_block = tail[:tail.index("exit 1") + len("exit 1")]
    assert "exit 1" in fail_block, "失败分支必须非零退出"
    assert "软链已切至" in fail_block or "已生效事实" in fail_block, \
        "失败分支须如实打印「软链已切换」事实"
    assert "rollback_db_backup" in fail_block, \
        "失败分支须打印「DB 已 restore（不可逆）」事实"
    # 成功横幅只能在通过路径：位于 exit 1 失败分支之后（脚本自上而下执行即达标）
    banner = rb.index("🎉 回滚完成")
    assert banner > rb.index("exit 1"), "成功横幅必须位于健康失败分支之后（失败即退出，打不到横幅）"


def test_script_bash_syntax():
    """整脚本 bash -n 语法闸（macOS bash 3.2 下双引号/中文紧跟变量等兼容性的最低线）。"""
    r = subprocess.run([BASH, "-n", posix_path(_SCRIPT)], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, "bash -n 失败：\n" + r.stderr


def test_guard_catches_violation(tmp_path):
    """守卫的守卫：若函数被改成「无差别取最新」（缺陷①的语义），本套夹具必须变红。

    手法：把抽出的函数体里「晚于目标即跳过」的守卫行删掉，模拟退化实现，
    断言同一夹具（全晚于目标）不再返回 2 —— 证明 rc=2 判据确实押在该逻辑上，
    而非恒真的字符串断言。
    """
    src = _extract_fn_src()
    degraded = src.replace("(( 10#$t <= target_n )) || continue", "")
    assert degraded != src, "守卫逻辑锚行未找到——选取逻辑已重写，本防空壳用例需随更"
    d = os.path.join(str(tmp_path), "archive")
    os.makedirs(d, exist_ok=True)
    open(os.path.join(d, "db-pre-20260915-000000.sql"), "w").close()
    sh = os.path.join(str(tmp_path), "degraded.sh")
    with open(sh, "w", encoding="utf-8") as f:
        f.write("%s\n" % degraded)
    cmd = "source '%s'; out=$(%s '%s' '20260901-000000'); echo RC=$? OUT=$out" % (
        sh, _FN_NAME, d)
    r = subprocess.run(
        ["env"] + ["%s=%s" % (k, v) for k, v in _CLEAN_ENV.items()] + ["bash", "-c", cmd],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    assert "RC=2" not in r.stdout and "db-pre-20260915" in r.stdout, \
        "退化实现本应绕开 fail-closed（证明判据押真逻辑），实输出：" + r.stdout


# ---------- 3. C｜回滚前强制快照活库（续批） ----------

def test_db_live_snapshot_is_never_a_restore_candidate(tmp_path):
    """行为层：db-live-* 的时间戳完全可能 ≤ 回滚目标，但它绝不能被选作回滚包。

    选取函数按 `db-pre-*.sql` glob 取件——C 修法的快照若错命名成 db-pre- 前缀，一份
    「刚拍的、含最新业务数据」的活库快照就会成为 restore 候选，等于把缺陷①（丢新数据）
    以更强形态装回来。此断言即该命名契约的机器面（改名即红，不靠人记注释）。
    """
    rc, out = _run_select(tmp_path, "20260910-000000", files=["db-live-20260909-000000.sql"])
    assert rc == 1 and out == "", \
        "archive 内只有 db-live 快照时应判「无回滚候选」rc=1，实为 rc=%d out=%s" % (rc, out)
    rc, out = _run_select(
        tmp_path, "20260910-000000",
        files=["db-live-20260909-235959.sql", "db-pre-20260901-000000.sql"],
        subdir="archive-b",
    )
    assert rc == 0 and os.path.basename(out) == "db-pre-20260901-000000.sql", \
        "db-live 混排时仍须只取 db-pre（取到快照＝回滚成刚拍的活库）：%d %s" % (rc, out)


def test_rollback_snapshots_live_db_before_any_mutation():
    """接线层：快照必须在软链切换与 restore 之前，且失败分支是 fail-closed 的 die。"""
    rb = _rollback_src()
    assert 'live_backup="$ARCHIVE_DIR/db-live-$TIMESTAMP.sql.gz"' in rb, \
        "cmd_rollback 未定义活库快照落点（C 修法缺失，或前缀被改——改名须同步本守卫与选取函数）"
    m = re.search(r'db_backup "\$live_backup"', rb)
    assert m, 'cmd_rollback 未调用 db_backup "$live_backup"（回滚前不备份活库＝restore 无退路）'
    assert m.start() < rb.index("ln -sfn"), "活库快照必须先于软链切换（切换已是不可逆动作的一半）"
    assert m.start() < rb.index('db_restore "$rollback_db_backup"'), "活库快照必须先于含 DROP DATABASE 的 restore"
    # 失败分支：半截 dump 比没有 dump 更危险（后人会信它），必须删掉再 die——禁 warn 后继续
    window = "\n".join(rb[m.end():].splitlines()[:14])
    assert 'rm -f "$live_backup"' in window, "快照失败必须删掉半截文件：" + window
    assert re.search(r'\bdie\b[^\n]*活库快照失败', window), "快照失败必须 die（fail-closed）：" + window
    fail_block = rb[rb.index('if [ "$healthy" -ne 1 ]'):]
    assert "live_backup" in fail_block, "健康失败横幅须告知操作者活库快照在哪（唯一可追回被覆盖数据的副本）"


def test_live_snapshot_wiring_catches_removal():
    """守卫的守卫：把快照调用摘掉（模拟 C 未落码的脚本），上面的接线断言必须失效。

    手法＝将 `if db_backup "$live_backup"` 换成恒真分支，断言接线正则随之 0 命中——
    证明判据押在真实调用上，而非「文件里恰好有 db-live 字样」这种恒真字符串。
    """
    rb = _rollback_src()
    degraded = rb.replace('if db_backup "$live_backup"; then', "if true; then")
    assert degraded != rb, "快照调用锚行未找到——C 的实现形状已变，本防空壳用例需随更"
    assert not re.search(r'db_backup "\$live_backup"', degraded), "退化脚本本应不含快照调用（正则失效即空壳）"


# ---------- 4. D｜ECS 入口互斥锁（续批） ----------

def _main_src():
    src = read_text(_SCRIPT)
    m = re.search(r"^main\(\) \{.*?\n\}", src, re.S | re.M)
    assert m, "main() 抽取失败——D 接线守卫失效预警"
    return m.group(0)


def test_ecs_lock_wiring():
    src = read_text(_SCRIPT)
    assert 'source "$DEPLOY_LOCK_LIB"' in src, "deploy-ecs.sh 未 source 锁库（本机锁与 ECS 锁不同源即各说各话）"
    assert re.search(r'\[ -r "\$DEPLOY_LOCK_LIB" \] \|\| die', src), \
        "缺锁库必须 die——静默降级成「无锁发布」正好把本要防的互踩放回原地"
    mn = _main_src()
    assert re.search(r"deploy\|rollback\)", mn), "锁必须同时覆盖 deploy 与 rollback（rollback 撞 deploy＝restore 抹掉对方刚跑的 migration）"
    assert 'deploy_lock_acquire "$ECS_DEPLOY_LOCK_DIR"' in mn, "main 未加 ECS 侧锁"
    assert "trap 'deploy_lock_release' EXIT" in mn, "必须 trap 释放（否则异常退出留死锁）"
    assert mn.index("deploy_lock_acquire") < mn.index("init)"), "加锁必须先于 dispatch"
    # 自更新 re-exec：exec 替换进程镜像会丢弃 trap、且新进程沿用同一 pid，
    # 不先释放就会去抢「自己刚建的」锁 → 一次正常发布卡成互斥假冲突。
    assert re.search(r"deploy_lock_release \|\| true\n\s+DEPLOY_ECS_REEXEC=1 exec", src), \
        "re-exec 前必须释放锁（exec 丢 trap ＋ 同 pid）"


def _run_ecs(tmp_path, args, hold_lock=False):
    """在 tmp 里造一个假 APP_ROOT 跑真实脚本（锁目录随之落 tmp，真实 /www 不可达）。"""
    app_root = os.path.join(str(tmp_path), "app-root")
    os.makedirs(os.path.join(app_root, "archive"), exist_ok=True)
    lock_dir = os.path.join(app_root, ".deploy-lock")
    lock = os.path.join(lock_dir, "deploy.lock")
    if hold_lock:
        os.makedirs(lock)
        with open(os.path.join(lock, "info"), "w", encoding="utf-8") as f:
            f.write("pid=999999\nstart=%d\nstarted_at=2026-10-01 00:00:00\nttl=3600\n"
                    "desc=另一会话的 rollback\n" % int(time.time()))
    env = dict(_CLEAN_ENV)
    env.update({"APP_ROOT": posix_path(app_root), "ECS_DEPLOY_LOCK_DIR": posix_path(lock_dir)})
    r = subprocess.run([BASH, posix_path(_SCRIPT)] + args, capture_output=True, text=True,
                       encoding="utf-8", errors="replace", timeout=60, env=env)
    return r, lock


def test_rollback_fails_closed_when_lock_held(tmp_path):
    """端到端：锁被另一进程新鲜持有时，真实脚本必须非零退出且一步业务动作都不做。"""
    r, lock = _run_ecs(tmp_path, ["rollback"], hold_lock=True)
    out = r.stdout + r.stderr
    assert r.returncode != 0, "锁被占用时 rollback 必须 fail-closed，实 rc=0：\n" + out
    assert "[DEPLOY-LOCK]" in out, "报错必须点名互斥来源（否则排障者只会看到一次莫名失败）：\n" + out
    assert "==== 回滚 ====" not in out, "加锁失败即退出，不得进入回滚流程：\n" + out
    assert os.path.isdir(lock), "本进程不得清除他人持有的锁（抢占只按 TTL 判）"


def test_lock_released_after_rollback_exits(tmp_path):
    """端到端正证：无他人持锁时脚本自己加锁，失败退出后 trap 必须把锁清掉（不留死锁）。

    tmp APP_ROOT 里没有 releases/，cmd_rollback 在目标选取处即失败退出——正好借这条
    既有失败路径验证 trap 释放，全程不碰库、不切链。
    """
    r, lock = _run_ecs(tmp_path, ["rollback"], hold_lock=False)
    out = r.stdout + r.stderr
    assert "[DEPLOY-LOCK] 已加锁" in out, "未观察到加锁即跑 rollback＝D 未接上：\n" + out
    assert r.returncode != 0, "缺 releases/ 应失败退出：\n" + out
    assert not os.path.isdir(lock), "EXIT trap 未释放锁（下次发布会被自己留的死锁挡到 TTL 才被抢）：\n" + out


# ---------- 5. 健康探针两链同源（复核 §10.3 时查出的连带缺陷） ----------

def test_health_probe_shared_by_both_chains():
    """deploy 与 rollback 的 /health 探针必须同一函数：一边带 token、一边不带＝把健康实例判死。

    实测分叉（2026-10-01 复核 §10.3「/health 是否要求 X-Health-Token」）：deploy 侧自造
    HEALTH_TOKEN_HEADER 拼进 curl，rollback 侧裸 curl；/health 的 token 中间件在配了
    HEALTH_CHECK_TOKEN 后对缺头请求回 401，叠加修法 B（30 次全失败即 exit 1）
    ＝回滚其实已成功却报失败，且此刻 restore 已不可逆。
    """
    src = read_text(_SCRIPT)
    dep = re.search(r"^cmd_deploy\(\) \{.*?\n\}", src, re.S | re.M)
    assert dep, "cmd_deploy 抽取失败——本防空壳守卫失效"
    rb = _rollback_src()
    assert "health_probe_once" in dep.group(0), "deploy 链未走共用探针"
    assert "health_probe_once" in rb, "rollback 链未走共用探针"
    assert "HEALTH_TOKEN_HEADER" not in src, "旧的各链自拼 header 写法须已退役（它就是分叉的载体）"
    # 除探针函数本体，脚本内不得再有直连 HEALTH_URL 的裸 curl：新链绕开 token 即红
    body = re.sub(r"^health_probe_once\(\) \{.*?\n\}", "", src, flags=re.S | re.M)
    assert 'curl -sf "$HEALTH_URL"' not in body, "出现绕开共用探针的裸 curl"
    assert re.search(r'curl -sf -H "X-Health-Token', src), "探针函数必须保留「配了 token 就带头」分支"


# ---------- 6. E｜拉码单一入口＋refspec 配置自愈（遗项收口） ----------

_FETCH_FN = "_fetch_branch_into_deploy_clone"


def _fetch_fn_src():
    """抽出拉码函数体全文；抽不到即红（改名/搬走＝本守卫静默空转）。"""
    src = read_text(_SCRIPT)
    m = re.search(r"^%s\(\) \{\n.*?\n\}" % re.escape(_FETCH_FN), src, re.S | re.M)
    assert m, "deploy-ecs.sh 未找到 %s() 定义——拉码序列被移走或改名，守卫失效" % _FETCH_FN
    return m.group(0)


def test_fetch_entry_wiring():
    """配置自愈＋显式 refspec＋三条链同一入口，缺一即回到「发完线上还是老代码」。"""
    src = read_text(_SCRIPT)
    body = _fetch_fn_src()
    # 根因修的是配置：single-branch clone 的 remote.origin.fetch 里没有发布分支
    assert 'git remote set-branches --add origin "$BRANCH"' in body, \
        "必须补 remote.origin.fetch 配置（只删陈旧 ref 的绕法不碰配置，git log origin/main 等旁路读者照旧拿旧快照）"
    assert 'git fetch origin "$BRANCH:refs/remotes/origin/$BRANCH"' in body, \
        "显式 refspec fetch 须保留（shallow clone 下这是最稳落点，且顺带纠正历史遗留的陈旧 ref）"
    assert 'git reset --hard "origin/$BRANCH"' in body, "拉码入口必须落到工作树，否则 fetch 完仍是旧代码"
    # 调用面：init / deploy / web-only 三处，一处都不能少（init 曾在此裸 fetch，把陈旧 ref 原样留给 deploy）
    calls = re.findall(r'^\s*%s\s*$' % re.escape(_FETCH_FN), src, re.M)
    assert len(calls) == 3, \
        "拉码入口须被三条链各调一次（现见 %d 处）：init／deploy／web-only 少接一处＝那条链仍在自写 fetch 序列" % len(calls)
    # 序列只许存在一份：update-ref -d 出现在函数外＝有人另写绕法
    assert src.count("git update-ref -d") == 1, \
        "删陈旧 ref 只许在拉码函数内出现一次；多处＝绕法重新分散，下一处漏改就是事故"
    # 函数外不得再有裸 fetch 分支（注释里的反引号示例不含引号，不会误命中）
    outside = re.sub(r"^%s\(\) \{\n.*?\n\}" % re.escape(_FETCH_FN), "", src, flags=re.S | re.M)
    assert not re.search(r'git fetch origin "?\$\{?BRANCH\}?"?\s*(&&|$)', outside), \
        "出现绕开共用入口的裸 git fetch——single-branch clone 下它静默不更新远程 ref"


def test_fetch_entry_guard_catches_degraded():
    """守卫的守卫：把配置自愈行摘掉后，上面那条判据必须真的变红（防空壳自证）。"""
    body = _fetch_fn_src()
    degraded = body.replace('git remote set-branches --add origin "$BRANCH"', "true")
    assert degraded != body, "配置自愈锚行未找到——E 的实现形状已变，本防空壳用例需随更"
    assert not re.search(r'git remote set-branches --add origin "\$BRANCH"', degraded), \
        "退化脚本本应不含配置自愈（正则失效即空壳）"


# ---------- 5. F｜自更新 re-exec 必须转发「原始 argv」（线上事故后补） ----------
# 事故本体（逐字锚点见 docs/CHANGE_CHECKLIST-PITFALLS.md §7.6  条）：
#   deploy.sh 经 ssh 传 `deploy-ecs.sh deploy --skip-migration`，而本批恰好改到了 deploy-ecs.sh
#   自身 → 自更新守卫触发 re-exec；`cmd_deploy()` 的参数解析循环早已把 "$@" 逐条 shift 空，
#   re-exec 于是转发空参数 → `--skip-migration` 静默丢失 → migration 照跑 → 225 fail-closed 抛
#   → 按既有纪律 DROP DATABASE + 整库 restore。**代价与本次改动毫无关系**（镜像侧表回填归零、
#   窗口内四条 sync run 蒸发），且 `--only`／`--no-build` 同族受害。
# 本层判据：带参模式必须活过 re-exec，且这条链在「脚本自身被更新」的真实触发条件下才测
#   （不是把 exec 行抠出来单跑——抠出来就跑不到 `_fetch_branch_into_deploy_clone` 触发的守卫）。
# 零生产写：全程在 pytest tmp 里造 upstream 本地仓库（无网络）＋假 APP_ROOT；
#   `shared/.env` 是空文件、只喂给脚本的存在性检查，真实 /www 不可达、不 ssh、不跑任何发布动作。

_SELF_UPDATE_MARK = "# web 专属路径"          # cmd_deploy 解析循环之后的首个锚行
_SELF_UPDATE_INJECT = (
    '  echo "PARSED skip_migration=$skip_migration only=$only_target '
    'no_build=$no_build"; exit 0\n'
)
_FIXED_EXEC_TAIL = 'deploy ${_orig_args[@]+"${_orig_args[@]}"}'


def _mk_self_update_tree(tmp_path, variant):
    """造「上游先提交 v1、clone 后再提交 v2」的仓库，返回 (待跑脚本路径, env)。

    variant="fixed" → v1 用现盘脚本；variant="old" → 把 re-exec 行还原成丢参的 `"$@"`。
    v2 ＝ v1 在解析循环后插入「打印已解析参数并 exit 0」，于是 PARSED 那一行的读数
    只可能来自 re-exec 之后的第二个进程——这正是本事故的可观测面。
    """
    src = read_text(_SCRIPT)
    if variant == "old":
        assert _FIXED_EXEC_TAIL in src, "现盘脚本已不含带参转发行——本负例的还原锚失效，需随更"
        v1 = src.replace(_FIXED_EXEC_TAIL, 'deploy "$@"')
    else:
        v1 = src
    assert _SELF_UPDATE_MARK in v1, "解析循环后的锚行丢失，F 层注入点已漂移"
    lines = v1.split("\n")
    at = next(i for i, ln in enumerate(lines) if _SELF_UPDATE_MARK in ln)
    v2 = "\n".join(lines[:at] + [_SELF_UPDATE_INJECT.rstrip("\n")] + lines[at:])
    assert v2 != v1, "v1==v2 触发不了自更新守卫"

    up = os.path.join(str(tmp_path), variant, "upstream")
    app = os.path.join(str(tmp_path), variant, "app-root")
    gd = os.path.join(app, ".git-deploy")
    os.makedirs(os.path.join(up, "scripts", "lib"))
    for name, body in (("scripts/deploy-ecs.sh", v1),):
        with open(os.path.join(up, name), "w", encoding="utf-8", newline="\n") as f:
            f.write(body)
    lock_src = os.path.join(ROOT, "scripts", "lib", "deploy-lock.sh")
    with open(os.path.join(up, "scripts", "lib", "deploy-lock.sh"), "w",
              encoding="utf-8", newline="\n") as f:
        f.write(read_text(lock_src))

    git = ["git", "-c", "core.autocrlf=false", "-c", "user.email=t@t.local", "-c", "user.name=t"]
    subprocess.run(git + ["init", "-q", "-b", "main", up], check=True, capture_output=True)
    subprocess.run(git + ["-C", up, "add", "-A"], check=True, capture_output=True)
    subprocess.run(git + ["-C", up, "commit", "-qm", "v1"], check=True, capture_output=True)

    os.makedirs(app, exist_ok=True)
    subprocess.run(git + ["clone", "-q", "--branch", "main", up, gd], check=True, capture_output=True)
    # 脚本内部还有一次 `git reset --hard`，必须同样禁掉行尾换算（否则 CRLF 落盘即 bash 语法崩）
    subprocess.run(git + ["-C", gd, "config", "core.autocrlf", "false"], check=True, capture_output=True)

    # 「这次发布带来的脚本更新」＝把 v2 提交到上游，等脚本自己 fetch 下来覆盖在跑的那份
    with open(os.path.join(up, "scripts", "deploy-ecs.sh"), "w", encoding="utf-8", newline="\n") as f:
        f.write(v2)
    subprocess.run(git + ["-C", up, "add", "-A"], check=True, capture_output=True)
    subprocess.run(git + ["-C", up, "commit", "-qm", "v2"], check=True, capture_output=True)

    for d in ("releases", "archive", "shared", ".deploy-lock"):
        os.makedirs(os.path.join(app, d), exist_ok=True)
    open(os.path.join(app, "shared", ".env"), "w", encoding="utf-8").close()

    # cmd_doctor 硬性要求 node/npm/git/pm2 在 PATH——pm2 用桩（本机/ECS 才有真的，这里不碰它）
    bindir = os.path.join(str(tmp_path), variant, "bin")
    os.makedirs(bindir, exist_ok=True)
    stub = os.path.join(bindir, "pm2")
    with open(stub, "w", encoding="utf-8", newline="\n") as f:
        f.write("#!/usr/bin/env bash\necho 'PM2 7.0.0 (stub)'\n")
    os.chmod(stub, 0o755)

    # 与 _CLEAN_ENV 不同：本例需要 git／node 真的可用（要建仓库、要过 cmd_doctor），故继承宿主 PATH
    env = dict(os.environ)
    env.update({
        "APP_ROOT": posix_path(app),
        "ECS_DEPLOY_LOCK_DIR": posix_path(os.path.join(app, ".deploy-lock")),
        "BRANCH": "main",
        "DEPLOY_ECS_REEXEC": "0",
        "PATH": posix_path(bindir) + os.pathsep + env["PATH"],
    })
    return os.path.join(gd, "scripts", "deploy-ecs.sh"), env


def _run_self_update(tmp_path, variant):
    script, env = _mk_self_update_tree(tmp_path, variant)
    r = subprocess.run(
        [BASH, posix_path(script), "deploy", "--skip-migration", "--only", "server", "--no-build"],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180, env=env,
    )
    out = r.stdout + r.stderr
    m = re.search(r"PARSED skip_migration=(\S*) only=(\S*) no_build=(\S*)", out)
    assert "本脚本已更新" in out, "自更新守卫未被触发＝这一趟根本没走到 re-exec，用例空转：\n" + out
    assert m, "re-exec 后的进程未打印解析结果（新脚本没能起来？）：\n" + out
    return r.returncode, m.groups()


def test_self_update_reexec_forwards_original_flags(tmp_path):
    """修复正证：re-exec 之后 `--skip-migration`／`--only server`／`--no-build` 三枚全部存活。"""
    rc, (skip, only, nobuild) = _run_self_update(tmp_path, "fixed")
    assert rc == 0, "带参部署在自更新后应正常续跑（本例注入后即退出），实 rc=%d" % rc
    assert (skip, only, nobuild) == ("1", "server", "1"), \
        "丢参＝语义换回缺省；读到 (%s,%s,%s) 即事故复发" % (skip, only, nobuild)


def test_self_update_reexec_flag_drop_catches_regression(tmp_path):
    """守卫的守卫：把转发行还原成 `deploy "$@"` 必须复现丢参（证明上一例不是空壳自证）。"""
    _, (skip, only, nobuild) = _run_self_update(tmp_path, "old")
    assert (skip, only, nobuild) == ("0", "", "0"), \
        "退化版本应丢成缺省；实得 (%s,%s,%s) ⇒ 本层判据失效，须重查注入点" % (skip, only, nobuild)


def test_self_update_snapshot_precedes_parse_loop():
    """接线层：原始 argv 快照必须在解析循环之前落位，且 re-exec 行不得再裸转发 "$@"。"""
    src = read_text(_SCRIPT)
    m = re.search(r"^cmd_deploy\(\) \{\n(.*?)\n\}", src, re.S | re.M)
    assert m, "cmd_deploy() 抽取失败——F 接线守卫失效预警"
    body = m.group(1)
    snap = body.find('_orig_args=("$@")')
    loop = body.find("while [ $# -gt 0 ]")
    assert snap != -1, "未快照原始 argv——re-exec 将转发被 shift 空的 $@"
    assert loop != -1 and snap < loop, "快照必须早于解析循环，否则留到的已是空参数"
    assert _FIXED_EXEC_TAIL in body, "re-exec 未用快照数组转发"
    assert not re.search(r'deploy "\$@"', body), "仍在裸转发 \"$@\"＝2026-10-05 丢参事故原样复发"


# ---------- 8. G｜迁移失败分诊＝零自动整库回滚（批 H·「甲·①＋③叠加」） ----------

_FP_FN = "db_schema_fingerprint"
_MIG_START = '    log_step "执行 DB migration"'
_MIG_END_ANCHOR = '    log_info "\u2705 migration 完成"'


def _strip_shell_comments(text):
    """去掉整行注释（行首空白后紧跟 `#`），只留会被 bash 执行的骨架。

    动机＝G 层的代码块里刻意写了「旧写法＝此处无条件 db_restore()」这类历史说明，若按原文
    做 `"db_restore" not in seg` 断言会被自家注释判红（同 R1 的「只在去注释骨架上判」哲学）。
    """
    kept = []
    for line in text.splitlines(True):
        if line.lstrip().startswith("#"):
            kept.append("\n" if line.endswith("\n") else "")
            continue
        kept.append(line)
    return "".join(kept)


def _migration_segment(src):
    """按参数取「执行 DB migration」那一段：从 log_step 起、到该步成功日志之前止。

    收段里含失败分支整块（`|| { ... }`），正是批 H 甲档要执法的面。取不到任一端即红——
    该步被改名或重排时，本层守卫必须失效报警而不是静默空转（空壳守卫比没守卫更危险）。
    """
    start = src.find(_MIG_START)
    assert start != -1, "未找到 migration 段起点（%s）——G 层接线守卫失效预警" % _MIG_START
    end = src.find(_MIG_END_ANCHOR, start)
    assert end != -1, "未找到 migration 段收尾锚——该步结构被改写，G 层失效预警"
    seg = src[start:end]
    assert "migration:run" in seg, "抽出的段里没有 migration:run＝抽取窗口不对"
    return seg


def _g_wiring_asserts(seg):
    """G 层五条接线判据集中一处：正例与「守卫的守卫」负例必须共用，禁负例另写一套弱判据。"""
    body = _strip_shell_comments(seg)
    assert "db_restore" not in body, \
        "迁移失败分支里仍有 db_restore＝2026-10-05 事故形状复发（零 DDL 也整库 DROP DATABASE 回滚）"
    assert body.count(_FP_FN) >= 2, \
        "分诊须前后各取一次结构指纹（现 count=%d）：只取一次就无法判「本趟是否已产生 DDL」" % body.count(_FP_FN)
    for anchor in ("零 DDL", "已产生 DDL", "无法判定"):
        assert anchor in seg, "分诊缺「%s」这一档文案＝三档判定被削减（未产生／已产生／取不到读数）" % anchor
    assert "die " in body, "失败分支必须非零退出（die），否则发布链会带着坏库继续切流"
    assert "rollback" in seg, "失败分支须把人工通道指名（快照路径／rollback 选包口径），禁只报失败"


def test_migration_failure_branch_has_no_auto_restore():
    """主判据：迁移失败＝两条分支都不自动 restore（甲档＝①停在快照等人工 ＋ ③先比对是否已产生 DDL）。"""
    _g_wiring_asserts(_migration_segment(read_text(_SCRIPT)))


def test_auto_db_restore_sites_are_exactly_two():
    """整库 restore 的调用点全仓只许两枚，且都落在「人已点名或已切流」的腿上：
       ① 健康检查失败腿（切流后自动回退软链＋restore，属 OD-02 既有裁定面，本批未外推）；
       ② cmd_rollback（人工执行 `deploy-ecs.sh rollback`，且回滚前强制 db-live 快照）。
    第三枚＝有人把自动整库回滚往别处装回来；少于两枚＝既有执法面被删而本文件未随更。
    """
    src = read_text(_SCRIPT)
    # 只在去注释骨架上数（同上面四条的哲学）：cmd_rollback 那枚写作 `if db_restore "$x"; then`，
    #   故按「db_restore "$…" 出现次数」计，不按行首——按行首会漏掉带 `if` 的那枚、把 2 数成 1。
    body = _strip_shell_comments(src)
    hits = re.findall(r'db_restore "\$\{?\w+', body)
    assert len(hits) == 2, \
        "db_restore 调用点应为 2 枚（健康腿＋cmd_rollback），实得 %d 枚：%s" % (len(hits), hits)


def test_schema_fingerprint_is_read_only():
    """分诊用的探针函数本体必须是只读数：只 SELECT information_schema，禁 mysqldump／DROP DATABASE。

    动机＝它跑在发布链里、拿的是 shared/.env 的应用账号凭据。一旦有人顺手把它写成
    「顺便清一下库」，分诊动作本身就成为第二处生产写面（本批的判据＝零生产写）。
    """
    src = read_text(_SCRIPT)
    m = re.search(r"^%s\(\) \{\n.*?\n\}" % re.escape(_FP_FN), src, re.S | re.M)
    assert m, "未找到 %s() 函数定义——分诊被移走或改名，本守卫失效" % _FP_FN
    body = _strip_shell_comments(m.group(0))
    assert "information_schema" in body, "探针须读 information_schema（结构判据的唯一稳定来源）"
    assert "SELECT" in body.upper(), "探针必须是 SELECT"
    for banned in ("DROP DATABASE", "mysqldump", "ALTER TABLE", "INSERT INTO", "UPDATE ", "DELETE FROM"):
        assert banned not in body, "探针里出现写侧动作「%s」＝分诊本身变成生产写" % banned


def test_g_guard_catches_regression():
    """守卫的守卫：把失败分支还原成 2026-10-05 那份「无条件整库 restore」，上一组判据必须变红。

    手法＝在内存里改写脚本全文（不落盘、不跑真发布），复用同一个 `_g_wiring_asserts`，
    证明正例不是恒真的字符串断言。
    """
    src = read_text(_SCRIPT)
    seg = _migration_segment(src)
    degraded_seg = (
        '    log_step "执行 DB migration"\n'
        '    (cd "$NEW_RELEASE_DIR/server" && TZ=Asia/Shanghai NODE_ENV=production '
        "npx --no-install tsx ace.ts migration:run --force) || {\n"
        '      log_error "migration 失败！回滚 DB..."\n'
        '      if [ -n "$DB_BAK" ] && [ -f "$DB_BAK" ]; then\n'
        '        db_restore "$DB_BAK" && log_info "\u2705 DB 已 restore" || log_error "DB restore 失败！"\n'
        '      fi\n'
        '      rm -rf "$NEW_RELEASE_DIR"\n'
        '      die "migration 失败，部署中止"\n'
        '    }\n'
    )
    degraded = src.replace(seg, degraded_seg)
    assert degraded != src, "G 层退化注入点未命中——migration 段形态已变，本防空壳用例需随更"
    with pytest.raises(AssertionError) as caught:
        _g_wiring_asserts(_migration_segment(degraded))
    assert "db_restore" in str(caught.value), \
        "退化版应因自动 restore 变红，实报：%s" % caught.value

