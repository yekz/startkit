#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""G-TC 可控时钟守卫（同域合一档：设施防线 + 分拣器判据保真）。

本档两腿守同一件事的两面——「后端与小程序轨的测试时钟只有一个受控入口」，故并档：
G-TC 腿钉**入口与语义**（设施本体、转出层、冻结调用面、运行时真跑），
G-TC2 腿钉**分拣表的可信度**（`scripts/time_clock_triage.py` 的分类判据本身）。
并档不改任何一条判据的实现与断言强度。

═════════════════════════════════════════════════════════════════════
段 A｜G-TC：测试用可控时钟（OD-12-A／批 G1b，2026-10-03）的四处防线
═════════════════════════════════════════════════════════════════════
背景（docs/方案/2026-09-19-后端技术债务专项审计报告-第四期.md §7 OD-12 ＋ §9.16）：
`server/tests` 里时间敏感的用例此前各写各的墙钟，跨零点／打烊界必红（PITFALLS 已实证两例，
设施 `tests/time-freeze.js` 就是为它们补的）。设施能用不等于口径成立——真正要防的是四件事：

  ① **单点改写**（两档，禁一律放宽）：
     · ①a 替换**整个** `globalThis.Date`——绝对判据，全仓只许 `tests/time-freeze.js` 一处。
       第二份时钟补丁一旦出现，两处的「冻结」语义会互相覆盖，而判据只盯得住一处。
     · ①b 只覆写 `Date.now`——虚拟定时器类用例（自己排程 setTimeout＋步进假钟）需要这种形态，
       设施给不了；所以不退化成「允许」，而是**具名在册＋双向对账**：多一处红，在册那处不再覆写
       也红（陈旧名册比没判据更坏）。现查唯一一处＝`tests/miniprogram/component-behavior.test.js`。
  ② **入口统一**：`server/tests` 里只许 `helpers.ts` 转出设施（§C4），spec 一律
     `from './helpers.js'`；直接 import 设施＝入口又分叉一次（本轮迁移的 `task_remind.spec.ts`
     就是历史分叉的那一枚，基线现查＝0 枚）。
  ③ **成对还原**：Japa 是**单进程跑全部 spec**，裸 `freezeTime(`／`freezeClock(` 若没挂
     `teardown(` 或 `try/finally` 还原，就把后面所有用例的时钟一起带走——那种污染会以
     「别人随机红」的形态出现在别的会话里，本机几乎无法归因。`withFrozen*(` 自带 finally，
     不受此限；基座文件里的函数定义也不参与（只看 `*.spec.*`／`*.test.*`）。
  ④ **禁无参冻结**：`freezeTime()` 冻到「真实 now」＝没冻，跨零点炸弹照旧；设施里已 fail-fast，
     这里再钉一层静态面（防止有人把校验改回去）。
     ①—④ 都先剥注释再判——本轮实测：不剥的话，设施头与 §C4 里「freezeTime() 无参＝没冻」
     这类说明文字自己就会被 ④ 抓成违规（注释不是调用面，抓它会逼人删文档来变绿）。

另有两条「不能只靠注释」的：
  ⑤ **边界反证在位**：DB 侧 `NOW()`／`CURRENT_TIMESTAMP` 不受 JS 冻结影响——设施头、helpers §C4
     必须写明，且 `freeze_time.spec.ts` 必须留着一枚真库 `SELECT NOW()` 反证；三处任一被删＝红。
  ⑥ **运行时语义真跑**（不只读文本）：用 `require_node()` 直接跑设施，逐项验冻结／透传／
     `instanceof`／嵌套拒／无参拒／异常路径还原。取不到 node 解释器＝红（禁静默 skip）。

═════════════════════════════════════════════════════════════════════
段 B｜G-TC2：时间敏感 spec 的 JS／DB 时钟分拣器（2026-10-03·老板裁 Q3 甲「另起一格只做分拣表，不迁码」）
═════════════════════════════════════════════════════════════════════
上游：分拣表由 `scripts/time_clock_triage.py --roster` 现查产出（markdown 名册＝该脚本正文），
是 OD-12-A 统一入口（`tests/time-freeze.js`，判据面在本档段 A）的**下一步输入**。
本头不迁一行代码，所以守卫校的不是「迁了多少」，而是**判据本身可不可信**——一张会静默失真的名册
比没有名册更坏（后面的人照着它跑一趟才发现判据不成立）。

十一枚判据，分三组：
  A 判据保真（1—2）：合成样本反证在位＋真仓跑得通且类名全在册。
  B 表里那四条「现查要点」必须是**判据在持续执法**，不是当初手看一遍的实绩（3—7）：
     ③ 顶层取钟恒零（import 期取钟＝冻结的结构性阻塞，出现即红）；
     ④ 拿 DB `NOW()` 做读侧基准只许出现在边界反证那一档（`freeze_time.spec.ts`，且它必须在 T4）；
     ⑤ 第二时钟源（luxon）具名在册＋**双向对账**（多一处红，在册那处不再用也红——沿用
        本档段 A ①b 的体例，陈旧名册比没判据更坏）；
     ⑥ 唯一名行不得同时充当基准／顶层标记（`analyze()` 里 `uniq_set` 那次减法一失效即现形）；
     ⑦ 名册输出的行数与计数逐字相合（防静默截断／防某档表头丢失）。
  C 交付物与只读性（8—11）：分拣链零写盘原语（按 AST 证，不靠 mtime——对端会话同时写 spec 会撞假红）；
     独立口径交叉验证「须迁类在磁盘上真有钟源」；两条判据被摘掉必须判红（不是靠「类名恰好相等」蒙过去）；
     剥注释行数保真＝名册行号可信。

**类计数不钉死**（钉死＝任何一次无关的 spec 增删都判红，见分拣表 §7-3）；本守卫只钉
「方向为紧」的不变量与判据自身的保真。改动判据请同步跑：
`python -m pytest tests/test_time_family.py -q`。
"""
import ast
import contextlib
import functools
import importlib.util
import io
import json
import os
import re
import subprocess
import sys
from pathlib import Path

from _node_util import require_node

ROOT = Path(__file__).resolve().parents[1]
FACILITY = ROOT / "tests" / "time-freeze.js"
HELPERS = ROOT / "server" / "tests" / "helpers.ts"
PROOF_SPEC = ROOT / "server" / "tests" / "freeze_time.spec.ts"
SERVER_TESTS = ROOT / "server" / "tests"
MP_HARNESS = ROOT / "tests" / "miniprogram" / "harness.js"
SERVER_CLOCK_PRELOAD = ROOT / "server" / "tests" / "server-clock-preload.cjs"
SERVER_PKG = ROOT / "server" / "package.json"
BOOTSTRAP = ROOT / "server" / "tests" / "bootstrap.ts"

# 段 B 的分拣器本体（importlib 直读，不经 sys.path）
GEN = ROOT / "scripts" / "time_clock_triage.py"
_SPEC = importlib.util.spec_from_file_location("time_clock_triage", GEN)
tri = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(tri)

ROWS = tri.scan()
BY_NAME = {r["name"]: r for r in ROWS}

SCAN_SUFFIXES = {".ts", ".js", ".mjs", ".cjs"}
SKIP_DIRS = {"node_modules", ".git", "tmp", "dist", "build", ".venv", "__pycache__", "coverage"}

# ① 分两档，禁「一律放宽」：
#   ①·a 换掉**整个** Date 构造器——绝对判据，全仓只许设施本体一处。
_DATE_CTOR_ASSIGN_RE = re.compile(r"(?:globalThis|global)\.Date\s*=[^=]")
#   ①·b 只覆写 `Date.now`——虚拟定时器类用例（步进假钟＋自己排程的 setTimeout）需要这种形态，
#        设施给不了；因此不退化成「允许」，而是**具名在册**＋双向对账：多一处＝红，
#        在册那处不再覆写＝红（陈旧名册比没判据更坏，会让人以为这条线还在执法）。
_DATE_NOW_OVERRIDE_RE = re.compile(r"(?<![\w.])Date\.now\s*=[^=]")
_DATE_NOW_ROSTER = {"tests/miniprogram/component-behavior.test.js"}  # aiWait 分档虚拟时钟（现查唯一一处）
# ② 直连设施的 import（helpers.ts 是唯一合法 TS 转出层；小程序轨走 harness 的 require 转出）
_DIRECT_IMPORT_RE = re.compile(r"""from\s+['"][^'"]*tests/time-freeze(?:\.js)?['"]""")
# ②b 设施的 **require 形态**转出点（批 U3 甲：跨进程时钟旋钮给 server 子进程用预载件）：
#     不退化成「require 一律放行」——具名在册＋双向对账，多一处＝入口分叉，少一处＝该轨时钟失控。
_FACILITY_REQUIRE_RE = re.compile(r"""require\(\s*['"][^'"]*time-freeze(?:\.js)?['"]\s*\)""")
_REQUIRE_ROSTER = {"tests/miniprogram/harness.js", "server/tests/server-clock-preload.cjs"}
# ③ 冻结调用面与还原面（`export function freezeTime(` 是定义，不是调用面）
_BARE_FREEZE_RE = re.compile(r"(?<!function )\b(?:freezeTime|freezeClock)\s*\(")
_WITH_FREEZE_RE = re.compile(r"\b(?:withFrozenTime|withFrozenClock)\s*\(")
_RETEAM_RE = re.compile(r"\b(?:restoreFrozenTime|restoreClock)\s*\(|\.\s*restore\s*\(")
# 成对还原的两种合法形态：Japa 的 each.teardown 钩子，或 try/finally 兜底
_PAIR_FORM_RE = re.compile(r"\bteardown\s*\(|\bfinally\b")
# ④ 无参冻结
_NOARG_FREEZE_RE = re.compile(r"\b(?:freezeTime|freezeClock)\s*\(\s*\)|\bwithFrozen(?:Time|Clock)\s*\(\s*[,)]")

_RELATIVE_SCAN_ROOTS = (ROOT / "server", ROOT / "tests", ROOT / "scripts", ROOT / "packages")
# ③ 只看调用面所在的测试文件（基座文件里的函数定义不参与）
_CALLSITE_PAT = re.compile(r"\.(spec|test)\.(ts|js|mjs|cjs)$")

# 段 B 的独立口径（不经生成器的判据）：裸墙钟／第二时钟源在磁盘上的存在性
RAW_WALL = re.compile(r"new\s+Date\s*\(\s*\)|Date\.now\s*\(\s*\)")
RAW_OTHER = re.compile(r"DateTime\.now\s*\(")
# 须迁类（表里 §5 的 1／2／3 批）——这些档的成立前提是「磁盘上确实有钟源」
MIGRATE_CLASSES = {"T1a", "T1b", "T1c", "T3", "T7"}
DB_READ_ALLOWED = {"freeze_time.spec.ts"}
# 第二时钟源在册面＝**零枚**（「甲·两处 `DateTime.now()` 改走全局 `Date`」）。


def _scannable_files():
    """os.walk 就地剪枝（第七批甲）：命中 SKIP_DIRS 的目录在下钻前就从 dirnames 摘除。

    旧式 `base.rglob("*")` 先把整棵树**物化**再逐项过滤——本档四个根里有 server/（含
    node_modules）与 scripts/（含 pytest 自己的夹具根 scripts/tmp/pytest-tmp，2026-10-11 现查
    19,171 条目），剪枝后置＝剪掉的只是判定结果，遍历与 stat 一分没省：现查单次扫描
    977ms → 15ms，面 1,664 文件集合等价（取证数字见效率审计台账 §十六 甲·二）。
    剪枝仍按「仓库根以下」的段判，禁按绝对段判：SKIP_DIRS 含 "tmp"，而本仓 worktree
    纪律位＝scripts/tmp/<name>（见 AGENTS.md「假红判定纪律」），按绝对段判会让整棵树
    被吃掉 ⇒ 现查恒空、名册反向判红（2026-10-06 实测于 rawsplit-wt）。
    base 自身也过一遍（旧式由 `p.relative_to(ROOT).parts` 连带首段命中，换 os.walk 后
    base 不进判定，故在此显式补回，防日后把 `scripts/dist` 之类的目录写进扫描根）。
    顺序不是契约：本函数旧实现本就吐 rglob（＝文件系统）序，六个消费判据一律 `sorted(...)`
    收口，故本处同样不排序、也不承诺 walk 序。
    """
    for base in _RELATIVE_SCAN_ROOTS:
        if not base.is_dir():
            continue
        if SKIP_DIRS & set(base.relative_to(ROOT).parts):
            continue
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
            for name in filenames:
                p = Path(dirpath) / name
                if p.suffix in SCAN_SUFFIXES and p.is_file():
                    yield p


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def _strip_comments(text: str) -> str:
    """整行 `//`／`*` 注释与行尾 `//` 段置空（保留行数）。

    不做这件事的话，判据会去读文档——本文件迁移时实测：helpers §C4 与设施头注释里
    那些「freezeTime() 无参＝没冻」的说明文字，本身就会被 ④ 抓成违规。
    """
    out = []
    for line in text.split("\n"):
        s = line.lstrip()
        if s.startswith("//") or s.startswith("*") or s.startswith("/*"):
            out.append("")
            continue
        cut = line.find(" // ")
        out.append(line[:cut] if cut > 0 else line)
    return "\n".join(out)


def _date_ctor_violations(pairs):
    """①·a：除设施本体之外任何文件替换整个 Date 构造器＝判红。"""
    # 位点名用 POSIX 形（与 _repo_pairs 的 as_posix 同一口径）；写 os.path.join 在
    # Windows 上会得到 "tests\\time-freeze.js"，反而把设施本体判成第二份补丁。
    return sorted(name for name, text in pairs if _DATE_CTOR_ASSIGN_RE.search(text)
                  and not name.endswith("tests/time-freeze.js"))


def _date_now_roster(pairs):
    """①·b：`Date.now` 覆写面与具名在册双向对账（现查⊆名册 且 名册⊆现查）。"""
    found = sorted(name for name, text in pairs if _DATE_NOW_OVERRIDE_RE.search(text))
    return found, sorted(set(found) - _DATE_NOW_ROSTER), sorted(_DATE_NOW_ROSTER - set(found))


def _date_now_override_hit(text: str) -> bool:
    return bool(_DATE_NOW_OVERRIDE_RE.search(text))


def _direct_import_violations(pairs):
    """②：TS 侧除 helpers.ts 之外直连设施＝入口分叉。"""
    return sorted(name for name, text in pairs
                  if _DIRECT_IMPORT_RE.search(text) and os.path.basename(name) != "helpers.ts")


def _pairing_violations(pairs):
    """③：测试文件里的裸冻结必须同文件成对还原（teardown 钩子或 try/finally）。"""
    bad = []
    for name, text in pairs:
        if not _CALLSITE_PAT.search(name) or not _BARE_FREEZE_RE.search(text):
            continue
        if not (_PAIR_FORM_RE.search(text) and _RETEAM_RE.search(text)):
            bad.append(name)
    return sorted(bad)


def _noarg_violations(pairs):
    """④：无参冻结调用。"""
    return sorted(name for name, text in pairs if _NOARG_FREEZE_RE.search(text))


@functools.lru_cache(maxsize=None)
def _repo_pairs(strip=True):
    """全仓扫描结果，进程内装配一次、六个判据共用（2026-10-11 加缓存）。

    改动前：6 个判据各调一次，每次全仓 rglob + 逐个读盘 + 逐行剥注释。
    实测单次 1.45s（1670 文件）× 6 ≈ 8.7s，高争用窗被放大到 77s（效率审计 §9.13.3）。

    为什么缓存不会把它变成「恒绿假守卫」（本档 §2.3 点名的那类风险）：
      1. 本文件无篡改面（不写任何仓库文件），进程内不存在「自己改完再读」的语义；
      2. 六个调用点全部只读遍历（sorted/for），无一处原地修改返回的列表，
         故缓存对象不会被后续调用污染；
      3. 万一同一 worker 内另有文件在两次调用之间写了盘，缓存读到的是「改后」快照，
         判据只会偏严（可能假红），不会恒绿——方向与 §2.3 的风险相反。
    """
    out = []
    for p in _scannable_files():
        text = _read(p)
        out.append((p.relative_to(ROOT).as_posix(), _strip_comments(text) if strip else text))
    return out


def _raw_text(name):
    return (SERVER_TESTS / name).read_text(encoding="utf-8")


def _roster_stdout():
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        tri.roster(ROWS)
    return buf.getvalue()


# ══════════════════════════════════════════════════════════════════════
# 段 A ⑥ 运行时探针：直接真跑设施（文本判据证不出「冻得住且透传正确」）
# ══════════════════════════════════════════════════════════════════════

_PROBE_JS = r"""
(async () => {
  const out = []
  const f = require(process.env.TF_FACILITY)
  const FROZEN = '2019-03-04T05:06:07+08:00'
  const FROZEN_MS = Date.parse(FROZEN)
  const REAL_BEFORE = Date.now()
  // ④ 无参冻结必须拒（且拒在改时钟之前）
  try { f.freezeClock(); out.push('noarg-allowed') }
  catch (e) { out.push(e.message.includes('必须显式给出冻结时刻') ? 'noarg-threw' : 'noarg-wrongmsg') }
  out.push(String(f.frozenClockAt() === null))
  // ①② 冻结语义：无参读冻结值，带参/UTC/parse 透传真实实现
  const ms = f.freezeClock(FROZEN)
  out.push(String(ms === FROZEN_MS))
  out.push(String(Date.now() === FROZEN_MS))
  out.push(String(new Date().getTime() === FROZEN_MS))
  out.push(String(new Date('2001-02-03T04:05:06Z').getTime() === Date.parse('2001-02-03T04:05:06Z')))
  out.push(String(new Date() instanceof Date))
  out.push(String(typeof Date() === 'string'))
  out.push(String(Date.UTC(2001, 1, 3) === Date.parse('2001-02-03T00:00:00Z')))
  out.push(String(f.frozenClockAt() === FROZEN_MS))
  // ③ 嵌套必须拒，且外层冻结不受内层影响
  try { f.freezeClock('2020-01-01T00:00:00+08:00'); out.push('nest-allowed') }
  catch (e) { out.push(e.message.includes('禁止嵌套冻结') ? 'nest-threw' : 'nest-wrongmsg') }
  out.push(String(Date.now() === FROZEN_MS))
  // ⑤ 还原＋幂等
  f.restoreClock()
  const afterFirst = Date.now()
  f.restoreClock()
  out.push(String(f.frozenClockAt() === null))
  out.push(String(Date.now() >= REAL_BEFORE && Date.now() >= afterFirst - 1))
  // ⑥ withFrozenClock 异常路径也必须还原
  let seen = 0
  try {
    await f.withFrozenClock(FROZEN, async () => { seen = Date.now(); throw new Error('boom') })
    out.push('with-nothrow')
  } catch (e) { out.push(e.message === 'boom' ? 'with-threw' : 'with-wrongerr') }
  out.push(String(seen === FROZEN_MS))
  out.push(String(f.frozenClockAt() === null))
  console.log(JSON.stringify(out))
})().catch((e) => { console.error('PROBE_FATAL ' + (e && e.stack || e)); process.exit(3) })
"""


def _run_facility_probe():
    node = require_node("G-TC⑥ 设施运行时探针")
    env = dict(os.environ, TF_FACILITY=str(FACILITY))
    r = subprocess.run([node, "-e", _PROBE_JS], capture_output=True, text=True, timeout=120, env=env,
                       cwd=str(ROOT))
    assert r.returncode == 0, f"探针进程非零退出 rc={r.returncode}\nSTDERR:\n{r.stderr[-1500:]}"
    return json.loads(r.stdout.strip().splitlines()[-1])


# ══════════════════════════════════════════════════════════════════════
# 段 A 用例
# ══════════════════════════════════════════════════════════════════════

def test_facility_and_entry_files_exist():
    for p in (FACILITY, HELPERS, PROOF_SPEC, MP_HARNESS):
        assert p.is_file(), f"缺件：{p.relative_to(ROOT)}"


def test_only_the_facility_may_replace_global_date():
    bad = _date_ctor_violations(_repo_pairs())
    assert bad == [], f"这些文件替换了整个 Date 构造器（第二份时钟补丁）：{bad}"


def test_date_now_override_roster_matches_reality():
    found, extra, missing = _date_now_roster(_repo_pairs())
    assert extra == [], f"新增的 `Date.now` 覆写面未在册：{extra}（要收进设施或按理由具名登记，别默默加一处）"
    assert missing == [], f"在册的 `Date.now` 覆写面已不存在，名册该撤：{missing}（现查＝{found}）"
    assert found == sorted(_DATE_NOW_ROSTER)


def test_server_specs_use_the_single_ts_entry_not_the_facility():
    violations = _direct_import_violations(_repo_pairs())
    assert violations == [], f"这些文件绕过 helpers 直连设施（入口分叉）：{violations}"


def test_bare_freeze_is_always_paired_with_restore():
    bad = _pairing_violations(_repo_pairs())
    assert bad == [], f"裸冻结没配成对还原（teardown 或 try/finally），会污染同进程后续用例：{bad}"


def test_no_arg_freeze_is_rejected_everywhere():
    bad = _noarg_violations(_repo_pairs())
    assert bad == [], f"这些文件有无参冻结调用（冻到真实 now＝没冻）：{bad}"


def test_miniprogram_track_entry_stays_a_reexport():
    text = _strip_comments(_read(MP_HARNESS))
    assert "../time-freeze" in text, "小程序轨的转出层不再接设施＝该轨时钟失控"
    assert "FrozenDate" not in text, "harness 里出现第二份时钟实现＝①条判据作废"


def _require_hits(pairs):
    """②b 现查：剥注释后仍 require 设施的文件（注释里提设施名的 spec 不算转出点）。"""
    return sorted(name for name, text in pairs if _FACILITY_REQUIRE_RE.search(text))


def test_facility_require_roster_matches_reality():
    found = _require_hits(_repo_pairs())
    extra = sorted(set(found) - _REQUIRE_ROSTER)
    missing = sorted(_REQUIRE_ROSTER - set(found))
    assert not extra and not missing, (
        f"设施的 require 形态转出点与名册不符（多＝入口分叉，少＝那条轨的时钟不再受控）："
        f"现查={found} 名册={sorted(_REQUIRE_ROSTER)} 多={extra} 少={missing}"
    )


def test_cross_process_knob_shape():
    """跨进程时钟旋钮（批 U3 甲）四条腿逐条钉形状——这条判据防的是「旋钮静默失灵」。

    设施只换 JS 侧 Date，而 spec 与 server 是两个进程（`bootstrap.ts` spawn 独立 server、全局只启
    一次）⇒ 少任何一条腿，钉钟就只钉住一侧＝把偶发红变成本文反复警告的那种「稳定地错」。
    """
    facility = _read(FACILITY)
    # 腿 1：设施有 env 入口，且解析失败必须抛（fail-closed）——静默当没设＝两侧各走真实墙钟
    assert "function freezeClockFromEnv" in facility and "freezeClockFromEnv" in _read(FACILITY).split("module.exports")[-1], \
        "设施不再提供 env 入口＝server 侧腿断"
    assert "TEST_FIXED_TIME" in facility, "env 名漂移＝bootstrap 与预载件读的不是同一个旋钮"
    assert "throw new Error" in facility.split("function freezeClockFromEnv")[1].split("\n/**")[0], \
        "freezeClockFromEnv 不再对解析失败抛错＝旋钮可能静默失灵"
    # 腿 2：预载件必须是裸 node 能加载的 CJS（发生在 tsx 转译器注册之前），且不造第二份时钟
    preload = _strip_comments(_read(SERVER_CLOCK_PRELOAD))
    assert "'use strict'" in _read(SERVER_CLOCK_PRELOAD), "预载件不再是 CJS＝node --require 阶段加载不了"
    # 腿 2b：后缀绊线（实跑踩过：`server` 是 `"type": "module"` 包，同目录 `.js` 被裸 node
    #        判成 ESM ⇒ `require is not defined`，server 崩退、归因点离真因隔了两层）。
    server_type = json.loads(_read(SERVER_PKG)).get("type")
    assert server_type == "module", (
        f"server/package.json 的 type 已不是 module（现查={server_type!r}）——"
        "本条后缀绊线的前提被抽走，须按新前提重判预载件该用哪种后缀，别让判据空转"
    )
    assert SERVER_CLOCK_PRELOAD.suffix == ".cjs", (
        "server 是 ESM 包而预载件不是 .cjs＝裸 node 按 ESM 加载它，`require` 不存在→server 起不来"
    )
    assert "freezeClockFromEnv()" in preload, "预载件不再调用 env 入口＝server 侧根本没冻"
    assert "FrozenDate" not in preload, "预载件里出现第二份时钟实现＝①条绝对判据作废"
    # 腿 3：bootstrap 只在 env 非空时挂 --require，并且自己先解析一遍（不等到子进程崩了才归因）
    boot = _read(BOOTSTRAP)
    assert "TEST_FIXED_TIME" in boot and "server-clock-preload.cjs" in boot, \
        "bootstrap 不再把预载件接进 spawn＝旋钮开了也没人加载"
    assert "if (fixedRaw !== '')" in boot, \
        "bootstrap 的 --require 不再是条件式＝未设旋钮时也会改 spawn 命令行（动了所有人的路径）"
    assert "Number.isFinite(new Date(fixedRaw)" in boot, \
        "bootstrap 不再就地校验时刻可解析＝失灵要等到子进程崩退才暴露"
    # 腿 3b：注入通道绊线（实跑踩过：`node_modules/tsx/dist/cli.mjs` 只当转译器外壳，
    #        真跑 server 的是它另起的子进程 ⇒ 给父 CLI 加 --require 会「打印了已钉在、探针里
    #        new Date() 仍是真实墙钟」＝旋钮看着开了其实没钉，正是本面最忌的稳定地错）。
    assert "spawnEnv.NODE_OPTIONS" in boot and '--require "' in boot, (
        "预载件不再经 NODE_OPTIONS 注入＝钉不住真正跑 server 的那个子进程"
    )
    assert "spawnArgs.unshift" not in boot, \
        "bootstrap 又回到给父 CLI 命令行挂 --require＝退回了那枚已实跑证伪的失灵形态"
    assert 'preload.includes(\'"\')' in boot, \
        "bootstrap 不再挡含双引号的预载路径＝NODE_OPTIONS 传值会被截断（仓库路径含空格靠双引号保）"
    # 腿 4：TS 侧读取口存在（spec 靠它把种子与断言跟 server 同源，而不是自己另选一个值）
    assert re.search(r"export function serverFixedTime\b", _read(HELPERS)), \
        "helpers §C4 少了 serverFixedTime 读取口＝spec 侧无法与 server 侧同源"


def test_helpers_reexports_every_facility_name():
    text = _read(HELPERS)
    for name in ("freezeTime", "withFrozenTime", "restoreFrozenTime", "frozenTimeAt"):
        assert re.search(rf"export (async )?function {name}\b", text), f"helpers §C4 少了入口 `{name}`"
    # 入口必须是转出而非第二实现：本体不得自己造 FrozenDate
    assert "FrozenDate" not in text, "helpers 里出现第二份时钟实现＝①②两条判据同时作废"


def test_db_clock_boundary_is_documented_and_proved():
    facility, helpers, spec = _read(FACILITY), _read(HELPERS), _read(PROOF_SPEC)
    # 边界说明不能只留一处：设施与 TS 入口都要写（两个调用面各自的使用者）
    for name, text in (("time-freeze.js", facility), ("helpers.ts", helpers)):
        assert "CURRENT_TIMESTAMP" in text, f"{name} 未写明 DB 侧不受控（CURRENT_TIMESTAMP）"
        assert "NOW()" in text, f"{name} 未写明 DB 侧 NOW() 不受控"
    assert "SELECT NOW()" in spec, "freeze_time.spec.ts 的真库反证被删了——边界只剩口头承诺"
    assert re.search(r"\bnotEqual\s*\(", spec), "反证必须断言 DB 年份不等于冻结年份"


def test_facility_runtime_semantics():
    got = _run_facility_probe()
    expected = [
        'noarg-threw', 'true',      # ④ 无参拒 ＋ 拒后未半冻结
        'true', 'true', 'true', 'true', 'true', 'true', 'true',  # 冻结值/无参读/带参透传/instanceof/Date()/UTC
        'true',                     # frozenClockAt 报告冻结时刻
        'nest-threw', 'true',       # ③ 嵌套拒 ＋ 外层冻结未被破坏
        'true', 'true',             # ⑤ 还原后状态归零 ＋ 幂等且回到真实时钟
        'with-threw', 'true', 'true',  # ⑥ 异常路径还原 ＋ fn 内确为冻结值 ＋ 还原归零
    ]
    assert got == expected, f"设施运行时语义变了：\n got={got}\n exp={expected}"


# ── 段 A 守卫的守卫（mutation 型：每条判据都得抓得住一次真实破坏）──

def test_guard_catches_second_date_ctor_patch():
    pairs = [("tests/time-freeze.js", "globalThis.Date = FrozenDate"),
             ("server/tests/evil.spec.ts", "globalThis.Date = MyFake"),
             ("server/tests/ok.spec.ts", "if (globalThis.Date == null) {}")]
    assert _date_ctor_violations(pairs) == ["server/tests/evil.spec.ts"]


def test_guard_catches_new_or_stale_date_now_override():
    # 多一处＝红
    pairs = [("tests/miniprogram/component-behavior.test.js", "Date.now = () => clock"),
             ("server/tests/new_override.spec.ts", "Date.now = () => 5")]
    found, extra, missing = _date_now_roster(pairs)
    assert extra == ["server/tests/new_override.spec.ts"] and missing == []
    # 在册那处不再覆写＝名册陈旧，同样红
    _, extra2, missing2 = _date_now_roster([("tests/other.js", "const n = Date.now()")])
    assert missing2 == sorted(_DATE_NOW_ROSTER) and extra2 == []


def test_strip_comments_keeps_doc_text_out_of_the_judgment():
    # 注释里写「freezeTime() 无参＝没冻」不该被 ④ 抓；真代码里写了才抓
    doc_only = _strip_comments("// freezeTime() 无参调用＝判红\nconst a = freezeTime(X) // 注释里 Date.now = 1")
    assert _noarg_violations([("a.spec.ts", doc_only)]) == []
    assert _date_now_override_hit(doc_only) is False
    real = _strip_comments("freezeTime() // 无参")
    assert _noarg_violations([("a.spec.ts", real)]) == ["a.spec.ts"]


def test_guard_catches_direct_facility_import():
    pairs = [("server/tests/helpers.ts", "from '../../tests/time-freeze.js'"),
             ("server/tests/task_remind.spec.ts", "from './helpers.js'"),
             ("server/tests/evil.spec.ts", "import { freezeClock } from '../../tests/time-freeze.js'")]
    assert _direct_import_violations(pairs) == ["server/tests/evil.spec.ts"]


def test_guard_catches_unpaired_bare_freeze():
    good = [("a.spec.ts", "group.each.setup(() => { freezeTime(X) })\ngroup.each.teardown(() => { restoreFrozenTime() })"),
            ("b.spec.ts", "const h = freezeTime(X)\ntry { assert(h) } finally { h.restore() }")]
    assert _pairing_violations(good) == []
    # 摘掉还原那一半＝红
    assert _pairing_violations([("a.spec.ts", "const h = freezeTime(X)\nif (h.atMs) {}")]) == ["a.spec.ts"]
    # 摘掉 finally／teardown 那一半＝红
    assert _pairing_violations([("a.spec.ts", "const h = freezeTime(X)\nh.restore()")]) == ["a.spec.ts"]
    # 只 withFrozen* 不用还原＝不该红
    assert _pairing_violations([("b.spec.ts", "await withFrozenTime(X, async () => {})")]) == []
    # 非测试文件（基座里的函数定义）不参与本判据
    assert _pairing_violations([("helpers.ts", "export function freezeTime(at) { return freezeClock(at) }")]) == []


def test_guard_catches_no_arg_freeze():
    pairs = [("a.spec.ts", "freezeTime()"),
             ("b.spec.ts", "withFrozenTime(, () => {})"),
             ("c.spec.ts", "freezeTime(FROZEN_AT)")]
    assert _noarg_violations(pairs) == ["a.spec.ts", "b.spec.ts"]


# ══════════════════════════════════════════════════════════════════════
# 段 B 用例｜A 组：判据保真
# ══════════════════════════════════════════════════════════════════════

def test_generator_selftest_still_passes():
    """十枚合成样本（真形必拦／假形必不误报）逐条合期望——判据的保真根。

    第十枚 `ddlcoldefault.spec.ts` 是 2026-10-06 加的反证：CREATE TABLE 的
    `DEFAULT／ON UPDATE CURRENT_TIMESTAMP` 列默认值属 DB **写侧**默认时间戳，
    不得被 DB_READ（关键词表含 `on`）报成「DB 读侧断言基准」，且降级后仍须如实落进 db_other。
    """
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        tri.selftest()
    assert "selftest ok" in buf.getvalue(), buf.getvalue()


def test_real_repo_scan_classifies_every_spec():
    assert len(ROWS) >= 110, "spec 总数骤减＝目录或后缀判据失效，名册不可用"
    unknown = {r["cls"] for r in ROWS} - set(tri.CLASS_DESC)
    assert not unknown, "出现未登记的类名 %s＝分类与 CLASSES 漂移" % unknown
    total = sum(tri.counts(ROWS).values())
    assert total == len(ROWS), "计数与行数不等＝有 spec 没进任何一档"


# ---- 段 B｜B 组：四条现查要点背后的不变量 ----

def test_no_import_time_clock_in_server_specs():
    """③ 顶层取钟恒零：import 期就取钟＝冻结的结构阻塞（分拣表 §4-2 报的 0 枚由此持续执法）。"""
    hit = sorted(r["name"] for r in ROWS if r["lines"].get("top_clock"))
    assert not hit, (
        "这些 spec 在模块加载期取裸墙钟 %s：`freezeTime()` 换全局 Date 的时机晚于 import，"
        "冻结对它无效。改 thunk（`const f = () => new Date()`）或到分拣表 §5 另批请示，勿直接放宽本条。"
        % hit)


def test_db_now_as_read_baseline_only_in_the_boundary_proof_spec():
    """④ DB 读侧时钟基准只许出现在「JS 冻不住 DB 钟」的反证那一档（分拣表 §4-1 报的 0 枚）。"""
    hit = sorted(r["name"] for r in ROWS if r["lines"].get("db_read"))
    assert set(hit) <= DB_READ_ALLOWED, (
        "这些 spec 拿 DB 侧 `NOW()`／`INTERVAL` 当读侧基准 %s：JS 冻结管不到它，"
        "须按分拣表 §5 另批处理，不能算成已可迁。" % hit)
    for name in hit:
        assert BY_NAME[name]["cls"] == "T4", "%s 已走统一入口才允许带那条反证" % name


def test_second_clock_source_is_zero_and_still_carries_a_class():
    """⑤ 第二时钟源＝零容忍在册（T7 甲 落地后的新口径，替代原先那两枚的双向对账）。

    批 Q3 甲 在册时是「具名两枚＝`approval_flows`／`leave_remaining_branches`」的双向对账；
    老板 2026-10-03 裁「甲·两处 `DateTime.now()` 改走全局 `Date`」，两枚已迁走 ⇒ 口径收紧成
    **零枚**：后端套件里再出现一枚 luxon 取钟，`freezeTime()`（换的是 `globalThis.Date`）冻不住它，
    只会静默留下"一套用例两套时钟"。所以新增一枚必须先二选一——甲＝改走全局 `Date`，
    乙＝先扩统一入口接管 luxon `Settings.now` 并给本档段 A 加正面样本，
    不许默默进套件。判据自身的保真不靠真仓样本：`--selftest` 里 `luxon.spec.ts` 那枚合成样本
    仍钉住「⑤ 优先于 T1 族」，另有 `test_luxon_class_is_carried_by_the_other_clock_predicate`
    做判据反证（摘掉 `OTHER_CLOCK` 那枚样本必须掉回 T1a）。
    """
    hit = {r["name"] for r in ROWS if r["lines"].get("other_clock")}
    assert not hit, (
        "出现第二时钟源（luxon `DateTime.now()`）%s＝现入口冻不住它。"
        "二选一：甲＝该处改走全局 `Date` 派生；乙＝先扩统一入口接管 luxon `Settings.now`"
        " 并补正面样本，然后才允许进套件。" % sorted(hit))
    assert not tri.counts(ROWS).get("T7"), (
        "T7 有枚数却无 luxon 钟源命中＝类判据与在册口径不符（CLASSES 顺序或 OTHER_CLOCK 被改过）")


def test_unique_name_lines_never_count_as_baseline():
    """⑥ 唯一名减法在位：`uniq` 行不得同时出现在基准／顶层标记里（减法一失效即现形）。

    分拣表 §4-2 报的「顶层取钟 0 枚」靠的就是这次减法——真仓里那两行顶层取用是
    `` const uniq = `${Date.now()}`.slice(-8) ``，它既进 `uniq` 也进 `helper`（箭头小工），
    但不该进 `top_clock`：否则「import 期取钟＝结构阻塞、冻不到」会被报成假警报。
    """
    for r in ROWS:
        ln = r["lines"]
        uniq = set(ln.get("uniq", ()))
        for key in ("top_clock", "wall_base", "wall_other"):
            assert not (set(ln.get(key, ())) & uniq), "%s 的 %s 与唯一名行重叠 %s" % (
                r["name"], key, sorted(set(ln.get(key, ())) & uniq))
        if r["cls"] in ("T5", "T6"):
            extra = set(ln.get("helper", ())) - uniq
            assert not extra, "%s 落在不迁档却带非唯一名的墙钟行 %s" % (r["name"], sorted(extra))


def test_roster_sections_match_counts_line_by_line():
    """⑦ 名册每档表体行数＝该类计数（防截断、防表头丢档、防「计数说 4 枚、表里列 3 枚」）。"""
    text = _roster_stdout()
    c = tri.counts(ROWS)
    sections = re.findall(r"#### (T\w+)（(\d+)）", text)
    assert sections, "名册没有任何档标题＝`roster()` 输出结构被改坏"
    seen = {code for code, _ in sections}
    assert seen == {k for k, _ in tri.CLASSES}, "名册档标题与 CLASSES 不符：%s" % sorted(
        set(k for k, _ in tri.CLASSES) ^ seen)
    table_codes = {"T7", "T1a", "T3", "T4", "T1b", "T1c", "T2"}
    for code, shown in sections:
        assert int(shown) == c.get(code, 0), "%s 档标题枚数 %s 与实计 %d 不符" % (
            code, shown, c.get(code, 0))
        block = text.split("#### %s（%s）" % (code, shown), 1)[1].split("\n#### ", 1)[0]
        if code in table_codes:
            body = [l for l in block.splitlines() if l.startswith("| `")]
        else:  # T5／T6 用顿号名册而非表格，枚数按 `.spec.ts` 反引号名计数
            body = re.findall(r"`[\w.\-]+\.spec\.ts`", block)
        assert len(body) == c[code], "%s 名册 %d 条 vs 枚数 %d（被静默截断）" % (code, len(body), c[code])


# ---- 段 B｜C 组：交付物／只读性／交叉验证 ----

def test_read_only_path_has_no_write_primitive():
    """只读承诺按 AST 证，不按「跑一遍看mtime」证——后者会被对端会话同时写 spec 撞成假红。

    分拣链（`strip_comments`／`analyze`／`scan`／`counts`／`_fmt`／`roster`）里不许出现任何
    写盘或删盘原语；唯一允许 `open(..., "w")` 的是 `main()` 的 `--json` 显式导出分支。
    """
    tree = ast.parse(GEN.read_text(encoding="utf-8"))
    READ_CHAIN = {"strip_comments", "analyze", "scan", "counts", "_fmt", "roster", "_time_assert",
                  "sql_literals"}
    WRITE_CALLS = {"remove", "rename", "rmdir", "mkdir", "makedirs", "truncate", "replace",
                   "write_text", "write_bytes", "copyfile", "copy", "copy2", "rmtree"}
    bad = []
    for fn in [n for n in tree.body if isinstance(n, ast.FunctionDef)]:
        if fn.name not in READ_CHAIN:
            continue
        for node in ast.walk(fn):
            if not isinstance(node, ast.Call):
                continue
            f = node.func
            name = f.attr if isinstance(f, ast.Attribute) else (
                f.id if isinstance(f, ast.Name) else "")
            if name in WRITE_CALLS:
                bad.append("%s():%d 调用 %s" % (fn.name, node.lineno, name))
            if name == "open":
                mode = node.args[1].value if len(node.args) > 1 and isinstance(
                    node.args[1], ast.Constant) else (
                    next((kw.value.value for kw in node.keywords if kw.arg == "mode"), "r"))
                if mode != "r":
                    bad.append("%s():%d 以模式 %r 打开文件" % (fn.name, node.lineno, mode))
    assert not bad, "分拣链出现写盘动作，只读承诺作废：%s" % bad


def test_migrated_candidates_really_have_a_clock_on_disk():
    """独立口径交叉验证：须迁档的每一枚，磁盘原文里必须真找得到钟源。

    生成器的分类、`strip_comments`、污点名匹配是同一条链；这条判据**不剥注释、不用生成器的正则**，
    链子整体坏掉时它仍会红（注释里写一句 `Date.now()` 不足以让一枚 spec 进须迁档）。
    """
    for r in ROWS:
        if r["cls"] in MIGRATE_CLASSES:
            raw = _raw_text(r["name"])
            assert RAW_WALL.search(raw) or RAW_OTHER.search(raw), (
                "%s 判为须迁（%s）但磁盘原文无裸墙钟／第二时钟源＝分类与磁盘脱钩" % (r["name"], r["cls"]))


def test_luxon_class_is_carried_by_the_other_clock_predicate():
    """判据被摘掉必判红：把 `OTHER_CLOCK` 摘成永不匹配，那枚 luxon 样本必须掉回 T1a。

    只校「样本落在 T7」存在一种蒙对的可能：类名靠别的字段凑出来。这条把 T7 的**唯一支点**钉死。
    """
    name, text, want, why = next(s for s in tri.SAMPLES if s[0] == "luxon.spec.ts")
    saved = tri.OTHER_CLOCK
    try:
        tri.OTHER_CLOCK = re.compile(r"(?!)")
        got = tri.analyze(name, tri.strip_comments(text))
        assert got["cls"] != want, "摘掉第二时钟源判据后仍判 T7＝该类不是由它撑起来的"
        assert got["cls"] == "T1a", got["cls"]
    finally:
        tri.OTHER_CLOCK = saved
    assert tri.analyze(name, tri.strip_comments(text))["cls"] == "T7"


def test_strip_comments_keeps_line_numbers_for_evidence():
    """名册行号可信的根：剥块注释／行注释后行数逐字不变，且证据行仍指向原处。"""
    src = ("/** 块注释\n * 多行\n */\nconst now = new Date() // 行注释\n"
           "// 整行注释\nassert.equal(now.getTime(), 1)\n")
    stripped = tri.strip_comments(src)
    assert len(stripped.splitlines()) == len(src.splitlines()), "剥注释改变了行数＝行号全指错地方"
    lines = stripped.splitlines()
    assert "new Date()" in lines[3] and "assert.equal" in lines[5], "剥完内容错位"
    got = tri.analyze("x.spec.ts", stripped)
    assert got["lines"]["assert_taint"] == [6], got["lines"]


if __name__ == "__main__":
    import pytest
    pytest.main([__file__, "-v"])
