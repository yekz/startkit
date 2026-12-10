# -*- coding: utf-8 -*-
"""Markdown「代码段」扫描单源——把一篇文本无损切成 prose / inline / fence 三类片段。

三处口径共用（`build_docs`、`check_canon_refs`、`check_ssot_completeness`）：值占位符 `{{a.b}}`
写在代码段里是**语法示例**，不是注入目标；判定与替换必须用同一把尺，否则「按正文判为注入目标、
按全文做替换」会让示例直接把 `--compile` 抛 KeyError 拦停。

各工具原先自带的 `text.split("```")` 切法在**四反引号围栏**（````md … ````）处失配：围栏的四个
反引号被吃掉三个、余下一个并进相邻段，导致围栏之后的正文被误判成行内代码（徽标静默丢失）。
故此处按 CommonMark 口径实现：围栏**行首锚定**（前导空格 ≤3）、闭合串同字符且**不短于**起始串。
"""
from __future__ import annotations

import re

VAR_RE = re.compile(r"\{\{\s*([\w.]+)\s*\}\}")

# 围栏起始行：至多 3 个前导空格 + 连续 3 个以上 ` 或 ~
_FENCE_OPEN_RE = re.compile(r"^[ \t]{0,3}(`{3,}|~{3,})")


def segments(text: str) -> list[tuple[str, str]]:
    """切分为 (kind, seg) 序列，拼接后与原文逐字相同（无损，供替换后原样重组）。

    kind：``"prose"`` 正文 / ``"inline"`` 行内代码（单反引号对，未闭合的不算）/ ``"delim"`` 反引号
    定界符本身 / ``"fence"`` 围栏块（含起始行与闭合行）。
    """
    out: list[tuple[str, str]] = []
    fence_char: str | None = None
    fence_len = 0
    lines = text.split("\n")
    for idx, line in enumerate(lines):
        nl = "" if idx == len(lines) - 1 else "\n"
        m = _FENCE_OPEN_RE.match(line)
        if fence_char is None:
            if m:
                fence_char = m.group(1)[0]
                fence_len = len(m.group(1))
                out.append(("fence", line + nl))
                continue
            parts = line.split("`")
            last = len(parts) - 1
            for j, piece in enumerate(parts):
                if j:
                    out.append(("delim", "`"))
                out.append((("inline" if j % 2 == 1 and j < last else "prose"), piece))
            if nl:
                out.append(("prose", nl))
            continue
        out.append(("fence", line + nl))
        body = line.strip()
        if body and set(body) == {fence_char} and len(body) >= fence_len:
            fence_char = None
            fence_len = 0
    return out


def body_only(text: str) -> str:
    """剔除围栏与行内代码后的正文（占位符/锚点判定的唯一口径）。"""
    return "".join(seg for kind, seg in segments(text) if kind == "prose")
