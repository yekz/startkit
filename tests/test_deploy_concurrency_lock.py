# -*- coding: utf-8 -*-
"""deploy.sh 发布互斥锁守卫（待办：并发覆盖，2026-09-27 实证候选甲）。

背景：两会话各跑一次 deploy.sh 会互相覆盖回写（间隔一分钟者把前者的基线/canon
回写行整份盖掉，磁盘无痕）。互斥锁落点 scripts/lib/deploy-lock.sh，由 deploy.sh
在任何判定/回写之前持有、EXIT/INT trap 释放。

判据（任务原文）：并发两个 --dry-run 必须有一方 fail-closed。
分层：
  1. 锁原语单测：加锁/释放幂等、TTL 内 fail-closed、超 TTL 抢占、info 缺失拒起；
  2. 端到端：锁被持有者占着时跑真实 `deploy.sh --dry-run`，必须以 [DEPLOY-LOCK] 互斥红退出，
     且报错带持有者取证（pid/描述）；
  3. 防 Ctrl-C 死锁：SIGTERM 杀持有者后锁目录被 trap 清掉；
  4. 防空壳：deploy.sh 真的 source 库、先加锁后判定、trap 释放。
"""
import os
import signal
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _arch_util import ROOT, posix_path, resolve_bash  # noqa: E402

# 裸 "bash" 在 Windows 会被解析成 WSL 桩（不换算路径、跨平台守卫恒假红），故钉到实测可用的
# MSYS/Git Bash；非 Windows 下 resolve_bash() 恒返回 "bash"，语义逐字不变。
BASH = resolve_bash()
IS_WIN = os.name == "nt"

_LIB = os.path.join(ROOT, "scripts", "lib", "deploy-lock.sh")
_DEPLOY = os.path.join(ROOT, "scripts", "deploy.sh")

# 干净环境跑锁原语（同 test_deploy_mp_lib 姿势：env -i 避免沙箱 shim 污染输出）；
# /usr/bin:/bin 覆盖 mkdir/date/grep/sed/kill 内置与外部命令。
# errors="replace"：即便沙箱 shim 仍偶发吃掉全角首字节，ASCII 关键 token（[DEPLOY-LOCK] /
# fail-closed / rc= / PREEMPTED）不损，断言稳定——本文件断言一律只押 ASCII token。
# ⚠ `env -i`（下方 _lock_bash）是硬要求，不是洁癖：Host 沙箱会经 BASH_ENV 往每个非交互
# bash 注入 PATH 前缀（broker 垫片目录），只写 PATH= 而不 -i 时，子 shell 把垫片目录又插回
# 队首 ⇒ 锁脚本调用的系统工具解析到垫片版、行为漂移 ⇒ 本档断言假红（实测：补 -i
# 后本档 4 枚红全绿；双腿详见 docs/CHANGE_CHECKLIST-PITFALLS.md 该族条目）。
_CLEAN_ENV = {"HOME": os.path.expanduser("~"), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"}


def _lock_bash(script, env=None, timeout=30):
    e = dict(_CLEAN_ENV)
    if env:
        e.update(env)
    full = "source '%s'; %s" % (_LIB, script)
    return subprocess.run(
        ["env", "-i"] + ["%s=%s" % (k, v) for k, v in e.items()] + ["bash", "-c", full],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout,
    )


def _wait_path(path, expect_exists, timeout=30):
    """轮询路径出现/消失（部署脚本加锁极快，给上限防 flaky）。"""
    deadline = time.time() + timeout
    while time.time() < deadline:
        if os.path.exists(path) == expect_exists:
            return True
        time.sleep(0.02)
    return os.path.exists(path) == expect_exists


# ---------- 1. 锁原语单测 ----------

def test_acquire_then_release_cycle(tmp_path):
    """加锁→锁目录+info 落盘；释放→目录消失；释放幂等。"""
    r = _lock_bash(
        'deploy_lock_acquire "%s" || exit 7; ls "%s/deploy.lock/info" '
        '&& deploy_lock_release && deploy_lock_release && [ ! -d "%s/deploy.lock" ] && echo RELEASED'
        % (tmp_path, tmp_path, tmp_path)
    )
    assert r.returncode == 0, r.stdout + r.stderr
    assert "[DEPLOY-LOCK]" in r.stdout and "RELEASED" in r.stdout
    assert not os.path.isdir(os.path.join(str(tmp_path), "deploy.lock"))


def test_second_acquire_fails_closed_within_ttl(tmp_path):
    """TTL 内二次加锁 → 返回非零且打印持有者 pid/起始时间（fail-closed 拒起）。"""
    r = _lock_bash(
        'deploy_lock_acquire "%s" || exit 7; deploy_lock_acquire "%s"; echo "rc=$?"'
        % (tmp_path, tmp_path)
    )
    out = r.stdout + r.stderr
    assert r.returncode == 0  # 外层脚本自身把第二次的返回码打印出来了
    assert 'rc=1' in out, "被占方应返回 1：\n" + out
    assert "[DEPLOY-LOCK]" in out and "fail-closed" in out
    assert "pid=" in out, "报错须含持有者取证：\n" + out


def test_stale_lock_preempted_after_ttl(tmp_path):
    """超 TTL 残留锁（模拟崩溃持有者）→ 自动抢占成功并打印抢占取证。"""
    lock = tmp_path / "deploy.lock"
    lock.mkdir()
    stale_start = int(time.time()) - 9999
    (lock / "info").write_text(
        "pid=999999\nstart=%d\nstarted_at=2020-01-01 00:00:00\nttl=60\ndesc=crashed-holder\n" % stale_start,
        encoding="utf-8",
    )
    r = _lock_bash('deploy_lock_acquire "%s" && echo PREEMPTED' % tmp_path)
    out = r.stdout + r.stderr
    assert r.returncode == 0, out
    assert "TTL" in out and "PREEMPTED" in out
    assert (lock / "info").exists()  # 新持有者已重写 info


def test_missing_info_fail_closed_no_takeover(tmp_path):
    """锁目录存在但 info 不可读 → fail-closed，绝不自动删（防误杀刚建目录的活锁）。"""
    lock = tmp_path / "deploy.lock"
    lock.mkdir()
    r = _lock_bash('deploy_lock_acquire "%s"; echo "rc=$?"' % tmp_path)
    out = r.stdout + r.stderr
    assert "rc=1" in out and "fail-closed" in out
    assert lock.is_dir(), "info 缺失时不得清他人锁目录"


# ---------- 2. 端到端：真实并发两个 --dry-run ----------

def test_deploy_sh_acquires_and_releases(tmp_path):
    """真实 `deploy.sh --dry-run` 会占锁、跑完释放（接线实跑，非静态断言）。"""
    lockdir = tmp_path / "statedir"
    env = dict(os.environ)
    env.update({"DEPLOY_LOCK_DIR": posix_path(str(lockdir)), "SKIP_FRESHNESS": "1",
                "DEPLOY_LOCK_DESC": "pytest-standalone"})
    r = subprocess.run([BASH, posix_path(_DEPLOY), "--dry-run"], env=env, cwd=ROOT,
                       capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180)
    out = r.stdout + r.stderr
    assert "[DEPLOY-LOCK] 已加锁" in out, "deploy.sh 未占锁：\n" + out[-400:]
    assert "[DEPLOY-LOCK] 已释放锁" in out, "deploy.sh 跑完未释放（EXIT trap 接线疑点）：\n" + out[-400:]
    assert not os.path.isdir(os.path.join(str(lockdir), "deploy.lock")), "正常路径结束后锁目录残留"


def test_concurrent_dryrun_one_fails_closed(tmp_path):
    """判据主场景：锁被另一发布持有时，`deploy.sh --dry-run` 以 [DEPLOY-LOCK] 非零退出，
    且报错带持有者取证（pid / 描述）——排障者据此判「谁在发」，不必对着活锁盲 rm -rf。

    持有者用 `deploy-lock.sh` 起一个存活 30s 的进程来充当：A 侧的「真实持锁」由
    `test_deploy_sh_acquires_and_releases` 单独证。理由＝`deploy.sh --dry-run` 全程不足 1s，
    拿两个秒级进程对撞造并发，胜负取决于进程启动耗时（本机文件 shim 下可达数百毫秒），
    判据会随机器负载漂移成 flaky；持锁方存活时长必须显著大于对撞窗口才是有效判据。

    DEPLOY_LOCK_DIR 指向 tmp（不碰真 .deploy-state 基线）；SKIP_FRESHNESS=1 离线确定。
    末段＝中断后的锁收尾，按平台各押各的等价保证：POSIX 侧 SIGTERM 进 trap → 锁目录不残留；
    Windows 侧无 SIGTERM 语义（`terminate()` 与 CTRL_BREAK 实测都不经 bash trap，后者退出码
    0xC000013A），残留是必然，于是改押「残留必带持有者取证（pid/描述/TTL）」——有界回收由
    `test_stale_lock_preempted_after_ttl` 押 TTL 抢占那条腿，两平台合起来才覆盖「中断不死锁」。
    """
    lockdir = tmp_path / "statedir"
    lockdir.mkdir()
    lock = str(lockdir / "deploy.lock")
    lock_info = os.path.join(lock, "info")
    # 持有者按 deploy.sh 的真实接线装配 trap（EXIT 释放 + INT/TERM 先 exit 再触发 EXIT），
    # 并把 sleep 放后台 wait——前台 sleep 会把信号推迟到 sleep 结束，届时 trap 形同虚设，
    # 测到的就是「Ctrl-C 死锁」而非锁本身的语义。
    holder = subprocess.Popen(
        [BASH, "-c",
         "source '%s'; deploy_lock_acquire '%s' || exit 7; "
         "trap 'deploy_lock_release' EXIT; trap 'exit 143' INT TERM; "
         "sleep 30 & wait $!" % (posix_path(_LIB), posix_path(lockdir))],
        env={"HOME": os.path.expanduser("~"), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
             "DEPLOY_LOCK_DESC": "pytest-A"},
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
        cwd=ROOT,
    )
    env = dict(os.environ)
    env.update({"DEPLOY_LOCK_DIR": posix_path(str(lockdir)), "SKIP_FRESHNESS": "1"})
    try:
        assert _wait_path(lock_info, True, timeout=30), "持有者未在 30s 内落锁信息"
        b = subprocess.run([BASH, posix_path(_DEPLOY), "--dry-run"], env=env, cwd=ROOT,
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180)
        bout = b.stdout + b.stderr
        assert b.returncode != 0, "锁被持有时第二方必须 fail-closed 非零退出：\n" + bout
        assert "[DEPLOY-LOCK]" in bout and "fail-closed" in bout, \
            "第二方须以锁互斥红退出（而非其它原因）：\n" + bout
        assert "pid=" in bout and "pytest-A" in bout, "报错须含持有者 pid/描述取证：\n" + bout
        assert "已加锁" not in bout, "第二方绝不得占到已被持有的锁：\n" + bout
    finally:
        holder.terminate()
        try:
            holder.wait(timeout=30)
        except subprocess.TimeoutExpired:
            holder.kill()
            holder.wait(timeout=10)
        if IS_WIN:
            # Windows 无 SIGTERM 语义（terminate()/CTRL_BREAK 都不经 bash trap）⇒「不残留」不可达，
            # 改押残留锁必带完整取证；有界回收押在 test_stale_lock_preempted_after_ttl。
            assert _wait_path(lock, True, timeout=5), "硬杀持有者后应留残留锁（trap 不跑）"
            assert os.path.isfile(lock_info), "残留锁必须留 info 取证文件（否则后继者无从判谁在发）"
            info_txt = open(lock_info, encoding="utf-8").read()
            for token in ("pid=", "desc=pytest-A", "ttl="):
                assert token in info_txt, "残留 info 必须含 %s 取证：%s" % (token, info_txt)
        else:
            assert _wait_path(lock, False, timeout=15), "持有者被杀后锁目录残留——Ctrl-C 场景会永久死锁"


# ---------- 4. 防空壳：deploy.sh 接线 ----------

def test_deploy_sh_wiring():
    with open(_DEPLOY, encoding="utf-8") as f:
        src = f.read()
    assert "source \"$REPO_ROOT/scripts/lib/deploy-lock.sh\"" in src, "deploy.sh 必须 source 锁库"
    assert "deploy_lock_acquire \"$DEPLOY_LOCK_DIR\" || exit 1" in src, "加锁失败必须直接退出（fail-closed）"
    assert "trap 'deploy_lock_release' EXIT" in src, "EXIT trap 释放，防正常路径残留"
    assert "trap 'deploy_lock_release; trap - EXIT; exit 130' INT TERM" in src, "INT/TERM trap 释放，防 Ctrl-C 死锁"
    # 加锁须早于一切判定/回写：acquire 行的字符偏移 < 新鲜度闸 < write_base 调用
    assert src.index("deploy_lock_acquire \"$DEPLOY_LOCK_DIR\"") < src.index("[FRESH]"), \
        "互斥锁必须在任何判定/回写之前获取"


def test_lock_lib_is_self_contained():
    """锁实现禁依赖 scripts/git-lock（并行会话地盘）——参考姿势只准留在注释，不进代码。"""
    with open(_LIB, encoding="utf-8") as f:
        lib = f.read()
    code = "\n".join(l for l in lib.splitlines() if not l.lstrip().startswith("#"))
    assert "git-lock" not in code, "deploy-lock.sh 非注释行不得出现 git-lock（只读参考允许在注释）"
    with open(_DEPLOY, encoding="utf-8") as f:
        src = f.read()
    assert "git-lock" not in src, "deploy.sh 不得引入 git-lock 依赖"
