# -*- coding: utf-8 -*-
"""展示文案单源守卫：`canon.d/display_names.yaml` 的三条判据（无消费方即无保护，故与生成器同批落地）。

背景：2026-09-25「分类→用途」改名批把整域用户可见文案手写在 `PurposesController.ts`／`validators/purposes.ts` 里，
2026-09-29 项5 把物品名字段 label 改成「物品名」而同槽位校验文案仍写「请输入物品名称」——
文案散在字面量里的直接后果就是「同一字段两套叫法」无人对账，且下一个会话还会再手写第三套。
登记面＝`canon.d/display_names.yaml`，读侧产物由 `tools/gen_display_names.py` 生成。

判据 A（新鲜度，硬闸）：canon ↔ 三份产物（server 读侧／mp 读侧／派生台账）逐字一致。
  生成器幂等，故比对方式＝在内存里重跑渲染、与磁盘现值全等；不等即「改了 canon 没跑 orchestrator」或「手改了生成物」。
判据 B（手写命中，只减不增基线）：已登记的文案仍以**完整字符串字面量**形式内联在业务代码里 = 律禁止的形态。
  存量记在 `INLINE_BASELINE`（文件 → 允许条数）：新文件出现命中、或某文件超基线即 FAIL。
  收编一条（改读 `DISPLAY_NAMES[key]`）就把该文件数字压小，**禁往上加**。
  判据只认「整串等于登记值」的引号字面量／wxml 属性值——避免「物品名」被「物品名称」这类长串误计。
判据 C（退役串，零容忍无豁免）：`retired` 里逐字列出的旧叫法，在活代码面（含测试断言）出现即红。
  退役串是老板已裁的口径，存续＝第二套叫法；测试里断言退役串同样红（改文案必连带改断言，铁律 5.5③）。

用法：
  python tools/check_display_names.py                 # 全量（根 pytest 兜底，即 pre-commit 面）
  python tools/check_display_names.py --files f1 f2   # 增量（只扫给定文件）
  python tools/check_display_names.py --inline-baseline  # 打印 B 判据实测分布（收编后用）
退出码 0=通过 1=FAIL 2=用法/读取错误"""
from __future__ import annotations

import os
import re
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))

import gen_display_names as gen  # noqa: E402  同一份渲染逻辑，禁在此复制判据口径

# B 判据扫描面：业务代码（不含测试——测试断言随文案演进，属 5.5③ 而非「手写文案副本」）
CODE_ROOTS = (
    "server/app",
    os.path.join("miniprogram", "pages"),
    os.path.join("miniprogram", "components"),
    "admin-web/src",
)
CODE_EXTS = {".ts", ".js", ".wxml", ".vue"}
# 生成物自身内联登记值是产物的实现，不是副本
SKIP_PATHS = (
    "server/app/services/lib/display-names.generated.ts",
    "miniprogram/utils/display-names.generated.ts",
    "docs/data/展示名.md",
)
TEST_ROOTS = ("server/tests", "tests/miniprogram", "server/app")

# 字符串字面量：单引号／双引号／反引号，内容不含同行未转义的同类引号
_LITERAL_RE = re.compile(r"""('([^'\\\n]*(?:\\.[^'\\\n]*)*)'|"([^"\\\n]*(?:\\.[^"\\\n]*)*)"|`([^`\\\n]*(?:\\.[^`\\\n]*)*)`)""")
_ATTR_RE = re.compile(r"""[\w-]+="([^"]*)"|[\w-]+='([^']*)'""")

INLINE_BASELINE: dict[str, int] = {
    # 后续登记新槽位时按 `--inline-baseline` 实测重建。
}


def _iter_files(roots):
    for root in roots:
        base = os.path.join(REPO_ROOT, root)
        if not os.path.isdir(base):
            continue
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if d != "node_modules"]
            for name in filenames:
                p = os.path.join(dirpath, name)
                rel = os.path.relpath(p, REPO_ROOT).replace(os.sep, "/")
                if rel in SKIP_PATHS:
                    continue
                if os.path.splitext(name)[1] not in CODE_EXTS:
                    continue
                yield rel


# 单进程内的字面量抽取缓存（第五效率批 ）：判据 B 扫 CODE_ROOTS、判据 C 扫 CODE+TEST，
# 两片交集 ~3400 件文件；原实现对同一份源码把 `_literals` 跑两遍，cProfile 实测 `_literals`
# 占本守卫 tottime 3.671s/4.502s ＝ **82%**。缓存按**文本内容**寻址 ⇒ 源码改一个字节即换 key，
# 结构上不存在「吃了旧解析仍判绿」的陈旧面（台账 §2.3 的「恒绿假守卫」风险被寻址方式堵死）。
# 绕过通路留给守卫自证：`_LITERAL_CACHE_ENABLED = False` 后逐条判据必须与开启时同结论。
_LITERAL_CACHE: dict = {}
_LITERAL_CACHE_ENABLED = True
_LITERAL_CACHE_CAP = 6000  # 键即整份源码，超限即清，防长驻进程把全部源码都留在内存里


def _literals(text):
    """文件内所有「完整字符串字面量 + 属性值」候选（用于整串相等比较）。"""
    out = []
    for m in _LITERAL_RE.finditer(text):
        out.append(m.group(1)[1:-1] if len(m.group(1)) >= 2 else m.group(1))
    for m in _ATTR_RE.finditer(text):
        out.append(m.group(1) if m.group(1) is not None else m.group(2))
    return [s for s in out if s]


def _literals_cached(text):
    if not _LITERAL_CACHE_ENABLED:
        return _literals(text)
    hit = _LITERAL_CACHE.get(text)
    if hit is None:
        if len(_LITERAL_CACHE) >= _LITERAL_CACHE_CAP:
            _LITERAL_CACHE.clear()
        hit = _literals(text)
        _LITERAL_CACHE[text] = hit
    return hit


def _read_source(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except (OSError, UnicodeDecodeError):
        return None


def scan_inline(rel, entries):
    """B 判据：返回该文件内联手写的已登记文案命中列表（按 key）。"""
    by_value = {}
    for e in entries:
        by_value.setdefault(e["zh"], []).append(e["key"])
    text = _read_source(os.path.join(REPO_ROOT, rel))
    if text is None:
        return []
    hits = []
    for lit in _literals_cached(text):
        for key in by_value.get(lit, ()):
            hits.append(key)
    return hits


def scan_retired(rel, entries):
    """C 判据：返回该文件出现的退役串（逐字整串相等，含注释与断言）。"""
    retired = {}
    for e in entries:
        for r in e["retired"]:
            retired[r] = e["key"]
    if not retired:
        return []
    text = _read_source(os.path.join(REPO_ROOT, rel))
    if text is None:
        return []
    lits = _literals_cached(text)
    hits = []
    for lit in lits:
        key = retired.get(lit)
        if key:
            hits.append((key, lit))
    # 无引号的内联出现（如 wxml 文本节点、注释里的裸串）同样算第二套叫法存活。
    # `litset` 外提一次（原实现在别名循环里逐次重算 `_literals(text)`：命中别名数 × 文件数 的
    litset = set(lits)
    for s, key in retired.items():
        if s in text and s not in litset:
            hits.append((key, s))
    return hits


def check_freshness(entries):
    """A 判据：磁盘产物 vs 内存重渲染。返回漂移文件列表。"""
    drift = []
    expected = {
        rel: gen.render_ts(entries, os.path.basename(rel))
        for rel in (SKIP_PATHS[0], SKIP_PATHS[1])
    }
    expected[SKIP_PATHS[2]] = gen.render_doc(entries)
    for rel, content in expected.items():
        path = os.path.join(REPO_ROOT, rel)
        try:
            with open(path, encoding="utf-8") as f:
                now = f.read()
        except FileNotFoundError:
            drift.append(f"{rel}：产物不存在（跑 python tools/canon_orchestrator.py --all 或 python tools/gen_display_names.py）")
            continue
        if now != content:
            drift.append(f"{rel}：与 canon.d/display_names.yaml 现值不一致（生成物陈旧或被手改）")
    return drift


def measure_inline(entries):
    dist = {}
    for rel in _iter_files(CODE_ROOTS):
        n = len(scan_inline(rel, entries))
        if n:
            dist[rel] = n
    return dist


def scan_issues(rel, entries):
    """单文件增量判据（B + C），返回问题描述列表。"""
    return [f"{rel}: 内联手写已登记文案 '{k}'" for k in scan_inline(rel, entries)] + [
        f"{rel}: 出现退役叫法 '{v}'（槽位 {k}，须改现行文案）" for k, v in scan_retired(rel, entries)
    ]


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    entries = gen.load_entries()

    if "--inline-baseline" in argv:
        dist = measure_inline(entries)
        total = sum(dist.values())
        for rel, n in sorted(dist.items(), key=lambda kv: (-kv[1], kv[0])):
            print(f"{n:>3}  {rel}  (基线 {INLINE_BASELINE.get(rel, 0)})")
        print(f"合计 {total} 处 / 基线合计 {sum(INLINE_BASELINE.values())}；文件数 {len(dist)}")
        return 0

    issues = check_freshness(entries)

    retired_all = [r for e in entries for r in e["retired"]]
    for rel in _iter_files(tuple(dict.fromkeys(CODE_ROOTS + TEST_ROOTS))):
        for k, v in scan_retired(rel, entries):
            issues.append(f"{rel}: 退役叫法 '{v}'（槽位 {k}）零容忍违规")

    if "--files" in argv:
        given = argv[argv.index("--files") + 1:]
        for rel in given:
            rel = rel.replace(os.sep, "/")
            if rel in SKIP_PATHS or not os.path.splitext(rel)[1] in CODE_EXTS:
                continue
            for r in scan_issues(rel, entries):
                issues.append(r)
    else:
        dist = measure_inline(entries)
        for rel, n in sorted(dist.items()):
            allowed = INLINE_BASELINE.get(rel, 0)
            if n > allowed:
                issues.append(
                    f"{rel}: 内联手写已登记文案 {n} 处 > 基线 {allowed}"
                    f"（新增手写文案＝律禁止；改读 display-names.generated.ts 的 DISPLAY_NAMES[key]，或把已登记的串从代码里删掉）"
                )
        for rel, n in INLINE_BASELINE.items():
            if n > dist.get(rel, 0):
                issues.append(
                    f"{rel}: 基线 {n} > 实测 {dist.get(rel, 0)}——收编后须把 INLINE_BASELINE 压到实测值（棘轮只进不退）"
                )

    if issues:
        print("❌ 展示文案单源守卫 FAIL：")
        for i in issues:
            print(f"   · {i}")
        print(f"（登记面 canon.d/display_names.yaml 共 {len(entries)} 条，退役串 {len(retired_all)} 条；判据见本脚本头注）")
        return 1
    print(f"✅ 展示文案单源守卫通过（登记 {len(entries)} 条，产物三份新鲜，内联命中未越基线）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
