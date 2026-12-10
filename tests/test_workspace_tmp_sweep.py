"""手工清理脚本 `scripts/tmp-workspace-sweep.sh` 的行为契约守卫（待办 P2④：scripts/tmp 366 MB / 81,789 文件）。

被校对象（判据为什么要盯这条 shell）：
  `scripts/tmp/` 里的东西全是 gitignored 的工作件（vite-cache、pytest basetemp、临时探针脚本），
  它们同时被其他会话的构建/测试正在使用。清理脚本一旦「删多了」或「删错地方」，
  造成的不是回归红而是一整批假红，且现场已被破坏、无法复现。所以「只删该删的那批」必须由测试钉死。

判据：
  ① 默认 dry-run：报告候选但一行不删；删除只发生在显式 `--apply`；
  ② `--apply` 只删「mtime 早于保留期」的普通文件；新文件、目录本身必须幸存；
  ③ 保留期可配（`--max-age-days`），且 `0` / 非整数 / 负值一律 rc 2 且零删除（0 天＝全删，属误操作）；
  ④ 目标只认在册的相对目录（`scripts/tmp`，`--siblings` 追加 `tools/tmp`、`server/scripts/tmp`），
     realpath 越界即 rc 2；脚本目录之外的兄弟文件、仓库其他目录一律不碰；
  ⑤ 静态面：脚本禁 `rm -rf` / `rm -r` / `--recursive`，且必须写明「禁进定时任务」的理由；
  ⑥ 报告可核：打印目标、保留期、候选数与字节数、删除前与删除后的 `du` 读数。

夹具走 pytest `tmp_path`：把脚本**复制**到 `<tmp>/scripts/` 再跑，于是脚本自解析出的仓库根
就是该临时目录，真实 `scripts/tmp/` 全程只读（本文件任何用例都不对其跑 `--apply`）。
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import time
from pathlib import Path

import pytest

# 裸 `bash` 在本机 PATH 里可能命中 WSL 桩（只认 /mnt/e 不认 posix 形 /e），路径也要统一 posix 形。
from _arch_util import posix_path, resolve_bash

ROOT = Path(__file__).resolve().parents[1]
REAL_SCRIPT = ROOT / "scripts" / "tmp-workspace-sweep.sh"

BASH = resolve_bash()
DAY_S = 24 * 3600


def _install_repo(tmp_path: Path) -> Path:
    """造一个最小仓库骨架：<root>/scripts/<脚本> + <root>/scripts/tmp/（清理目标）。"""
    scripts = tmp_path / "scripts"
    target = scripts / "tmp"
    target.mkdir(parents=True)
    copied = scripts / REAL_SCRIPT.name
    shutil.copyfile(REAL_SCRIPT, copied)
    if os.name != "nt":
        copied.chmod(0o755)
    return copied


def _run(script: Path, *args: str) -> subprocess.CompletedProcess[str]:
    argv = [BASH, posix_path(str(script)), *args]
    return subprocess.run(argv, capture_output=True, text=True, check=False)


def _age(path: Path, days: float) -> None:
    """按 mtime 定龄，禁依赖 sleep。"""
    ts = time.time() - days * DAY_S
    os.utime(path, (ts, ts))


def _file(path: Path, size: int = 1024) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)
    return path


class TestStaticSurface:
    def test_script_exists_with_bash_shebang(self) -> None:
        assert REAL_SCRIPT.is_file(), f"清理脚本缺失：{REAL_SCRIPT}"
        first = REAL_SCRIPT.read_text(encoding="utf-8").splitlines()[0]
        assert first.startswith("#!") and "bash" in first, first

    def test_help_exits_zero_without_touching_anything(self, tmp_path: Path) -> None:
        script = _install_repo(tmp_path)
        r = _run(script, "--help")
        assert r.returncode == 0, r.stderr
        assert "--apply" in r.stdout and "max-age-days" in r.stdout, r.stdout

    def test_never_uses_recursive_delete_or_globs(self) -> None:
        text = REAL_SCRIPT.read_text(encoding="utf-8")
        assert "rm -rf" not in text, "禁出现 rm -rf"
        assert not re.search(r"rm\s+-[a-zA-Z]*r", text), "禁出现 rm -r / rm -fr 一类递归删除"
        assert "--recursive" not in text
        # 删除必须经显式路径（NUL 清单 + 前缀复核），不得靠通配
        assert "rm -f --" in text, "删除应走 `rm -f -- <显式路径>`"

    def test_documents_no_scheduled_task_and_the_allowlist(self) -> None:
        text = REAL_SCRIPT.read_text(encoding="utf-8")
        assert "crontab" in text, "必须写明禁进 crontab 的理由"
        for rel in ("scripts/tmp", "tools/tmp", "server/scripts/tmp"):
            assert rel in text, f"在册目标 {rel} 应出现在脚本里（边界清单）"
        # 保留期默认值必须写死在脚本里，而不是「看心情」
        assert re.search(r"DEFAULT_MAX_AGE_DAYS=7\b", text), "默认保留期应为 7 天"


class TestDryRun:
    def test_default_reports_stale_and_deletes_nothing(self, tmp_path: Path) -> None:
        script = _install_repo(tmp_path)
        target = tmp_path / "scripts" / "tmp"
        stale = _file(target / "old.log")
        fresh = _file(target / "new.log")
        _age(stale, 10)
        _age(fresh, 0.5)
        nested = _file(target / "vite-cache" / "chunk.js", 4096)
        _age(nested, 30)

        r = _run(script)
        assert r.returncode == 0, r.stderr
        assert "mode=dry-run" in r.stdout, r.stdout
        assert "stale-files=2" in r.stdout, f"应报告 2 枚超期件（含子目录），实测：{r.stdout}"
        assert "deleted-files=0" in r.stdout
        assert "result: dry-run." in r.stdout
        for p in (stale, fresh, nested):
            assert p.exists(), f"dry-run 不得删除 {p}"
        assert (target / "vite-cache").is_dir(), "目录本身不得删除"

    def test_reports_du_readings_before_and_after(self, tmp_path: Path) -> None:
        script = _install_repo(tmp_path)
        _file(tmp_path / "scripts" / "tmp" / "a.bin", 2048)
        r = _run(script)
        assert r.returncode == 0, r.stderr
        assert re.search(r"size-before-kb=\d+", r.stdout), r.stdout
        assert re.search(r"size-after-kb=\d+", r.stdout), r.stdout
        assert re.search(r"stale-kb=\d+", r.stdout), r.stdout


class TestApply:
    def test_apply_deletes_only_expired_files_and_keeps_structure(self, tmp_path: Path) -> None:
        script = _install_repo(tmp_path)
        target = tmp_path / "scripts" / "tmp"
        stale = _file(target / "old.log")
        fresh = _file(target / "new.log")
        _age(stale, 10)
        _age(fresh, 0.5)
        deep_dir = target / "pytest-basetemp" / "case0"
        deep_stale = _file(deep_dir / "cache.bin", 8192)
        _age(deep_stale, 40)

        r = _run(script, "--apply")
        assert r.returncode == 0, r.stderr
        assert "mode=apply" in r.stdout
        assert "deleted-files=2" in r.stdout, r.stdout
        assert not stale.exists(), "超期件应被删除"
        assert not deep_stale.exists(), "子目录里的超期件也应被删除"
        assert fresh.exists(), "未超期的新文件必须幸存"
        assert target.is_dir(), "清理目标目录本身保留"
        assert deep_dir.is_dir(), "子目录本身保留（只删文件）"

    def test_apply_twice_is_idempotent(self, tmp_path: Path) -> None:
        script = _install_repo(tmp_path)
        target = tmp_path / "scripts" / "tmp"
        stale = _file(target / "old.log")
        _age(stale, 10)
        first = _run(script, "--apply")
        second = _run(script, "--apply")
        assert first.returncode == 0 and second.returncode == 0
        assert "deleted-files=1" in first.stdout, first.stdout
        assert "stale-files=0" in second.stdout, second.stdout
        assert "deleted-files=0" in second.stdout

    def test_custom_retention_window_is_honoured(self, tmp_path: Path) -> None:
        script = _install_repo(tmp_path)
        target = tmp_path / "scripts" / "tmp"
        two_days = _file(target / "two-days.log")
        ten_days = _file(target / "ten-days.log")
        _age(two_days, 2.2)
        _age(ten_days, 10)

        # 默认 7 天：只删 10 天那枚
        r = _run(script, "--apply")
        assert r.returncode == 0, r.stderr
        assert not ten_days.exists() and two_days.exists(), "默认保留期应只吞 10 天件"

        # 保留期压到 1 天：两天的也该走
        r2 = _run(script, "--apply", "--max-age-days", "1")
        assert r2.returncode == 0, r2.stderr
        assert not two_days.exists(), "保留期 1 天时，两天前的文件应被删除"


class TestBoundaries:
    def test_never_deletes_outside_the_target_directory(self, tmp_path: Path) -> None:
        script = _install_repo(tmp_path)
        target = tmp_path / "scripts" / "tmp"
        stale = _file(target / "old.log")
        _age(stale, 30)
        # 三个「看着在附近、其实不在目标里」的位置
        sibling = _file(tmp_path / "scripts" / "keep.sh")
        outside = _file(tmp_path / "outside" / "keep.txt")
        repo_root_file = _file(tmp_path / "README.md")
        for p in (sibling, outside, repo_root_file):
            _age(p, 30)

        r = _run(script, "--apply")
        assert r.returncode == 0, r.stderr
        assert not stale.exists()
        for p in (sibling, outside, repo_root_file):
            assert p.exists(), f"目标目录之外的文件被误删：{p}"

    def test_missing_target_is_a_noop(self, tmp_path: Path) -> None:
        scripts = tmp_path / "scripts"
        scripts.mkdir()
        copied = scripts / REAL_SCRIPT.name
        shutil.copyfile(REAL_SCRIPT, copied)
        r = _run(copied, "--apply")
        assert r.returncode == 0, r.stderr
        assert "no target directory exists" in r.stdout, r.stdout

    @pytest.mark.parametrize("bad", ["0", "abc", "-1", "1.5", ""])
    def test_rejects_invalid_retention_and_deletes_nothing(self, tmp_path: Path, bad: str) -> None:
        script = _install_repo(tmp_path)
        stale = _file(tmp_path / "scripts" / "tmp" / "old.log")
        _age(stale, 400)
        r = _run(script, "--apply", "--max-age-days", bad)
        assert r.returncode == 2, f"非法保留期 {bad!r} 应 rc 2，实测 rc={r.returncode} out={r.stdout}"
        assert stale.exists(), "参数非法时不得删除任何文件"

    def test_rejects_unknown_argument(self, tmp_path: Path) -> None:
        script = _install_repo(tmp_path)
        stale = _file(tmp_path / "scripts" / "tmp" / "old.log")
        _age(stale, 400)
        r = _run(script, "--apply", "--path", "../..")
        assert r.returncode == 2, r.stderr
        assert stale.exists(), "未知参数不得导致删除"

    def test_siblings_flag_only_adds_the_two_registered_dirs(self, tmp_path: Path) -> None:
        script = _install_repo(tmp_path)
        sib = tmp_path / "tools" / "tmp"
        sib.mkdir(parents=True)
        sib_stale = _file(sib / "old.bin")
        _age(sib_stale, 30)
        r = _run(script, "--apply", "--siblings")
        assert r.returncode == 0, r.stderr
        assert "tools/tmp" in r.stdout or str(sib) in r.stdout, r.stdout
        assert not sib_stale.exists(), "--siblings 应把 tools/tmp 纳入目标"
        assert (tmp_path / "scripts" / "tmp").is_dir(), "目标目录本身保留"
