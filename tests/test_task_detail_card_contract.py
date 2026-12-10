# -*- coding: utf-8 -*-
"""任务详情卡「标记 ↔ 数据」契约守卫（2026-09-11 建）。

背景（真实 bug，非假想）：
  2026-09-11 任务详情卡四段式重设计时，WXML/WXSS 先落盘、`index.ts` 的数据层没跟上——
  `titleMain` / `statusKind` / `assigneeChips` 等字段在 `data` 里声明了，却**没有任何
  setData 给它们赋值**。后果：卡片标题渲染为空、状态带与协作区整段不显示。
  编译不报错、tsc 通过、eslint 通过、**既有渲染用例也不红**（用例没断言这些新字段），
  只有肉眼能看出卡片是空的。

  同类隐患的第二处：`index.ts` 从 `utils/format` 解构了 `fmtMdHm`，而 format.ts 当时
  **没有导出它** → 解构得到 undefined，调用即 TypeError。tsc 对 CommonJS require 解构
  不做存在性校验，所以类型门禁同样放行。

判据（四条，全部 fail-closed）：
  G-TD-1  卡片 WXML 引用的每个根标识符，必须有人提供 —— 页面 data 声明、setData 赋值、
          behavior 注入（behaviors 数组解析到源文件取其 data）、或 wx:for 局部别名。
  G-TD-2  卡片展示态字段（CARD_STATE_FIELDS）必须真的被 setData 赋值
          （声明了却永不赋值 = 渲染恒空，正是本次 bug）。
  G-TD-3  `index.ts` 从 utils/format 解构的函数名，必须出现在 format.ts 的 module.exports。
  G-TD-4  页面消费的实例字段（`inst.<f>` / `instance.<f>`）必须真实存在于 TaskInstances
          模型列 —— 防「读错列名」导致渲染恒空（2026-09-11 P0：标题列是 `name`，页面读了 `title`）。

运行：pytest tests/test_task_detail_card_contract.py -v
"""
import os
import re

from _arch_util import ROOT, read_text

WXML_REL = "miniprogram/pages/task-detail/index.wxml"
TS_REL = "miniprogram/pages/task-detail/index.ts"
FORMAT_REL = "miniprogram/utils/format.ts"

# WXML 表达式里出现的非数据标识符（JS 字面量 / 语法关键字）
_NON_DATA_IDENTS = {
    "true", "false", "null", "undefined", "NaN",
}

# 卡片展示态字段：WXML 消费它们，因此必须有 setData 赋值（G-TD-2 的检查面）。
# 新增卡片字段时在此登记——登记过却未赋值即红，避免「声明了没人算」再次静默上线。
CARD_STATE_FIELDS = (
    "titleMain", "titleSuffix",
    "priCls", "priLabel",
    "statusKind", "statusText", "statusMeta",
    "assigneeChips", "doneCount", "totalCount", "progressPct",
    "modeText",
    # 形状是数组不是单份——当日当班每人一份，全部挂在同一条会签任务下逐份回显（老板口径）。
    "handovers",
)

_TS_COMMENT = re.compile(r"/\*.*?\*/|//[^\n]*", re.S)
# 字符串字面量（含模板串）——拆分对象条目时先剥掉，避免串内逗号/花括号干扰配平
_TS_STRING = re.compile(r"`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"", re.S)
_IDENT = r"[A-Za-z_$][\w$]*"
# 对象条目 → 键：支持 `k: v`、`'k': v` 与 ES6 简写 `k`
_ENTRY_KEY = re.compile(r"^('?)(" + _IDENT + r")\1\s*(?::|$)")
_ENTRY_DOTTED_KEY = re.compile(r"^'([\w$.\-]+)'\s*:")
_REQUIRE_ASSIGN = re.compile(
    r"(?:const|let|var)\s+(" + _IDENT + r")\s*=\s*require\(\s*['\"]([^'\"]+)['\"]\s*\)"
)


def _strip_ts_comments(src):
    """剥离 TS 注释，保留换行数——防注释里的示例字段被当成真实声明/赋值。"""
    return _TS_COMMENT.sub(lambda m: "\n" * m.group(0).count("\n"), src)


def _balanced_block(src, open_idx):
    """返回 src[open_idx]（'{' / '['）起配平的块内容（不含最外层括号）。"""
    pairs = {"{": "}", "[": "]"}
    closer = pairs[src[open_idx]]
    depth = 0
    for j in range(open_idx, len(src)):
        if src[j] == src[open_idx]:
            depth += 1
        elif src[j] == closer:
            depth -= 1
            if depth == 0:
                return src[open_idx + 1:j]
    return ""


def _split_top_level(block):
    """按顶层逗号拆分对象/数组条目（剥字符串字面量后配平括号深度）。"""
    src = _TS_STRING.sub(" ", block)
    parts, depth, cur = [], 0, ""
    for ch in src:
        if ch in "{[(":
            depth += 1
        elif ch in "}])":
            depth -= 1
        if ch == "," and depth == 0:
            parts.append(cur)
            cur = ""
        else:
            cur += ch
    parts.append(cur)
    return [p for p in (x.strip() for x in parts) if p]


def _keys_from_object_block(block):
    """对象块 → 键集合（同时支持 `k: v` 与 ES6 简写 `k`）。"""
    keys = set()
    for entry in _split_top_level(block):
        m = _ENTRY_KEY.match(entry)
        if m:
            keys.add(m.group(2))
            continue
        # 带引号的点号键（'createForm.name'）
        m2 = _ENTRY_DOTTED_KEY.match(entry)
        if m2:
            keys.add(m2.group(1).split(".")[0])
    return keys


def extract_data_keys(ts_src):
    """组件 `data` 块声明的键（内联单行与多行块都支持）。"""
    m = re.search(r"\bdata\s*:\s*\{", ts_src)
    if not m:
        return set()
    return _keys_from_object_block(_balanced_block(ts_src, ts_src.index("{", m.start())))


def extract_setdata_keys(ts_src):
    """所有 setData 实参顶层出现过的键（含简写形态）。"""
    keys = set()
    for m in re.finditer(r"\bsetData\s*\(\s*\{", ts_src):
        keys |= _keys_from_object_block(_balanced_block(ts_src, ts_src.index("{", m.start())))
    return keys


def extract_require_map(ts_src):
    """`const X = require('path')` → {X: path}（用于解析 behaviors 数组指向的源文件）。"""
    return {m.group(1): m.group(2) for m in _REQUIRE_ASSIGN.finditer(ts_src)}


def extract_behavior_vars(ts_src):
    """`behaviors: [a, b]` → ['a', 'b']。"""
    m = re.search(r"\bbehaviors\s*:\s*\[([^\]]*)\]", ts_src)
    return [x.strip() for x in m.group(1).split(",") if x.strip()] if m else []


def extract_wxfor_aliases(wxml_src):
    """`wx:for-item="cp"` / `wx:for-index="i"` 声明的局部变量名。
    未显式声明时，微信的默认别名为 item / index——仅当页面确有 wx:for 时才计入。"""
    aliases = set(re.findall(r'wx:for-(?:item|index)\s*=\s*"([^"]*)"', wxml_src))
    if "wx:for" in wxml_src:
        aliases |= {"item", "index"}
    return aliases


def extract_wxml_idents(wxml_src):
    """WXML 表达式中引用的根标识符（剥字符串字面量与 .member 部分）。"""
    idents = set()
    for expr in re.findall(r"\{\{(.*?)\}\}", wxml_src, re.S):
        expr = re.sub(r"'[^']*'", " ", expr)
        expr = re.sub(r'"[^"]*"', " ", expr)
        for m in re.finditer(_IDENT, expr):
            if m.start() > 0 and expr[m.start() - 1] == ".":
                continue
            idents.add(m.group(0))
    return idents - _NON_DATA_IDENTS


def extract_format_require(ts_src):
    """index.ts 从 utils/format 解构的函数名。"""
    m = re.search(
        r"const\s*\{([^}]*)\}\s*=\s*require\(\s*['\"][^'\"]*/utils/format['\"]\s*\)",
        ts_src,
    )
    return {n.strip() for n in m.group(1).split(",") if n.strip()} if m else set()


def extract_format_exports(fmt_src):
    """format.ts 的 module.exports 键。"""
    m = re.search(r"module\.exports\s*=\s*\{([^}]*)\}", fmt_src)
    return {n.strip() for n in m.group(1).split(",") if n.strip()} if m else set()


def behavior_provided_keys(ts_rel, ts_src):
    """解析 behaviors 数组各源文件的 data 键（框架会合并进页面 data）。"""
    ts_dir = os.path.dirname(os.path.join(ROOT, ts_rel))
    req = extract_require_map(ts_src)
    provided = set()
    for var in extract_behavior_vars(ts_src):
        rel = req.get(var)
        if not rel:
            continue
        path = os.path.normpath(os.path.join(ts_dir, rel))
        for cand in (path + ".ts", path + ".js", path):
            if os.path.isfile(cand):
                provided |= extract_data_keys(_strip_ts_comments(read_text(cand)))
                break
    return provided


# ---------------------------------------------------------------- 守卫

def test_gtd1_wxml_idents_are_provided():
    """G-TD-1：卡片引用的标识符必须有人提供（页面 data / setData / behavior / for 别名）。"""
    ts_src = _strip_ts_comments(read_text(os.path.join(ROOT, TS_REL)))
    wxml_src = read_text(os.path.join(ROOT, WXML_REL))
    provided = (
        extract_data_keys(ts_src)
        | extract_setdata_keys(ts_src)
        | behavior_provided_keys(TS_REL, ts_src)
        | extract_wxfor_aliases(wxml_src)
    )
    missing = sorted(extract_wxml_idents(wxml_src) - provided)
    assert not missing, (
        "任务详情卡 WXML 引用了无人提供的字段（渲染必为空）：\n  "
        + "\n  ".join(missing)
        + "\n修复：在 data 声明并在 applyInstanceState 赋值；若是 for 别名请写 wx:for-item。"
    )


def test_gtd2_card_state_fields_are_assigned():
    """G-TD-2：卡片展示态字段必须真被赋值——声明了却永不赋值 = 渲染恒空（本次 bug）。"""
    ts_src = _strip_ts_comments(read_text(os.path.join(ROOT, TS_REL)))
    wxml_src = read_text(os.path.join(ROOT, WXML_REL))
    declared = extract_data_keys(ts_src)
    assigned = extract_setdata_keys(ts_src)
    used = extract_wxml_idents(wxml_src)

    problems = []
    for field in CARD_STATE_FIELDS:
        if field not in declared:
            problems.append("%s — 未在 data 声明（契约清单与代码脱节）" % field)
        elif field not in used:
            problems.append("%s — WXML 已不再消费（应从 CARD_STATE_FIELDS 摘除）" % field)
        elif field not in assigned:
            problems.append("%s — 已声明且被 WXML 消费，但无任何 setData 赋值 → 必然渲染为空" % field)
    assert not problems, (
        "任务详情卡数据契约断裂：\n  " + "\n  ".join(problems)
        + "\n修复：在 applyInstanceState 里算出并 setData。"
    )


def test_gtd3_format_exports_cover_require():
    """G-TD-3：解构出的函数必须在 format.ts 真的导出（否则 undefined，调用即崩）。"""
    ts_src = _strip_ts_comments(read_text(os.path.join(ROOT, TS_REL)))
    fmt_src = _strip_ts_comments(read_text(os.path.join(ROOT, FORMAT_REL)))
    needed = extract_format_require(ts_src)
    assert needed, "未能从 index.ts 解析出 utils/format 的解构导入 —— 守卫失去数据源"
    missing = sorted(needed - extract_format_exports(fmt_src))
    assert not missing, (
        "index.ts 解构了 utils/format 未导出的函数（运行期 undefined）：\n  "
        + "\n  ".join(missing)
        + "\n修复：在 format.ts 实现并加入 module.exports。"
    )


def test_gtd_guard_catches_violation():
    """守卫的守卫：三处破口都能被对应检查拦下，否则是空壳门禁。"""
    dead_ts = (
        "Component({\n  data: {\n"
        "    titleMain: '',\n    statusKind: 'pending',\n"
        "  },\n  methods: {\n    applyInstanceState(inst) {\n"
        "      this.setData({ instance: inst });\n    },\n  },\n});\n"
    )
    declared = extract_data_keys(dead_ts)
    assert {"titleMain", "statusKind"} <= declared, "未能解析 data 顶层键"
    assert not extract_setdata_keys(dead_ts) & {"titleMain", "statusKind"}, (
        "探针应表现为「声明但未赋值」"
    )

    # 简写键必须被识别（否则把已赋值字段误判为未赋值 = 假红）
    shorthand = "this.setData({ titleMain, statusKind, progressPct: 0 });"
    assert {"titleMain", "statusKind", "progressPct"} <= extract_setdata_keys(shorthand), (
        "setData 简写键未被识别 —— 会产生假红"
    )

    # 破口二：WXML 引用一个既没声明也没赋值的字段
    assert extract_wxml_idents('<view>{{ghostField}}</view>') == {"ghostField"}
    assert not (declared | extract_setdata_keys(dead_ts)) & {"ghostField"}, (
        "未提供的字段不应出现在 provided 集合里 —— G-TD-1 会失效"
    )
    # for 别名应被识别为局部变量，不当作数据字段（未显式声明时微信默认 item / index）
    assert extract_wxfor_aliases('<view wx:for="{{list}}" wx:for-item="cp">{{cp.name}}</view>') == {
        "cp", "item", "index",
    }
    assert extract_wxfor_aliases('<view>{{bare}}</view>') == set(), (
        "无 wx:for 的页面不得凭空获得 item/index 别名"
    )

    # 破口三：解构了未导出的函数
    probe_ts = "const { priInfo, expireInfo } = require('../../utils/format');"
    assert extract_format_require(probe_ts) == {"priInfo", "expireInfo"}
    assert extract_format_exports("module.exports = { priInfo };") == {"priInfo"}
    assert {"priInfo", "expireInfo"} - extract_format_exports("module.exports = { priInfo };")

    # 反向：正常形态不应误报
    good_ts = (
        "Component({\n  data: {\n    titleMain: '',\n  },\n  methods: {\n"
        "    applyInstanceState(inst) {\n"
        "      this.setData({ titleMain: String(inst.title || '') });\n"
        "    },\n  },\n});\n"
    )
    assert "titleMain" in extract_setdata_keys(good_ts), "守卫误报：已赋值字段应被识别"


def test_gtd_behavior_data_is_discovered():
    """behavior 注入的字段必须能被发现（否则 themeClass/_cf 会被误判为无人提供）。"""
    ts_src = _strip_ts_comments(read_text(os.path.join(ROOT, TS_REL)))
    vars_ = extract_behavior_vars(ts_src)
    assert vars_, "未能解析 behaviors 数组 —— 守卫失去数据源"
    provided = behavior_provided_keys(TS_REL, ts_src)
    assert {"themeClass", "_cf", "_submitBusy"} <= provided, (
        "behavior 的 data 未被解析出来，实得：%s" % sorted(provided)
    )


# ----------------------------------------------------------------------
# G-TD-4  实例字段名必须真实存在（防「读错列名」→ 静默空渲染）
# ----------------------------------------------------------------------
# 背景（P0）：主卡标题读 `inst.title`，而 task_instances 的标题列是 `name`（无 title 列）
#   → titleMain 恒空 → 标题永不显示。G-TD-1/G-TD-2 都拦不住：前者只管「标识符有没有人提供」，
#   后者只管「字段有没有被 setData 赋值」，两者都不校验数据源字段名是否真实存在。
# 判据：页面消费的 `inst.<f>` / `instance.<f>` 必须落在 TaskInstances 模型列
#   （或服务端派生 / 页面派生白名单）内。
MODEL_REL = "server/app/models/TaskInstances.ts"

# 服务端 decorateInstance 组装的派生字段（不是表列）
#   ai_check：task_templates 的列，getInstanceDetail 从模板补齐进实例详情响应（原欠账已收口）
_SERVER_DERIVED_FIELDS = {"overdue", "completed", "ai_check"}

# 已知「引用了实例上不存在的列」的历史欠账——只许减少、不许新增（收口后必须从本集合删除）。
_LEGACY_MISSING_FIELDS: set = set()

_INSTANCE_FIELD_RE = re.compile(r"\b(?:inst|instance)\.([A-Za-z_]\w*)")


def extract_instance_fields(text):
    """提取 `inst.<f>` / `instance.<f>` 消费点；下划线开头是页面派生字段（_creator_name 等），不参与校验。"""
    return {
        m.group(1)
        for m in _INSTANCE_FIELD_RE.finditer(text)
        if not m.group(1).startswith("_")
    }


def model_columns():
    """TaskInstances 模型的表列（`declare public <name>:` 声明面）。"""
    src = _strip_ts_comments(read_text(os.path.join(ROOT, MODEL_REL)))
    return set(re.findall(r"declare\s+public\s+([a-zA-Z_]\w*)\s*:", src))


def test_gtd4_instance_fields_exist_on_model():
    """页面消费的实例字段必须真实存在于 TaskInstances 模型（防读错列名导致静默空渲染）。"""
    cols = model_columns()
    assert "name" in cols and "title" not in cols, (
        "模型列解析异常（标题列是 name、无 title）——守卫失去判据，实得 %d 列" % len(cols)
    )

    consumed = set()
    for rel in (WXML_REL, TS_REL):
        consumed |= extract_instance_fields(read_text(os.path.join(ROOT, rel)))
    assert consumed, "未提取到实例字段消费点 —— 守卫空壳"

    unknown = consumed - cols - _SERVER_DERIVED_FIELDS - _LEGACY_MISSING_FIELDS
    assert not unknown, (
        "页面消费了实例上不存在的字段（读错列名 → 渲染恒空）：%s\n"
        "模型可用列：%s\n"
        "服务端派生字段请加进 _SERVER_DERIVED_FIELDS；确认欠账请登记 _LEGACY_MISSING_FIELDS 并在待办留痕。"
        % (sorted(unknown), sorted(cols))
    )


def test_gtd4_guard_catches_wrong_column():
    """守卫自证：把 name 写成 title（本次 P0 原形）必须被抓到。"""
    cols = {"name", "status", "priority"}
    consumed = extract_instance_fields("const rawTitle = String(inst.title || '');")
    unknown = consumed - cols - _SERVER_DERIVED_FIELDS - _LEGACY_MISSING_FIELDS
    assert unknown == {"title"}, "守卫空壳：读错列名未被识别，实得 %s" % unknown
