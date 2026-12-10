# -*- coding: utf-8 -*-
"""OD-12-B 测试 fixture「本地造店桩」收口棘轮守卫（2026-10-03 批 G1c · 老板裁「G1·测试基座」第三格）。

一句话：`server/tests/` 里 **自己落库造店** 的本地 helper 一律冻结在名册里，新增即红、
迁走也红（须 `--snapshot` 下压）——把审计 OD-12-B「fixture 各写一份 ⇒ 店铺形态一变要改 24 处，
反向抑制结构性重构」拧成机器判据，并把迁移方向钉在既有集中源 `TeamFactory` 上。

为什么不「一律禁止」：一次性把存量全改完＝ 2026-08-11 立 `test_architecture.py` 时就写进铁律的
CR4-016 教训（批量机械替换 250 处、语义一字未变＝修了 0 处）。ratchet 只冻增量。

## 命中口径（两条同时成立才算一颗桩）
  1. **是本地函数**，且函数名含 `Team`（`function seedTeam()`／`const mkTeam = async () =>`
     ／`const team = (name) =>` 三种形态都认）。名字里的 `Team` 只用来**防外层 helper 重复计数**
     ——真正做判定的是第 2 条。
  2. **它自己落库造店**：函数体内出现 `Teams.create(` / `Team.create(`
     / `Teams.query().insert` / `INSERT INTO teams`。
     ⇒ 只转调集中源（`TeamFactory`）的桩 **不算命中**，那正是收口后的目标形态；
     名字像造店桩但体内不写库（纯返回 id／拼参数）也不算。

## 五条判据
  ① 名册双向逐字相等：现查集合（`文件::桩名|体内落库处数`）必须与
     `tests/team_fixture_baseline.txt` **逐字**相等。新增未登＝红；在册却已迁走／处数下压＝也判红
     （跑 `python tests/test_team_fixture_ratchet.py --snapshot` 下压），防基线退化成永久豁免。
  ② 基线自身格式严格：每行 `server/tests/…::名|正整数`、文件真实存在、无重复条目、非空。
     （防空转：重复条目在读取时静默合并，下次 diff 会凭空少一行——见 ARCH-08 同族坑。）
  ③ 行内豁免须**具名＋带理由**：`// fixture-allow: <桩名> # <理由>`（沿用 ARCH-08 既有语法；
     两面零重叠：ARCH-08 只扫 `tests/miniprogram/`，本守卫只扫 `server/tests/`）。
     桩名不匹配、缺 `#` 理由 ⇒ 单独判红（不许把豁免写成静默通道）。现查 0 枚在册。
  ④ 集中源必须在位：`server/tests/factory_helper.ts` 仍导出 `TeamFactory`、
     `server/database/factories/team_factory.ts` 仍定义它——否则棘轮只剩「不许修」没有「往哪修」。
  ⑤ 守卫的守卫（铁律：抓不到违规的守卫比没有守卫更危险）：未登记新桩必拦、
     转调 `TeamFactory` 必放、名不符／体内不写库必放、注释里的 `Teams.create(` 不得算命中、
     表达式体（`=> Teams.create({…})` 无花括号）不得漏报、模板串里的假花括号不得骗过括号配对、
     带花括号的返回类型标注（`): Promise<{…}> {`／`): {…} {`）不得漏报、只有签名没有体的
     声明不得伸手抓下一条语句的体、
     具名带理由的豁免必放、无理由／名不符的豁免必拦。

## 现查（建线时点 2026-10-03，落码当日在同一 tip 上重测）
`server/tests/` 共 **255** 支 spec；命中 **59** 颗本地造店桩，分布在 **59** 支文件（每文件恰好一颗）、
桩名 **16** 种：seedTeam 24／createTeam 11／createOwnerTeam 4／makeTeam 4／
createTeamWithMember 3／mkTeam 3，其余 10 种各 1（`team`／`fixtureTeam`／
`tasksOnFreshTeam`／`makeSecondTeam`／`makeTeamWithItems`／`seedPeerTeam`／
`seedTeamEnv`／`seedTeams`／`createOwnedTeam`／`createTeamWithOwner`）。在册豁免 **0** 枚。

与审计 §7 OD-12 原述「**24** 个 spec 自带 createTeam/seedTeam/makeTeam 本地桩」的差＝口径差：
原述按那三个**桩名**数（本守卫同口径＝24+11+4＝39 颗，仍不符，因为它是整文件级粗算）；
本守卫按**体内自己落库**数，于是把改名副本（`createOwnerTeam` 等 10 种）和
`const team = (n) => Teams.create({…})` 这类无 `function` 关键字的箭头桩一起纳了进来。
⇒ 收口面比审计当时报的更大，逐支迁移另批；本批只把闸门和迁移方向钉住。

**57 → 59 的来历（反向自查抓出的两处静默漏报，勿照抄旧数）**：建线首版取「形参右括号后
第一个 `{`」当体，被 TS 返回类型标注 `): Promise<{ teamId: number; memberId: number }> {`
骗过——`leave_detail_balance.spec.ts:25`／`leave_transaction_rollback.spec.ts:34` 的
`seedTeam` 体内确是自己 `Teams.create` 造店，却因体窗口落在类型字面量里而整颗漏报。
修法见 `_find_body`（两条判据），回归钉在守卫的守卫⑪⑫⑬。
教训＝**只测「多报」不测「漏报」的棘轮，名册少两格照样全绿**；建线名册必须做一次
「按桩名 grep 全仓、逐条对比名册」的漏报侧自查。

本档零 DB、零 npm，只读文本；单次全扫 ~2.7s（判据①③共用一趟解析）。
"""
import os
import re
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _arch_util import ROOT, read_text  # noqa: E402

SCAN_DIR = os.path.join("server", "tests")
BASELINE = os.path.join(ROOT, "tests", "team_fixture_baseline.txt")

# 扫描面扩展名：spec 与本地 helper 都算（`server/tests/` 下只有 spec 与两个非 spec 件）
_EXTS = (".spec.ts", ".test.ts", ".ts", ".js")
_SKIP_DIRS = {"node_modules", ".git", "build", "dist", "__pycache__"}

# 函数名：含 Team（大小写开头的 s 都认）。判定主体是「体内自己落库」，名字只防外层重复计数。
_NAME = r"[A-Za-z0-9_]*[Tt]eam[A-Za-z0-9_]*"
_PAT_FUNC = re.compile(r"\bfunction\s+(" + _NAME + r")\s*\(")
_PAT_ARROW = re.compile(r"\b(?:const|let|var)\s+(" + _NAME + r")\s*=\s*(?:async\s*)?\(")

# 落库造店（只可能出现在真实 SQL/模型调用位置；注释面已被剥掉）
_DB_WRITE = re.compile(
    r"\bTeams?\.create\s*\("
    r"|\bTeams?\.query\s*\(\s*\)\s*\.insert"
    r"|\bTeams?\.queryBuilder\s*\(\s*\)\s*\.insert"
    r"|INSERT\s+INTO\s+teams\b",
    re.I,
)
# 行内豁免：`// fixture-allow: 桩名[, 桩名…] # 理由`
_ALLOW_RE = re.compile(r"fixture-allow:\s*([^\n]*)")

# ── 与 tests/test_architecture.py 同一「注释剥离」哲学：结构面（掩掉注释与串内容）
#    用于取名与括号配对；SQL 面（只掩注释）用于落库判据——串里的 `INSERT INTO teams`
#    正是要抓的东西，掩掉就成了漏报。两面等长、换行位置一致 ⇒ 行号可共用。


def _blank_spans(text):
    """状态机：返回 (注释区间, 字符串内容区间)。"""
    comments, strings = [], []
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c == "/" and i + 1 < n:
            nxt = text[i + 1]
            if nxt == "/":
                j = text.find("\n", i)
                j = n if j < 0 else j
                comments.append((i, j))
                i = j
                continue
            if nxt == "*":
                j = text.find("*/", i + 2)
                end = n if j < 0 else j + 2
                comments.append((i, end))
                i = end
                continue
        if c in "\"'`":
            q = c
            j = i + 1
            closed = False
            while j < n:
                if text[j] == "\\":
                    j += 2
                    continue
                if text[j] == q:
                    closed = True
                    break
                if q != "`" and text[j] == "\n":
                    break  # 未闭合的引号串：只到行尾，别把整文件吞掉
                j += 1
            # 掩掉串「内容」（保留引号本身，便于人读 diag）
            strings.append((i + 1, j if not closed else j))
            i = j + (1 if closed else 0)
            continue
        i += 1
    return comments, strings


def _mask(text, spans):
    out = []
    cursor = 0
    for a, b in spans:
        out.append(text[cursor:a])
        out.append("".join("\n" if ch == "\n" else " " for ch in text[a:b]))
        cursor = b
    out.append(text[cursor:])
    return "".join(out)


def faces(text):
    """→ (structure, sql_face)：见模块头「注释剥离」说明。"""
    comments, strings = _blank_spans(text)
    structure = _mask(text, sorted(comments + strings))
    sql_face = _mask(text, comments)
    return structure, sql_face


def _match_paren(s, open_idx):
    """s[open_idx] == '(' → 返回配对 ')' 下标；不配对返回 None。"""
    depth = 0
    for k in range(open_idx, len(s)):
        ch = s[k]
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return k
    return None


def _match_pair(s, open_idx, o, c):
    depth = 0
    for k in range(open_idx, len(s)):
        if s[k] == o:
            depth += 1
        elif s[k] == c:
            depth -= 1
            if depth == 0:
                return k
    return None


def _expr_end(s, start):
    """表达式体（`=> Teams.create({…})` 无外层花括号）：扫到深度归零后的行尾／分号。"""
    depth = 0
    for k in range(start, len(s)):
        ch = s[k]
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
        elif ch in ";\n" and depth <= 0:
            return k
    return len(s) - 1


def _next_non_space(s, i):
    while i < len(s) and s[i] in " \t\r\n":
        i += 1
    return i if i < len(s) else None


_PREV_BODY_OK = ":<([&,?|"


def _find_body(structure, close):
    """函数声明体的 `{`：跳过**类型位置**的花括号。

    TS 返回类型标注里就带 `{}`，`async function seedTeam(): Promise<{ teamId: number }> {`
    直接取「右括号后第一个 `{」」会拿到 `Promise<{` 那枚 ⇒ 命中窗口挪到类型里、
    体内真实落库语句整段被漏掉（本仓 leave_detail_balance / leave_transaction_rollback
    两支 seedTeam 就是这么静默漏报的，名册因此少 2 条）。判据两条：

    1. 候选 `{` 的前一个非空白字符落在类型语境标记（`:` `<` `(` `[` `&` `,` `?` `|`）
       上 ⇒ 它是类型字面量，跳到配对 `}` 之后继续找；否则即函数体。
    2. 相邻两个候选之间出现 `;` ⇒ 这是「只有签名、没有体」的重载／ambient 声明，
       必须返回 None：不能伸手去抓下一条语句的体，否则把别人的落库处数记到这个名字上。
    """
    i = close + 1
    n = len(structure)
    while True:
        brace = structure.find("{", i, n)
        if brace < 0:
            return None
        if structure.find(";", i, brace) >= 0:
            return None
        prev = _prev_non_space(structure, brace - 1)
        if prev is None or structure[prev] not in _PREV_BODY_OK:
            return brace
        nxt = _match_pair(structure, brace, "{", "}")
        if nxt is None:
            return None
        i = nxt + 1


def _prev_non_space(s, i):
    while i >= 0 and s[i] in " \t\r\n":
        i -= 1
    return i if i >= 0 else None


def _bodies(structure, sql_face, text):
    """找出所有「名字含 Team 的本地函数体」→ [(name, 体内 SQL 面, 声明行)]。"""
    out = []
    for pat, is_arrow in ((_PAT_FUNC, False), (_PAT_ARROW, True)):
        for m in pat.finditer(structure):
            name = m.group(1)
            open_idx = structure.rfind("(", m.start(), m.end())
            close = _match_paren(structure, open_idx)
            if close is None:
                continue
            b = end = None
            if not is_arrow:
                brace = _find_body(structure, close)
                if brace is not None:
                    b, end = brace, _match_pair(structure, brace, "{", "}")
            else:
                # 返回类型标注里可能嵌 `=>`／`{}`，先找深度 0 的那个 `=>`
                arrow = _find_arrow(structure, close)
                if arrow is not None:
                    head = _next_non_space(structure, arrow + 2)
                    if head is not None:
                        b = head
                        end = (_match_pair(structure, head, "{", "}")
                               if structure[head] == "{" else _expr_end(structure, head))
            if b is None or end is None:
                continue
            out.append((name, sql_face[b:end + 1], text[:m.start()].count("\n") + 1))
    return out


def _find_arrow(s, close):
    """从形参右括号之后找**深度 0** 的 `=>`（跳过返回类型标注）。

    收口判据全靠这一步把「箭头函数」和 `const Teams = (await import(…)).default`
    这类同名模型导入分开：越出本语句必须返回 None，否则会把后面的 `=>` 认成自己的，
    进而把导入语句的整段下文当函数体数落库处数。
    """
    depth = 0
    k = close + 1
    n = len(s)
    while k < n:
        ch = s[k]
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            if depth == 0:
                return None  # 已越出本语句
            depth -= 1
        elif depth == 0 and ch in ";":
            return None
        elif depth == 0 and ch == "\n":
            nxt = s[_next_non_space(s, k + 1) or n:]
            if not (nxt.startswith("=>") or nxt.startswith(":")):
                return None
        elif ch == ">" and k > 0 and s[k - 1] == "=" and depth == 0:
            return k - 1
        k += 1
    return None


def _line_allows(raw_lines):
    """逐行解析 fixture-allow → [(行号, 具名集合, 有无理由)]（只看注释原文）。"""
    out = []
    for i, ln in enumerate(raw_lines, 1):
        m = _ALLOW_RE.search(ln)
        if not m:
            continue
        tail = m.group(1)
        named, _, reason = tail.partition("#")
        names = {t.strip() for t in named.split(",") if t.strip()}
        out.append((i, names, bool(reason.strip())))
    return out


def _iter_scan_files(base):
    for dp, dirs, fns in os.walk(base):
        dirs[:] = [d for d in dirs if d not in _SKIP_DIRS]
        for fn in sorted(fns):
            if fn.endswith(_EXTS):
                yield os.path.join(dp, fn)


def _analyze(root=None, scan_dir=SCAN_DIR):
    """一趟扫完，同时产出两样东西（两判据共用同一次解析，免得各走一遍 3s）：

    → (hits, allow_findings)
      hits           = [(rel, 桩名, 体内落库处数, 声明行, 是否被具名带理由豁免)]
      allow_findings = [(rel, 行号, 缺理由?, 点名了本文件不存在的桩的名单)]
    """
    cache = root is None
    root = root or ROOT
    key = (root, scan_dir)
    if cache and key in _CACHE:
        return _CACHE[key]
    base = os.path.join(root, *scan_dir.split(os.sep))
    hits, bad_allows = [], []
    for p in _iter_scan_files(base):
        rel = os.path.relpath(p, root).replace(os.sep, "/")
        text = read_text(p)
        structure, sql_face = faces(text)
        raw_lines = text.splitlines()
        stubs = _bodies(structure, sql_face, text)
        stub_names = {n for n, _b, _l in stubs}
        allows = _line_allows(raw_lines)
        for ln, allowed, has_reason in allows:
            unknown = sorted(a for a in allowed if a not in stub_names)
            if not has_reason or unknown:
                bad_allows.append((rel, ln, not has_reason, unknown))
        for name, body, decl_line in stubs:
            cnt = len(_DB_WRITE.findall(body))
            if not cnt:
                continue
            span = range(decl_line, decl_line + body.count("\n") + 1)
            exempt = any(name in names and has_reason
                         for ln, names, has_reason in allows if ln in span)
            hits.append((rel, name, cnt, decl_line, exempt))
    if cache:
        _CACHE[key] = (hits, bad_allows)
    return hits, bad_allows


_CACHE = {}


def scan_stubs(root=None, scan_dir=SCAN_DIR):
    """现查桩名册（缓存：判据①③共用同一趟解析）。"""
    return _analyze(root, scan_dir)[0]


def allow_findings(root=None, scan_dir=SCAN_DIR):
    return _analyze(root, scan_dir)[1]


def current(hits=None):
    """现查未豁免名册 → {`rel::name`: 处数}。"""
    out = {}
    for rel, name, cnt, _line, exempt in (hits if hits is not None else scan_stubs()):
        if exempt:
            continue
        out["%s::%s" % (rel, name)] = cnt
    return out


def load_baseline(path=BASELINE):
    """基线文件 → {条目: 处数}；缺失返回 None（缺失＋现查非空＝红，见判定①）。"""
    if not os.path.isfile(path):
        return None
    with open(path, encoding="utf-8") as fh:
        raw = fh.read()
    return _parse_baseline(raw)


def _parse_baseline(raw):
    out = {}
    for line in raw.splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        entry, _, cnt = s.partition("|")
        out[entry] = int(cnt) if cnt.isdigit() else -1
    return out


def render_baseline(hits, header):
    body = "".join("%s::%s|%d\n" % (rel, name, cnt)
                   for rel, name, cnt, _l, ex in sorted(hits) if not ex)
    return "\n".join(header) + "\n\n" + body


# ══════════════════════════════════════════════════════════════════════
# ①／② 名册双向逐字相等 + 基线格式
# ══════════════════════════════════════════════════════════════════════

def test_stub_roster_matches_baseline_exactly():
    """OD-12-B 棘轮：本地造店桩名册必须与基线逐字相等（新增未登＝红，已迁走不下压＝也红）。"""
    now = current()
    base = load_baseline()
    assert base is not None, (
        "基线缺失：tests/team_fixture_baseline.txt 不在树里。现查 %d 颗桩无档可管——"
        "跑 `python tests/test_team_fixture_ratchet.py --snapshot` 建线，不许删基线。" % len(now)
    )
    new = sorted(set(now) - set(base))
    stale = sorted(set(base) - set(now))
    changed = sorted(k for k in set(now) & set(base) if now[k] != base[k])
    assert not (new or stale or changed), (
        "OD-12-B 棘轮失守（基线＝只降不升的名册）：\n%s\n%s\n%s\n"
        "新增：改走集中源 `TeamFactory`（`server/tests/factory_helper.ts`）而不是再写一份本地桩；"
        "确需保留（如专测 teams 表自身约束）在该桩体内加 `// fixture-allow: <桩名> # <理由>`。\n"
        "已迁走／处数下压：跑 `python tests/test_team_fixture_ratchet.py --snapshot` 下压基线"
        "（基线留空转条目＝把它变成永久豁免）。"
        % (
            "  · 新增未登记：%s" % (", ".join("%s(%d)" % (k, now[k]) for k in new) or "无"),
            "  · 在册却已不本地造店：%s" % (", ".join(stale) or "无"),
            "  · 在册但体内落库处数变了：%s"
            % (", ".join("%s 基线%d→现查%d" % (k, base[k], now[k]) for k in changed) or "无"),
        )
    )


def test_baseline_is_well_formed():
    """②基线自身须可核对：条目格式严格、文件真实存在、无重复行、非空。"""
    assert os.path.isfile(BASELINE), "基线文件缺失"
    with open(BASELINE, encoding="utf-8") as fh:
        raw = fh.read()
    entries, dup, bad = [], [], []
    for line in raw.splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        if not re.fullmatch(r"server/tests/[A-Za-z0-9_.\-]+::[A-Za-z0-9_]+\|\d+", s):
            bad.append(s)
            continue
        entries.append(s)
    seen = set()
    for e in entries:
        if e in seen:
            dup.append(e)
        seen.add(e)
    missing = [e.split("::")[0] for e in entries
               if not os.path.isfile(os.path.join(ROOT, e.split("::")[0]))]
    if not entries:
        assert not current(), "基线为空但现查仍有本地造店桩——删基线不等于清零"
    assert not bad, "基线条目格式不合（应为 `server/tests/x.spec.ts::桩名|处数`）：%s" % bad
    assert not dup, "基线有重复条目（读取时静默合并，下次 diff 会凭空少一行）：%s" % dup
    assert not missing, "基线引用了不在树里的 spec：%s" % missing


# ══════════════════════════════════════════════════════════════════════
# ③ 行内豁免须具名＋带理由
# ══════════════════════════════════════════════════════════════════════

def test_inline_allows_are_named_and_reasoned():
    """③`fixture-allow` 不许写成静默通道：必须点名本文件的桩函数、必须带 `# 理由`。"""
    bad = allow_findings()
    assert not bad, (
        "fixture-allow 写法不合（具名＋`# 理由` 缺一不可）：\n%s\n"
        "  写法：`// fixture-allow: <本文件的桩函数名> # <为什么必须本地造店>`"
        % "\n".join(
            "  · %s:%d %s" % (rel, ln, "缺 `# 理由`" if missing_reason else "")
            + ("、点名了本文件不存在的造店桩 %s" % unknown if unknown else "")
            for rel, ln, missing_reason, unknown in bad)
    )


# ══════════════════════════════════════════════════════════════════════
# ④ 集中源在位（迁移目标不能凭空消失，否则棘轮只剩「不许修」）
# ══════════════════════════════════════════════════════════════════════

def test_central_team_fixture_source_is_in_place():
    """④集中源：`team_factory.ts` 定义 `TeamFactory`、`factory_helper.ts` 把它转出给 spec 进程。"""
    fac = os.path.join(ROOT, "server", "database", "factories", "team_factory.ts")
    helper = os.path.join(ROOT, "server", "tests", "factory_helper.ts")
    assert os.path.isfile(fac), "集中源 team_factory.ts 不在树里——本地桩无处可迁，别只关闸"
    assert re.search(r"\bexport\s+(?:const|class)\s+TeamFactory\b", read_text(fac)), \
        "team_factory.ts 不再导出 TeamFactory（改名／删除须同步本守卫与基线说明）"
    txt = read_text(helper)
    assert re.search(r"\bTeamFactory\b", txt), \
        "factory_helper.ts 不再转出 TeamFactory——Japa spec 进程用不上 Lucid Factory"


# ══════════════════════════════════════════════════════════════════════
# ⑤ 守卫的守卫
# ══════════════════════════════════════════════════════════════════════

def _probe(tmp_root, src, fn="probe.spec.ts"):
    d = os.path.join(str(tmp_root), *SCAN_DIR.split(os.sep))
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, fn), "w", encoding="utf-8") as fh:
        fh.write(src)
    return scan_stubs(root=str(tmp_root))


_STUB_DIRECT = """
const Teams = (await import('../app/models/Teams.js')).default
async function seedTeam(name: string) {
  return await Teams.create({ name, status: 'active' })
}
"""


def test_guard_catches_unregistered_local_stub(tmp_path):
    """守卫的守卫①：喂一颗体内自己落库的本地桩，必须现查命中（抓不到＝守卫是空壳）。"""
    hits = _probe(tmp_path, _STUB_DIRECT)
    assert [h[1] for h in hits] == ["seedTeam"], "体内自己 Teams.create 的桩未被识别：%s" % (hits,)
    assert hits[0][2] == 1 and not hits[0][4]


def test_guard_passes_stub_delegating_to_factory(tmp_path):
    """守卫的守卫②：转调集中源 TeamFactory 的桩不得算命中——那正是收口后的形态。"""
    hits = _probe(tmp_path, """
import { TeamFactory } from './factory_helper.js'
async function seedTeam(name: string) {
  return await TeamFactory.merge({ name }).create()
}
""")
    assert not hits, "转调 TeamFactory 的桩被误判为本地造店：%s" % (hits,)


def test_guard_passes_team_named_helper_without_write(tmp_path):
    """守卫的守卫③：名字像桩但体内不落库（拼参数／只查）不得算命中。"""
    hits = _probe(tmp_path, """
function teamPayload(name: string) {
  return { name, status: 'active', sort_order: 0 }
}
async function findTeam(id: number) {
  return await Teams.findOrFail(id)
}
""")
    assert not hits, "不落库的 Team 名 helper 被误报：%s" % (hits,)


def test_guard_ignores_team_write_mentioned_in_comment(tmp_path):
    """守卫的守卫④：注释／文档里的 `Teams.create(` 与 `INSERT INTO teams` 不得冒充代码。"""
    hits = _probe(tmp_path, """
/**
 * 历史写法（收口前）：
 *   Teams.create({ name })            ← 本守卫要拦的形态
 *   INSERT INTO teams (...) VALUES …
 */
async function seedTeam(name: string) {
  // 这里刻意不再 Teams.create，改走集中源
  return await TeamFactory.merge({ name }).create()
}
""")
    assert not hits, "注释文字被当成落库代码：%s" % (hits,)


def test_guard_catches_expression_body_stub(tmp_path):
    """守卫的守卫⑤：`const team = (n) => Teams.create({…})` 无花括号体不得漏报。

    实测形状＝`server/tests/box_detail_can_manage.spec.ts:36`。早先按「声明后第一个
    `{`」取体的写法会把它当成体＝那个对象字面量，从而**整颗桩静默漏报**。
    """
    hits = _probe(tmp_path, """
const team = (name: string) => Teams.create({
  name, address: '测试', status: 'active', version: 1,
})
""")
    assert [h[1] for h in hits] == ["team"], "表达式体本地桩漏报：%s" % (hits,)


def test_guard_paren_pairing_survives_braces_in_strings(tmp_path):
    """守卫的守卫⑥：模板串里的假花括号／未闭合引号不得骗过括号配对（掩码面的独立性）。"""
    hits = _probe(tmp_path, """
async function seedTeam(name: string) {
  const payload = `${name}-}{`  // 串里故意放不配对的花括号
  await db.rawQuery("INSERT INTO teams (name) VALUES ('x')")
  return await Teams.create({ name, note: payload })
}
""")
    assert len(hits) == 1, "括号配对被字符串内容带偏：%s" % (hits,)
    assert hits[0][2] == 2, "体内两处落库应计 2（rawQuery INSERT + Teams.create）：%s" % (hits,)
    assert hits[0][3] == 2, "声明行号应为 2：%s" % (hits,)


def test_guard_honours_named_allow_with_reason(tmp_path):
    """守卫的守卫⑦：`// fixture-allow: seedTeam # 理由` 同行具名豁免生效。"""
    hits = _probe(tmp_path, """
async function seedTeam(name: string) {
  // fixture-allow: seedTeam # 本例专测 teams 表自身的 owner_id 约束，须绕过 Factory
  return await Teams.create({ name })
}
""")
    assert hits and hits[0][4], "具名带理由的豁免未生效：%s" % (hits,)
    assert not current(hits), "已豁免的桩仍进了现查名册"
    assert not allow_findings(root=str(tmp_path)), "合规豁免被写法判据误报"


def test_guard_rejects_reasonless_or_misnamed_allow(tmp_path):
    """守卫的守卫⑧：缺理由／点名别名的豁免一律不生效（豁免不是静默通道）。"""
    no_reason = _probe(tmp_path, """
async function seedTeam(n: string) {
  // fixture-allow: seedTeam
  return await Teams.create({ n })
}
""", fn="a.spec.ts")
    wrong_name = _probe(tmp_path, """
async function seedTeam(n: string) {
  // fixture-allow: makeTeam # 点了个不存在的名字
  return await Teams.create({ n })
}
""", fn="b.spec.ts")
    assert not no_reason[0][4], "无理由的豁免被放行"
    assert wrong_name[0][4] is False, "点名不符的豁免被放行"
    findings = {rel: (missing_reason, unknown)
                for rel, _ln, missing_reason, unknown in allow_findings(root=str(tmp_path))}
    assert findings == {
        "server/tests/a.spec.ts": (True, []),           # 缺理由
        "server/tests/b.spec.ts": (False, ["makeTeam"]),  # 点了不存在的名字
    }, "写法判据没抓到这两类不合格豁免：%s" % (findings,)


def test_snapshot_render_roundtrips(tmp_path):
    """守卫的守卫⑨：`--snapshot` 写出的基线必须能被原样读回（下压工具自己不能造假）。"""
    hits = _probe(tmp_path, _STUB_DIRECT)
    text = render_baseline(hits, ["# 头注释", "# 第二行"])
    p = os.path.join(str(tmp_path), "baseline.txt")
    with open(p, "w", encoding="utf-8") as fh:
        fh.write(text)
    assert load_baseline(path=p) == {"server/tests/probe.spec.ts::seedTeam": 1}, \
        "写出→读回不等，--snapshot 下压会静默改名册：\n%s" % text


def test_guard_ignores_model_import_shaped_like_arrow_stub(tmp_path):
    """守卫的守卫⑩：`const Teams = (await import(…)).default` 这类模型导入不得当成桩。

    这是把 ARROW 判据从「= (」收紧到「形参右括号后深度 0 处必须有 =>」的直接原因。
    """
    hits = _probe(tmp_path, """
const Teams = (await import('../app/models/Teams.js')).default
const TeamMembers = (await import('../app/models/TeamMembers.js')).default
""")
    assert not hits, "模型导入被当成造店桩：%s" % (hits,)


def test_guard_catches_stub_with_object_return_type(tmp_path):
    """守卫的守卫⑪：`): Promise<{ … }> {` 这类带花括号的返回类型标注不得把体挪位。

    实测形状＝`server/tests/leave_detail_balance.spec.ts:25`／
    `leave_transaction_rollback.spec.ts:34` 的 `seedTeam`。取「右括号后第一个 `{`」
    会拿到 `Promise<{` 那枚，体窗口只盖住类型字面量 ⇒ 真实落库语句在窗口外、
    **整颗桩静默漏报**（建线首版就漏了这两颗，名册少 2 条）。
    """
    hits = _probe(tmp_path, """
async function seedTeam(): Promise<{ teamId: number; memberId: number }> {
  const s = await Teams.create({ name: '测试店' })
  return { teamId: s.id, memberId: 1 }
}
""")
    assert [h[1] for h in hits] == ["seedTeam"], "带返回类型标注的桩漏报：%s" % (hits,)
    assert hits[0][2] == 1, "落库处数应只数体内那一条：%s" % (hits,)


def test_guard_still_catches_plain_object_return_type_stub(tmp_path):
    """守卫的守卫⑫：裸对象形返回类型 `): { id: number } {` 同样要跳过（不靠 `Promise<>` 外壳）。"""
    hits = _probe(tmp_path, """
async function makeTeam(): { id: number } {
  const r = await db.rawQuery("INSERT INTO teams (name) VALUES ('x')")
  return { id: r[0].id }
}
""")
    assert [h[1] for h in hits] == ["makeTeam"], "裸对象返回类型的桩漏报：%s" % (hits,)
    assert hits[0][2] == 1, "落库处数应只数体内那一条：%s" % (hits,)


def test_guard_ignores_bodyless_team_signature(tmp_path):
    """守卫的守卫⑬：只有签名、没有体的 `…Team…(): T;` 不得伸手抓下一条语句的体。

    跳过类型花括号带来的对偶风险：真漏报修好了，但若不限语句边界，声明式签名会把
    **下一条语句**的体认成自己的，落库处数记错人＝误报。`;` 即语句边界。
    """
    hits = _probe(tmp_path, """
declare function makeTeamForm(name: string): Promise<{ id: number }>;
async function seedOtherShape(x: number) {
  await Teams.create({ name: '这段属于下面的函数' })
}
""")
    assert not hits, "无体签名抓到了别人的体：%s" % (hits,)


# ══════════════════════════════════════════════════════════════════════
# --snapshot 下压（唯一合法的基线写入路径）
# ══════════════════════════════════════════════════════════════════════

_HEADER = (
    "# OD-12-B 测试 fixture「本地造店桩」棘轮基线（2026-10-03 批 G1c）。",
    "# 判据本体：tests/test_team_fixture_ratchet.py（名册双向逐字相等：新增未登＝红、",
    "#   在册却已不本地造＝也红；体例同 tests/japa_assert_shape_baseline.txt）。",
    "# 条目格式：`server/tests/<spec>::<桩函数名>|<体内直连落库处数>`。",
    "# 只降不升：迁移一颗到集中源 TeamFactory（server/tests/factory_helper.ts）后跑",
    "#   `python tests/test_team_fixture_ratchet.py --snapshot` 下压，别把条目留着当豁免。",
    "# 现值：见 tests/test_team_fixture_ratchet.py 模块头「现查」段（建线当日重测）。",
)


def _snapshot():
    hits = scan_stubs()
    with open(BASELINE, "w", encoding="utf-8") as fh:
        fh.write(render_baseline(hits, list(_HEADER)))
    print("[team-fixture-ratchet] 基线下压完成：%d 颗 / %d 处"
          % (len(hits), sum(h[2] for h in hits if not h[4])))


if __name__ == "__main__":
    if "--snapshot" in sys.argv:
        _snapshot()
    else:
        pytest.main([__file__, "-v"])
