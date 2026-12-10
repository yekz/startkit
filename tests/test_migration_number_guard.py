# tests/test_migration_number_guard.py
# 迁移号唯一性守卫（纯 stdlib，无 pytest 依赖）——防止并行分支合入再次制造撞号迁移。
#
# 为什么同号是缺陷：AdonisJS 的 adonis_schema 按**文件全名**登记，同号双文件都能跑，但「谁先跑」
#   退化成文件名排序 = 执行序语义被破坏（并行 merge 曾一次带进 115/130/131 三组，登记）。
#
# 口径：任何同号双文件即红，新迁移须取当前最大号 +1 的唯一前缀。
#   拆号（改已应用迁移的名）不属本守卫，判据见下方 ALLOWED_DUPLICATE_PREFIXES 的 note。
#   白名单项若将来被拆成唯一，本守卫会反提示收紧（防白名单腐化）。
import re
from pathlib import Path

_MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "server" / "database" / "migrations"

# 口径：任何同号双文件即红（新迁移须取唯一前缀号）。
#   在册 12 组撞号（120／121／124–130／229／230／231）已全部拆完 ⇒ 白名单是空集。
#   逐枚落位理由、钉死面与幂等实证的单源＝
#   docs/方案/-迁移同号前缀拆号专项改号编排方案.md（改号台账＝
#   tools/check_migration_history.py 的 SANCTIONED_RENUMBERS，旧名一律留孤儿行不删）。
#   「改已应用迁移的名」本身由 tools/check_migration_history.py（B2）把守，不靠本白名单。
# 空集不是摆设，反腐化棘轮双向执法：往这里加一枚而该组并未真撞车 ⇒
#   `test_allowlist_entries_still_collided` 红；真撞车了却不加 ⇒
#   `test_no_new_duplicate_migration_prefixes` 红。两条一起把「挂账」钉成一次性口子。
ALLOWED_DUPLICATE_PREFIXES: set[str] = set()


def _prefix(filename: str):
    m = re.match(r"^(\d+)_", filename)
    return m.group(1) if m else None


def _groups():
    groups: dict[str, list[str]] = {}
    for f in sorted(_MIGRATIONS_DIR.glob("*.ts")):
        p = _prefix(f.name)
        if p is None:
            continue
        groups.setdefault(p, []).append(f.name)
    return groups


def test_no_new_duplicate_migration_prefixes():
    """非白名单的同号迁移文件一律拒绝：新迁移必须取唯一前缀号。"""
    assert _MIGRATIONS_DIR.is_dir(), f"迁移目录不存在：{_MIGRATIONS_DIR}"
    dupes = {
        p: names
        for p, names in _groups().items()
        if len(names) > 1 and p not in ALLOWED_DUPLICATE_PREFIXES
    }
    detail = "\n".join(f"  [{p}] {' vs '.join(names)}" for p, names in sorted(dupes.items()))
    assert not dupes, (
        "迁移号撞车（新）：同数字前缀存在多个迁移文件且不在历史白名单。"
        "新迁移须取当前最大号 +1 的唯一前缀：\n" + detail
    )


def test_allowlist_entries_still_collided():
    """白名单仅用于历史既有撞号；若某组已被拆为唯一，须移出白名单（防白名单腐化）。"""
    groups = _groups()
    stale = [p for p in ALLOWED_DUPLICATE_PREFIXES if len(groups.get(p, [])) <= 1]
    assert not stale, (
        f"以下迁移号已不再撞车，请把它们移出 ALLOWED_DUPLICATE_PREFIXES："
        f"{sorted(stale)}"
    )
