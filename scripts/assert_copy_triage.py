#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""中文文案断言（OD-12-C）分域分拣表生成器（2026-10-03 · 老板裁「甲·按域分批，先只迁日期类（推荐）」）。

**只读**：不写任何 `.spec.ts`、不连库、不起进程。它只回答两个问题——
① `assert` 里到底有多少枚断言**复制了产品侧中文文案**（＝OD-12-C 的真实施工面），
② 这些枚按**语义域**（日期／金额／状态／错误提示／混合／label 其他）各占多少（＝逐批点杀的分批依据）。
移动代码属后续批次，每批另请示。

## 为什么要重算：上一版那个数是行级正则量出来的
报告 §9.22 曾写「`server/tests/*.spec.ts` 中文文案断言＝222 支／2497 处」。该判据是
`assert\.(equal|equals|includes|match|contains)\([^)]*[一-龥]`，两处系统性失真：
  · `[^)]*` 一遇**嵌套括号**就断在半路 ⇒ 少报被比较侧、把后面的行也拖进来；
  · 它只看「这一行有没有中文」，**不区分中文在哪个实参位**。而 `assert.equal(a, b, '团队不存在')`
    的末位是测试自己写的**说明 prose**——改它零收益（断言不会因为 prose 变英文而更稳）。
`--legacy` 保留同一枚旧正则的现查口，只为让「旧数怎么来的」可复算，不作任何施工依据。

## 三道判据（并列，不取舍）
中文先按**实参位置**分面（位置按 `node:assert` 的正式参数个数判，见 `ARITY`；不是「最后一个实参」）：
  C1 **被比较侧**含中文（前 arity 个）＝候选迁移面；
  C2 **消息位**含中文但形态像期望值（整体裸字面量、无 `${`、无中文标点、≤10 汉字）＝可疑，须人看；
  C3 消息位其余＝测试自己写的说明 prose＝**明确不算 OD-12-C 的活**。
按位置判这一步本身就是订正：`assert.equal(body.message, '团队不存在')` 的中文落在**期望值位**，
按「末位＝消息」的老写法会被整形丢掉＝少报施工面（`--selftest` 里 `copy.spec.ts` 就是这一枚反证）。
C1 还要过第二道闸才算真施工面：
  **判据②（是否重复产品文案）**＝把该中文面值按正则元字符切段（每段 ≥2 汉字），**逐段**都必须在
  app 侧文案语料（`server/app` ＋ `packages/common` ＋ `canon.d` 的字符串／模板静态段，去注释）
  里命中。全段命中＝断言确实抄了产品文案（改成断 code／枚举才有意义）；任一段落空＝测试本地造的
  种子名或自造说明，改了没收益，单列为「本地造词」不计入迁移面。

## 诚实口径（启发式的边界，逐条写出来供人复核）
  · 模板串按**静态段**处理：跨插值的整句会拆成两段分别命中（略偏松）；
  · 含内嵌反引号的模板会让分词器提前收尾（app 侧现查该形极少）；
  · ≥2 汉字短段（如「团队」）可能在语料他处偶然命中（略偏松）；
  · **分域用的是关键词表**（`DATE_RE`／`MONEY_RE`／`STATUS_RE`／`ERR_RE`）＝纯词面启发：
    「响应超时」「今天谁值班」会进日期桶，但它与墙钟无关；反过来说日期桶**偏松不偏紧**——
    桶里人看后可只留真时间敏感的那几枚，桶外不会有漏网的改判据活；
  · 类计数**不钉死**（钉死＝任何一次无关 spec 增删都判红）；判据保真由 `--selftest` 的合成样本负责
    （真形必拦／假形必不误报，见 `tests/test_assert_copy_triage.py`）。

用法：
  python3 scripts/assert_copy_triage.py                  # 三道判据计数＋分桶汇总
  python3 scripts/assert_copy_triage.py --roster         # 分桶名册（markdown，分拣表正文由它生成）
  python3 scripts/assert_copy_triage.py --json PATH      # 机器可读全量（PATH 由调用方负责）
  python3 scripts/assert_copy_triage.py --selftest       # 判据反证（合成语料，不碰真仓）
  python3 scripts/assert_copy_triage.py --methods        # ARITY 名册 ↔ 实仓方法名双向对账
  python3 scripts/assert_copy_triage.py --legacy         # 旧行级正则判据现查（只为复算订正）
"""
import json
import os
import re
import sys
import time
from collections import defaultdict

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SPEC_DIR = os.path.join(REPO, "server", "tests")
CORPUS_ROOTS = ("server/app", "packages/common", "canon.d")

CJK = re.compile(r'[\u4e00-\u9fff]')
CN_PUNCT = re.compile(r'[，。（）：；、！？「」『』…——]')
# 旧判据（§9.22 那枚）——只保留作 `--legacy` 复算口，禁止用作施工依据
LEGACY = re.compile(r"assert\.(?:equal|equals|includes|match|contains)\([^)]*[\u4e00-\u9fff]")
# 各方法的「正式参数个数」（不含尾部 message）＝消息位从第 arity+1 个实参才开始。
# 本表是**名册**：`server/tests` 里出现的方法名必须逐个在册（`unknown_methods()` 双向对账），
# 因为按名判位置一旦漏名，整条判据会退化成「把期望值当 prose 扔掉」＝少报施工面。
# 语义来源＝`node:assert`（实仓 spec 一律 `import assert from 'node:assert/strict'`，现查无 chai 入口）。
ARITY = {
    '': 1, 'ok': 1, 'ifError': 1,
    'fail': 0,  # fail 的全部实参都是消息（prose），没有可比对面
    'equal': 2, 'notEqual': 2, 'deepEqual': 2, 'notDeepEqual': 2,
    'strictEqual': 2, 'notStrictEqual': 2, 'deepStrictEqual': 2, 'notDeepStrictEqual': 2,
    'match': 2, 'doesNotMatch': 2,
    'throws': 2, 'doesNotThrow': 2, 'rejects': 2, 'doesNotReject': 2,
}
METHOD_RE = re.compile(r'\bassert(?:\.([A-Za-z_$][\w$]*))?\s*\(')
TOKEN = re.compile(
    r"//[^\n]*|/\*[\s\S]*?\*/|'(?:[^'\\\n]|\\.)*'|\"(?:[^\"\\\n]|\\.)*\"|`(?:[^`\\]|\\.)*`")
ARG_RE_LITERAL = re.compile(r"(?<![\\\w/])/((?:[^/\\\n]|\\.)+)/[gimsuy]*")
META_SPLIT = re.compile(r"\.\*|\.\+|\\[sSwWdDbB]|\\.|[\[\](){}|.*+?^$\\]|(?:\s)+")

DATE_RE = re.compile(r'\d{4}-\d{1,2}-\d{1,2}|\d{1,2}月\d{1,2}日|今[日天]|明[日天]|昨[日天]|后[日天]|'
                     r'本周|这周|下周|上周|本月|上月|周末|工作日|\d{1,2}[点时]|\d{1,2}分|'
                     r'[上下]午|早上|晚上|凌晨|时长|超时|截止|到期|天数|小时|分钟|号')
MONEY_RE = re.compile(r'元|金额|价钱|价格|单价|总价|折扣|优惠|收费|费用|工资|薪|提成|成本')
STATUS_RE = re.compile(r'已完成|待[处审办提交确认发布核]|进行中|未开始|已取消|已通过|驳回|'
                       r'已?签到|缺卡|请假|加班|休息|休假|生效|作废|草稿|已发|未发|启用|停用|正常|异常')
ERR_RE = re.compile(r'不存在|无权|禁止|不能|不得|必须|失败|错误|无效|超出|不足|重复|校验|仅|应被拦')

# 桶序＝报告与分拣表正文的口径序；`label其他` 兜底（含中文产品文案但四张词表都不沾）
BUCKETS = ["日期", "金额", "状态", "错误提示", "混合", "label其他"]
BUCKET_WHY = {
    "日期": "文案里带日期／时刻词——OD-12-C 与时间基座（OD-12-A）的交叠面，改判据时最可能顺带解决跨零点",
    "金额": "含金额／费用词——多数该改断数值＋币种，而不是断「xx元」这个串",
    "状态": "含状态词（已完成／待处理／请假…）＝最该改断枚举 code 的一类，文案与枚举本就双源",
    "错误提示": "含校验／拦截语义词＝断的是 `Message` 文案；正解是断错误码，文案另设一条 e2e 快照",
    "混合": "同一条文案命中两张以上词表——分桶口径要求先人看，别按任一单桶批量改",
    "label其他": "确系产品文案但不落前四域（列名／按钮／单位…）＝逐颗挑字段，禁机械替换",
}


# ---- 通用件 ----

def strip_comments(text):
    """去注释保行保列（注释字符→空格，换行原样留）——行号必须可信。"""
    out = list(text)
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c in '\'"' or c == '`':
            q = c
            i += 1
            while i < n:
                if text[i] == '\\':
                    i += 2
                    continue
                if text[i] == q:
                    i += 1
                    break
                i += 1
            continue
        if c == '/' and i + 1 < n and text[i + 1] == '/':
            while i < n and text[i] != '\n':
                out[i] = ' '
                i += 1
            continue
        if c == '/' and i + 1 < n and text[i + 1] == '*':
            while i < n and not (text[i] == '*' and i + 1 < n and text[i + 1] == '/'):
                if text[i] != '\n':
                    out[i] = ' '
                i += 1
            i += 2
            continue
        i += 1
    return ''.join(out)


def scan_args(s, open_idx):
    """`s[open_idx]=='('` → `[(arg_text, abs_start, abs_end)]`（顶层逗号切分，深度与字符串态都跟）。

    depth 初值必须是 1（我们已经在这对括号**里面**）——写成 0 会让闭括号先减成 −1、永不归零，
    于是实参一路吞到下一个巧合的括号平衡点，把后续代码里的中文算进本调用（实测把迁移面虚高过一倍）。
    """
    args = []
    depth = 1
    start = open_idx + 1
    i = open_idx + 1
    n = len(s)
    while i < n:
        c = s[i]
        if c in '\'"' or c == '`':
            q = c
            i += 1
            while i < n:
                if s[i] == '\\':
                    i += 2
                    continue
                if s[i] == q:
                    i += 1
                    break
                i += 1
            continue
        if c in '([{':
            depth += 1
        elif c in ')]}':
            depth -= 1
            if depth == 0:
                if s[start:i].strip():
                    args.append((s[start:i], start, i))
                return args
        elif c == ',' and depth == 1:
            args.append((s[start:i], start, i))
            start = i + 1
        i += 1
    return args


def is_bare_literal(t):
    t = t.strip()
    if len(t) < 2 or t[0] not in '\'"`' or t[-1] != t[0]:
        return False
    inner = t[1:-1]
    return not any(ch == t[0] for ch in inner.replace('\\' + t[0], ''))


def split_tokens(text):
    """单趟分词：注释→等长空格（保行），同时抽出含中文的字符串／模板静态段。"""
    out = []
    lits = []
    pos = 0
    for m in TOKEN.finditer(text):
        s, e = m.span()
        tok = m.group(0)
        if tok.startswith('//') or tok.startswith('/*'):
            out.append(text[pos:s])
            out.append(re.sub(r'[^\n]', ' ', tok))
            pos = e
            continue
        q = tok[0]
        body = tok[1:-1] if len(tok) >= 2 and tok[-1] == q else tok[1:]
        segs = re.split(r"\$\{(?:[^{}]|\{[^{}]*\})*\}", body) if q == '`' else [body]
        for seg in segs:
            seg2 = seg.replace('\\' + q, q).replace('\\\\', '\\')
            if CJK.search(seg2):
                lits.append(seg2)
        out.append(text[pos:e])
        pos = e
    out.append(text[pos:])
    return ''.join(out), lits


def literals_of_arg(seg):
    """实参原文 → 含中文的面值（字符串／模板静态段 ＋ 正则字面量体）。"""
    lits = split_tokens(seg)[1]
    for m in ARG_RE_LITERAL.finditer(seg):
        body = m.group(1).replace('\\/', '/')
        if CJK.search(body):
            lits.append(body)
    return lits


def frags_of(lit):
    """断言面值 → 必须逐段命中的中文段（正则元字符处断开，取 ≥2 汉字）。"""
    out = []
    for piece in META_SPLIT.split(lit):
        if not piece:
            continue
        got = ''.join(CJK.findall(piece))
        if len(got) >= 2:
            out.append(got)
    return out


def bucket_of(joined):
    cats = set()
    if DATE_RE.search(joined):
        cats.add('日期')
    if MONEY_RE.search(joined):
        cats.add('金额')
    if STATUS_RE.search(joined):
        cats.add('状态')
    if ERR_RE.search(joined):
        cats.add('错误提示')
    if not cats:
        return 'label其他'
    return '混合' if len(cats) > 1 else next(iter(cats))


def _iter_files(rels):
    for rel in rels:
        p = os.path.join(REPO, *rel.split('/'))
        if os.path.isfile(p):
            yield p
        elif os.path.isdir(p):
            for root, dirs, fs in os.walk(p):
                dirs[:] = [d for d in dirs if d != 'node_modules']
                for fn in sorted(fs):
                    if os.path.splitext(fn)[1] in ('.ts', '.js', '.yaml', '.yml'):
                        yield os.path.join(root, fn)


def build_corpus(verbose=True):
    """app 侧文案语料：中文字符串／模板静态段的**面值集合**（判据②逐段命中用它）。"""
    t0 = time.time()
    parts = []
    nfiles = 0
    for path in _iter_files(CORPUS_ROOTS):
        try:
            with open(path, encoding='utf-8') as fh:
                raw = fh.read()
        except (UnicodeDecodeError, OSError):
            continue
        nfiles += 1
        parts.extend(split_tokens(raw)[1])
    blob = '\n\x01\n'.join(parts)
    exact = set(parts)
    if verbose:
        print("[progress] 语料：%d 支文件 / %d 条中文面值 / %d 字符 / %.1fs"
              % (nfiles, len(parts), len(blob), time.time() - t0), flush=True)
    return blob, exact


def make_hit(blob, exact):
    """逐段命中判据（带 memo——同一面值在一轮里会重复出现，实测省掉一次数量级的扫描）。"""
    memo = {}

    def hit(lit):
        v = lit.strip()
        r = memo.get(v)
        if r is None:
            fs = frags_of(v)
            r = bool(fs) and all((f in exact) or (f in blob) for f in fs)
            memo[v] = r
        return r
    return hit


def _index(text):
    starts = [0]
    for k, ch in enumerate(text):
        if ch == '\n':
            starts.append(k + 1)

    def lineno(pos):
        lo, hi = 0, len(starts) - 1
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if starts[mid] <= pos:
                lo = mid
            else:
                hi = mid - 1
        return lo
    return text.split('\n'), lineno


def analyze(text, hit):
    """一支 spec 的源码（已剥注释）→ 逐枚断言的三判据归档。

    返回 `(c1, c2, c3, local)`：
      c1＝**被比较侧**（前 `arity` 个实参）含中文且逐段命中 app 文案＝迁移面；
      local＝被比较侧有中文但未命中语料（测试本地造词，改了没收益）；
      c2＝**消息位**含中文但形态像期望值（裸字面量、无 `${`、无中文标点、≤10 汉字）＝可疑，须人看；
      c3＝消息位 prose。
    位置按 `ARITY` 判，不按「是不是最后一个实参」判——`assert.equal(a, '团队不存在')` 的中文
    在期望值位上（该形正是 OD-12-C 的主力形），把它当消息丢掉就是少报施工面。
    """
    lines, lineno = _index(text)
    c1, c2, c3, local = [], [], [], []
    for m in METHOD_RE.finditer(text):
        try:
            op = text.index('(', m.start())
        except ValueError:
            continue
        args = scan_args(text, op)
        if not args:
            continue
        arity = ARITY.get(m.group(1) or '', 2)
        for idx, (t, a0, a1) in enumerate(args):
            if not CJK.search(t):
                continue
            ln0 = lineno(a0)
            ln1 = lineno(max(a0, a1 - 1))
            hit_lines = [ln for ln in range(ln0, ln1 + 1) if CJK.search(lines[ln])]
            if not hit_lines:
                continue
            if idx >= arity:
                bare = is_bare_literal(t) and '${' not in t and not CN_PUNCT.search(t) \
                    and len(CJK.findall(t)) <= 10
                for ln in hit_lines:
                    (c2 if bare else c3).append((ln + 1, t.strip()))
                continue
            lits = [x for x in literals_of_arg(text[a0:a1]) if hit(x)]
            joined = ' · '.join(x.strip() for x in lits)
            dst = c1 if lits else local
            for ln in hit_lines:
                dst.append((ln + 1, joined))
    return c1, c2, c3, local


def scan(verbose=True):
    """全量现查（一次调用≈一次冷跑：语料 ~14s ＋ spec ~22s）。"""
    blob, exact = build_corpus(verbose)
    hit = make_hit(blob, exact)
    t0 = time.time()
    files = sorted(f for f in _iter_files([os.path.relpath(SPEC_DIR, REPO)]) if f.endswith('.ts'))
    per_file = defaultdict(lambda: defaultdict(list))
    c1_all, c2_all, c3_all, local_all = [], [], [], []
    for path in files:
        # 分隔符归一为 `/`：per_file 的键既进 `--roster`（分拣表 §6 逐字引用它）也进 `--json`，
        # 不归一则 Windows 产出 `server\tests\x.spec.ts`、POSIX 产出 `server/tests/x.spec.ts`，
        # 同一份文档在两端重生成长成两样（铁律：新增脚本必须双端兼容）。
        rel = os.path.relpath(path, REPO).replace(os.sep, "/")
        with open(path, encoding='utf-8') as fh:
            text = strip_comments(fh.read())
        c1, c2, c3, local = analyze(text, hit)
        c1_all.extend((rel, ln, v) for ln, v in c1)
        c2_all.extend((rel, ln, v) for ln, v in c2)
        c3_all.extend((rel, ln) for ln, _ in c3)
        local_all.extend((rel, ln) for ln, _ in local)
        for ln, v in c1:
            per_file[rel][bucket_of(v)].append((ln, v))
    if verbose:
        print("[progress] 扫完 %d 支 .ts（含非 spec 的 helper／fixture）/ %.1fs"
              % (len(files), time.time() - t0), flush=True)
    return {"spec_files": len(files), "c1": c1_all, "c2": c2_all, "c3": c3_all,
            "local": local_all, "per_file": {k: dict(v) for k, v in per_file.items()}}


def counts(r):
    """三道判据＋分桶的（行, 支）汇总。"""
    def pack(triples):
        return len({(t[0], t[1]) for t in triples}), len({t[0] for t in triples})
    out = {"C1": pack(r["c1"]), "C2": pack(r["c2"]), "C3": pack(r["c3"]), "本地造词": pack(r["local"])}
    b_lines, b_files = defaultdict(set), defaultdict(set)
    for f, buckets in r["per_file"].items():
        for b, items in buckets.items():
            for ln, _v in items:
                b_lines[b].add((f, ln))
                b_files[b].add(f)
    out["_buckets"] = {b: (len(b_lines[b]), len(b_files[b])) for b in b_lines}
    out["_lines"] = sum(len(v) for v in b_lines.values())
    out["_lines_uniq"] = len({fl for v in b_lines.values() for fl in v})
    out["_files"] = len({f for v in b_files.values() for f in v})
    return out


def roster(r):
    """分桶名册（markdown）——分拣表正文的「名册」节由它逐字生成。"""
    c = counts(r)
    print("三道判据现查：C1 被比较侧（＝迁移面）%d 行／%d 支 · C2 消息位可疑 %d 行／%d 支 · "
          "C3 消息位 prose %d 行／%d 支 · 本地造词（不命中 app 文案）%d 行／%d 支"
          % (c["C1"][0], c["C1"][1], c["C2"][0], c["C2"][1], c["C3"][0], c["C3"][1],
             c["本地造词"][0], c["本地造词"][1]))
    print("迁移面合计＝%d 行／%d 支（逐桶相加；同一行落两桶则双计，去重＝%d 行）\n"
          % (c["_lines"], c["_files"], c["_lines_uniq"]))
    b_lines, b_files = defaultdict(set), defaultdict(set)
    for f, buckets in r["per_file"].items():
        for b, items in buckets.items():
            for ln, v in items:
                b_lines[b].add((f, ln))
                b_files[b].add(f)
    order = [b for b in BUCKETS if b in b_lines] + sorted(set(b_lines) - set(BUCKETS))
    for b in order:
        print("\n#### %s（%d 行／%d 支）\n" % (b, len(b_lines[b]), len(b_files[b])))
        print("> %s\n" % BUCKET_WHY.get(b, "（桶名未登记说明＝生成器 BUCKETS 与本函数漂移）"))
        print("| spec | 行数 | 命中的产品文案面值（最多 3 例） |")
        print("|---|---|---|")
        by_file = defaultdict(list)
        for f, ln in sorted(b_lines[b]):
            vals = [v for l2, v in r["per_file"][f].get(b, []) if l2 == ln]
            by_file[f].append((ln, vals[0] if vals else ''))
        for f in sorted(by_file):
            items = by_file[f]
            samples = []
            for _ln, v in sorted(items):
                s = v.strip()
                if s and s not in samples:
                    samples.append(s[:24])
                if len(samples) >= 3:
                    break
            print("| `%s` | %d | %s |" % (f, len(items),
                                          ' ／ '.join('「%s」' % s for s in samples) or '（面值同名行合并）'))


LEGACY_MSG = """旧判据现查（`--legacy`，§9.22 曾用作规模）：判据＝行级正则 `%s`，
逐行匹配 `server/tests/*.spec.ts`（**不剥注释**、按「命中行数」计——当年写作「处」）。
它既不区分中文在哪个实参位，`[^)]*` 又遇嵌套括号即断在半路 ⇒ 只可作量级，禁作施工依据。""" % \
    r"assert\.(equal|equals|includes|match|contains)\([^)]*[一-龥]"


def legacy():
    """旧行级正则口径的现查口——只为让「订正前的那个数」可复算，不作依据。

    刻意与当年同法（逐行匹配原文、计命中行），否则「复算出 2497」这句话本身就成了新的不可复算断言。
    prose 那个数也在这里一并打出：§9.24 与分拣表都声称「旧命中行里绝大多数是消息位 prose」，
    光写结论就成了一枚新的不可复算断言（初稿曾写 3584，本仓任何一条命令都算不出它，已按可复算口径订正）。
    """
    nfiles = 0
    lines = 0
    occurrences = 0
    total = 0
    legacy_lines = set()
    for path in _iter_files([os.path.relpath(SPEC_DIR, REPO)]):
        if not path.endswith('.spec.ts'):
            continue
        total += 1
        with open(path, encoding='utf-8') as fh:
            raw = fh.read()
        m = sum(1 for ln in raw.split('\n') if LEGACY.search(ln))
        if m:
            nfiles += 1
            lines += m
            occurrences += len(LEGACY.findall(raw))
        # 与 `scan()` 的 `rel` 同法归一：下面 `prose` 那一步拿本集合与 `r["c3"]`／`r["c1"]` 求交，
        # 两侧分隔符不同则交集恒空⇒Windows 上 `prose` 静默量成 0（与 scan 侧同批改，禁只改一处）。
        rel = os.path.relpath(path, REPO).replace(os.sep, "/")
        for n, ln in enumerate(raw.split('\n'), 1):
            if LEGACY.search(ln):
                legacy_lines.add((rel, n))
    print(LEGACY_MSG)
    print("现查＝%d 支／命中行 %d（同文的出现处数 %d）／spec 总数 %d" % (nfiles, lines, occurrences, total))
    r = scan(verbose=False)
    c1 = {(f, ln) for f, ln, *_ in r["c1"]}
    c3 = {(f, ln) for f, ln, *_ in r["c3"]}
    prose = len([1 for k in legacy_lines if k in c3 and k not in c1])
    print("其中「中文只在消息位（prose）」＝%d 行＝旧命中行的 %.1f%%（口径＝旧命中行 ∩ 新判据 C3 − C1；"
          "施工面另为 C1 且命中 app 文案，见默认输出）" % (prose, 100.0 * prose / lines))


# ---- 判据反证：真形必拦／假形必不误报（合成语料，不碰真仓） ----

FAKE_CORPUS = {'团队不存在', '仅支持当日打卡', '今日', '值班', '请假', '元', '待审批'}
SAMPLES = [
    # (名, 内容, 期望归档, 期望行集合或 None, 该样本钉住的判据)
    ("prose.spec.ts", "assert.equal(rows.length, 0, '应为空：团队不存在时返回 0 行')\n", 'C3', None,
     "中文在消息位（第 3 实参）且带中文标点＝prose，不得进迁移面（旧行级正则正是把它算进了 2497）"),
    ("shortmsg.spec.ts", "assert.equal(a, b, '待审批')\n", 'C2', None,
     "消息位却长得像期望值（裸字面量／无标点／≤10 汉字）＝可疑，既不判 prose 也不混进迁移面"),
    ("okmsg.spec.ts", "assert.ok(rows.length > 0, '团队不存在')\n", 'C2', None,
     "消息位文本即便逐字等于 app 文案也不算施工面（位置说了算，不因命中语料翻面）"),
    ("copy.spec.ts", "assert.equal(body.message, '团队不存在')\n", 'C1', {1},
     "中文在**期望值位**（`assert.equal` arity=2）＝OD-12-C 主力形；按「末位＝消息」会被整枚漏掉"),
    ("regex.spec.ts", "assert.match(msg, /仅支持当日打卡/)\n", 'C1', {1},
     "正则体也得逮（错误提示的主力形态）"),
    ("throws.spec.ts", "assert.throws(fn, /仅支持当日打卡/, '应拦')\n", 'C1', {1},
     "arity=2 ⇒ 第 2 实参是被比较侧、第 3 才是消息；只该记第 2 实参那一行"),
    ("nested.spec.ts", "assert.equal(deepGet(row, ['团队']), cfg.get('团队不存在'))\n"
     "assert.equal(x.length, 0)\n", 'C1', {1},
     "嵌套括号：depth 初值写 0 时第二行会被吞进本调用（虚高形态的反证）"),
    ("localcoin.spec.ts", "assert.equal(row.name, '玲玲的测试店甲乙丙')\n", 'LOCAL', None,
     "被比较侧有中文但不命中 app 语料＝测试本地造词，改了没收益"),
    ("interp.spec.ts", "assert.equal(body.msg, `今日 值班`)\n", 'C1', {1},
     "静态段逐段命中（`今日`／`值班` 两段都在语料里）"),
    ("comment.spec.ts", "// assert.equal(a, '团队不存在')\nassert.equal(a, 1)\n", 'NONE', None,
     "注释里的断言不算活（strip_comments 失效即虚高）"),
]


def selftest():
    hit = make_hit('\n\x01\n'.join(FAKE_CORPUS), FAKE_CORPUS)
    bad = []
    for name, src, want, want_lines, why in SAMPLES:
        text = strip_comments(src)
        c1, c2, c3, local = analyze(text, hit)
        got = 'NONE'
        if c1:
            got = 'C1'
        elif c2:
            got = 'C2'
        elif c3:
            got = 'C3'
        elif local:
            got = 'LOCAL'
        if want == 'C1':
            ok = bool(c1)
        elif want == 'LOCAL':
            ok = bool(local) and not c1
        else:
            ok = got == want
        if ok and want_lines is not None:
            seen = {ln for bucket in (c1, c2, c3, local) for ln, _v in bucket}
            ok = seen == want_lines
        if not ok:
            bad.append("%s：期望 %s%s，实得 %s lines=%s（%s）" % (
                name, want, '' if want_lines is None else '＋行 %s' % sorted(want_lines), got,
                sorted({ln for b in (c1, c2, c3, local) for ln, _v in b}), why))
    probe = "\n// 注释\nconst a = '团队'\n"
    if len(strip_comments(probe).splitlines()) != len(probe.splitlines()):
        bad.append("strip_comments 改变了行数＝证据行号不可信")
    got_frags = frags_of('/^今日(值班|排班)?$/)')
    if got_frags != ['今日', '值班', '排班']:
        bad.append("frags_of 不再按元字符切段＝判据②的逐段命中形变（实得 %s）" % got_frags)
    if bucket_of('今日待审批 元') != '混合':
        bad.append("bucket_of 多表命中不再判『混合』＝分域会偏")
    if ARITY.get('equal') != 2 or ARITY.get('ok') != 1:
        bad.append("ARITY 形变＝实参位置判据整体失效（equal 应 2／ok 应 1）")
    if bad:
        for b in bad:
            print("FAIL", b)
        raise SystemExit(1)
    print("selftest ok：%d 枚合成样本逐条合期望（C1／C2／C3／本地造词四档＋行号归属＋"
          "行号保真＋切段与分桶反证＋ARITY 形检）。" % len(SAMPLES))


def unknown_methods():
    """名册双向对账：`server/tests` 里出现的 `assert.X` 方法名必须逐个在 `ARITY` 在册。

    漏名＝那条断言按默认 arity=2 判位，实际可能是 1（如 `assert.isArray(x, '中文'）`）⇒
    把消息位误判成被比较侧＝虚高，或反过来少报。判红比猜错好。
    """
    seen = set()
    for path in _iter_files([os.path.relpath(SPEC_DIR, REPO)]):
        if not path.endswith('.ts'):
            continue
        with open(path, encoding='utf-8') as fh:
            text = strip_comments(fh.read())
        for m in METHOD_RE.finditer(text):
            seen.add(m.group(1) or '')
    return sorted(seen - set(ARITY)), sorted(set(ARITY) - seen), len(seen)


def main(argv):
    if '--selftest' in argv:
        return selftest()
    if '--legacy' in argv:
        return legacy()
    if '--methods' in argv:
        extra, missing, n = unknown_methods()
        print("实仓出现 %d 种方法名；ARITY 在册 %d 种" % (n, len(ARITY)))
        print("  未在册（会出现即判红＝位置判据不可信）：%s" % (extra or '无'))
        print("  在册但未出现（可留作保险）：%s" % (missing or '无'))
        if extra:
            raise SystemExit(1)
        return
    r = scan(verbose='--quiet' not in argv)
    if '--roster' in argv:
        return roster(r)
    c = counts(r)
    print("`server/tests` 下 .ts 总数＝%d（`--legacy` 的「spec 总数」只计其中 .spec.ts）" % r['spec_files'])
    for k in ('C1', 'C2', 'C3', '本地造词'):
        print("  %-8s 行=%-5d 支=%d" % (k, c[k][0], c[k][1]))
    print("迁移面（C1 且命中 app 文案）＝%d 行／%d 支（去重行=%d）"
          % (c['_lines'], c['_files'], c['_lines_uniq']))
    for b in sorted(c['_buckets'], key=lambda x: -c['_buckets'][x][0]):
        print("  %-10s 行=%-5d 支=%d" % (b, c['_buckets'][b][0], c['_buckets'][b][1]))
    if '--json' in argv:
        path = argv[argv.index('--json') + 1]
        with open(path, 'w', encoding='utf-8') as fh:
            json.dump({"counts": {k: list(v) for k, v in c.items() if not k.startswith('_')},
                       "buckets": {k: list(v) for k, v in c['_buckets'].items()},
                       "surface": {"lines": c['_lines'], "files": c['_files']},
                       "c1": r['c1'], "per_file": r['per_file']}, fh, ensure_ascii=False, indent=1)
        print("已写 %s" % path)


if __name__ == '__main__':
    main(sys.argv[1:])
