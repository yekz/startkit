#!/usr/bin/env python3
"""git-agent-lock 锁原语：多会话共享同一工作区时，串行化 git 写操作。

背景：多个 WorkBuddy 会话共享同一 .git/index，裸 `git commit` 会把 index 里
「别人已 stage 的文件」一并提交（曾发生 a1d86e8 提交 20 文件的串扰事故）。
本脚本提供原子互斥锁，同一时刻只允许一个会话持有锁执行 git 写操作。

v2 设计（2026-09-02）：两阶段提交，锁窗口从分钟级缩至秒级
- Phase 1（短锁 ~1s）：git add + 记录自己的文件列表 → 立即释放
- 无锁区：pre-commit 全套门禁（pytest/node）在此运行，多会话可并行
- Phase 2（短锁 ~5s）：git reset HEAD + 精准 re-add + commit --no-verify + pull + push
  （reset 清空 index 切断串扰来源，re-add 只加 Phase 1 自己那份列表）
- TTL 60s（崩溃恢复），默认 block 60s（自动排队而非直接失败）

关键设计（2026-08-23 磁盘实测）：
- Windows 下 PID 存活检测不可靠（os.kill(pid,0) / OpenProcess 对已死亡进程均
  误判「存活」，因 PID 复用 + 句柄回收延迟），故**不依赖 PID 判活**。
- 抢占唯一依据 = TTL 超时：锁记录 mtime，超过 TTL 视为持有者已崩溃/失联，
  允许新会话原子抢占（unlink + O_EXCL 重建）。
- 锁文件原子创建用 O_CREAT|O_EXCL，天然互斥，无竞态窗口。

用法：
  python git-lock.py acquire [--ttl SEC] [--lock FILE] [--desc STR] [--owner STR] [--block SEC]
  python git-lock.py release [--lock FILE] [--owner STR]
  python git-lock.py status  [--lock FILE]
"""
import argparse
import json
import os
import sys
import time

def _git_common_dir() -> str:
    """定位 gitdir（worktree 兼容，2026-09-12 修复）：
    `git rev-parse --git-common-dir` 在 worktree 下返回主仓库 .git 绝对路径
    （跨会话共享锁的正确落点）；主仓库下返回相对 .git（相对 cwd，用 abspath 归一）。
    取不到时回退旧行为（仓库根/.git）。
    """
    try:
        import subprocess
        out = subprocess.check_output(['git', 'rev-parse', '--git-common-dir'], text=True,
                                      encoding="utf-8", errors="replace").strip()
        if out:
            return os.path.abspath(out)
    except Exception:
        pass
    return os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".git")


DEFAULT_LOCK = os.path.join(
    _git_common_dir(),
    # 锁文件放 gitdir 下：gitignored、随仓库走、跨会话可见。
    "git-agent.lock",
)
DEFAULT_TTL = 60   # 60 秒（安全下限：崩溃恢复；两阶段提交后锁窗口已缩至秒级，旧 300s 过长）
DEFAULT_BLOCK = 60  # 默认等待 60s（旧行为是 --block 0 直接失败，用户手动重试）
# 抢占宽限：只在「锁的 TTL 判死时刻落在等待预算 + 本窗口之内」时才加长预算（见 acquire 注释）。
_PREEMPT_GRACE = 2.0


def _read_lock(path):
    """读取锁文件 JSON；不存在或损坏返回 None。"""
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def _stale(info, ttl, now):
    """锁是否已超时（TTL 为唯一抢占依据，不做 PID 判活）。"""
    if info is None:
        return False
    ts = info.get("ts", 0)
    return (now - ts) > ttl


def _holder_desc(info):
    if not info:
        return "未知"
    pid = info.get("pid", "?")
    desc = info.get("desc", "")
    ts = time.strftime("%H:%M:%S", time.localtime(info.get("ts", 0)))
    return f"pid={pid} @ {ts}" + (f" [{desc}]" if desc else "")


def acquire(lock_file, ttl, desc, owner, block):
    """尝试获取锁。成功返回 0，失败（他人持有）返回 1。

    SR-13 修复（2026-08-27）：原实现 while 循环中无条件 unlink(info is not None)
    会在 FileExistsError 重试路径上删掉他人刚创建的新鲜锁（L100-101 continue 回到
    循环顶部 → L75-79 unlink 新鲜锁 → O_EXCL 重建 → 两进程并发持锁）。
    新控制流：每次循环先重新读锁 → 按状态分支（无锁/O_EXCL；stale/unlink+O_EXCL；
    新鲜锁/等待或失败）。
    """
    now = time.time()
    # 初始读：新鲜锁直接返回失败（非 block）或进入 block 等待
    info = _read_lock(lock_file)
    if info is not None and not _stale(info, ttl, now):
        if block <= 0:
            print(
                f"[git-lock] 无法加锁：已被占用（{_holder_desc(info)}）。"
                f"同一时刻仅允许一个会话操作 git。",
                file=sys.stderr,
            )
            return 1
        # block 模式初始也是新鲜锁 → 等待循环（秒级锁窗口通常 60s 内释放）
        print(
            f"[git-lock] 等待释放锁（持有者 {_holder_desc(info)}，最多等 {block}s）…"
        )
        # 等待预算默认就是 now+block，只在一种情况下加长：锁将在预算内（含 2s 宽限）
        # 被 TTL 判死——此时多等 ≤0.5s，换来的是**按既有 TTL 语义抢占**而不是失败。
        # 为什么需要这条宽限：默认 ttl 与默认 block 同为 60s，孤儿锁（前一程被 kill、
        # 没人跑 release）的判死时刻 = ts+ttl 恰好落在预算终点，而 `_stale` 用的是严格
        # 大于——等满 block 那一刻它「还没」过期 → 本程必然「等一分钟 → 按他人持有报错
        # 退出」，下一程再重复一次，报错还把矛头指向根本不存在的持有者。
        # 活锁不受此影响：判死时刻远在预算之外 → 预算不加长，照旧在 block 到点失败，
        # 绝不无限等（--block 的「最多等 N 秒」承诺仍然成立）。
        try:
            _holder_ts = float(info.get("ts", 0) or 0)
        except (TypeError, ValueError):
            _holder_ts = 0.0
        deadline = now + block
        stale_at = _holder_ts + ttl
        if stale_at <= deadline + _PREEMPT_GRACE:
            deadline = max(deadline, stale_at + 0.5)
        while time.time() < deadline:
            time.sleep(0.2)
            info = _read_lock(lock_file)
            if info is None or _stale(info, ttl, time.time()):
                break  # 锁消失或变 stale → 跳出等待进入抢占
        else:
            # 超时不等于抢不到：落回抢占循环前再判一次当前状态（新鲜才失败退出）
            cur = _read_lock(lock_file)
            if cur is not None and not _stale(cur, ttl, time.time()):
                print(
                    f"[git-lock] 无法加锁：等待超时，锁仍被占用（{_holder_desc(cur)}）。",
                    file=sys.stderr,
                )
                return 1

    # 抢占/创建循环：每次先重读锁状态，按 stale/新鲜/无锁分支
    deadline = time.time() + (block if block > 0 else 0)
    while True:
        info = _read_lock(lock_file)
        now = time.time()
        if info is not None and not _stale(info, ttl, now):
            # 循环期间被他人抢先创建了新鲜锁
            if block > 0 and now < deadline:
                time.sleep(0.2)
                continue
            print(
                f"[git-lock] 无法加锁：锁刚被他人获取（{_holder_desc(info)}）。",
                file=sys.stderr,
            )
            return 1
        if info is not None and _stale(info, ttl, now):
            # stale 锁 → 安全清理
            try:
                os.unlink(lock_file)
            except FileNotFoundError:
                pass

        payload = {
            # owner token：由调用方（bash 用 $$）传入，跨进程稳定可比；
            # 默认回退为发起 acquire 的进程 pid（仅用于人读，不作判活依据）。
            "owner": owner or str(os.getpid()),
            "pid": os.getpid(),
            "ts": time.time(),
            "desc": desc or "",
        }
        try:
            fd = os.open(lock_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(payload, fh)
            print(f"[git-lock] 已加锁（owner={payload['owner']}" +
                  (f" [{payload['desc']}]" if payload["desc"] else "") + "）")
            return 0
        except FileExistsError:
            # 有人抢先创建。回到循环顶部重读锁状态。
            if block > 0 and time.time() < deadline:
                time.sleep(0.2)
                continue
            cur = _read_lock(lock_file)
            print(
                f"[git-lock] 无法加锁：锁刚被他人获取（{_holder_desc(cur)}）。",
                file=sys.stderr,
            )
            return 1


def release(lock_file, owner):
    info = _read_lock(lock_file)
    if info is None:
        print("[git-lock] 未持有锁（锁不存在）", file=sys.stderr)
        return 0
    # 仅释放「自己」的锁：owner token 匹配才删，防误删他人刚抢占的锁。
    holder = info.get("owner") or str(info.get("pid"))
    want = owner or str(os.getpid())
    if holder != want:
        print(
            f"[git-lock] 不释放他人锁（持有者 {_holder_desc(info)}），跳过",
            file=sys.stderr,
        )
        return 1
    try:
        os.unlink(lock_file)
        print("[git-lock] 已释放锁")
        return 0
    except FileNotFoundError:
        return 0


def status(lock_file, ttl):
    info = _read_lock(lock_file)
    if info is None:
        print("[git-lock] 锁空闲")
        return 0
    if _stale(info, ttl, time.time()):
        print(f"[git-lock] 锁存在但已超时（{_holder_desc(info)}），可被抢占")
        return 0
    print(f"[git-lock] 锁被占用：{_holder_desc(info)}")
    return 1


def main():
    p = argparse.ArgumentParser(description="git agent 互斥锁")
    sub = p.add_subparsers(dest="cmd", required=True)

    pa = sub.add_parser("acquire")
    pa.add_argument("--ttl", type=int, default=DEFAULT_TTL)
    pa.add_argument("--lock", default=DEFAULT_LOCK)
    pa.add_argument("--desc", default="")
    pa.add_argument("--owner", default="")
    pa.add_argument("--block", type=int, default=DEFAULT_BLOCK)

    pr = sub.add_parser("release")
    pr.add_argument("--lock", default=DEFAULT_LOCK)
    pr.add_argument("--owner", default="")

    ps = sub.add_parser("status")
    ps.add_argument("--lock", default=DEFAULT_LOCK)
    ps.add_argument("--ttl", type=int, default=DEFAULT_TTL)

    a = p.parse_args()
    if a.cmd == "acquire":
        return acquire(a.lock, a.ttl, a.desc, a.owner, a.block)
    if a.cmd == "release":
        return release(a.lock, a.owner)
    if a.cmd == "status":
        return status(a.lock, a.ttl)
    return 1


if __name__ == "__main__":
    sys.exit(main())