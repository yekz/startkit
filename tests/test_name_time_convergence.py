# -*- coding: utf-8 -*-
# G-NT：小程序端「人名一律经 s-user、独立时间一律经 s-time／复合串时间一律 ts 侧 humanizeTime」守卫
# （老板逐字「小程序端哪些地方还没有用 suser 和人性化时间，进行统一」伴生守卫；
#  联动规则见 docs/checklist/05-miniprogram.md（小程序内部联动）。
#
# 判据（管辖范围 = 文本位，即标签外可直接渲染为文本的 {{}}）：
#   规则① 人名族：文本位禁出现人名族字段——凡有 user id 者一律走 s-user（user-id 取头像 + name 免查兜底）；
#           无 id 的客户外名等按 E1/E6 豁免入 ALLOWLIST。
#   规则② 时间族：文本位禁出现时间族字段（*_at / timeText / _timeText / _sealedText…）——独立时刻走 s-time
#          （喂 raw 值，禁预格式化回传）；复合串里的时间在 ts 侧 humanizeTime 预格式化后再由文本位渲染。
#
# 实现要点：**引号态感知分词**——扫标签找 `>` 时必须跟踪引号内态，否则
#   `subtitle="{{count > 0 ? …}}"` 这类属性值内 `>` 会把后随属性误判进文本位（普查实际踩中）；
#   注释（<!-- -->）内的 {{}} 不渲染、不判定。
#
# 已知局限（方案档 §六同款登记）：
#   · 通用字段名（item.name / r.name 等无人名后缀者）不入词表——矩阵表头类「行对象 name」靠落地页 s-user 化后
#     由页面测试钉（E8 行内冗余标签因此天然不触发）。
#   · **属性位整体不辖**——`<s-time value="{{x.created_at}}">` 这类合法入参天然带时间族字段，属性位硬零必误报。
#     E9（String-prop 内嵌人名）点名的那几个承载位改由**规则③**窄锁（见下）；主防线仍是各页渲染级断言。
#   · ts 侧派生串（humanizeTime vs formatExact）无法静态区分，本守卫只锁 wxml 文本位裸出。
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MINIPROGRAM_DIR = os.path.join(ROOT, "miniprogram")

_SKIP_DIRS = {"node_modules", "miniprogram_npm"}

# 人名族（文本位命中即违例，豁免见 ALLOWLIST）
_NAME_PATTERNS = (
    re.compile(r"(?<![\w])\w*_by_name(?![\w])"),
    re.compile(
        r"(?<![\w])(?:creator_name|_creator_name|operator_name|sales_name|on_behalf_of_name"
        r"|submitterName|applicantName|author_name|borrower|borrower_name|lender_name"
        r"|reviewer_name|member_name|initiator|customer_name|display_name|nickname"
        r"|impersonatedName)(?![\w])"
    ),
)

# 时间族（文本位命中即违例，豁免见 ALLOWLIST）
_TIME_PATTERNS = (
    re.compile(r"(?<![\w])\w*_at(?![\w])"),
    re.compile(r"(?<![\w])(?:timeText|_timeText|_sealedText|_movedText)(?![\w])"),
)

_ALL_PATTERNS = _NAME_PATTERNS + _TIME_PATTERNS

# —— 规则③：属性位「String-prop 承载位」窄锁（E9 收口后加）——
# E9 收口后，人名与时刻一律不再经 String prop 承载：人名走结构化 prop（s-card 的
# subtitle-user-id／subtitle-user-name）、时刻喂 raw prop 交给 s-time。属性位整体不能硬零
# （见文件头已知局限），故只锁**已收口的那几个承载位**——这是属性位唯一可机器拦的面。
# 词表沿用文本位同款（人名族 ∪ 时间族）：`subtitle="{{h.userName}}{{h.timeText}}"` 这类旧形态
# 会被时间族 `timeText` 当场抓住。派生字段名（如旧 workbench `_subTitle`）不在词表，
# 无法静态拦——该面由 pages/workbench 与 pages/task-detail 的渲染级断言钉（主防线）。
_STRING_PROP_SLOTS = (("s-card", "subtitle"),)

# 引号态安全的标签匹配（属性值内的 `>` 不会截断标签——同文本位分词器踩过的坑）
_TAG_RE = re.compile(r"<([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:\s*=\s*(?:\"[^\"]*\"|'[^']*'))?)*)\s*/?>")
_ATTR_RE = re.compile(r"([\w:-]+)\s*=\s*(?:\"([^\"]*)\"|'([^']*)')")
_COMMENT_RE = re.compile(r"<!--.*?-->", re.S)

# 豁免台账（方案档 §2.2 E1–E9）：(相对 miniprogram/ 的路径, 命中 token) → 理由
ALLOWLIST = {
    #   （display_name／nickname／impersonatedName）随 impersonate 机制下线、横幅块删除而摘除——
    #   页面已无这三个 token，留着就是死条目（守卫要求豁免「随改删除」）。
    ("pages/mine/mine.wxml", "display_name"): "E6 「我的」页用户卡",
    ("pages/mine/mine.wxml", "nickname"): "E6 「我的」页用户卡",
    ("components/s-timeline-item/index.wxml", "timeText"): "E3 轴钟类（时间轴刻度需绝对时刻对齐）",
    #   （守卫要求豁免「随改删除」，死条目即红）。
}


def _iter_text_interpolations(src):
    """产出 (起始偏移, 表达式) —— 文本位（标签外、注释外）的 {{...}} 内容。引号态感知跳标签。"""
    i, n = 0, len(src)
    while i < n:
        if src.startswith("<!--", i):
            j = src.find("-->", i)
            i = n if j < 0 else j + 3
            continue
        if src.startswith("{{", i):
            j = src.find("}}", i)
            if j < 0:
                return
            yield i, src[i + 2:j]
            i = j + 2
            continue
        if src[i] == "<":
            i += 1
            quote = None
            while i < n:
                c = src[i]
                if quote:
                    if c == quote:
                        quote = None
                elif c in "\"'":
                    quote = c
                elif c == ">":
                    i += 1
                    break
                i += 1
            continue
        i += 1


def scan(root, allowlist=ALLOWLIST):
    """返回 root 下文本位命中人名族/时间族且未豁免的条目 (相对路径, 行号, token, 表达式)；
    空列表 = 全合规。root 参数化以便差分自证喂临时树；allowlist={} 供查「豁免是否活着」。"""
    offenders = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in _SKIP_DIRS and not d.startswith("."))
        for fn in sorted(filenames):
            if not fn.endswith(".wxml"):
                continue
            path = os.path.join(dirpath, fn)
            rel = os.path.relpath(path, root).replace(os.sep, "/")
            with open(path, encoding="utf-8") as f:
                src = f.read()
            for off, expr in _iter_text_interpolations(src):
                for pat in _ALL_PATTERNS:
                    for m in pat.finditer(expr):
                        token = m.group(0)
                        if (rel, token) in allowlist:
                            continue
                        line = src.count("\n", 0, off) + 1
                        offenders.append((rel, line, token, expr.strip()))
    return offenders


def scan_string_prop_slots(root):
    """规则③：声明的 String-prop 承载位（_STRING_PROP_SLOTS）属性值内禁出现人名族/时间族字段。
    返回 (相对路径, 行号, token, 属性值)；空列表 = 全合规。注释内的标签不判定。"""
    offenders = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in _SKIP_DIRS and not d.startswith("."))
        for fn in sorted(filenames):
            if not fn.endswith(".wxml"):
                continue
            path = os.path.join(dirpath, fn)
            rel = os.path.relpath(path, root).replace(os.sep, "/")
            with open(path, encoding="utf-8") as f:
                raw = f.read()
            # 注释内不判定：等长空白替换（保住偏移与行号）
            src = _COMMENT_RE.sub(lambda m: " " * len(m.group(0)), raw)
            for tm in _TAG_RE.finditer(src):
                if not any(tm.group(1) == slot_tag for slot_tag, _ in _STRING_PROP_SLOTS):
                    continue
                for am in _ATTR_RE.finditer(tm.group(2)):
                    if (tm.group(1), am.group(1)) not in _STRING_PROP_SLOTS:
                        continue
                    val = am.group(2) if am.group(2) is not None else (am.group(3) or "")
                    for pat in _ALL_PATTERNS:
                        for m in pat.finditer(val):
                            line = src.count("\n", 0, tm.start()) + 1
                            offenders.append((rel, line, m.group(0), val.strip()))
    return offenders


def _fmt(entry):
    rel, line, token, expr = entry
    return f"{rel}:{line} {{{{{expr}}}}} → {token}"


def _fmt_attr(entry):
    """规则③专用格式化：属性值本身已含 `{{}}`，不再二次包裹（`_fmt` 是文本位口径）。"""
    rel, line, token, val = entry
    return f"{rel}:{line} {val} → {token}"


def test_name_time_convergence_catches_violation(tmp_path):
    """差分自证：文本位裸人名/裸时刻必被抓；s-user/s-time 合规形、引号态属性
    （值内含 `>` 的表达式）、注释内引用、非人名/时间的 *_name 字段四类零误报。"""
    def _mk(rel, content):
        p = tmp_path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")

    _mk("pages/bad/index.wxml",
        "<view>{{item.created_by_name}}</view>\n"
        "<view>审核人：{{order.operator_name}}</view>\n"
        "<view>时间：{{item.created_at}} · {{item._timeText}}</view>\n")
    _mk("pages/good/index.wxml",
        '<s-user user-id="{{item.created_by}}" name="{{item.created_by_name}}" />\n'
        '<s-time value="{{item.created_at}}" />\n'
        "<s-card subtitle=\"{{count > 0 ? item.created_at : ''}}\" />\n"
        "<!-- 注释内 {{item.created_at}} 不判定 -->\n"
        "<view>团队：{{item.team_name}} · 用途：{{row.purpose_name}} · 类型：{{t.type_name}}</view>\n")
    _mk("components/s-timeline-item/index.wxml", "<text>{{timeText}}</text>\n")

    assert [_fmt(e) for e in scan(str(tmp_path))] == [
        "pages/bad/index.wxml:1 {{item.created_by_name}} → created_by_name",
        "pages/bad/index.wxml:2 {{order.operator_name}} → operator_name",
        "pages/bad/index.wxml:3 {{item.created_at}} → created_at",
        "pages/bad/index.wxml:3 {{item._timeText}} → _timeText",
    ]


def test_name_time_convergence_hard_zero_in_repo():
    """真仓硬零：任一 miniprogram/**/*.wxml 文本位不得裸出人名族/时间族字段。"""
    offenders = scan(MINIPROGRAM_DIR)
    assert not offenders, (
        "小程序 wxml 文本位出现裸人名/裸时刻——人名须走 s-user（user-id 取头像、name 免查兜底）、"
        "独立时刻须走 s-time（喂 raw 值），复合串时间在 ts 侧 humanizeTime 预格式化后渲染"
        "（豁免登记面＝本文件 ALLOWLIST）。"
        "若属 E1–E9 豁免，把 (文件, token) 连同理由登记进本文件 ALLOWLIST。违规: "
        + "; ".join(_fmt(e) for e in offenders)
    )


def test_allowlist_entries_are_live():
    """豁免必须活着：ALLOWLIST 每项在当前仓仍真实命中（防豁免点被改后条目空转 —— 死条目=守卫假宽）。"""
    present = {(rel, token) for rel, _line, token, _expr in scan(MINIPROGRAM_DIR, allowlist={})}
    stale = sorted(f"{rel} → {token}" for (rel, token) in ALLOWLIST if (rel, token) not in present)
    assert not stale, "ALLOWLIST 存在死条目（该项已不再命中，豁免应随改删除）: " + "; ".join(stale)


def test_string_prop_slot_catches_violation(tmp_path):
    """规则③差分自证：String-prop 承载位内嵌人名/时刻必被抓；
    结构化 prop 形态（subtitle-user-id/-user-name/-at）、计数类纯文本、注释内标签三类零误报。"""
    def _mk(rel, content):
        p = tmp_path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")

    _mk("pages/bad/index.wxml",
        '<s-card title="交接内容" subtitle="{{h.userName}} · {{h.timeText}}" />\n'
        '<s-card title="操作人" subtitle="{{o.operator_name}}" />\n')
    _mk("pages/good/index.wxml",
        '<s-card title="核验历史" subtitle="{{list.length + \' 次\'}}" />\n'
        '<s-card title="交接内容" subtitle-user-id="{{h.user_id}}" subtitle-user-name="{{h.userName}}"'
        ' subtitle-at="{{h.created_at}}" />\n'
        '<!-- 注释内 <s-card subtitle="{{x.created_at}}" /> 不判定 -->\n')

    assert [_fmt_attr(e) for e in scan_string_prop_slots(str(tmp_path))] == [
        "pages/bad/index.wxml:1 {{h.userName}} · {{h.timeText}} → timeText",
        "pages/bad/index.wxml:2 {{o.operator_name}} → operator_name",
    ]


def test_string_prop_slots_hard_zero_in_repo():
    """规则③真仓硬零：声明的 String-prop 承载位属性值不得内嵌人名族/时间族字段。"""
    offenders = scan_string_prop_slots(MINIPROGRAM_DIR)
    assert not offenders, (
        "String-prop 承载位内出现人名/时刻字段——人名须走结构化 prop（s-card 的 subtitle-user-id／"
        "subtitle-user-name），时刻须喂 raw 走 subtitle-at 交 s-time"
        "（豁免位 E9）。违规: "
        + "; ".join(_fmt_attr(e) for e in offenders)
    )
