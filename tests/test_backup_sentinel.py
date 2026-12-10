"""夜备份哨兵 `scripts/backup-sentinel.sh` 的行为契约守卫。

被校对象（判据为什么要盯这条 shell）：
  哨兵是老板 2026-10-06「戊③」裁定的**唯一独立观测面**——2026-10-05／10-06 两晚夜备份被宿主 OOM 砍掉时，
  `backup_logs` 与飞书告警都排在 dump 之后、又由同一个正在死掉的进程发出，于是一条都没报。
  哨兵必须能在「进程被杀／腿未起跑／产物零字节／收尾状态异常」四种形态下**各自报出**，且不许误报。

判据：
  ① 两条腿齐全（`.done status=success` ＋ 非空 `*.sql.gz` ＋ uploads 名单覆盖现役面）→ rc 0、落 OK 行、不发告警
  ② 「有 `.running` 无 `.done`」＝被杀或卡死 → 报「未收口」
  ③ 无心跳／日期目录不在 → 报「未起跑」（与 ② 是两种文案，禁合并——合并就分不清是没跑还是跑一半死）
  ④ 产物零字节或缺位 → 报「缺件或零字节产物」
  ⑤ `.done` 里 status 非 success → 报「收尾状态异常」
  ⑥ ~~raw 腿 `status=expected_missing` → 视为正常~~（2026-10-21 平台化：笑铺日记 xprj 域下线，
     `xprj_raw_*` 侧表与 `raw_backup.task.ts` 一并退役 ⇒ 哨兵的 raw 腿整支摘除，本条判据与
     `test_expected_missing_raw_is_not_an_alert` 同步退役；「三条腿」收为「两条腿」）
  ⑦ 备份根缺 env 目录 → rc 2（环境读不到绝不能报「正常」＝同族「目录没了→恒真」教训）
  ⑧ 差分自证：同一套绿档夹具删掉一枚心跳必须翻红（证夹具非空壳）
  ⑨ 静态面：脚本禁 `set -x`（webhook 真值会被打进 trace）、禁把 webhook echo 进 stdout
  ⑩ files 腿（2026-10-15 加，因「哨兵报 OK 而 backup_logs 连两晚报 partial」那枚 P1 而存在）：
     名单缺／零字节／快照目录不在 → 各报各的；现役面有一枚早于宽限窗却不在名单 → 报覆盖缺口并点名枚数；
     `thumbs/` 下的件与「名单收口时刻 − 宽限窗」之后新建的件**不得**算缺口（前者按设计不进备份，后者不归本夜）。

哨兵是 shell，本守卫经 `subprocess.run([bash, SCRIPT])` 驱动；夹具全部走 `SENTINEL_*` 环境变量注入，
生产缺省路径一行不动。
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "backup-sentinel.sh"

LABEL = "prod"
DATE = "2026-10-06"
MAIN_ART = "app.sql.gz"
SNAP_SUB = "uploads"  # 与 scripts/backup-sentinel.sh::FILES_SUB 同形（改应用侧常量须同步本文件与该脚本）
MANIFEST = ".manifest.tsv"  # 同上::FILES_MANIFEST
FILES_ROSTER = ("photos/a.jpg", "xprj-docs/b.webp")  # 绿档夹具里「现役有、名单也有」的两枚
GRACE_S = 900  # 与缺省宽限窗同值，显式注入禁测试跟随生产缺省漂移


def _bash() -> str:
    """哨兵是 shell 脚本：找不到解释器时**必红**（skip 会让本守卫静默退化成不存在）。"""
    for cand in ("bash", "bash.exe"):
        found = shutil.which(cand)
        if found:
            return found
    pytest.fail("PATH 里找不到 bash —— 无法驱动 scripts/backup-sentinel.sh（禁静默跳过＝防恒真）")


def _date_dir(root: Path) -> Path:
    return root / LABEL / DATE


def _beat(d: Path, status: str | None, *, running: bool = False, leg: str = "main") -> None:
    """写心跳文件：status=None 表示不落 `.done`（用于造「被杀／未起跑」形态）。"""
    d.mkdir(parents=True, exist_ok=True)
    if running:
        (d / ".running").write_text(
            f"leg={leg}\nstarted_at=2026-10-06T05:10:00.000Z\n", encoding="utf-8"
        )
    if status is not None:
        (d / ".done").write_text(
            f"leg={leg}\nstatus={status}\nfinished_at=2026-10-06T05:20:00.000Z\nbytes=123\nchecksum=abc\n",
            encoding="utf-8",
        )


def _artifact(d: Path, name: str, body: str = "gzip-bytes-not-empty") -> None:
    d.mkdir(parents=True, exist_ok=True)
    (d / name).write_bytes(body.encode("utf-8"))


def _manifest_text(rels: tuple[str, ...]) -> str:
    """名单行形态＝`rel\tsize\tmtimeMs\tkind`（表头一行），与 backup-files.ts::renderManifest 逐字同构。"""
    lines = ["# app-uploads-manifest v1"]
    lines += [f"{rel}\t1024\t1759800000000\tcopy" for rel in rels]
    return "\n".join(lines) + "\n"


def _complete(root: Path) -> None:
    """绿档夹具＝两条腿各自「目录＋success 心跳／名单＋非空产物」，与 Task 侧落盘形状逐字同构。

    2026-10-21 起 raw 腿整支退役（xprj 域下线），夹具不再铺 `raw/`。
    """
    day = _date_dir(root)
    _beat(day, "success", leg="main")
    _artifact(day / "data", MAIN_ART)
    _write_manifest(day, FILES_ROSTER)


def _write_manifest(day: Path, rels: tuple[str, ...]) -> Path:
    mf = day / SNAP_SUB / MANIFEST
    mf.parent.mkdir(parents=True, exist_ok=True)
    mf.write_text(_manifest_text(rels), encoding="utf-8")
    return mf


def _live(tmp_path: Path, backup_root: Path, rels: tuple[str, ...], *, age_s: int = GRACE_S * 4) -> Path:
    """铺现役 uploads 面（已存在的件不动），再把 mtime 压到「名单收口时刻 − age_s」。

    age_s > 宽限窗＝这枚归本夜管（哨兵应核对它）；age_s 取负＝名单收口之后才出现（不归本夜，禁算缺口）。
    """
    live = tmp_path / "uploads"
    for rel in rels:
        f = live / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        if not f.exists():
            f.write_bytes(b"image-bytes-not-empty")
    mf = backup_root / LABEL / DATE / SNAP_SUB / MANIFEST
    if mf.exists():
        base = mf.stat().st_mtime - age_s
        for rel in rels:
            os.utime(live / rel, (base, base))
    return live


def _green_root(tmp_path: Path) -> Path:
    root = tmp_path / "backups"
    _complete(root)
    return root


def _run(tmp_path: Path, root: Path | None = None) -> subprocess.CompletedProcess:
    """DRY_RUN＝告警写文件不外呼；环境变量给最小集（禁把父进程 GIT_*/BASH_FUNC_* 漏进子 bash）。

    root=None 时现场铺一套绿档夹具（①②…各测自己重建夹具并传入，禁共享可变状态）。
    现役 uploads 面默认铺成「与名单逐一对上」，需要造缺口的测试先自己调 `_live` 追加件（该函数只补不删）。
    """
    backup_root = root if root is not None else _green_root(tmp_path)
    live = _live(tmp_path, backup_root, FILES_ROSTER)
    out = tmp_path / "alert.txt"
    log = tmp_path / "sentinel.log"
    env = {
        "PATH": os.environ.get("PATH", ""),
        "SENTINEL_BACKUP_ROOT": str(backup_root),
        "SENTINEL_ENV_LABEL": LABEL,
        "SENTINEL_DATE": DATE,
        "SENTINEL_ENV_FILE": str(tmp_path / "absent.env"),  # 禁让测试摸到任何真实 .env
        "SENTINEL_WEBHOOK": "",                            # 空串＝强制走 DRY_RUN 分支，不触真值
        "SENTINEL_DRY_RUN": "1",
        "SENTINEL_OUT": str(out),
        "SENTINEL_LOG": str(log),
        "SENTINEL_UPLOADS_DIR": str(live),
        "SENTINEL_FILES_GRACE_S": str(GRACE_S),
    }
    proc = subprocess.run(
        [_bash(), str(SCRIPT)], capture_output=True, text=True, encoding="utf-8", env=env, timeout=60
    )
    proc.alert = out.read_text(encoding="utf-8") if out.exists() else ""  # type: ignore[attr-defined]
    proc.logline = log.read_text(encoding="utf-8").strip().splitlines()[-1] if log.exists() else ""  # type: ignore[attr-defined]
    return proc


# --------------------------------------------------------------------------
# ① 正常面

def test_two_complete_legs_report_ok_and_write_log(tmp_path):
    p = _run(tmp_path)
    assert p.returncode == 0, f"绿档夹具被判异常：{p.stdout}{p.stderr}"
    assert "夜备份正常" in p.stdout
    assert p.alert == "", "正常时禁发告警（天天告警＝等于没有告警）"
    assert "\tOK\t" in p.logline, "每次运行必落一行正结论（观测面不许静默）"


# --------------------------------------------------------------------------
# ②③④⑤ 四种失效形态各自报得出

def test_running_without_done_is_killed_not_missing(tmp_path):
    root = tmp_path / "backups"
    _complete(root)
    day = _date_dir(root)
    (day / ".done").unlink()
    _beat(day, None, running=True, leg="main")
    p = _run(tmp_path, root)
    assert p.returncode == 1 and "主 dump 未收口" in p.alert, p.alert
    assert "未起跑" not in p.alert, "「跑一半被杀」与「压根没跑」必须可区分（合并即失真）"


def test_missing_heartbeat_is_never_started(tmp_path):
    root = tmp_path / "backups"
    _complete(root)
    (_date_dir(root) / ".done").unlink()
    p = _run(tmp_path, root)
    assert p.returncode == 1 and "主 dump 未起跑" in p.alert, p.alert


def test_missing_date_dir_is_never_started(tmp_path):
    root = tmp_path / "backups"
    (root / LABEL).mkdir(parents=True, exist_ok=True)  # env 目录在、当日目录不在
    p = _run(tmp_path, root)
    assert p.returncode == 1 and "主 dump 未起跑" in p.alert, p.alert


def test_zero_byte_artifact_is_caught(tmp_path):
    root = tmp_path / "backups"
    _complete(root)
    _artifact(_date_dir(root) / "data", MAIN_ART, body="")  # 半截件／零字节
    p = _run(tmp_path, root)
    assert p.returncode == 1 and "主 dump 缺件或零字节产物" in p.alert, p.alert


def test_failed_status_is_caught(tmp_path):
    root = tmp_path / "backups"
    _complete(root)
    _beat(_date_dir(root), "failed", leg="main")
    p = _run(tmp_path, root)
    assert p.returncode == 1 and "主 dump 收尾状态异常" in p.alert, p.alert


# --------------------------------------------------------------------------


# --------------------------------------------------------------------------
# ⑦ 环境读不到 ≠ 正常

def test_unreadable_backup_root_exits_two(tmp_path):
    root = tmp_path / "backups"
    root.mkdir(parents=True, exist_ok=True)  # 备份根在、env 目录不在＝环境事实缺失
    p = _run(tmp_path, root)
    assert p.returncode == 2, "缺 env 目录必须非零退出（判 0＝把「读不到」报成「正常」）"
    assert "备份根缺 env 目录" in p.stderr


# --------------------------------------------------------------------------
# ⑩ files 腿：覆盖率缺口的四种形态

def test_files_gap_is_caught_and_named(tmp_path):
    """现役有一枚「归本夜管」的件不在名单里（＝2026-10-15 那枚越过单文件体积闸的照片的形状）→ 必须报，且点名枚数。"""
    root = tmp_path / "backups"
    _complete(root)
    _live(tmp_path, root, FILES_ROSTER + ("xprj-docs/oversize.jpg",))
    p = _run(tmp_path, root)
    assert p.returncode == 1, f"名单漏了一枚却判正常：{p.stdout}"
    assert "files 覆盖缺口 1 枚" in p.alert, p.alert
    assert "xprj-docs/oversize.jpg" in p.alert, "缺口必须点名到件，只报枚数＝下一位还得自己去找"


def test_files_thumbs_are_not_a_gap(tmp_path):
    """`thumbs/` 按设计不进备份（可由 thumbnails:backfill 全量重建）→ 现役有、名单无，禁报缺口。"""
    root = tmp_path / "backups"
    _complete(root)
    _live(tmp_path, root, FILES_ROSTER + ("thumbs/a_200.webp", "thumbs/b_800.webp"))
    p = _run(tmp_path, root)
    assert p.returncode == 0, f"thumbs 面被误报成覆盖缺口：{p.alert}"


def test_files_upload_appearing_after_manifest_is_not_a_gap(tmp_path):
    """名单收口之后才落的件不归本夜（备份跑动期间的新上传）→ 宽限窗必须把它挡在判据外。"""
    root = tmp_path / "backups"
    _complete(root)
    _live(tmp_path, root, FILES_ROSTER + ("photos/just-uploaded.jpg",), age_s=-60)
    p = _run(tmp_path, root)
    assert p.returncode == 0, f"收口后的新上传被算成上一夜的缺口：{p.alert}"


def test_missing_manifest_is_not_relayed(tmp_path):
    """快照目录在、名单不在＝该夜没收过口（下夜会缺接力源），必须报「未收口」而不是「未起跑」。"""
    root = tmp_path / "backups"
    _complete(root)
    (_date_dir(root) / SNAP_SUB / MANIFEST).unlink()
    p = _run(tmp_path, root)
    assert p.returncode == 1 and "files 未收口（缺名单" in p.alert, p.alert


def test_zero_byte_manifest_is_caught(tmp_path):
    root = tmp_path / "backups"
    _complete(root)
    (_date_dir(root) / SNAP_SUB / MANIFEST).write_bytes(b"")
    p = _run(tmp_path, root)
    assert p.returncode == 1 and "files 名单零字节" in p.alert, p.alert


def test_absent_live_uploads_root_does_not_report_ok_coverage(tmp_path):
    """现役 uploads 根不在位＝本腿无从比对：既不报缺口、也不把「已核对」写进结论（禁把读不到报成正常）。"""
    root = tmp_path / "backups"
    _complete(root)
    out = tmp_path / "alert.txt"
    env = {
        "PATH": os.environ.get("PATH", ""),
        "SENTINEL_BACKUP_ROOT": str(root),
        "SENTINEL_ENV_LABEL": LABEL,
        "SENTINEL_DATE": DATE,
        "SENTINEL_ENV_FILE": str(tmp_path / "absent.env"),
        "SENTINEL_WEBHOOK": "",
        "SENTINEL_DRY_RUN": "1",
        "SENTINEL_OUT": str(out),
        "SENTINEL_LOG": str(tmp_path / "sentinel.log"),
        "SENTINEL_UPLOADS_DIR": str(tmp_path / "no-such-uploads"),
    }
    p = subprocess.run(
        [_bash(), str(SCRIPT)], capture_output=True, text=True, encoding="utf-8", env=env, timeout=60
    )
    assert p.returncode == 0, f"现役面缺失被判异常：{p.stdout}{p.stderr}"
    assert "覆盖比对无缺口" not in p.stdout, "没比对过就不能说比对过"


# --------------------------------------------------------------------------
# ⑧⑨ 守卫的守卫

def test_guard_is_differential_not_vacuous(tmp_path):
    """同一套夹具：齐全＝0，删主 dump 心跳＝1（证 ① 的绿不是恒真）。"""
    root = _green_root(tmp_path)
    assert _run(tmp_path, root).returncode == 0
    (_date_dir(root) / ".done").unlink()
    p = _run(tmp_path, root)
    assert p.returncode == 1, "删掉一条腿的收口心跳后仍判正常＝守卫是空壳"
    assert "主 dump 未起跑" in p.alert, p.alert  # 无 .running 也无 .done＝按「未起跑」报（与「未收口」分档）


def test_script_never_prints_the_webhook():
    """静态面：`set -x` 会把 webhook 真值打进 trace；`echo "$wh"` 会把它打进 stdout——两条都禁。"""
    src = SCRIPT.read_text(encoding="utf-8")
    assert "set -x" not in src, "哨兵禁 set -x（告警通路真值会泄进 trace）"
    assert 'echo "$wh"' not in src and "echo $wh" not in src, "webhook 只进 curl 参数，禁 echo"
    assert "-s -o /dev/null" in src, "curl 必须吞掉响应体（飞书返回体里可能回显 URL）"
    # 同族第三面：兜底取 webhook 要连库，口令写进 argv（`-p"$DB_PASSWORD"`）在共享机上 `ps` 直接可读。
    # 口径单源＝backup-dump.ts::dumpBase「口令只进子进程 env，不落 argv／文件」，哨兵不得另立一套。
    assert '-p"${DB_PASSWORD' not in src and '-p"$DB_PASSWORD' not in src, "mysql 口令禁走 argv"
    assert 'MYSQL_PWD=' in src, "取 webhook 的 mysql 兜底腿须用 MYSQL_PWD 传口令"
