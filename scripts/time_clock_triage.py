#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""时间敏感 spec 的 JS／DB 时钟分拣表生成器（2026-10-03 · 老板裁 Q3 甲「另起一格只做分拣表，不迁码」）。

**只读**：本脚本不写任何 `.spec.ts`、不连库、不起进程——它只回答一个问题：
OD-12-A 的统一入口 `freezeTime()`（`tests/time-freeze.js`，替换 `globalThis.Date`）
**冻得到哪些用例、冻不到哪些、哪些根本不用冻**。移动代码属后续批次，须另批请示。

分拣为什么不能只看「碰没碰 Date」：`server/tests` 里 `Date.now()` 绝大多数是**唯一名生成器**
（`as-owner-${process.pid}-${Date.now()}`、`` `${Date.now()}`.slice(-8) ``），跨零点照样唯一，
不是打烊界假红的根因；DB 侧同理要拆两面——`SET deleted_at = NOW()` 是**写侧时间戳**
（断言只比「有没有值」，不比是哪个值），而 `WHERE ... > NOW() - INTERVAL 1 DAY` 才是
**读侧基准**＝JS 冻结管不到的那一面（该边界已由 `tests/test_time_family.py` 判据 ⑤
用真库 `SELECT NOW()` 反证钉死）。

五类判据（类定义见 `CLASSES`）：
  ① JS 裸墙钟取用（`new Date()` 无参／`Date.now()`）——有参构造是确定值，不算；
  ② 该墙钟（或它的时间名派生变量／函数调用）是否出现在**断言行**＝它成了比对基准；
  ③ 断言行是否含**时间字段**（`*_at`／date／time／日界串…）＝墙钟一漂基准就漂；
  ④ 文件内 SQL 字面量里的 DB 侧时间，再分读侧基准／写侧时间戳；
  ⑤ **第二时钟源**（luxon `DateTime.now()`）＝换全局 `Date` 冻不住它，迁了也白迁。
另有两枚结构标记：`顶层取钟`（import 期即取钟＝冻不到的结构阻塞，箭头 thunk 已排除）
与 `自备时间小工`（体内取裸墙钟的本地函数——因入口换的是全局 `Date`，这类**会**被一起冻住，
列出来是为了让后续批次知道要顺手把它们的入参显式化，别留第二套默认值）。

诚实口径＝正则没有作用域、没有类型，所以：
  · 污点传播只认**时间名**（`now`/`today`/`dayStart`/`ttl`…），不认 `d`/`body` 这类短名——
    实测 `const d = new Date(...)` 之后 `d` 被复用为接口返回值，按名匹配会把
    `assert.equal(d.data.status_logs.length, 2)` 判成墙钟断言（18 枚 T1a 里 14 枚是这个假形）；
    **宁可少报，不报错名单**——迁移清单多一枚 FP 就有人白跑一趟。
  · 类计数**不钉死**（钉死＝任何一次无关的 spec 增删都判红）；判据自身的保真由
    `--selftest` 的合成样本负责（真形必拦／假形必不误报，见 `tests/test_time_family.py`）。

用法：
  python3 scripts/time_clock_triage.py                 # 类计数
  python3 scripts/time_clock_triage.py --roster        # 三张名册（markdown，分拣表正文由它生成）
  python3 scripts/time_clock_triage.py --json scripts/tmp/x.json   # 机器可读全量
  python3 scripts/time_clock_triage.py --selftest      # 判据反证（合成样本，不碰真仓）
"""
import json
import os
import re
import sys
from collections import Counter

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SPEC_DIR = os.path.join(REPO, "server", "tests")

CLASSES = [
    ("T4", "已走统一入口（`freezeTime()`／`withFrozen*(`／`freezeClock(` 在位）"),
    ("T7", "第二时钟源（luxon `DateTime.now()`…）＝现入口冻不住，要先扩设施"),
    ("T3", "两侧都碰（JS 裸墙钟基准＋SQL 里的 DB 侧时间）"),
    ("T1a", "墙钟进断言＋断言含时间字段＝迁移首选（跨零点／打烊界真风险）"),
    ("T1b", "只中一面（墙钟进断言 或 断言含时间字段）＝迁移次选，须人看一行"),
    ("T1c", "墙钟只在定义／写侧行＝低风险，随域捎带迁"),
    ("T2", "只碰 DB 侧时间＝`freezeTime()` 冻不动，要的是 SQL 侧确定性"),
    ("T5", "唯一名／占位用途＝无跨零点风险，不迁"),
    ("T6", "无时钟面＝不迁"),
]
CLASS_DESC = dict(CLASSES)

# ---- 判据 ----
WALL = re.compile(r"(?<![\w.])(?:new\s+Date\s*\(\s*\)|Date\.now\s*\(\s*\))")
# 唯一名／占位：模板串内插、立刻转 36 进制、字符串拼接尾巴
UNIQ = re.compile(r"\$\{\s*(?:process\.pid\s*[+-]?\s*)?Date\.now\s*\(\s*\)\s*\}"
                  r"|Date\.now\s*\(\s*\)\s*\.\s*toString\s*\("
                  r"|Date\.now\s*\(\s*\)\s*\}\s*\.slice")
# 墙钟被当基准用：赋值给变量／取它的字段／参与比较或算式
BASE = re.compile(r"=\s*new\s+Date\s*\(\s*\)|new\s+Date\s*\(\s*\)\s*\."
                  r"|(?:-|>|<|=|\+)\s*Date\.now\s*\(\s*\)|Date\.now\s*\(\s*\)\s*(?:-|>|<|\+)"
                  r"|(?:-|>)\s*new\s+Date\s*\(\s*\)|Math\.abs\s*\(\s*(?:Date\.now|new\s+Date)")
ASSERT_LINE = re.compile(r"\bassert\.\w+|\bAssert\.\w+|\bexpect\s*\(|\bto\.equal"
                         r"|\bdeepEqual|\bstrictEqual|\bthrows")
TIME_TOKEN = re.compile(r"(?i)_at\b|\bdate\b|\btime\b|created|updated|deleted|小时|日期|时间"
                        r"|跨天|打烊|开店|时段|日界|当日|当日已过|ttl|expire")
WRITE_LINE = re.compile(r"(?i)\binsert\b|\bupdate\b|\bdelete\s+from\b|afterEach|teardown|cleanup"
                        r"|created_at|updated_at|deleted_at|\braw\(")
ENTRY = re.compile(r"\bfreeze(?:Time|Clock)\s*\(|\bwithFrozen[A-Za-z]*\s*\(")
# **第二时钟源**：`freezeTime()` 换的是 `globalThis.Date`，而 luxon 的 `DateTime.now()`
# 走自己的 `Settings.now()`——全局 Date 被换掉它照样读真实墙钟。这类用例**迁了也冻不住**，
# 要先扩设施（或改走全局 Date），所以它排在所有「可迁」类之前。
OTHER_CLOCK = re.compile(r"\bDateTime\.now\s*\("
                         # `Date.prototype` 被就地改／`new Date(Date.now())` 之外的隐蔽钟源若将来出现，
                         # 在此追加一行即可（判据字段 `other_clock` 会自动进名册）。
                         )
TIMEISH_NAME = re.compile(r"(?i)now|today|date|day|hour|time|ts|ms|deadline|cutoff|expiry|ttl|stamp")
WALL_ASSIGN = re.compile(r"(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=[^;\n]*"
                         r"(?:new\s+Date\s*\(\s*\)|Date\.now\s*\(\s*\))")
# 箭头 thunk／函数定义行：定义本身不取钟（`const nowISO = () => new Date().toISOString()`）
DEF_LINE = re.compile(r"^(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=\s*(?:async\s*)?"
                      r"(?:\([^)]*\)|[\w$]+)\s*=>|^\s*(?:export\s+)?(?:async\s+)?function\b")

DB_TIME = re.compile(r"(?i)\b(?:NOW\s*\(\s*\)|CURRENT_TIMESTAMP|CURRENT_DATE|CURDATE\s*\("
                     r"|TIMESTAMPDIFF\s*\(|TIMESTAMPADD\s*\(|UNIX_TIMESTAMP\s*\("
                     r"|DATE_FORMAT\s*\(|STR_TO_DATE\s*\(|INTERVAL\b)")
DB_READ = re.compile(r"(?i)\b(?:where|and|having|order\s+by|select|case|on)\b[^;]{0,160}"
                     r"\b(?:NOW\s*\(\s*\)|CURRENT_TIMESTAMP|CURRENT_DATE|CURDATE\s*\(|TIMESTAMPDIFF\s*\("
                     r"|TIMESTAMPADD\s*\(|UNIX_TIMESTAMP\s*\(|DATE_FORMAT\s*\(|STR_TO_DATE\s*\(|INTERVAL\b)")
DB_WRITE = re.compile(r"(?i)set\s+[a-zA-Z_`.\s]{0,80}=\s*(?:NOW\s*\(\s*\)|CURRENT_TIMESTAMP)")
SQLISH = re.compile(r"(?i)\b(?:select|update|insert\s+into|delete\s+from|from|where|set|join|having)\b")
STR_LIT = re.compile(r"'([^'\n]*)'|\"([^\"\n]*)\"|`([^`\n]*)`")

# 建表列默认值（`DEFAULT CURRENT_TIMESTAMP`／`ON UPDATE CURRENT_TIMESTAMP`）＝**写侧**默认时间戳，
# 不是「拿 DB 钟当读侧断言基准」。而 DB_READ 的关键词表里有 `on`，
# `… ON UPDATE CURRENT_TIMESTAMP` 会被它当场逮住—— 现查
# db_read 的：该 spec 全程没有拿 DB 钟比对，却被判 ④「读侧基准」违例（假红）。
# 下面这条只摘「钟源紧跟在 DEFAULT／ON UPDATE 之后」这一种形状：匹配段内**每一枚**钟源都是列默认值
# 才降级，混有真读侧用法（如 `WHERE updated_at > NOW() - INTERVAL 1 DAY`）照样现形。
# 降级不等于无声——该枚仍按 DB_TIME 落进 db_other（它确实碰 DB 侧时间），名册里看得见出处行号。
COL_DEFAULT_CLOCK = re.compile(r"(?i)(?:\bDEFAULT|\bON\s+UPDATE)\s+$")


def db_read_only(s: str) -> bool:
    """SQL 字面量 `s` 里是否存在「非列默认值」形态的 DB 读侧时钟命中。"""
    for m in DB_READ.finditer(s):
        clocks = list(DB_TIME.finditer(m.group(0)))
        if not clocks:
            return True
        if not all(COL_DEFAULT_CLOCK.search(
                s[max(0, m.start() + c.start()) - 16:m.start() + c.start()]) for c in clocks):
            return True
    return False


def strip_comments(text):
    """剥注释但**逐字保行号**（名册里的证据行号必须能直接跳）。"""
    text = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.S)
    # 必须是 `[ \t]*`：`(?m)` 下 `\s` 连换行一起吃，一行注释会吞掉它前面的空行，行号整体前移。
    return re.sub(r"(?m)^[ \t]*//.*$", "", text)


def sql_literals(line):
    """该行内「像 SQL 的」字符串字面量内容——避免把 JS 侧的 `const interval = 5000` 当 DB 时钟面。"""
    out = []
    for m in STR_LIT.finditer(line):
        s = next((g for g in m.groups() if g is not None), "")
        if SQLISH.search(s):
            out.append(s)
    return out


def analyze(rel, text):
    lines = text.splitlines()
    ev = {k: [] for k in ("wall_base", "wall_other", "uniq", "entry", "assert_taint",
                          "write_only", "db_read", "db_write", "db_other",
                          "top_clock", "helper", "other_clock")}
    names = set()
    for ln in lines:
        for m in WALL_ASSIGN.finditer(ln):
            names.add(m.group(1))
    timeish = {n for n in names if TIMEISH_NAME.search(n)}
    for i, ln in enumerate(lines, 1):
        if ENTRY.search(ln):
            ev["entry"].append(i)
        if OTHER_CLOCK.search(ln):
            ev["other_clock"].append(i)
        wall = bool(WALL.search(ln))
        if wall:
            if DEF_LINE.search(ln):
                ev["helper"].append(i)
                if re.match(r"^(?:export\s+)?(?:const|let|var)\s", ln):
                    pass  # 顶层定义的是 thunk＝不取钟
            elif re.match(r"^(?:export\s+)?(?:const|let|var)\s", ln):
                ev["top_clock"].append(i)
            if UNIQ.search(ln):
                ev["uniq"].append(i)
            elif BASE.search(ln):
                ev["wall_base"].append(i)
            else:
                ev["wall_other"].append(i)
        elif DEF_LINE.search(ln):
            pass
        used = wall or any(re.search(r"(?<![\w$])%s\b" % re.escape(n), ln) for n in timeish)
        if used and ASSERT_LINE.search(ln):
            ev["assert_taint"].append(i)
        elif wall and WRITE_LINE.search(ln):
            ev["write_only"].append(i)
        for s in sql_literals(ln):
            if db_read_only(s):
                ev["db_read"].append(i)
                break
            if DB_WRITE.search(s):
                ev["db_write"].append(i)
                break
            if DB_TIME.search(s):
                ev["db_other"].append(i)
                break
    uniq_set = set(ev["uniq"])
    # 顶层唯一名（`const uniq = `${Date.now()}`.slice(-8)`）＝不参与比对基准，
    # 留它进 `top_clock` 会把「import 期取钟＝结构阻塞、冻不到」报成假警报。
    ev["top_clock"] = [i for i in ev["top_clock"] if i not in uniq_set]
    real_wall = (set(ev["wall_base"]) | set(ev["wall_other"])
                 | set(ev["helper"]) | set(ev["top_clock"])) - uniq_set
    js_wall = bool(real_wall)
    db_side = bool(ev["db_read"] or ev["db_write"] or ev["db_other"])
    if ev["entry"]:
        code = "T4"
    elif ev["other_clock"]:
        code = "T7"
    elif js_wall and db_side:
        code = "T3"
    elif js_wall:
        code = "T1a" if (ev["assert_taint"] and _time_assert(lines)) else \
               "T1b" if (ev["assert_taint"] or _time_assert(lines)) else "T1c"
    elif db_side:
        code = "T2"
    elif ev["uniq"]:
        code = "T5"
    else:
        code = "T6"
    return dict(name=rel, cls=code, lines={k: v for k, v in ev.items() if v},
                time_assert=len(_time_assert(lines)))


def _time_assert(lines):
    """断言行里出现时间字段＝该 spec 的比对基准本身含时间语义。"""
    return [i for i, ln in enumerate(lines, 1)
            if ASSERT_LINE.search(ln) and TIME_TOKEN.search(ln)]


def scan(spec_dir=SPEC_DIR):
    rows = []
    for fn in sorted(os.listdir(spec_dir)):
        if not (fn.endswith(".spec.ts") or fn.endswith(".test.ts")):
            continue
        with open(os.path.join(spec_dir, fn), encoding="utf-8") as f:
            raw = f.read()
        text = strip_comments(raw)
        if len(text.splitlines()) != len(raw.splitlines()):
            raise SystemExit("行号错位：%s 剥注释后行数变了，名册行号不可信，拒发。" % fn)
        rows.append(analyze(fn, text))
    return rows


def counts(rows):
    return Counter(r["cls"] for r in rows)


def _fmt(rows, code, show_lines=True):
    out = []
    for r in sorted((x for x in rows if x["cls"] == code), key=lambda x: x["name"]):
        ln = r["lines"]
        ev = []
        for key, tag in (("assert_taint", "墙钟进断言"), ("wall_base", "基准"),
                         ("top_clock", "顶层取钟"), ("other_clock", "第二时钟源"),
                         ("db_read", "DB 读侧"), ("db_write", "DB 写侧"),
                         ("db_other", "DB 其它"), ("entry", "入口")):
            if ln.get(key):
                ev.append("%s@%s" % (tag, ",".join(str(n) for n in ln[key][:4])))
        helpers = len(ln.get("helper", []))
        extra = " 小工 %d 处" % helpers if helpers else ""
        out.append("| `%s` | %s | %s%s |" % (
            r["name"], r["cls"], "；".join(ev) if (show_lines and ev) else "—", extra))
    return out


def roster(rows):
    c = counts(rows)
    print("spec 总数＝%d；类计数＝%s" % (len(rows), "／".join(
        "%s %d" % (k, c.get(k, 0)) for k, _ in CLASSES)))
    # 迁移优先级组：T7 在「可迁」类之前——它不是「先迁哪个」的问题，而是「不扩设施就迁不动」。
    for code in ("T7", "T1a", "T3", "T4"):
        print("\n#### %s（%d）＝%s\n" % (code, c.get(code, 0), CLASS_DESC[code]))
        print("| spec | 类 | 证据（行号） | 备注 |")
        print("|---|---|---|---|")
        for ln in _fmt(rows, code):
            print(ln)
    for code in ("T1b", "T1c"):
        print("\n#### %s（%d）＝%s\n" % (code, c.get(code, 0), CLASS_DESC[code]))
        print("| spec | 类 | 证据（行号） | 备注 |")
        print("|---|---|---|---|")
        for ln in _fmt(rows, code):
            print(ln)
    # T2 与上面几档同构＝表体逐枚列名。首版这里只打了表头加一句「现查 0 枚」的说明，
    # 漏了 `_fmt(rows, "T2")` 的循环：T2 一旦非空（现查首次非空），档标题说 1 枚
    # 而表里 0 条，正是本脚本守卫 ⑦「防静默截断」要逮的形状——零枚分支掩盖了非零分支的缺件。
    print("\n#### T2（%d）＝%s\n" % (c.get("T2", 0), CLASS_DESC["T2"]))
    print("| spec | 类 | 证据（行号） | 备注 |")
    print("|---|---|---|---|")
    for ln in _fmt(rows, "T2"):
        print(ln)
    if not c.get("T2"):
        print("（现查 0 枚：`server/tests` 里没有「只靠 DB 读侧时间做断言基准」的 spec。）")
    for code in ("T5", "T6"):
        names = sorted(r["name"] for r in rows if r["cls"] == code)
        print("\n#### %s（%d）＝%s\n" % (code, len(names), CLASS_DESC[code]))
        print("、".join("`%s`" % n for n in names))


SAMPLES = [
    # (名, 内容, 期望类, 该样本钉住的判据)
    ("t1a.spec.ts", "const now = Date.now()\nassert.equal(row.expires_at, now + 100)\n",
     "T1a", "墙钟进断言＋断言含 `_at`"),
    ("shortname.spec.ts", "assert.equal(d.data.status_logs.length, 2)\nconst x = 1\n",
     "T6", "无墙钟不得进 T1 族（短名污染反证：`d` 不是时间名）"),
    ("uniq.spec.ts", "const uniq = `${Date.now()}`.slice(-8)\nassert.equal(a, 1)\n",
     "T5", "唯一名生成器不算基准、也不算结构阻塞"),
    ("thunk.spec.ts", "const nowISO = () => new Date().toISOString()\n"
     "assert.equal(body.created_at, nowISO())\n", "T1a",
     "箭头 thunk 不判「顶层取钟」，但它被断言调用时必须逮到"),
    ("dbwrite.spec.ts", "await q('UPDATE items SET deleted_at = NOW() WHERE id = ?')\n"
     "assert.ok(row.deleted_at, '归档')\n", "T2",
     "DB 写侧时间戳＝JS 冻不到的那一面，且不得混进读侧基准"),
    ("dbread.spec.ts", "const rows = await q('SELECT * FROM t WHERE created_at > NOW() - INTERVAL 1 DAY')\n"
     "assert.equal(rows.length, 1)\n", "T2",
     "DB 读侧基准必须现形（该枚 freezeTime 冻不动）"),
    ("frozen.spec.ts", "await freezeTime('2026-10-01T00:00:00Z')\nassert.equal(a, 1)\n",
     "T4", "已走统一入口优先于一切"),
    ("luxon.spec.ts", "const now = Date.now()\n"
     "const day = DateTime.now().setZone('Asia/Shanghai')\n"
     "assert.equal(row.window_at, now + day.offset)\n", "T7",
     "第二时钟源优先于 T1 族：入口换的是全局 `Date`，luxon 走自己的 `Settings.now()`，"
     "该枚即便带裸墙钟基准也判不动——要先扩设施"),
    ("plain.spec.ts", "assert.equal(1, 1)\n", "T6", "无时钟面不误报"),
    ("ddlcoldefault.spec.ts",
     "const ddl = '`updated_at` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,'\n"
     "assert.equal(rows.length, 1)\n", "T2",
     "CREATE TABLE 的列默认值＝写侧默认时间戳，不得冒充「DB 读侧断言基准」"
     "（Upsert 跳过用例曾出现的假红形状）；该枚仍须落 db_other 而非 db_read"),
]

# 逐枚样本另钉「证据字段」——只校类名会漏掉两件事：类相同但证据不同、
# 以及判据靠某个字段生效而该字段被改掉后类名仍巧合相等。
SAMPLE_FIELDS = {
    "t1a.spec.ts": {"assert_taint": True},
    "shortname.spec.ts": {"assert_taint": False, "wall_base": False},
    "uniq.spec.ts": {"uniq": True, "top_clock": False, "wall_base": False},
    "thunk.spec.ts": {"helper": True, "top_clock": False, "assert_taint": True},
    "dbwrite.spec.ts": {"db_write": True, "db_read": False},
    "dbread.spec.ts": {"db_read": True},
    "frozen.spec.ts": {"entry": True},
    "luxon.spec.ts": {"other_clock": True, "assert_taint": True},
    "plain.spec.ts": {"uniq": False, "entry": False},
    "ddlcoldefault.spec.ts": {"db_read": False, "db_other": True, "db_write": False},
}


def selftest():
    bad = []
    for name, text, want, why in SAMPLES:
        got = analyze(name, strip_comments(text))
        if got["cls"] != want:
            bad.append("%s：期望 %s，实得 %s（%s）" % (name, want, got["cls"], why))
        for field, should in SAMPLE_FIELDS[name].items():
            present = bool(got["lines"].get(field))
            if present != should:
                bad.append("%s：字段 %s 期望 %s，实得 %s（判据字段漂移）"
                           % (name, field, should, present))
    # 行号保真反证：剥注释前后行数必须逐字相等，否则名册行号全部指错地方
    probe = "\n// 注释\nconst a = new Date()\n"
    if len(strip_comments(probe).splitlines()) != len(probe.splitlines()):
        bad.append("strip_comments 改变了行数＝证据行号不可信")
    if bad:
        for b in bad:
            print("FAIL", b)
        raise SystemExit(1)
    print("selftest ok：%d 枚合成样本逐条合期望（类＋证据字段双校，含行号保真反证）。" % len(SAMPLES))


def main(argv):
    if "--selftest" in argv:
        return selftest()
    if "--json" in argv:
        path = argv[argv.index("--json") + 1]
        with open(path, "w", encoding="utf-8") as f:
            json.dump(scan(), f, ensure_ascii=False, indent=1)
        print("已写 %s" % path)
        return
    rows = scan()
    if "--roster" in argv:
        return roster(rows)
    c = counts(rows)
    print("spec 总数＝%d" % len(rows))
    for code, desc in CLASSES:
        print("%-4s %4d  %s" % (code, c.get(code, 0), desc))


if __name__ == "__main__":
    main(sys.argv[1:])
