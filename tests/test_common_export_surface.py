"""@app/common 导出面 ↔ 真实消费对账闸（待办「契约层与生成物导出同真实消费脱节」子项② 的常驻守卫）

为什么必须有这条闸（失效形态，2026-09-30 实测于收敛前）：包有三份入口——
  · `index.js`（CJS，小程序 require / MP 测试 harness 直取）
  · `index.mjs`（ESM，server tsx 与 admin-web vite 解析的那一份）
  · `index.d.ts`（三端 tsc 看到的类型面）
三份各自手写、无生成关系。收敛前的实况是 d.ts 声明了 `validate`／`createEventBus`／`on·once·off·emit`／
`describeError`／`isEnumValue` 等 CJS 入口根本没导出的名字 ⇒ `import { validate } from '@app/common'`
在 tsc 侧绿、在 vite／ESM 侧运行时可用、在小程序 CJS 侧拿到 `undefined`——**类型闸放行一条跨端必炸的链路**，
这正是「契约层与真实消费脱节」最危险的形态（红不在写的时候，红在小程序运行时，且无任何静态信号）。

判据（三条，全部现算、不抄数）：
  A 三入口导出集合逐名相等（值成员面；类型声明只要求「声明的名字入口确有导出」＝反向判据 C）
  B ESM 入口禁 `export default {...}` 聚合块——它是孤儿导出的放大器（新增成员只需塞进 default 块，
    三面对账即被绕过；消费端零 default 导入方，2026-09-30 现查）
  C 导出↔消费双向对账：每个**值导出**在消费端至少有一处真实引用（防孤儿再生）；
    每个从 `@app/common` 取用的名字（含类型）必须在导出面上（防「用了没导出」＝静默 undefined）

消费面判据口径：命名导入／`import * as NS` 后的 `NS.x` 与 `const { x } = NS`／
`require('@app/common')` 的解构与句柄取属性／`await import('@app/common')` 动态导入。
"""
import os
import re

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PKG = os.path.join(REPO, "packages", "common")

# 消费端根目录（扩展名四类＝仓内实际会出现 @app/common 引用的全部文件形态）
CONSUMER_ROOTS = [
    "server/app", "server/tests", "server/scripts",
    "admin-web/src", "miniprogram", "tests", "tools", "scripts",
]
CONSUMER_EXTS = (".ts", ".vue", ".js", ".mjs", ".cjs")
CONSUMER_SKIP_DIRS = {"node_modules", "miniprogram_npm", ".build", "__pycache__", "dist", ".vite",
                      #  Windows 原生全量实证：CONSUMER_ROOTS 含 scripts/，扫描会卷进
                      # scripts/tmp 下的**其它用例夹具副本**（伪 server/app/transformers/*.ts 等），
                      # 把「上一轮残留」当消费端读 → 间歇性假红（单跑绿、全量红）。
                      # 与 scripts/deploy.sh 的 dist、tests 的 .build 同族＝生成物/临时面一律不扫。
                      "tmp"}
# 本守卫自身在文本里点名过若干导出名，必须排除，否则自引用会被算成消费方
CONSUMER_SKIP_FILES = {os.path.abspath(__file__)}


def _read(rel_from_repo):
    with open(os.path.join(REPO, rel_from_repo), encoding="utf-8") as fh:
        return fh.read()


def _cjs_export_names(src):
    """`module.exports = { a, b: x.c, … }` → 导出名集合（取键名，剥 // 注释）。"""
    m = re.search(r"module\.exports\s*=\s*\{(.*?)\n\}", src, re.S)
    assert m, "index.js 未解析到 module.exports 块（形态变更须同步本判据，禁静默放行）"
    body = re.sub(r"//[^\n]*", "", m.group(1))
    names = set()
    for part in body.split(","):
        token = part.strip()
        if not token:
            continue
        key = token.split(":", 1)[0].strip()
        if re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$]*", key):
            names.add(key)
    return names


def _esm_export_names(src):
    """`export function x`／`export const x` → 具名导出集合。"""
    return set(re.findall(r"^export\s+(?:async\s+)?(?:function|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)",
                          src, re.M))


def _dts_value_decl_names(src):
    """`export declare function|const x` → 类型入口声明的值成员集合。"""
    return set(re.findall(r"^export declare (?:function|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)", src, re.M))


def _dts_declared_names(src):
    """类型入口可导入的全部名（值声明＋interface／type 声明）。"""
    names = _dts_value_decl_names(src)
    names |= _type_decl_names(src)
    return names


def _type_decl_names(src):
    # `export type X` 与 `export declare type X`（本包对档位别名 ThumbTier 用后者）两种形态都要收
    return set(re.findall(r"^export\s+(?:declare\s+)?(?:interface|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)", src, re.M))


def _iter_consumer_files():
    for root in CONSUMER_ROOTS:
        base = os.path.join(REPO, root)
        if not os.path.isdir(base):
            continue
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if d not in CONSUMER_SKIP_DIRS]
            for fn in filenames:
                if not fn.endswith(CONSUMER_EXTS):
                    continue
                full = os.path.abspath(os.path.join(dirpath, fn))
                if full in CONSUMER_SKIP_FILES:
                    continue
                yield full


_NS = r"@app/common"
_RE_NAMED = re.compile(r"(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s+from\s+[\"']" + _NS + r"[\"']", re.S)
_RE_NS_IMPORT = re.compile(r"import\s+\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+[\"']" + _NS + r"[\"']")
_RE_NS_REQUIRE = re.compile(r"(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:require\([\"']" + _NS +
                            r"[\"']\)|await\s+import\([\"']" + _NS + r"[\"']\))")
_RE_DESTRUCTURE = r"(?:const|let|var)\s*\{([^}]*)\}\s*=\s*%s\b"


def _names_from_clause(clause):
    out = set()
    for part in clause.split(","):
        token = part.strip()
        if not token:
            continue
        token = re.sub(r"^type\s+", "", token)
        # `a as b` 取源名 a
        out.add(token.split(" as ", 1)[0].strip())
    return {t for t in out if re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$]*", t)}


def _consumed_names():
    """全仓消费端从 @app/common 取用的名字集合（值＋类型）。"""
    consumed = set()
    for path in _iter_consumer_files():
        with open(path, encoding="utf-8") as fh:
            src = fh.read()
        if _NS not in src:
            continue
        for clause in _RE_NAMED.findall(src):
            consumed |= _names_from_clause(clause)
        # 命名空间／句柄形态：`import * as X`、`const X = require(...)`、`const X = await import(...)`
        for var in set(_RE_NS_IMPORT.findall(src)) | set(_RE_NS_REQUIRE.findall(src)):
            for clause in re.findall(_RE_DESTRUCTURE % re.escape(var), src, re.S):
                consumed |= _names_from_clause(clause)
            consumed |= set(re.findall(r"\b%s\s*\.\s*([A-Za-z_$][A-Za-z0-9_$]*)" % re.escape(var), src))
    return consumed


def _entry_sets():
    return {
        "index.js": _cjs_export_names(_read(os.path.join("packages", "common", "index.js"))),
        "index.mjs": _esm_export_names(_read(os.path.join("packages", "common", "index.mjs"))),
        "index.d.ts": _dts_value_decl_names(_read(os.path.join("packages", "common", "index.d.ts"))),
    }


def _three_surface_diffs(sets):
    """以 index.js（小程序 require 实际解析的那一份）为基准，算其余两入口的偏离描述。"""
    baseline = sets["index.js"]
    diffs = []
    for other in ("index.mjs", "index.d.ts"):
        only_a = sorted(baseline - sets[other])
        only_b = sorted(sets[other] - baseline)
        if only_a or only_b:
            diffs.append("index.js ↔ %s：仅 index.js 有 %s／仅 %s 有 %s" % (other, only_a, other, only_b))
    return diffs


# ---------------------------------------------------------------- 判据 A：三入口逐名相等
def test_三入口导出集合逐名相等():
    diffs = _three_surface_diffs(_entry_sets())
    assert not diffs, "三入口导出面分叉（幽灵类型＝tsc 绿、require 侧 undefined）：\n" + "\n".join(diffs)


def test_导出集合非空且含核心成员():
    """反空壳：解析器失配／入口被清空时不得以「三面都空＝一致」的形态静默绿。"""
    for name, s in _entry_sets().items():
        assert len(s) >= 10, "%s 解析到的导出成员数异常（%d）——入口形态变了要同步本判据" % (name, len(s))
        for must in ("east8Today", "normalizeDateTime", "thumbUrl", "ALL_TEAMS"):
            assert must in s, "%s 缺核心成员 %s" % (name, must)


# ---------------------------------------------------------------- 判据 B：禁 default 聚合块
def test_ESM入口禁_default_聚合导出():
    src = _read(os.path.join("packages", "common", "index.mjs"))
    assert not re.search(r"^export\s+default\b", src, re.M), \
        "index.mjs 出现 `export default`＝孤儿导出放大器（塞进 default 块即绕过三面对账；消费端零 default 导入）"


# ---------------------------------------------------------------- 判据 C：导出 ↔ 消费双向
def test_每个值导出都有真实消费方():
    consumed = _consumed_names()
    exported = _entry_sets()["index.js"]
    orphan = sorted(exported - consumed)
    assert not orphan, (
        "孤儿导出复活（@app/common 导出了消费端零引用的成员）：%s\n"
        "处置＝从三入口同批删除；确需保留则先在消费端落真实消费点" % orphan)


def test_消费端取用的名字必在导出面上():
    consumed = _consumed_names()
    dts_src = _read(os.path.join("packages", "common", "index.d.ts"))
    exported = _entry_sets()["index.js"] | _dts_declared_names(dts_src)
    # 自动生成再导出面（action-contract / dtos，经 `export type {…}`／`export type *` 透出）另计
    for extra in ("action-contract.d.ts", "dtos.d.ts", "canon-enums.types.ts"):
        exported |= _type_decl_names(_read(os.path.join("packages", "common", extra)))
    missing = sorted(consumed - exported)
    assert not missing, (
        "消费端从 @app/common 取用了导出面上不存在的名字（require 侧＝静默 undefined）：%s" % missing)


# ---------------------------------------------------------------- 反证：闸自身有效（变异自证）
_PHANTOM_SAMPLE = ("validate", "createEventBus", "describeError", "isEnumValue", "asTeamId")


def test_判据A_抓住幽灵类型声明():
    """坏形复放（收敛前的实况）＝d.ts 声明了 CJS 入口没导出的名字，逐名相等判据必须点名。"""
    sets = _entry_sets()
    bad = dict(sets)
    bad["index.d.ts"] = sets["index.d.ts"] | set(_PHANTOM_SAMPLE)
    diffs = _three_surface_diffs(bad)
    assert len(diffs) == 1 and "index.d.ts" in diffs[0], "坏形未被抓住：%s" % diffs
    for name in _PHANTOM_SAMPLE:
        assert name in diffs[0], "抓到了分叉但没点名 %s（判据信息面失效）" % name
    # 正形必须零差集，否则上面那条断言等于恒真
    assert _three_surface_diffs(sets) == [], "当前三面本就不一致，反证前提不成立"


def test_判据B_抓住_default_聚合块():
    assert _esm_export_names("export const a = 1;\nexport default { a };\n") == {"a"}
    src = "export const a = 1;\nexport default {\n  a,\n};\n"
    assert re.search(r"^export\s+default\b", src, re.M), "default 块检测正则失效"


def test_判据C_抓住零消费导出与解析器空转():
    consumed = _consumed_names()
    exported = _entry_sets()["index.js"]
    # 解析器有效＝真实核心成员确实被识别为「有消费方」（否则正向判据会因解析全空而恒绿）
    assert {"east8Today", "normalizeDateTime", "thumbUrl", "ALL_TEAMS", "normalize"} <= consumed, \
        "_consumed_names 识别不到核心成员＝判据空转"
    # 坏形：把零消费的名字加回导出面 ⇒ 孤儿判据必须点名它
    for name in ("describeError", "createEventBus"):
        assert name not in consumed, "反证前提失效：%s 已有消费方，须换样本" % name
        assert sorted((exported | {name}) - consumed) == [name]
    assert not exported - consumed, "正向判据与反证不同源：当前导出面已存在孤儿"


def test_解析器_键值与注释形态():
    src = "module.exports = {\n  // 注释 a, b\n  east8Today, createLogger: logger.createLogger,\n};"
    assert _cjs_export_names(src) == {"east8Today", "createLogger"}, "CJS 键名解析回归（注释逗号／key: value 形态）"
