"""手工清扫脚本 `scripts/tmp-sweep.sh` 的行为契约守卫（2026-10-15 ECS 体检 §7 Q-新1）。

被校对象（判据为什么要盯这条 shell）：
  multipart 临时件在应用侧根修（`server/app/services/upload.ts::discardMultipartTmp`）之前，唯一止血手段
  就是这条脚本；而它删的是**生产机 /tmp 里的别人的文件所在目录**。所以「只删自己该删的那批」这件事
  必须由测试钉死，不能靠脚本注释自觉。根修随发布进现役后，本脚本退化为发布前窗口的手工腿。

判据：
  ① 只命中「`file-<毫秒>-<小写base36>` 严格名形 ＋ 当前用户 ＋ 普通文件 ＋ 超龄」四件全中的件；
  ② 名形不合规（大写 base36、缺随机段）一律跳过并在汇总里点名计数——禁把「看着像」当成「就是」；
  ③ 未到年龄地板的件不得进候选（在途上传禁删）；
  ④ 默认 dry-run 一行不删；删除只发生在 `--apply`；
  ⑤ 不递归：子目录里同名同龄的件必须幸存（maxdepth 1）；
  ⑥ 参数校验：目录不存在／年龄地板非非负整数／未知参数 ⇒ rc 2 且零删除；
  ⑦ 静态面：脚本禁 `rm -r`／`--recursive`（防未来有人顺手加宽），且必须写明「禁进 crontab」的理由——
     本脚本随 release 走 `current/scripts/`，未发布那笔在现役目录里不存在，定时器只会刷噪音。

shell 经 `subprocess.run([bash, SCRIPT, ...])` 驱动；夹具走 `--dir` 注入到 pytest 临时目录，生产 `/tmp` 一行不碰。
"""
from __future__ import annotations

import os
import re
import subprocess
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "tmp-sweep.sh"

# 裸 `bash` 在本 PATH 里命中 WSL 桩（只认 /mnt/e 不认 posix 形 /e），Windows 反斜杠 argv
# 进 MSYS 还会被吞掉分隔符；按在册范式现查真 MSYS＋路径统一 posix 形。
# 非 Windows 下 resolve_bash() 恒为 "bash"、posix_path 恒等，语义逐字不变。
from _arch_util import posix_path, resolve_bash

BASH = resolve_bash()

OLD_S = 3 * 3600  # 夹具里的「超龄」= 三小时前落盘
MID_S = 2 * 60  # 夹具里的「未到地板」= 两分钟前落盘（过 1 分钟地板、不过 60 分钟缺省地板）
MID = "file-1728000000999-aaaaaa"
STALE_OK = "file-1728000000000-abcdef"
STALE_UPPER = "file-1728000000001-PQRSTU"  # 大写＝不合 bodyparser 的 base36 形态
STALE_SHORT = "file-123"  # 缺随机段
STALE_OTHER = "other.txt"  # 前缀就不是 file-


def run(*args: str) -> subprocess.CompletedProcess[str]:
    # --dir 注入的是 pytest tmp_path（Windows 绝对路径）。反斜杠形态进 MSYS 后会留在
    # find 的输出里，rm -f 收到「内嵌盘符前缀」的路径会被 safe-delete 直接拒删——
    # 与 SCRIPT 同口径统一转 posix 形，判据（删哪些文件）不受影响。
    argv = [BASH, posix_path(str(SCRIPT))]
    for i, a in enumerate(args):
        argv.append(posix_path(a) if i and args[i - 1] == "--dir" else a)
    return subprocess.run(
        argv,
        capture_output=True,
        text=True,
        check=False,
    )


def os_utime(path: Path, ts: float) -> None:
    """改 mtime 定龄（禁依赖 sleep）。"""
    os.utime(path, (ts, ts))


@pytest.fixture()
def sweep_dir(tmp_path: Path) -> Path:
    """造一枚「四件全中 + 三种不该中」的现场，并按 mtime 定龄（禁依赖 sleep）。"""
    d = tmp_path / "tmpsweep"
    (d / "inner").mkdir(parents=True)
    now = time.time()
    for name in (STALE_OK, STALE_UPPER, STALE_SHORT, STALE_OTHER):
        p = d / name
        p.write_bytes(b"x" * 2048)
        os_utime(p, now - OLD_S)
    fresh = d / MID
    fresh.write_bytes(b"y" * 1024)
    os_utime(fresh, now - MID_S)
    deep = d / "inner" / STALE_OK
    deep.write_bytes(b"z" * 512)
    os_utime(deep, now - OLD_S)
    return d


def listed_lines(stdout: str, verb: str) -> list[str]:
    return [ln for ln in stdout.splitlines() if ln.startswith(f"{verb} ")]


class TestSweepBehavior:
    def test_1_dry_run_lists_only_the_fully_matching_stale_files(self, sweep_dir: Path) -> None:
        r = run("--dir", str(sweep_dir))
        assert r.returncode == 0, r.stderr
        # 行形态＝「候选 <绝对路径>（<字节> B）」，路径取到全角括号前为止
        got = [ln[len("候选 "):].split("（")[0] for ln in listed_lines(r.stdout, "候选")]
        got = [posix_path(g) for g in got]
        assert got == [posix_path(str(sweep_dir / STALE_OK))], (
            f"候选应只点名「名形合规 + 超龄」的那一枚，实测：{got}"
            "（脚本侧 find 吐 / 分隔，Python 侧 Windows str(Path) 吐 \\ 分隔＝两侧须同口径对账）"
        )
        assert "命中=1 枚" in r.stdout, r.stdout
        assert "跳过=2 枚" in r.stdout, f"两枚名形不合规的件须被点名计数，实测：{r.stdout}"
        # dry-run 一行不删
        for name in (STALE_OK, STALE_UPPER, STALE_SHORT, STALE_OTHER, MID):
            assert (sweep_dir / name).exists(), f"dry-run 不得删除 {name}"

    def test_2_apply_deletes_only_matching_and_keeps_survivors(self, sweep_dir: Path) -> None:
        r = run("--dir", str(sweep_dir), "--apply")
        assert r.returncode == 0, r.stderr
        assert not (sweep_dir / STALE_OK).exists(), "命中件应被删除"
        assert "已删除=1 枚" in r.stdout, r.stdout
        for name in (STALE_UPPER, STALE_SHORT, STALE_OTHER, MID):
            assert (sweep_dir / name).exists(), f"{name} 不该被删（名形或年龄不合规）"
        assert (sweep_dir / "inner" / STALE_OK).exists(), "不递归＝子目录里的同名同龄件必须幸存"

    def test_3_age_floor_is_honoured(self, sweep_dir: Path) -> None:
        """地板压到 1 分钟时，两分钟前那枚也进候选——证明 ③ 过滤的是年龄，不是别的条件在执法。"""
        r = run("--dir", str(sweep_dir), "--min-age-min", "1")
        assert r.returncode == 0, r.stderr
        assert "命中=2 枚" in r.stdout, r.stdout
        assert any(MID in ln for ln in listed_lines(r.stdout, "候选")), r.stdout

    @pytest.mark.parametrize("args,expect", [
        (["--dir", "/definitely/not/here"], "目标目录不存在"),
        (["--min-age-min", "abc"], "须是非负整数"),
        (["--bogus"], "未知参数"),
    ])
    def test_4_arg_validation_exits_2_with_zero_deletion(self, sweep_dir: Path, args: list[str], expect: str) -> None:
        r = run(*args)
        assert r.returncode == 2, f"{args} 应 rc=2，实测 rc={r.returncode}：{r.stdout}{r.stderr}"
        assert expect in (r.stdout + r.stderr), r.stdout + r.stderr
        assert (sweep_dir / STALE_OK).exists(), "参数不合法时不得发生任何删除"

    def test_5_missing_option_value_exits_2(self) -> None:
        r = run("--dir")
        assert r.returncode == 2, r.stdout + r.stderr
        assert "--dir 缺参数" in (r.stdout + r.stderr), r.stdout + r.stderr


class TestStaticSurface:
    def test_6_no_recursive_delete_and_regex_is_anchored(self) -> None:
        text = SCRIPT.read_text(encoding="utf-8")
        assert "maxdepth 1" in text, "不递归这条边界必须写在 find 上"
        assert not re.search(r"rm\s+-[a-zA-Z]*r", text), "禁出现递归 rm（只允许平文件删除）"
        assert re.search(r"\^file-\[0-9\]\{6,\}-\[a-z0-9\]\{1,12\}\$", text), "名形判据须逐字符锚定（^…$）"

    def test_7_delete_is_gated_behind_apply_flag(self) -> None:
        text = SCRIPT.read_text(encoding="utf-8")
        rm_line = next(ln for ln in text.splitlines() if ln.strip().startswith("rm -f"))
        before = text[: text.index(rm_line)]
        assert 'if [ "$APPLY" -eq 1 ]' in before, "删除动作必须只在 --apply 分支里"

    def test_8_cron_is_forbidden_with_reason(self) -> None:
        text = SCRIPT.read_text(encoding="utf-8")
        assert "禁进 crontab" in text, "未发布那笔在现役目录里不存在 ⇒ 本脚本只许手工跑，理由要留在脚本里"
        assert "crontab" not in text.replace("禁进 crontab", ""), "除禁令原文外，脚本不得包含任何安装定时器的动作"
