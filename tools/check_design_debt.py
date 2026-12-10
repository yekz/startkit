#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""⑮ token 裸值棘轮守卫（2026-09-19，UI 审计 §二/§五-5；老板批准）。

扫 `pages/**/*.wxss` + `custom-tab-bar/*.wxss` 四维裸值，基线锁死只降不升：
  hex        裸 #hex 色值（剥 var() 段后计数）
  rgba       裸 rgba()（同上）
  font_size  裸 `font-size: Nrpx`（⑩ 只拦离阶梯，本维管「阶梯等值绕行」）
  spacing    裸间距/圆角**离阶梯**声明（2026-09-19 老板裁定入闸；只拦非 4rpx 体系档，
             等值绕行不计——刻意区别于 font_size 口径）

口径（与 UI 审计初扫 66/36/32 的差异 = 先剥噪再锁基线，见方案档 §2）：
  · **整段剥 `var(…)`**——`var(--x, #hex)` 属「已用 token + 死回退」，不计绕行债；
  · **pages/demo 整页豁免**——token 演示页（⑩/⑪ 同口径先例）；
  · **近亲色另立台账**（#e5484d/#e53935/#e34d59 = --danger 族近亲，铁律要求 var(--danger)）：
    行格式 文件::token[×N]::理由，只减不增 + 空转 FAIL（同 ⑫ 口径）。

基线语义 = **相等才算绿**：实测 > 基线 → 禁新增 FAIL；实测 < 基线 → 必下压 FAIL
（「改了必见」，同 ⑫ 空转检查）。基线唯一来源 canon.d/guards.yaml design.debt_*。

消费方：validate_design.py 规则⑮（页面 staged 即经 pre-commit run_canon_drift 路由）
+ tests/test_design_debt.py（真实基线一致 + 变异自证）。

---

⑱ 主题色字面量泄漏守卫（2026-09-23，主题色收口第六批）：

与 ⑮ 互补——⑮ 是「裸值**计数**」棘轮，结构上抓不住本缺陷类（新增 1 处同时别处少 1
处 → 总数不变 → 判绿，这正是首批 6 处泄漏长期存活的原因）。⑱ 改走**语义反查**：

  · 取「跨主题可变」token：`miniprogram/styles/themes/*.wxss` 的 `page{}` 与 `.theme-*{}`
    块中，取值（RGB 三通道）种数 ≥2 的 token（实测 89 / 267）；
  · 扫描面 = `components/**` + `pages/**`（豁免 demo）+ `custom-tab-bar/`
    ——**补上 ⑮ 完全不扫的 components/**；
  · 命中判据 = 裸字面量的 **RGB 三通道**等于任一可变 token 的任一档位取值，
    **忽略 alpha**（首批缺陷 `rgba(239,51,64,.16)` 的 alpha 就是手写的，按全等反查必漏）；
  · 挂账制：`design.theme_literal_ledger` 行格式 `文件::归一化色值::条数::理由`
    ——键用「文件+色值+条数」而非行号，避免行号漂移造成的假红；
    实测 > 挂账 → FAIL（禁新增）；条目空转（命中归零仍挂账）→ FAIL（防僵尸条目）。

已知精度边界（写入方案档 §10.3）：命中 token ≠ 正确 token，语义须人工判；
恒值 token（如 `--white` 全主题 #FFFFFF）不参与反查，故纯白族命中多为值巧合。
"""
import os
import re
import sys
from collections import Counter

_TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(_TOOLS_DIR)


def _disp(path, root=None):
    """守卫用的仓库相对路径（报告标签 / 挂账键，POSIX 形）。

    Windows 上 pytest 的 tmp_path 在 C:、本仓在 E:，`os.path.relpath` 跨盘直接抛
    `ValueError`——自证探针会崩在展示层而非判据上。同 gen_db_schema.py::_disp_path
    口径：跨盘退回 POSIX 化绝对路径；探针不在仓库内挂账表里，判据不受影响。
    """
    try:
        return (os.path.relpath(path, root) if root else os.path.relpath(path)).replace(os.sep, "/")
    except ValueError:
        return os.path.abspath(path).replace(os.sep, "/")


if _TOOLS_DIR not in sys.path:
    sys.path.insert(0, _TOOLS_DIR)

MINIPROGRAM_DIR = os.path.join(REPO_ROOT, "miniprogram")
DEMO_PAGES_DIR = os.path.normpath(os.path.join(MINIPROGRAM_DIR, "pages", "demo"))
NEAR_COLORS = ("#e5484d", "#e53935", "#e34d59")

HEX_RE = re.compile(r"#[0-9A-Fa-f]{3,8}\b")
RGBA_RE = re.compile(r"rgba\(")
FONT_SIZE_RE = re.compile(r"font-size:\s*[\d.]+rpx")
METRIC_RES = {"hex": HEX_RE, "rgba": RGBA_RE, "font_size": FONT_SIZE_RE}
ALL_METRICS = set(METRIC_RES) | {"spacing"}

# spacing 第四维：裸 margin/padding/gap/圆角声明中，
# 任一 rpx 数值不在 4rpx 体系档（4 倍数）∪ {999(radius-pill 档位)} 即计一条债；
# 阶梯等值绕行（裸 16rpx=sp-sm）不拦——与 hex/font_size「绕行也计」口径刻意不同。
SPACING_PROP_RE = re.compile(
    r"(?<![\w-])(margin|padding|gap|row-gap|column-gap|border-radius|border-\w+-radius)(-\w+)*\s*:\s*([^;{}]+)")
SPACING_NUM_RE = re.compile(r"([\d.]+)rpx")
SPACING_LADDER = {float(x * 4) for x in range(1, 100)} | {999.0}


def count_spacing_offladder(line):
    """单行内离阶梯裸间距声明条数（调用方须先剥 var(…) 段）。"""
    n = 0
    for m in SPACING_PROP_RE.finditer(line):
        nums = [float(x) for x in SPACING_NUM_RE.findall(m.group(3))]
        if nums and any(v != 0 and v not in SPACING_LADDER for v in nums):
            n += 1
    return n


def strip_var_calls(line):
    """剥掉平衡括号的 var(…) 整段（含 rgba() 回退等嵌套）。"""
    out, i, n = [], 0, len(line)
    while i < n:
        j = line.find("var(", i)
        if j < 0:
            out.append(line[i:])
            break
        out.append(line[i:j])
        depth, k = 1, j + 4
        while k < n and depth:
            if line[k] == "(":
                depth += 1
            elif line[k] == ")":
                depth -= 1
            k += 1
        i = k
    return "".join(out)


def iter_debt_wxss(mp_dir=None):
    """产出 (abs_path, rel_path)：pages/**/*.wxss（demo 整页豁免）+ custom-tab-bar/*.wxss。"""
    mp = os.path.normpath(mp_dir or MINIPROGRAM_DIR)
    pages = os.path.join(mp, "pages")
    for root, _dirs, files in os.walk(pages):
        if os.path.normpath(root) == DEMO_PAGES_DIR or (
                mp_dir and root.rstrip("/").endswith(os.path.join("pages", "demo"))):
            continue
        for fn in files:
            if fn.endswith(".wxss"):
                p = os.path.join(root, fn)
                yield p, _disp(p, REPO_ROOT)
    tabbar = os.path.join(mp, "custom-tab-bar")
    if os.path.isdir(tabbar):
        for fn in sorted(os.listdir(tabbar)):
            if fn.endswith(".wxss"):
                p = os.path.join(tabbar, fn)
                yield p, _disp(p, REPO_ROOT)


def scan_debt(mp_dir=None):
    """实测三维裸值计数 + 近亲色命中（近亲扫**原始行**——死回退形态也算噪音债，须清理或挂账）。"""
    counts = Counter()
    near = Counter()
    for path, rel in iter_debt_wxss(mp_dir):
        with open(path, encoding="utf-8") as f:
            text = f.read()
        stripped = "\n".join(strip_var_calls(l) for l in text.splitlines())
        for metric, rx in METRIC_RES.items():
            counts[metric] += len(rx.findall(stripped))
        for l in stripped.splitlines():
            counts["spacing"] += count_spacing_offladder(l)
        low = text.lower()
        for tok in NEAR_COLORS:
            c = low.count(tok)
            if c:
                near[(rel, tok)] += c
    return counts, near


# ── ⑱ 主题色字面量泄漏守卫 ─────────────────────────────────────────
THEMES_DIR = os.path.join(MINIPROGRAM_DIR, "styles", "themes")
_LIT_VAR_DEF = re.compile(r"(--[\w-]+)\s*:\s*([^;]+);")
_LIT_BLOCK = re.compile(r"(?:page|\.theme-[\w-]+)\s*\{([^{}]*)\}")
_LIT_COLOR = re.compile(r"#[0-9A-Fa-f]{3,8}\b|rgba?\([^)]*\)")
_LIT_DECL = re.compile(r"([-\w]+)\s*:\s*([^;{}]+)")


def _strip_comments_keep_lines(text):
    """剥 /* */ 但保留行号（注释内含 `1.18:1` 半角冒号，会污染声明解析）。"""
    return re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.S)


def rgb_triple(v):
    """色值 → (r,g,b)；非色值返回 None。"""
    s = (v or "").strip().lower()
    m = re.match(r"^#([0-9a-f]{3})$", s)
    if m:
        return tuple(int(c * 2, 16) for c in m.group(1))
    m = re.match(r"^#([0-9a-f]{6})$", s) or re.match(r"^#([0-9a-f]{8})$", s)
    if m:
        h = m.group(1)[:6]
        return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))
    m = re.match(r"^rgba?\(([^)]*)\)$", s)
    if m:
        parts = [p.strip() for p in m.group(1).split(",")]
        if len(parts) >= 3:
            try:
                return tuple(int(float(p)) for p in parts[:3])
            except ValueError:
                return None
    return None


def norm_color(v):
    """色值归一（台账键）：hex→#rrggbb；rgba→rgba(r,g,b,a)，alpha 归一为 float 字符串。"""
    s = (v or "").strip().lower()
    m = re.match(r"^#([0-9a-f]{3})$", s)
    if m:
        return "#" + "".join(c * 2 for c in m.group(1))
    m = re.match(r"^#([0-9a-f]{6})$", s) or re.match(r"^#([0-9a-f]{8})$", s)
    if m:
        return "#" + m.group(1)[:6]
    m = re.match(r"^rgba?\(([^)]*)\)$", s)
    if m:
        parts = [p.strip() for p in m.group(1).split(",")]
        if len(parts) >= 3:
            try:
                r, g, b = (int(float(p)) for p in parts[:3])
            except ValueError:
                return None
            try:
                a = float(parts[3]) if len(parts) > 3 else 1.0
            except ValueError:
                return None
            return f"rgba({r},{g},{b},{a})"
    return None


def iter_theme_literal_wxss(mp_dir=None):
    """⑱ 扫描面：components/** + pages/**（豁免 demo）+ custom-tab-bar/。"""
    mp = os.path.normpath(mp_dir or MINIPROGRAM_DIR)
    for sub in ("components", "pages"):
        base = os.path.join(mp, sub)
        for root, dirs, files in os.walk(base):
            if sub == "pages" and root.rstrip("/").endswith(os.path.join("pages", "demo")):
                dirs[:] = []
                continue
            for fn in sorted(files):
                if fn.endswith(".wxss"):
                    p = os.path.join(root, fn)
                    yield p, _disp(p, REPO_ROOT)
    tabbar = os.path.join(mp, "custom-tab-bar")
    if os.path.isdir(tabbar):
        for fn in sorted(os.listdir(tabbar)):
            if fn.endswith(".wxss"):
                p = os.path.join(tabbar, fn)
                yield p, _disp(p, REPO_ROOT)


def load_variable_theme_tokens(themes_dir=None):
    """{(r,g,b): sorted(token names)}——仅收「跨主题可变」token（取值种数 ≥2）。

    恒值 token（如 `--white` 全主题 #FFFFFF）不入表，否则纯白族命中会淹没信号。
    """
    td = themes_dir or THEMES_DIR
    if not os.path.isdir(td):
        return {}
    per = {}
    for fn in sorted(os.listdir(td)):
        if not fn.endswith(".wxss"):
            continue
        with open(os.path.join(td, fn), encoding="utf-8") as f:
            text = _strip_comments_keep_lines(f.read())
        for m in _LIT_BLOCK.finditer(text):
            scope = m.group(0).split("{")[0].strip()
            for dm in _LIT_VAR_DEF.finditer(m.group(1)):
                per.setdefault(dm.group(1), {})[scope] = dm.group(2).strip()
    triples = {}
    for tok, scopes in per.items():
        vals = {rgb_triple(v) for v in scopes.values() if rgb_triple(v) is not None}
        if len(vals) < 2:
            continue
        for t in vals:
            triples.setdefault(t, set()).add(tok)
    return {k: sorted(v) for k, v in triples.items()}


def scan_theme_literal_hits(mp_dir=None, themes_dir=None):
    """返回 (Counter{(rel, norm_color): n}, dict{(rel, norm_color): [行号]})。"""
    tri2tok = load_variable_theme_tokens(themes_dir)
    hits, detail = Counter(), {}
    if not tri2tok:
        return hits, detail
    for path, rel in iter_theme_literal_wxss(mp_dir):
        with open(path, encoding="utf-8") as f:
            text = _strip_comments_keep_lines(f.read())
        for lineno, raw in enumerate(text.splitlines(), 1):
            bare = strip_var_calls(raw)
            lits = [m.group(0) for m in _LIT_COLOR.finditer(bare)]
            if not lits:
                continue
            for dm in _LIT_DECL.finditer(bare):
                val = dm.group(2)
                for lit in lits:
                    tri = rgb_triple(lit)
                    if tri is None or tri not in tri2tok or lit not in val:
                        continue
                    key = (rel, norm_color(lit))
                    hits[key] += 1
                    detail.setdefault(key, []).append(lineno)
    return hits, detail


def parse_theme_literal_ledger(values):
    """行 `文件::归一化色值::条数::理由` → Counter{(rel, value): n}。"""
    c = Counter()
    for row in values or []:
        parts = [x.strip() for x in str(row).split("::", 3)]
        if len(parts) < 3:
            continue
        try:
            n = int(parts[2])
        except ValueError:
            continue
        c[(parts[0], parts[1].lower())] += n
    return c


def check_theme_literal_leak(design_guards, mp_dir=None, themes_dir=None):
    """⑱ 主检查：返回 probs 列表（空 = 绿）。

    两表分账：ledger＝存量挂账（真债，迁 token 后删行），exempt＝永久误报豁免（形态命中
    但语义不属本规则，如白字压实底／恒暗浮层／调试恒红）。允许量 = ledger + exempt；
    两表条目空转均 FAIL（防僵尸豁免），新增命中一律 FAIL——判据本体不放宽。
    """
    dg = design_guards if isinstance(design_guards, dict) else {}
    node = dg.get("theme_literal_ledger")
    exempt_node = dg.get("theme_literal_exempt")
    if (not isinstance(node, dict) or "values" not in node or
            not isinstance(exempt_node, dict) or "values" not in exempt_node):
        return ["[⑱主题色泄漏] 未能从 canon.d/guards.yaml 读到 design.theme_literal_ledger / "
                "design.theme_literal_exempt——守卫将空转"]
    tri2tok = load_variable_theme_tokens(themes_dir)
    if not tri2tok:
        return ["[⑱主题色泄漏] 未能从 miniprogram/styles/themes 解析出「跨主题可变」色 token——守卫将空转"]
    hits, detail = scan_theme_literal_hits(mp_dir, themes_dir)
    ledger = parse_theme_literal_ledger(node["values"])
    exempt = parse_theme_literal_ledger(exempt_node["values"])
    probs = []
    for (rel, val), n in sorted(hits.items()):
        allowed = ledger.get((rel, val), 0) + exempt.get((rel, val), 0)
        if n > allowed:
            lines = detail.get((rel, val), [])
            where = ",".join(str(x) for x in lines[:6]) + ("…" if len(lines) > 6 else "")
            probs.append(
                f"[⑱主题色泄漏] {rel} 裸值 {val}×{n} > 挂账+豁免 {allowed}（行 {where}）——该值的 RGB 三通道等于某"
                "「跨主题可变」token 的档位取值，异色主题下会不跟随。请改 var(--token)；"
                "确属永久误报须登记 design.theme_literal_exempt 并写明为何不随主题"
            )
    for table_name, table in (("theme_literal_ledger", ledger), ("theme_literal_exempt", exempt)):
        for (rel, val), _n in sorted(table.items()):
            if hits.get((rel, val), 0) == 0:
                probs.append(
                    f"[⑱主题色泄漏] {table_name} 条目空转：{rel} 已无 {val} 命中（整改完成？）"
                    "——请删行并同步 guards 指纹"
                )
    return probs


def parse_value_ratchet(values):
    """行 `metric::baseline` → {metric: int}；非法行/重复 metric 抛 ValueError。"""
    out = {}
    for row in values or []:
        parts = [x.strip() for x in str(row).split("::")]
        if len(parts) < 2 or parts[0] not in ALL_METRICS:
            raise ValueError(f"debt_value_ratchet 行非法（应为 metric::基线，metric∈{sorted(ALL_METRICS)}）: {row!r}")
        if parts[0] in out:
            raise ValueError(f"debt_value_ratchet metric 重复登记: {parts[0]}")
        out[parts[0]] = int(parts[1])
    return out


def parse_near_ledger(values):
    """行 `文件::token[×N]::理由` → Counter{(rel, token): count}（同 ⑫ 口径）。"""
    c = Counter()
    for row in values or []:
        parts = [x.strip() for x in str(row).split("::")]
        if len(parts) < 2:
            continue
        tok, n = parts[1], 1
        m = re.match(r"^(.+?)×(\d+)$", tok)
        if m:
            tok, n = m.group(1), int(m.group(2))
        c[(parts[0], tok.lower())] += n
    return c


def check_design_debt(design_guards, mp_dir=None):
    """⑮ 主检查：返回 probs 列表（空 = 绿）。design_guards = guards.yaml 的 design 节点。"""
    probs = []
    rv = design_guards.get("debt_value_ratchet")
    lv = design_guards.get("debt_near_color_ledger")
    if not isinstance(rv, dict) or "values" not in rv or not isinstance(lv, dict) or "values" not in lv:
        return ["[⑮裸值棘轮] 未能从 canon.d/guards.yaml 读到 design.debt_value_ratchet / debt_near_color_ledger——守卫将空转"]
    try:
        baseline = parse_value_ratchet(rv["values"])
    except (ValueError, TypeError) as e:
        return [f"[⑮裸值棘轮] {e}"]
    missing = sorted(set(METRIC_RES) - set(baseline))
    if missing:
        probs.append(f"[⑮裸值棘轮] 缺 metric 基线登记（禁静默失守）: {missing}")
    counts, near = scan_debt(mp_dir)
    for metric, decl in sorted(baseline.items()):
        real = counts.get(metric, 0)
        if real > decl:
            probs.append(
                f"[⑮裸值棘轮] {metric} 新增：实测 {real} > 基线 {decl}——页面层禁新增裸值，改用 var(--token)；"
                "确属新 token 缺失则先补 _base.wxss 契约再引用"
            )
        elif real < decl:
            probs.append(
                f"[⑮裸值棘轮] {metric} 已下压：实测 {real} < 基线 {decl}——ratchet 只进不退，"
                "请同批把 guards.yaml debt_value_ratchet 基线改到 {real} 并同步 test_guards_ratchet 指纹（改了必见）"
            )
    ledger = parse_near_ledger(lv["values"])
    for (rel, tok), n in sorted(near.items()):
        allowed = ledger.get((rel, tok), 0)
        if n > allowed:
            probs.append(
                f"[⑮裸值棘轮] {rel} 近亲色 {tok}×{n} > 挂账 {allowed}——--danger 族近亲一律改 var(--danger)"
                "（功能性色彩铁律）；确属例外须登记 design.debt_near_color_ledger 并写明理由"
            )
    for (rel, tok), _n in sorted(ledger.items()):
        if near.get((rel, tok), 0) == 0:
            probs.append(
                f"[⑮裸值棘轮] debt_near_color_ledger 条目空转：{rel} 已无 {tok} 命中（整改完成？）"
                "——请删行并同步 guards 指纹"
            )
    return probs


def main():
    from canon_schema import load_guards
    design = load_guards()["design"]
    probs = check_design_debt(design)
    probs += check_theme_literal_leak(design)
    if not probs:
        print("[OK] ⑮ token 裸值棘轮通过（hex/rgba/font_size/spacing 基线一致 + 近亲色台账 ⊆）"
              "；⑱ 主题色字面量泄漏通过（可变 token 反查 ⊆ 挂账）")
        return 0
    print(f"[FAIL] ⑮/⑱ 设计债守卫发现 {len(probs)} 处：")
    for p in probs:
        print("  - " + p)
    return 1


if __name__ == "__main__":
    sys.exit(main())
