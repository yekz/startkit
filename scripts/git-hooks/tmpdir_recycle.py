#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""门禁夹具根回收器 —— scripts/tmp/pytest-tmp（2026-10-11 老板令「123 都按你建议的推进」之 ②）。

为什么存在（现查背书，效率审计 §17.2）：
  门禁把 TMPDIR 统一指到 `<仓库根>/scripts/tmp/pytest-tmp`（pre-commit:928），本仓现盘实测
  45.7 MB / 66 枚顶层条目，且**只有写入方、没有任何回收方**：
    · `file-<ms>-<rand>` 18 枚 ＝ AdonisJS bodyparser 的 multipart 临时文件
      （server/config/bodyparser.ts::tmpFileName）——请求正常收尾时框架自删，崩溃/跳过即成孤儿；
    · `tmp<8>` 44 枚 ＝ python tempfile 残留；
    · `pytest-of-<user>/` 27 MB（pytest 只保最近 3 个 basetemp，跨天不再起跑就一直留着）；
    · `tsx-<uid>/` 14 MB ＋ `node-compile-cache/` 4 MB ＝ **编译缓存**（删了要重编＝门禁变慢）；
    · `app-orphan-gc-<key>.stamp` ＝ 孤儿库回收**节奏戳**（删了＝每轮起跑多扫一次全库）。
  ⇒ 一条 `find … -delete` 式回收会把后两类「省时间的东西」当垃圾清掉，所以本器按**类别白名单
  ＋各自 TTL**回收，未登记名一律不碰（与孤儿库回收 OD-07-B 的「前缀白名单」同一套纪律）。

三条判据（对齐 server/tests/helpers.ts §C3 的孤儿库回收判据，载体不同、纪律同源）：
  B 类别白名单：只动本文件 TMP_CLASSES 列出的形态，其余不碰；读空/异常＝整轮不删（fail-closed）。
  C 正面指认持有者：只有**证得出「有活人在用」**才收手——扫 `ps` 里命令行／环境量点名了本夹具根
     的进程；扫不到持有者不等于证得出没持有者？这里取保守面：**能扫到 ps 且无持有者**才动手，
     ps 不可用＝本轮只报不删（UNVERIFIED 不当作可删，同 §C3-A 的 pid 复用教训）。
  A TTL 下限：每类各有最小年龄（见 TMP_CLASSES），年轻条目即便无持有者也留给下一轮，
     避免跨 worktree／跨测试轨并发时把别人刚建的目录端走。

用法：
  python scripts/git-hooks/tmpdir_recycle.py              # 回收（门禁每次起跑自动调用）
  python scripts/git-hooks/tmpdir_recycle.py --check      # 只报不删（巡检／CI／守卫测试）
  python scripts/git-hooks/tmpdir_recycle.py --json       # 机器可读结果
  TMP_RECYCLE=never|force|auto   节奏开关（同 ORPHAN_GC 体例；默认 auto）
  RECYCLE_PROCS='pid args\\n…'    注入伪进程快照（守卫测试用，绝不去动真机进程）
退出码：0＝正常（含「本轮没删任何东西」）；1＝内部错误／ps 不可读且 mode=force；门禁侧不阻断。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time

# 类名 → (判名正则, 最小年龄小时, 处置说明)
# 说明列进报告，让人一眼看出「为什么这轮没清它」——同孤儿库回收 reason 上屏的理由。
TMP_CLASSES: dict[str, tuple[re.Pattern[str], float, str]] = {
    "bodyparser": (re.compile(r"^file-\d+-[a-z0-9]+$"), 24.0,
                   "AdonisJS multipart 临时文件（bodyparser tmpFileName），24h 起判孤儿"),
    "pytemp": (re.compile(r"^tmp[A-Za-z0-9_]{8}$"), 24.0,
               "python tempfile 残留目录／文件，24h 起判孤儿"),
    "basetemp": (re.compile(r"^pytest-of-.+$"), 72.0,
                 "pytest basetemp（pytest 自带「最近 3 轮」剪枝，这里只收跨天不起跑的整体残留）"),
    #  Windows 原生现查：同一 tsx 缓存的 uid 段在 Windows 上落的是登录名而非
    #   数字 uid（`tsx-Administrator`，树内＝<pid>-<sha> 编译缓存件，形态与 POSIX 侧
    #   `tsx-<uid>` 一致）。同写入方同生命周期、不另立新条，名形加一支「字母开头的登录名」
    #   限定分支（禁裸通配；数字支或登录名支各自钉死）。
    "tsx-cache": (re.compile(r"^tsx-(?:\d+|[A-Za-z][A-Za-z0-9_-]*)$"), 168.0,
                  "tsx 编译缓存——删＝下轮重编，故给 7 天；只收长期不动的树"
                  "（POSIX 侧 tsx-<uid>，Windows 侧 tsx-<登录名>）"),
    "node-cache": (re.compile(r"^node-compile-cache$"), 168.0,
                   "node compile cache——同上，7 天"),
    #  本批真门拦到的第一个新写入方（不是本仓的垃圾、是**在册测试**造的假骨架）：
    #   tests/test_bootstrap_dev.py:52 `_fixture()` 用 tempfile.mkdtemp(prefix="app-bootstrap-")
    #   造只含 bootstrap 骨架的假仓库，跑后不自删；因钩子把 TMPDIR 指进本夹具根，于是每跑一趟
    #   就在顶层留一枚 `app-bootstrap-<8 位随机>`。判据照 pytemp 同档（24h 起判孤儿）。
    #   源侧「跑完就 rmtree」是更干净的修法，但那属他人件，本批只按白名单纪律收口＝先认识它、
    #   再按 TTL 摘，不直接当垃圾删（台账 §17.4 新疑点①）。
    "mkdtemp-named": (re.compile(r"^app-[a-z][a-z0-9]*-[A-Za-z0-9_]{8}$"), 24.0,
                      "python tempfile.mkdtemp(prefix='app-*-') 造的同仓假骨架（现查＝"
                      "tests/test_bootstrap_dev.py 的 _fixture），24h 起判孤儿"),
    #  Windows 原生首跑登记的第三／四枚（真写入方＝tests/test_ensure_deps.py::_fixture，
    #   prefix='app-ensure-deps-'，外树样本腿恒为 root+'-outer'）。上方 mkdtemp-named 的
    #   `[a-z][a-z0-9]*-` 单段类名通配**不认**双段 `ensure-deps`（探针实证 classify=None），
    #   按逐个列举纪律分两枚登记、禁 `(-outer)?` 合并蒙（同 §17.5：蒙错方向＝删别人在用的东西）。
    #   源侧同批已修「skip 泄漏本体」（_fixture 内 BaseException 自清），本类兜瞬态 rmtree 失败
    #   （Windows 杀软/句柄瞬时占用时 ignore_errors 静默吞掉的残留），TTL 照 mkdtemp-named 同档。
    "mkdtemp-ensure-deps": (re.compile(r"^app-ensure-deps-[A-Za-z0-9_]{8}$"), 24.0,
                            "python tempfile.mkdtemp(prefix='app-ensure-deps-') 的夹具根"
                            "（现查＝tests/test_ensure_deps.py 的 _fixture），24h 起判孤儿"),
    "mkdtemp-ensure-deps-outer": (re.compile(r"^app-ensure-deps-[A-Za-z0-9_]{8}-outer$"), 24.0,
                                  "同上夹具的外树样本腿（root+'-outer' 字面约定），24h 起判孤儿"),
    # 另两族＝本批第一次 --check 巡检在**主仓长期树**里当场报出的未登记残留（10-04 起躺了 7 天，
    # 现查见效率审计 §17.7②）。两族同属「pytest 把 tmp_path／mktemp 产物直接落在夹具根顶层」
    # 这一形态——只有跑法带 `--basetemp=scripts/tmp/pytest-tmp`（文档在册口径）才会这样落盘：
    #   ①`<用例名><序号>` 与 `<用例名>current`（软链）＝tmp_path 的目录面，现查样本
    #     tests/test_action_contract_freshness.py:129 的 test_generator_failure_fails_l0／…_lcurrent；
    #   ②`contract-freshness<序号>`／`…current`＝同文件 :107 的 tmp_path_factory.mktemp("contract-freshness")。
    # 判名用**逐个列举**而非通配：新基名须先读写入方生命周期再入册，禁靠 `*` 蒙——
    # 蒙错的方向是「删掉别人在用的东西」，比多留一枚空壳贵得多（同 §17.5 那条纪律）。
    "pytest-testpath": (re.compile(r"^test_[A-Za-z0-9_]+(?:\d+|current)$"), 72.0,
                        "pytest tmp_path 直给根时的顶层产物（<用例名><序号>／<用例名>current），"
                        "现查＝tests/test_action_contract_freshness.py:129"),
    "pytest-mktemp": (re.compile(r"^contract-freshness(?:\d+|current)$"), 72.0,
                      "tmp_path_factory.mktemp('contract-freshness') 的顶层产物，"
                      "现查＝tests/test_action_contract_freshness.py:107"),
}
# 永不回收：孤儿库回收节奏戳（删了会让每轮起跑重新扫全库，等于给自己加时）
NEVER_CLASSES: dict[str, re.Pattern[str]] = {
    "orphan-gc-stamp": re.compile(r"^app-orphan-gc-.+\.stamp$"),
    "recycle-stamp": re.compile(r"^app-tmpdir-recycle-.+\.stamp$"),
    # macOS／终端自己在 TMPDIR 里点的缀件（`.com.apple.*`／`.DS_Team`）——不是本仓写入方，
    # 但也别把它们当「未登记新写入方」天天报警，故显式归入永不清类。
    "system-dot": re.compile(r"^\..+"),
}


def default_root() -> str:
    """夹具根单源＝本文件所在仓库根的 scripts/tmp/pytest-tmp（不从 argv0 推导）。"""
    repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    return os.path.join(repo, "scripts", "tmp", "pytest-tmp")


def classify(name: str):
    """返回 (类名, TTL 小时, 说明)；未登记＝(None, None, None)。"""
    for cls, (pat, ttl, note) in TMP_CLASSES.items():
        if pat.match(name):
            return cls, ttl, note
    for cls, pat in NEVER_CLASSES.items():
        if pat.match(name):
            return cls, None, "节奏戳／回收器自留件：永不删"
    return None, None, None


def _size(path: str) -> int:
    if os.path.islink(path):
        return 0
    if os.path.isfile(path):
        try:
            return os.lstat(path).st_size
        except OSError:
            return 0
    total = 0
    for dirpath, dirnames, filenames in os.walk(path, followlinks=False):
        for fn in filenames:
            fp = os.path.join(dirpath, fn)
            try:
                total += os.lstat(fp).st_size
            except OSError:
                pass
    return total


def live_holders(root: str, self_pid: int = 0) -> tuple[bool, list[str]]:
    """C 判据：正面指认「正在用这个夹具根」的活进程。

    返回 (ps 可读?, 持有者清单)。读不到 ps ⇒ (False, [])——调用方须按「UNVERIFIED」处理＝不删。
    命中口径：命令行里出现该 root（含 `TMPDIR=<root>` 形态）或出现该 root 所属仓库根且带
    pytest／node／tsx／japa／ace 字样。父进程链（本器自身与门禁）排除，免得自己把自己判成持有者。
    """
    try:
        injected = os.environ.get("RECYCLE_PROCS")
        if injected is not None:
            # 测试／巡检注入口（同 bootstrap-dev.sh 的 APP_DIAG_PROCS 体例）：设了就以它为准，
            # 绝不去碰真机进程——否则守卫测试会把自己同机的合法会话判成持有者。
            out = injected
        else:
            out = subprocess.run(["ps", "-axww", "-o", "pid=,args="],
                                 capture_output=True, text=True, timeout=5,
                                 encoding="utf-8", errors="replace").stdout
    except Exception:
        return False, []
    parent = str(os.getppid())
    root_abs = os.path.abspath(root)
    repo_dir = os.path.dirname(os.path.dirname(os.path.dirname(root_abs)))
    holders: list[str] = []
    for line in out.splitlines():
        parts = line.strip().split(None, 1)
        if len(parts) != 2:
            continue
        pid, args = parts
        if pid in {str(self_pid), parent, str(os.getpid())}:
            continue
        if root_abs in args or (repo_dir and repo_dir in args and re.search(
                r"\b(pytest|node|tsx|japa|ace|vitest)\b", args)):
            holders.append(f"pid {pid}: {args[:90]}")
    return True, holders


def recycle(root: str, check_only: bool = False,
            now: float | None = None, force: bool = False) -> dict:
    """主循环：类别白名单 × TTL × 持有者判据。异常逐条吞掉并记报，绝不让整轮炸掉。

    force＝显式回收口（TMP_RECYCLE=force）：只免 TTL 下限，类别白名单与持有者判据照旧。
    """
    res: dict = {"root": os.path.abspath(root), "scanned": 0, "deleted": 0,
                 "bytes_freed": 0, "candidates": 0, "candidate_bytes": 0,
                 "kept_young": 0, "kept_unknown": 0,
                 "kept_never": 0, "per_class": {}, "unknown": [], "block": "",
                 "forced": force, "ps_readable": True, "holders": []}
    if not os.path.isdir(root):
        res["block"] = "夹具根不存在——本轮无物可收"
        return res
    now = time.time() if now is None else now
    res["ps_readable"], res["holders"] = live_holders(root)
    if not res["ps_readable"]:
        # §C3-A 的同一条教训反用：证不出活 ≠ 证得出没活。ps 读不到＝UNVERIFIED，一律不动手。
        res["block"] = "进程快照读不到（ps 不可用）＝UNVERIFIED → 本轮只报不删"
        return res
    if res["holders"]:
        res["block"] = f"同机有 {len(res['holders'])} 个进程点名本夹具根（C 判据）→ 本轮只报不删"
    for name in sorted(os.listdir(root)):
        path = os.path.join(root, name)
        res["scanned"] += 1
        cls, ttl, note = classify(name)
        if cls is None:
            res["kept_unknown"] += 1
            res["unknown"].append(name)
            continue
        if ttl is None:
            res["kept_never"] += 1
            continue
        try:
            age_h = (now - os.lstat(path).st_mtime) / 3600.0
        except OSError:
            continue
        rec = res["per_class"].setdefault(
            cls, {"seen": 0, "cand": 0, "cbytes": 0, "n": 0, "bytes": 0,
                  "ttl_h": ttl, "note": note})
        rec["seen"] += 1          # 「见」与「删」分开报：--check 巡检时必须看得见每类的存量，
        if not force and age_h < ttl:
            res["kept_young"] += 1
            continue
        size = _size(path)
        # 「候选」＝过了 TTL、真被判定为孤儿的那批。与「删」再分一层账，是因为 --check 巡检
        #   与持有者拦停这两条路都不会删任何东西，而台账要的是「这轮本来能收多少」——
        #   没有这一层，只报不删的输出等于什么都没说（效率审计 §17.3）。
        res["candidates"] += 1
        res["candidate_bytes"] += size
        rec["cand"] += 1
        rec["cbytes"] += size
        if not res["holders"] and not check_only:
            try:
                if os.path.islink(path):
                    os.unlink(path)
                elif os.path.isdir(path):
                    shutil.rmtree(path, ignore_errors=False)
                else:
                    os.unlink(path)
            except OSError as exc:
                res.setdefault("errors", []).append(f"{name}: {exc}")
                continue
            res["deleted"] += 1
            res["bytes_freed"] += size
            rec["n"] += 1
            rec["bytes"] += size
    return res


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="门禁夹具根（scripts/tmp/pytest-tmp）回收器")
    ap.add_argument("--root", default=default_root())
    ap.add_argument("--check", action="store_true", help="只报不删")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)

    mode = (os.environ.get("TMP_RECYCLE") or "auto").strip().lower()
    forced = False
    if mode in ("never", "off", "0") and not args.check:
        line = "[tmpdir-recycle] TMP_RECYCLE=never → 跳过（显式回收＝TMP_RECYCLE=force）"
        print(line)
        return 0
    if mode in ("force", "always"):
        forced = True                      # 显式回收＝免 TTL 下限（白名单与持有者判据照旧）
    res = recycle(args.root, check_only=args.check, force=forced)
    if args.json:
        print(json.dumps(res, ensure_ascii=False))
        return 0
    tag = "只报不删" if args.check else "回收"
    print("[tmpdir-recycle] %s root=%s 扫描=%d 候选=%d（%.1fMB）删除=%d 释放=%.1fMB "
          "年轻保留=%d 未登记保留=%d 永不清=%d%s" % (
              tag, res["root"], res["scanned"], res["candidates"],
              res["candidate_bytes"] / 1e6,
              res["deleted"], res["bytes_freed"] / 1e6,
              res["kept_young"], res["kept_unknown"], res["kept_never"],
              "（ps 不可读）" if not res["ps_readable"] else ""))
    for cls, rec in sorted(res["per_class"].items()):
        if rec["seen"] or rec["n"] or rec["bytes"]:
            print("  · %-12s 见 %d 枚 / 候选 %d 枚（%.1fMB）/ 实删 %d 枚（%.1fMB）（TTL %.0fh）" % (
                cls, rec["seen"], rec["cand"], rec["cbytes"] / 1e6,
                rec["n"], rec["bytes"] / 1e6, rec["ttl_h"]))
    if res["unknown"]:
        print("  · 未登记名（不碰；新增写入方须先入 TMP_CLASSES）：%s" % ", ".join(res["unknown"][:8]))
    for h in res["holders"][:5]:
        print("  · 持有者：%s" % h)
    if res.get("block"):
        print("  · %s" % res["block"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
