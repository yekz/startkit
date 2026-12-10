# -*- coding: utf-8 -*-
"""§3.8 注释严格档机器守卫（ratchet 冻结存量，只禁新增）。

判据单源 = docs/system/工程纪律手册.md §三 3.8。
扫描面 = 三端生产源码（server/app|config|start|database、miniprogram/components|pages|utils、
admin-web/src）。测试自身与 docs 不入扫描面（与 test_architecture 的 prod_py 口径一致）。
"""
import os
import re

from _arch_util import ROOT, prod_py, read_text, relpath

# 复述型注释：代码本身能说清的事实，基线 0（新增即拒）。
RESTATEMENT_PATTERNS = [
    ("复述·这个方法用于", r"(?:^|\n)[ \t]*(?://+|/\*+|\*)[ \t]*这个方法用于"),
    ("复述·该函数用于", r"(?:^|\n)[ \t]*(?://+|/\*+|\*)[ \t]*该函数用于"),
    ("复述·获取/设置用户", r"(?:^|\n)[ \t]*(?://+|/\*+|\*)[ \t]*(?:获取|设置)用户"),
    ("复述·初始化变量", r"(?:^|\n)[ \t]*(?://+|/\*+|\*)[ \t]*初始化变量"),
    ("复述·遍历数组", r"(?:^|\n)[ \t]*(?://+|/\*+|\*)[ \t]*遍历(?:数组|列表|对象)"),
    ("复述·判断是否为空", r"(?:^|\n)[ \t]*(?://+|/\*+|\*)[ \t]*判断是否为空"),
    ("复述·返回用户对象", r"(?:^|\n)[ \t]*(?://+|/\*+|\*)[ \t]*返回用户对象"),
]

# 票据注释：必须带负责人和回收日期（形如 TODO(owner,2026-12-31)）。
TICKET_PATTERN = re.compile(r"\b(TODO|FIXME|HACK|XXX)\b")
TICKET_OWNED = re.compile(
    r"\b(TODO|FIXME|HACK|XXX)\s*\([^)]*[^0-9,\s][^)]*20\d\d-\d\d-\d\d[^)]*\)"
)

# 历史叙述词：§3.2 已禁，本守卫在 §3.8 面按 ratchet 冻结存量。
# 全量整改后存量归零，新增即拒。
HISTORY_PATTERN = re.compile(
    r"原为|此前|修复前|旧版|原状|旧实现|曾用于|老版|旧口径"
)
HISTORY_BASELINE = 0

SOURCE_ROOTS = (
    os.path.join(ROOT, "server", "app"),
    os.path.join(ROOT, "server", "config"),
    os.path.join(ROOT, "server", "start"),
    os.path.join(ROOT, "server", "database"),
    os.path.join(ROOT, "miniprogram", "components"),
    os.path.join(ROOT, "miniprogram", "pages"),
    os.path.join(ROOT, "miniprogram", "utils"),
    os.path.join(ROOT, "admin-web", "src"),
)
SOURCE_EXTS = (".ts", ".js", ".vue", ".wxml", ".wxss")


def _iter_sources(roots=SOURCE_ROOTS):
    for base in roots:
        if not os.path.isdir(base):
            continue
        for path in prod_py(base, SOURCE_EXTS):
            yield path


def _comment_lines(src):
    """返回 [(行号, 行文本)]，只取疑似注释行（// /* * */ 开头或结尾）。"""
    out = []
    for i, line in enumerate(src.splitlines(), 1):
        s = line.strip()
        if s.startswith("//") or s.startswith("/*") or s.startswith("*") or s.endswith("*/"):
            out.append((i, line))
    return out


def _scan(roots=SOURCE_ROOTS):
    """返回 (viol, history_count, ticket_rows, history_rows)。"""
    viol = []
    history_count = 0
    ticket_rows = []
    history_rows = []
    for path in _iter_sources(roots):
        src = read_text(path)
        if not src:
            continue
        rp = relpath(path, ROOT)
        for name, pat in RESTATEMENT_PATTERNS:
            if re.search(pat, src):
                viol.append("%s [%s]" % (rp, name))
        for i, line in _comment_lines(src):
            if TICKET_PATTERN.search(line):
                if not TICKET_OWNED.search(line):
                    viol.append("%s:%d [票据缺负责人或回收日期]" % (rp, i))
                ticket_rows.append("%s:%d %s" % (rp, i, line.strip()[:90]))
            if HISTORY_PATTERN.search(line):
                history_count += 1
                history_rows.append("%s:%d %s" % (rp, i, line.strip()[:90]))
    return viol, history_count, ticket_rows, history_rows


def test_comment_discipline_sources():
    """§3.8 三端生产源码：复述注释 0、无主票据 0、历史叙述词不得超过冻结基线。"""
    viol, history_count, _, _ = _scan()
    if history_count > HISTORY_BASELINE:
        viol.append("历史叙述词 %d > 基线 %d" % (history_count, HISTORY_BASELINE))
    assert not viol, "注释严格档被突破：\n" + "\n".join(viol[:60])


def test_history_baseline_is_tight():
    """ratchet 反向收紧：实际数明显低于基线时要求下调。"""
    _, history_count, _, _ = _scan()
    assert HISTORY_BASELINE - history_count < 5, (
        "历史叙述词实际 %d，基线 %d 过松，请下调" % (history_count, HISTORY_BASELINE)
    )


def test_restatement_guard_catches_violation(tmp_path):
    """守卫的守卫：喂复述型注释样本必须被拦下。"""
    f = tmp_path / "probe.ts"
    f.write_text("// 这个方法用于获取用户\nfunction getUser() {}\n", encoding="utf-8")
    found = any(re.search(pat, read_text(str(f))) for _, pat in RESTATEMENT_PATTERNS)
    assert found, "复述型注释守卫是空壳"


def test_ticket_guard_catches_violation(tmp_path):
    """守卫的守卫：无主 TODO 必须被拦下，带 owner + 日期的 TODO 必须放行。"""
    bad = "// TODO: 等后端接口\n"
    good = "// TODO(lead,2026-12-31): 等后端接口\n"
    assert TICKET_PATTERN.search(bad) and not TICKET_OWNED.search(bad), "无主票据未判违规"
    assert TICKET_PATTERN.search(good) and TICKET_OWNED.search(good), "带主票据被误判"


def test_history_guard_catches_violation(tmp_path):
    """守卫的守卫：喂历史叙述词注释必须被拦下。"""
    f = tmp_path / "probe.ts"
    f.write_text("// 旧实现走 A，现改为 B\n", encoding="utf-8")
    assert HISTORY_PATTERN.search(f.read_text(encoding="utf-8")), "历史叙述词守卫是空壳"
