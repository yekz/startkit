# -*- coding: utf-8 -*-
"""s-upload 接线守卫（2026-09-24 线上「物品图片仅上传者可见」事故回归防线）。

根因（docs/方案 见待办取证/坑档同族）：
  WXML 数据绑定 {{fn}} 只在 Component **data** 作用域解析，methods 里的函数名对模板恒为
  undefined（本仓 2026-09-15 即在 s-comment-list/index.ts 注释定死该规则）。
  六个页面把 uploadMethod 写在 methods 里 → s-upload 收到 requestMethod=undefined
  → 走 fail-open 分支把本机 wxfile:// 临时路径当上传成功回填 → 落库的全是仅上传者
  可见的本地路径，且**线上零上传请求**（nginx 日志实证）。既有测试只直接调适配器
  （tests/miniprogram/upload-requestmethod.test.js），从未测「wxml 绑定的名字在 data 里存在」
  这条接线契约——本守卫补该盲区。

判据：凡 *.wxml 出现 requestMethod="{{X}}"（纯标识符绑定），同目录同名脚本的
  Component data 顶层键必须含 X；X 只在 methods 出现 = 违规（即本次事故形态）。
  同名多块（TS 类型声明片段 + 真块）取**并集**——判据口径与 tools/check_wxml_vars.py 的
  `_block_keys` 一致，见 `_block_bodies` docstring（2026-10-04 批 V-e 同根同修）。
"""
import os
import re

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MP_ROOT = os.path.join(ROOT, "miniprogram")

_SKIP_DIRS = {"node_modules", "__MACOSX", ".build"}


def _disp(path):
    """报告用相对路径；Windows 上 tmp_path 与仓库不同盘时 relpath 会抛 ValueError，
    跨盘退回 POSIX 绝对路径（同 gen_db_schema.py::_disp_path 口径），判据不变。"""
    try:
        return os.path.relpath(path, ROOT).replace(os.sep, "/")
    except ValueError:
        return os.path.abspath(path).replace(os.sep, "/")

# requestMethod="{{X}}"（仅纯标识符；含表达式/引号的写法不走本判据）
_BINDING_RE = re.compile(r'requestMethod\s*=\s*"\{\{\s*([A-Za-z_$][\w$]*)\s*\}\}"')

_KEY_RE = r'(?<![\w$])(?:%s)(?![\w$])\s*[:=]\s*\{'
_TOPKEY_RE = re.compile(r'(?<![\w$])([A-Za-z_$][\w$]*)\s*:(?![:=])')


def _mask(text):
    """注释与字符串内容以空格抹平（长度/换行保持），供括号配平与键名提取用。"""
    out = []
    i, n = 0, len(text)
    state = None  # None|'line'|'block'|'"'|"'|'`'
    while i < n:
        c = text[i]
        d = text[i + 1] if i + 1 < n else ""
        if state is None:
            if c == "/" and d == "/":
                state = "line"; out.append("  "); i += 2; continue
            if c == "/" and d == "*":
                state = "block"; out.append("  "); i += 2; continue
            if c in ('"', "'", "`"):
                state = c; out.append(c); i += 1; continue
            out.append(c); i += 1
        elif state == "line":
            out.append("\n" if c == "\n" else " ")
            if c == "\n":
                state = None
            i += 1
        elif state == "block":
            if c == "*" and d == "/":
                state = None; out.append("  "); i += 2; continue
            out.append("\n" if c == "\n" else " "); i += 1
        else:  # 字符串内：只等闭合引号
            if c == "\\":
                out.append("  "); i += 2; continue
            if c == state:
                state = None; out.append(c); i += 1; continue
            out.append("\n" if c == "\n" else " "); i += 1
    return "".join(out)


def _block_bodies(masked, key):
    """返回**全部** `key: { ... }` 的花括号体列表（masked 文本）；无匹配返回 []。

    为什么不能只取第一处（2026-10-04 批 V-e 现查；与 tools/check_wxml_vars.py 的 `_block_keys`
    同根缺陷，同批同修）：TS 页面脚本的真 data 块之前，常先出现一枚类型声明里的
    `data: { slotForms?: unknown[] };` 片段（实测 pages/expense/submit.ts:38 为 type 别名成员、
    :57 才是真块）。旧实现用 `re.search` 只读第一处 ⇒ 真块里的 `uploadMethod` 永不被读到，
    该页被误报成「data/methods 均无 uploadMethod」。
    并集不会把「只在类型声明里出现的成员」当成已接线：`slotForms?:` 的可选修饰使 `_TOPKEY_RE`
    的 `ident:` 匹配不上，该形状自身贡献 0 枚键（反例自证见
    test_guard_type_alias_data_block_does_not_declare）。
    """
    bodies = []
    for m in re.finditer(_KEY_RE % re.escape(key), masked):
        start = masked.index("{", m.start())
        depth = 0
        for i in range(start, len(masked)):
            if masked[i] == "{":
                depth += 1
            elif masked[i] == "}":
                depth -= 1
                if depth == 0:
                    bodies.append(masked[start + 1:i])
                    break
    return bodies


def _keys_in_all_blocks(masked, key):
    keys = set()
    for body in _block_bodies(masked, key):
        keys |= _top_level_keys(body)
    return keys


def _top_level_keys(body):
    """花括号体里的顶层键名集合（嵌套 {..} 内部的键不计；深度按花括号计）。"""
    keys = set()
    for m in _TOPKEY_RE.finditer(body):
        if body.count("{", 0, m.start()) - body.count("}", 0, m.start()) == 0:
            keys.add(m.group(1))
    return keys


def _check_pair(wxml_path):
    """单个 wxml → 违规清单 [str]；无 requestMethod 绑定返回 []。"""
    with open(wxml_path, encoding="utf-8") as f:
        wxml = f.read()
    names = sorted(set(_BINDING_RE.findall(wxml)))
    if not names:
        return []
    stem = wxml_path[: -len(".wxml")]
    script = next((p for p in (stem + ".ts", stem + ".js") if os.path.isfile(p)), None)
    if script is None:
        return ["%s: 绑定 %s 但同目录无同名 .ts/.js 脚本" % (os.path.basename(wxml_path), names)]
    with open(script, encoding="utf-8") as f:
        masked = _mask(f.read())
    data_keys = _keys_in_all_blocks(masked, "data")
    methods_keys = _keys_in_all_blocks(masked, "methods")
    out = []
    for n in names:
        if n in data_keys:
            continue
        if n in methods_keys:
            out.append("%s: %s 定义在 methods —— wxml {{}} 作用域不含 methods，"
                       "子组件实收 undefined → fail-open 回填 wxfile:// 本机路径" % (_disp(wxml_path), n))
        else:
            out.append("%s: data/methods 均无 %s，绑定恒 undefined" % (_disp(wxml_path), n))
    return out


def _scan_all(root):
    results = []
    for dp, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in _SKIP_DIRS]
        for fn in files:
            if fn.endswith(".wxml"):
                v = _check_pair(os.path.join(dp, fn))
                if v:
                    results.extend(v)
    return results


def test_upload_requestmethod_wired_in_data():
    """全仓 wxml 的 requestMethod="{{X}}" 绑定，X 必须是同页 Component data 顶层键。"""
    violations = _scan_all(MP_ROOT)
    assert not violations, (
        "s-upload 接线违规（函数没进 data，线上会静默落 wxfile:// 本机路径、仅上传者可见）：\n  "
        + "\n  ".join(violations)
        + "\n修法：uploadMethod: (files: any[]) => uploadBatchAsRequestMethod(files, '<subDir>') 放 data（范式见 pages/entry/entry.ts）。"
    )


def test_scan_actually_finds_bindings():
    """防空壳：真实仓库里必须至少扫到一处 requestMethod 绑定（防正则失配整守卫生效）。"""
    found = 0
    for dp, dirs, files in os.walk(MP_ROOT):
        dirs[:] = [d for d in dirs if d not in _SKIP_DIRS]
        for fn in files:
            if fn.endswith(".wxml"):
                with open(os.path.join(dp, fn), encoding="utf-8") as f:
                    found += len(_BINDING_RE.findall(f.read()))
    # requestMethod 绑定随页删除，现查 6＝贴真值下压，判据本体一字未动）。
    # ⇒ 现查 1 处（s-comment-list）；地板贴真值下压（仍能抓「正则失配＝0」这类空心化）。
    assert found >= 1, "全仓 requestMethod 绑定数异常（%d < 6）——判据正则可能失配" % found


# ======================================================================
# 守卫的守卫（tmp_path 落临时配对文件，走同一实现，无根目录残留）
# ======================================================================

def _pair(tmp_path, ts_content):
    (tmp_path / "p.wxml").write_text(
        '<s-upload requestMethod="{{uploadMethod}}" />', encoding="utf-8")
    (tmp_path / "p.ts").write_text(ts_content, encoding="utf-8")
    return _check_pair(str(tmp_path / "p.wxml"))


def test_guard_catches_function_in_methods(tmp_path):
    """事故形态复现：uploadMethod 只在 methods → 必须报。"""
    v = _pair(tmp_path, "Component({ data: { a: 1 }, methods: { uploadMethod(files) { return []; } } });")
    assert v and "methods" in v[0], "守卫未识别 methods 接线（空壳）：%s" % v


def test_guard_allows_function_in_data(tmp_path):
    """正确形态：data 顶层键 → 放行。"""
    v = _pair(tmp_path, "Component({ data: { uploadMethod: (files) => files, form: { x: 1 } }, methods: {} });")
    assert not v, "正确接线被误报：%s" % v


def test_guard_catches_missing_everywhere(tmp_path):
    """绑定名 data/methods 都没有 → 必须报。"""
    v = _pair(tmp_path, "Component({ data: { a: 1 }, methods: { other() {} } });")
    assert v and "恒 undefined" in v[0], "未识别缺失绑定：%s" % v


def test_guard_ignores_nested_data_key(tmp_path):
    """同名键只出现在 data 嵌套对象里不算数（须 data 顶层）。"""
    v = _pair(tmp_path, "Component({ data: { form: { uploadMethod: 1 } }, methods: {} });")
    assert v, "嵌套键被误判为顶层接线：%s" % v


def test_guard_reads_later_real_data_block(tmp_path):
    """假红回归基准（批 V-e）：类型声明片段在前、真 data 块在后 ⇒ 后续块的键必须计入。

    实测形状＝pages/expense/submit.ts（:38 的 type 别名成员 `data: { slotForms?: unknown[] }`
    与 :57 的真块同文件重名）；旧实现只读首块 ⇒ 该页被误报「data/methods 均无 uploadMethod」。
    """
    v = _pair(tmp_path, "type Handle = { data: { slotForms?: unknown[] } };\n"
                       "Component({ data: { uploadMethod: (f) => f }, methods: {} });")
    assert not v, "后续同名块的顶层键未计入（只读首块的老缺陷）：%s" % v


def test_guard_type_alias_data_block_does_not_declare(tmp_path):
    """s-ghost 自证（批 V-e）：真块缺席、仅类型声明里有该键 ⇒ 仍必拦（并集没放宽判据）。"""
    v = _pair(tmp_path, "type Handle = { data: { uploadMethod?: unknown } };\n"
                       "Component({ data: { a: 1 }, methods: {} });")
    assert v and "uploadMethod" in v[0] and "恒 undefined" in v[0], \
        "类型声明成员被并集放行（漏判）：%s" % v


def test_guard_strings_and_comments_blinded(tmp_path):
    """字符串/注释里的花括号与冒充文本不得干扰配平。"""
    v = _pair(tmp_path, """
// data 说明 }} { 注释噪声
Component({
  data: { title: '带 } 花括号的字符串', uploadMethod: (f) => f },
  methods: { noop() {} },
});""")
    assert not v, "注释/字符串噪声干扰判定：%s" % v


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
