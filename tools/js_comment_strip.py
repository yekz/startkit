r"""JS/TS 注释剥离的**单一实现**（2026-10-11 效率批：11 份重复实现归口的第一步）。

背景：本仓此前在 `tools/gen_coverage_matrix.py`、`tools/gen_handler_drive.py`、
`tools/check_ghost_tokens.py`、`tools/gen_coverage_yaml.py`、`tools/validate_dialog_style.py`、
`tools/validate_sheet_action_gap.py`、`tools/check_explicit_any.py`、
`tools/check_design_debt.py` 与两个测试文件里各有一份「逐字符循环」的去注释实现，
语义同源但分散维护 ⇒ 任一处改口径都会静默漂移，且逐字符 `list.append` 是纯 Python 热点
（实测：`gen_coverage_matrix.render()` 单次 3.196s 中 1.686s＝53% 花在去注释上）。

本模块给出同一语义的**块扫描**实现：普通段用正则一次跳到下一个关键字符再切片，
把每字符一次 Python 字节码降为每「段」一次。语义与原逐字符版**逐字节等价**
（差分验证见 `scripts/tmp/verify_js_comment_strip.py`，对全仓 js/ts/wxml/vue 全量对拍）。

口径（与原实现一致，勿擅改）：
  - 剥离 `//` 行注释（保留行尾换行符，行号不偏移）与 `/* */` 块注释（整块丢弃，含换行）；
  - 保留字符串 / 模板串内容**原样**（含转义序列 `\x` 两个字符一起保留）；
  - 不识别正则字面量、不识别模板串里的 `${}` 嵌套——与原实现同，避免改判据。
"""
from __future__ import annotations

import re

# 关键字符＝三种引号（进入字符串）与斜杠（可能起注释）。普通段只需跳到这些位置。
_SPECIAL_RE = re.compile(r'["\'`]|/')

__all__ = ["strip_comments"]


def strip_comments(text: str) -> str:
    """剥离 JS 注释（// 与 /* */），保留字符串/模板串内容原样。"""
    out = []
    append = out.append
    i = 0
    n = len(text)
    while i < n:
        m = _SPECIAL_RE.search(text, i)
        if m is None:
            append(text[i:])
            break
        j = m.start()
        if j > i:
            append(text[i:j])
        c = text[j]
        if c == "/":
            nxt = text[j + 1] if j + 1 < n else ""
            if nxt == "/":
                # 行注释：丢弃到行尾，但保留换行符（保持行号对齐）
                e = text.find("\n", j)
                if e < 0:
                    i = n
                else:
                    append("\n")
                    i = e + 1
            elif nxt == "*":
                # 块注释：整块丢弃（含内部换行），指针落到 */ 之后
                e = text.find("*/", j + 2)
                i = n if e < 0 else e + 2
            else:
                append("/")
                i = j + 1
            continue
        # 字符串/模板串：扫到配对的结束引号，`\` 转义连下一个字符一起跳过
        k = j + 1
        while k < n:
            d = text[k]
            if d == "\\":
                k += 2
                continue
            if d == c:
                k += 1
                break
            k += 1
        append(text[j:k])
        i = k
    return "".join(out)
