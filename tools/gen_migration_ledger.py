"""生成迁移内容台账 `tests/migration_content_ledger.txt`（OD-05-D，2026-10-03）。

三期 DEBT-B2 的原话是「无任何守卫比对『已应用迁移文件是否被改』」。这条判据由
`tools/check_migration_history.py` 的 B1 把守，但 B1 吃的是 git 基线（工作树／暂存 vs HEAD）——
改史一旦落进主干它就恒不命中。台账把同一判据落到**常跑 pytest 通道**：
每个迁移文件的 sha256 逐行入册，磁盘与台账不符即红，与 git 状态、暂存区、提交是否跳账全部无关。

口径与 B1 严格同源，不另造第二条通道：
  · 唯一可变动项 = `100_init_mysql_schema.ts`（canon 驱动整包再生的 fresh 基线，B1 同源例外）；
    它在台账里照记，但守卫**只核对存在性**、不核对哈希——改它由 B1 的「须同批带新增量」判。
  · 其余任何一条哈希变了 = 已应用迁移被就地改写 ⇒ 红。修复姿势不是重跑本脚本，
    而是另起编号更大的增量迁移（本文件不提供「一键放宽」的口子：重跑只会把哈希刷成新的、
    让改写历史这件事在 diff 里**显形成一枚台账改动**，评审时看得见）。
  · 链的现役形态＝只有 `100_init_mysql_schema.ts` 一枚（2026-11-05 迁移收敛），台账随之只有它一行；
    任何增量迁移落进 `server/database/migrations/` 即须重跑本脚本入册。旧 SQLite 方言件的归档目录
    （`server/database/archive/migrations-legacy-sqlite/`）与 B3 归档专闸均已退役，不在本脚本判定面内。

用法：`python tools/gen_migration_ledger.py`（重写台账）；`--check` 只比对不落盘、退出码即判定。
"""
from __future__ import annotations

import hashlib
import sys
from pathlib import Path

# Windows 控制台默认 GBK：✅/❌ 提示会抛 UnicodeEncodeError 把真实判定盖掉（实测 ）。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
MIG_DIR = ROOT / "server" / "database" / "migrations"
LEDGER = ROOT / "tests" / "migration_content_ledger.txt"
# 与 tools/check_migration_history.py 的 INIT_BASELINE 同源：唯一允许内容变动的基线件
REGEN_ALLOWED = "100_init_mysql_schema.ts"

HEADER = (
    "# 迁移内容台账（sha256 <两空格> 文件名，按文件名排序）——由 tools/gen_migration_ledger.py 生成\n"
    "# 守卫：tests/test_migration_content_ledger.py（OD-05-D＝三期 DEBT-B2 的「内容维」）\n"
    f"# 例外：{REGEN_ALLOWED} 只核存在性（canon 驱动整包再生，改它由 B1「须同批带新增量」判）\n"
)


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def collect(mig_dir: Path = MIG_DIR) -> list[tuple[str, str]]:
    files = sorted(Path(mig_dir).glob("*.ts"), key=lambda p: p.name)
    return [(digest(f), f.name) for f in files]


def render(entries: list[tuple[str, str]]) -> str:
    return HEADER + "".join(f"{h}  {name}\n" for h, name in entries)


def parse_ledger(ledger: Path = LEDGER) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    for line in Path(ledger).read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        h, _, name = line.partition("  ")
        out.append((h.strip(), name.strip()))
    return out


def diff_against_ledger(mig_dir: Path = MIG_DIR,
                        ledger: Path = LEDGER) -> tuple[list[str], list[str], list[str]]:
    """返回 (哈希不符清单, 台账缺文件清单, 台账孤儿清单)。"""
    pinned = {name: h for h, name in parse_ledger(ledger)}
    now = {name: h for h, name in collect(mig_dir)}
    mismatch = [
        f"{name}：磁盘 sha256 {h} ≠ 台账 {pinned[name]}"
        for name, h in sorted(now.items())
        if name in pinned and pinned[name] != h and name != REGEN_ALLOWED
    ]
    missing = [f"{name}：磁盘有该迁移，台账里没有这一行（新迁移须跑 tools/gen_migration_ledger.py 入册）"
               for name in sorted(now) if name not in pinned]
    orphan = [f"{name}：台账有该行，磁盘已无该文件（已应用迁移不得删除——删了台账里那一行就找不到文件）"
              for name in sorted(pinned) if name not in now]
    return mismatch, missing, orphan


def main() -> int:
    check = "--check" in sys.argv[1:]
    entries = collect()
    if check:
        mismatch, missing, orphan = diff_against_ledger()
        bad = mismatch + missing + orphan
        if bad:
            print("[gen_migration_ledger] ❌ 台账与磁盘不符：")
            for b in bad:
                print(f"  · {b}")
            return 1
        print(f"[gen_migration_ledger] ✅ 台账一致（{len(entries)} 条）")
        return 0
    LEDGER.write_text(render(entries), encoding="utf-8")
    print(f"[gen_migration_ledger] 已写入 {LEDGER.relative_to(ROOT)}（{len(entries)} 条）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
