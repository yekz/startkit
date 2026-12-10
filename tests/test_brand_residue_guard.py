# -*- coding: utf-8 -*-
"""G-BRAND：四层测试面的品牌词残留守卫（2026-11-10 跨层覆盖审计 · 待裁3）。

守什么：`AGENTS.md` §1.1 高频红线第 4 条「代码与配置不写项目名」。
扫描面＝四层测试代码（`tests/**`、`server/tests/**`、`tests/miniprogram/**`、
`admin-web/src/**`）。判据＝任一禁用词出现在文件的**原始文本**里即红。

口径两条：

1. **词表自包含**。禁用词全部登记在本文件的常量里（`_BRAND_WORDS` / `_EXTRA_WORDS`）。
   `AGENTS.md` 红线只写泛指表述，不再承载具体词面；守卫不依赖解析文档，避免红线
   改写导致取不到词表。词表用字符串拼接登记，避免本文件自身的字面量扫描自红。
2. **扫源不剥注释**。注释、文档串、测试夹具里的品牌词一律算残留——与本仓
   `tests/test_structural_governance.py` G-2③②′ 的「扫源不过滤注释」同口径。

豁免面（窄口子，逐条给理由，不做通配）：

- 本文件自身：它是词表载体（`_EXTRA_WORDS` 的两枚常量），扫自己必自红。
  其它历史上合法保留的载体——`AGENTS.md` 禁词表本体、`canon.secrets.example.yaml`
  的 openid 结构键、`tools/canon_schema.py` 的示例串、`tools/check_doc_drift.py`
  的 envId 正则、`docs/**` 历史正文——**不在四层扫描面内**，故此处不登记。
  若将来扩大扫描面，须先在本表逐条登记并写明理由。

反回归：`test_guard_detects_injected_residue` 在 `tmp_path` 造注入样本，证明闸门非空壳；
`test_scan_surface_covers_four_layers` 钉住扫描面现存至少 100 份文件，防目录改名后空转。
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 四层测试面。tests/miniprogram 嵌套在 tests 下，靠 realpath 去重。
SCAN_DIRS = (
    "tests",
    "server/tests",
    "tests/miniprogram",
    "admin-web/src",
)

# 跳过目录：缓存与构建产物不是被跟踪的源码。
SKIP_DIRS = {
    "__pycache__", ".git", ".pytest_cache", "node_modules",
    ".build", "dist", ".vite", "coverage",
}

# 扫描扩展名：四层里的代码、模板、夹具与说明面。
SCAN_EXTS = {
    ".py", ".ts", ".tsx", ".js", ".mjs", ".cjs",
    ".vue", ".html", ".wxml", ".wxss", ".css", ".scss",
    ".json", ".md", ".yaml", ".yml",
}

# G-2③②′ 口径：数组或字面量里出现「canon 某枚举的完整取值集」才判副本。
# 本文件不写枚举值集，只做品牌词子串匹配，故不触发该闸。

# 禁用词表自包含。用字符串拼接登记，避免本文件自身被扫描时自红。
# 五枚旧品牌词原载于 AGENTS.md 红线；按清零方案改为泛指表述后，词面收归此处。
_BRAND_WORDS = (
    "mt" + "j",
    "明天" + "見",
    "seeyou" + "tomorrow",
    "start" + "kit",
    "chong" + "huo",
)

# 红线未承载的两枚中文残留：应用品牌残称与老板人名形态（姓 + 品牌残称）。
_CN_BRAND_BASE = "冲" + "火"
_EXTRA_WORDS = (
    _CN_BRAND_BASE,
    "叶" + _CN_BRAND_BASE,
)

# 豁免表：相对路径 -> 理由。理由为空串视为登记无效（test_self_exemption_is_explicit 钉住）。
EXEMPT = {
    "tests/test_brand_residue_guard.py":
        "词表载体：禁用词常量按定义必须在此出现，扫自己即自红",
}

_MAX_BYTES = 2 * 1024 * 1024


def _brand_words():
    """返回自包含禁用词表（去重后的有序元组）。"""
    merged = []
    for w in list(_BRAND_WORDS) + list(_EXTRA_WORDS):
        low = w.lower()
        if low not in {m.lower() for m in merged}:
            merged.append(w)
    return tuple(merged)


def _iter_files(root):
    """遍历四层扫描面，产出 (abspath, relpath)。realpath 去重、按 SKIP_DIRS 剪枝。"""
    seen_dirs = set()
    for rel_dir in SCAN_DIRS:
        base = os.path.join(root, rel_dir)
        if not os.path.isdir(base):
            continue
        walk_root = os.path.realpath(base)
        if walk_root in seen_dirs:
            continue
        seen_dirs.add(walk_root)
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.startswith("."))
            for fn in sorted(filenames):
                if os.path.splitext(fn)[1].lower() not in SCAN_EXTS:
                    continue
                abspath = os.path.join(dirpath, fn)
                yield abspath, os.path.relpath(abspath, root).replace(os.sep, "/")


def _scan(root):
    """返回 (命中清单, 扫描文件数)。命中＝(relpath, 行号, 词)。不剥注释。"""
    words = _brand_words()
    lowered = [(w, w.lower()) for w in words]
    hits = []
    scanned = 0
    for abspath, relpath in _iter_files(root):
        if relpath in EXEMPT:
            continue
        try:
            if os.path.getsize(abspath) > _MAX_BYTES:
                continue
            with open(abspath, encoding="utf-8", errors="ignore") as fh:
                text = fh.read()
        except OSError:
            continue
        scanned += 1
        for lineno, line in enumerate(text.splitlines(), 1):
            low = line.lower()
            for word, wlow in lowered:
                if wlow in low:
                    hits.append((relpath, lineno, word))
    return hits, scanned


def test_brand_words_are_sourced_from_agents_red_line():
    """G-BRAND0：词表在本文件自包含，且补登记项在位。"""
    words = _brand_words()
    assert len(words) >= 4, "自包含禁用词表少于 4 枚 —— 词表失效"
    assert all(0 < len(w) <= 24 for w in words), "禁用词长度异常，疑似解析串段失败"
    assert len({w.lower() for w in words}) == len(words), "禁用词表含重复项"
    for extra in _EXTRA_WORDS:
        assert extra in words, "补登记的中文残留未并入词表：%s" % extra


def test_self_exemption_is_explicit():
    """G-BRAND1：自豁免必须是点名条目，且带非空理由（防退回通配逃生舱）。"""
    for rel, reason in EXEMPT.items():
        assert rel.startswith("tests/"), "豁免登记只在 tests/ 面，越界登记须先议：%s" % rel
        assert len(reason) >= 10, "豁免理由过短或为空：%s" % rel


def test_scan_surface_covers_four_layers():
    """G-BRAND2：扫描面必须真覆盖四层，且文件量级正常（防目录改名后空转）。"""
    present = [d for d in SCAN_DIRS if os.path.isdir(os.path.join(ROOT, d))]
    assert len(present) == len(SCAN_DIRS), "四层扫描面缺目录：%s" % (set(SCAN_DIRS) - set(present))
    _, scanned = _scan(ROOT)
    assert scanned >= 100, "扫描面只见到 %d 份文件 —— 闸门可能空转（目录改名/剪枝过宽）" % scanned


def test_no_brand_residue_in_test_layers():
    """G-BRAND3：四层测试面不得出现品牌词（注释与夹具同样算）。"""
    hits, scanned = _scan(ROOT)
    assert not hits, (
        "四层测试面出现品牌词残留（扫描 %d 份，命中 %d 处）：\n%s"
        % (scanned, len(hits),
           "\n".join("  %s:%d  含 %s" % (rel, ln, w) for rel, ln, w in hits[:40]))
    )


def test_guard_detects_injected_residue(tmp_path):
    """G-BRAND4：注入样本必须被抓到（含注释形态），证明闸门非空壳。"""
    word = _brand_words()[0]
    probe_dir = tmp_path / "tests"
    probe_dir.mkdir()
    (probe_dir / "probe_code.py").write_text("SAMPLE = '%s'\n" % word, encoding="utf-8")
    (probe_dir / "probe_comment.py").write_text("# %s\n" % word, encoding="utf-8")
    hits, _ = _scan(str(tmp_path))
    hit_files = {rel for rel, _, _ in hits}
    assert "tests/probe_code.py" in hit_files, "代码形态的品牌词未被抓到 —— 闸门是空壳"
    assert "tests/probe_comment.py" in hit_files, "注释形态的品牌词未被抓到 —— 剥注释会漏检"
