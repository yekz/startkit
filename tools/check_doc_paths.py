# -*- coding: utf-8 -*-
"""活文档失活路径棘轮闸：活文档里写死的 `scripts/**` / `tools/**` 路径必须存在。

**为什么建**（2026-10-02 门禁与测试体系效率审计 §5「共同缺口」）：文档/注释里引用的仓库内路径
是否存在**没有任何守卫**——`scripts/docs_lint.py` 只管 `docs/` 内导航与术语一致性，
`--files` 甚至只接受 docs 下文件，于是幽灵引用可以长期存活。实证：
`scripts/test_mp_shard.sh` 随归档批次移到 `scripts/archive/` 后，**12 处引用／6 个文件**无人发现
（效率审计 §5 原记「6 处」＝把引用文件数当成了引用处数）；
`scripts/{reseed,backup,seed-shift}-live.js` 同族问题散布在多篇文档。

**为什么是棘轮而不是零容忍**（老板 2026-10-02 裁 **2 甲**）：朴素口径（扫全部 docs、
不存在即红）实测跑不绿——全仓 438 个 md 命中 **374 个不同失活路径／585 处引用**；
只取活文档仍有 **116 个／152 处**，其中**绝大多数是合法的**（
历史批删掉的测试、示例占位、一次性探针叙述、server 相对写法）。要跑绿得先人工清 116 条，
那不再是「低成本」。⇒ 沿用本仓既有棘轮先例（`canon.d/guards.yaml` coverage ratchet /
`scripts/git-hooks/*-tsc-baseline.txt`）：**存量登记进基线只减不增，新增失活路径当场判红**。

**口径三条（收窄，均为「宁少不误」）**：
  1. 扫描范围＝**活文档**＝`docs/{testing,system,ops,architecture,checklist,data}` ＋ `AGENTS.md`
     ＋ `docs/CHANGE_CHECKLIST-PITFALLS.md`；各目录下的 `archive/` 子树排除（归档冻结区，
     与 `scripts/archive/`、`docs/archive/` 同一纪律）；`docs/方案/**` 整片不入闸
     （历史叙述体，改写等于篡改当时的判断）。
  2. 根前缀只认 **`scripts/` + `tools/`**。`tests/**`、`server/**` 噪声太大：本仓存在
     **server 相对写法**（`tests/run_japa.ts`／`tests/bootstrap.ts` 实为 `server/tests/…`，
     AGENTS.md 就这么写），按仓库根判存活会大面积误红。
  3. 只认**像文件的引用**（末段带扩展名），并跳过含通配/占位（`* ? { } < > …`）与
     `scripts/tmp/`（一次性探针产物，本就不该存在）的串。

用法：
  python tools/check_doc_paths.py                # 全量校验（pytest 闸口口径）
  python tools/check_doc_paths.py --list         # 打印当前全部失活命中（含引用次数）
  python tools/check_doc_paths.py --snapshot     # 用当前命中重写基线（下压后收紧用）
退出码 0=通过 1=有基线外失活路径或基线空转"""
import os
import re
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASELINE = os.path.join(ROOT, "tests", "doc_path_liveness_baseline.txt")

# 活文档面（2 甲裁定口径）；`docs/方案/**` 与各处 `archive/` 子树不入闸
LIVING_DOC_DIRS = (
    "docs/testing",
    "docs/system",
    "docs/ops",
    "docs/architecture",
    "docs/checklist",
    "docs/data",
)
LIVING_DOC_FILES = (
    "AGENTS.md",
    "docs/CHANGE_CHECKLIST-PITFALLS.md",
)

# 被点名的仓库内根前缀（收窄：见模块 docstring 第 2 条）
SCAN_ROOTS = ("scripts/", "tools/")

# 形如 scripts/foo.bar / tools/sub/dir/foo.bar.ts 的引用；**根前缀必须紧跟 `/`**
# （否则 `tools+canon.d` 这类散文会被截成路径），末段带 1-12 位扩展名。
# 前视/后视保证不从 `server/scripts/x.ts`、`docs/scripts/x.md`、`./scripts/x.sh` 里截出子串。
PATH_RE = re.compile(
    r"(?<![\w./@-])((?:" + "|".join(re.escape(r.rstrip("/")) for r in SCAN_ROOTS) + r")"
    r"/[\w@+.-]*(?:/[\w@+.-]+)*\.[A-Za-z][\w]{0,11})(?![\w/-])"
)

# 通配 / 占位 / 省略：不是具体路径，判不得存活
NON_LITERAL_RE = re.compile(r"[*?{}<>\[\]|…]|\.\.\.")
# 一次性探针产物目录：文档里叙述 `scripts/tmp/xxx.js` 属"当时跑过的探针"，非承诺存在
SKIP_PREFIXES = ("scripts/tmp/", "tools/tmp/")


# 「模块.成员」写法剥解时认可的源文件扩展名
_MODULE_EXTS = (".py", ".js", ".ts", ".mjs", ".mts", ".sh")


def _strip_module_member(ref, root):
    """`scripts/lib/stability_common.classify` 是「模块.成员」写法而非路径。

    判据：把末段 `.xxx` 剥掉后，若「前缀 + 某个源文件扩展名」在磁盘上真实存在
    （`scripts/lib/stability_common.py`），则原串是成员引用 ⇒ 归一为该真实文件（活）。
    代价（可接受，口径是「宁少不误」）：某文档真写了 `scripts/foo.bar` 而死路径
    `scripts/foo.py` 恰好存在时会被放过；这类形态本批实测 0 例。
    """
    head, sep, tail = ref.rpartition(".")
    if not sep or not tail:
        return ref
    for ext in _MODULE_EXTS:
        if os.path.exists(os.path.join(root, head + ext)):
            return head + ext
    return ref



def living_doc_paths(root=ROOT):
    """按 2 甲口径枚举活文档（相对路径，排序稳定）。"""
    out = []
    for d in LIVING_DOC_DIRS:
        abs_d = os.path.join(root, d)
        if not os.path.isdir(abs_d):
            continue
        for dirpath, dirnames, filenames in os.walk(abs_d):
            dirnames[:] = sorted(x for x in dirnames if x != "archive")
            for fn in sorted(filenames):
                if not fn.endswith(".md"):
                    continue
                rel = os.path.relpath(os.path.join(dirpath, fn), root).replace(os.sep, "/")
                out.append(rel)
    for f in LIVING_DOC_FILES:
        if os.path.isfile(os.path.join(root, f)):
            out.append(f)
    return sorted(set(out))


def extract_path_refs(text):
    """从一段文档文本抽出「被点名的 scripts/tools 路径」原始候选序列（含重复，未判存活）。"""
    out = []
    for m in PATH_RE.finditer(text):
        p = m.group(1)
        if NON_LITERAL_RE.search(p):
            continue
        if p.startswith(SKIP_PREFIXES):
            continue
        out.append(p)
    return out


def classify_refs(text, root=ROOT):
    """文本 → 失活路径集合（`{路径: 引用次数}`）。`root` 可注入，供守卫用假树验判据。"""
    hits = {}
    for ref in extract_path_refs(text):
        ref = _strip_module_member(ref, root)
        if os.path.exists(os.path.join(root, ref)):
            continue
        hits[ref] = hits.get(ref, 0) + 1
    return hits


def scan(root=ROOT):
    """扫活文档面，返回 (hits, docs)：hits = {失活路径: 引用次数}，docs = 扫描文档数。"""
    hits = {}
    docs = 0
    for rel in living_doc_paths(root):
        try:
            with open(os.path.join(root, rel), encoding="utf-8") as fh:
                text = fh.read()
        except (OSError, UnicodeDecodeError):
            continue
        docs += 1
        for p, n in classify_refs(text, root).items():
            hits[p] = hits.get(p, 0) + n
    return hits, docs


def _parse_baseline_line(ln):
    """基线行 → (路径, 理由)。`#` 起头＝整行注释；行内 ` # 理由` 随条目携带（新增须附理由）。"""
    s = ln.strip()
    if not s or s.startswith("#"):
        return None, ""
    parts = s.split("#", 1)
    return parts[0].strip(), (parts[1].strip() if len(parts) > 1 else "")


def load_baseline(path=BASELINE):
    """基线文件 → 路径集合。行首 `#` 与空行忽略；条目须是 scripts/tools 前缀的字面路径。"""
    if not os.path.isfile(path):
        return set()
    with open(path, encoding="utf-8") as fh:
        return {p for p, _ in (_parse_baseline_line(ln) for ln in fh) if p}


def load_baseline_reasons(path=BASELINE):
    """基线文件 → `{路径: 理由}`（供 --snapshot 保留既有条目的理由，不丢登记口径）。"""
    out = {}
    if not os.path.isfile(path):
        return out
    with open(path, encoding="utf-8") as fh:
        for ln in fh:
            p, reason = _parse_baseline_line(ln)
            if p:
                out[p] = reason
    return out


def violations(hits, baseline, reasons=None):
    """棘轮判定：基线外的新失活路径（增）＋ 基线里已不失活的空转条目（须下压出清）
    ＋ 基线条目缺登记理由（「人工承认欠账」必须可审计）。"""
    v = []
    for p in sorted(set(hits) - baseline):
        v.append("新增失活路径 `%s`（被活文档引用 %d 处）：路径不存在 ⇒ 要么改写为真实路径，"
                 "要么删除该引用；确属有意保留须显式 --snapshot 并附理由" % (p, hits[p]))
    for p in sorted(baseline - set(hits)):
        v.append("基线条目 `%s` 已不在命中里（空转）：棘轮只减不增，请把它从基线删除"
                 "（该路径现已存在或引用已被改写）" % p)
    if reasons is not None:
        for p in sorted(baseline & set(hits)):
            if not reasons.get(p, "").strip():
                v.append("基线条目 `%s` 缺行内理由（`路径 # 理由`）：豁免必须可审计，"
                         "写清为何留着这条死路径" % p)
    return v


def write_baseline(hits, path=BASELINE):
    """以当前命中重写基线；**既有条目的行内理由原样带过来**（登记口径不随重生成丢失）。"""
    old = load_baseline_reasons(path)
    header = (
        "# 活文档失活路径基线（棘轮：只减不增）——由 `python tools/check_doc_paths.py --snapshot` 生成\n"
        "# 判据与口径见 tools/check_doc_paths.py 头部（2026-10-02 老板裁 2 甲）。\n"
        "# 下压姿势：把文档里的死路径改写为真实路径（或删引用），再 --snapshot 重生成。\n"
        "# 新增条目须附理由（行内 ` # 理由`，承认欠账、可审计，无理由由守卫判红）；\n"
        "# 条目空转（路径已复活或引用已改写）同样判红——棘轮只减不增。\n"
    )
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(header)
        for p in sorted(hits):
            reason = old.get(p, "")
            fh.write(p + (" # " + reason if reason else "") + "\n")
    return len(hits)


def main(argv):
    root_only = [a for a in argv if not a.startswith("--")]
    base = os.path.join(root_only[0], "tests", "doc_path_liveness_baseline.txt") if root_only else BASELINE
    if "--snapshot" in argv:
        hits, docs = scan()
        n = write_baseline(hits, base)
        print(f"[SNAPSHOT] 基线写入 {base}：{n} 条（扫描 {docs} 篇活文档）")
        return 0
    hits, docs = scan()
    baseline = load_baseline(base)
    if "--list" in argv:
        print(f"[LIST] 扫描 {docs} 篇活文档，失活命中 {len(hits)} 个不同路径"
              f"／{sum(hits.values())} 处引用（基线在册 {len(baseline)} 条）")
        for p in sorted(hits):
            flag = "基线内" if p in baseline else "★基线外"
            print(f"  {flag}\t{hits[p]}\t{p}")
        return 0
    v = violations(hits, baseline, load_baseline_reasons(base))
    if v:
        print(f"[FAIL] ❌ 活文档失活路径棘轮失守（扫描 {docs} 篇；基线 {len(baseline)} 条，命中 {len(hits)} 条）：")
        for line in v:
            print("  - " + line)
        print("  修法：改写为真实路径（如已归档 ⇒ 指向 scripts/archive/…）或删除引用；"
              "确需保留再 `python tools/check_doc_paths.py --snapshot` 并附理由。")
        return 1
    print(f"[OK] 活文档 scripts/tools 路径无基线外失活（扫描 {docs} 篇，"
          f"存量挂账 {len(set(hits) & baseline)} 条）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
