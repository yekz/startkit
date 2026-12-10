#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""scan_unclosed_comments 自证测试（四形判定）。

校对对象 = `scripts/scan_unclosed_comments.py`。判据口径（2026-11-09 收口）：
  ① 真坏死（一路吞到文件尾）必红；
  ② 已闭合的散文续行（不以 `*` 开头）不误报——闭合后不看续行形态；
  ③ `/**` 开注释、下一行代码连 `*/` 一起被吞（两行闭合形态）必红；
  ④ 字符串字面量里的 `*/` 不算收尾，不误判。

单点权威：全树「块注释吞代码」判据归 `tools/check_comment_swallow.mjs`（TS 语法树 + 955 枚
源码，W1/W2/W3 由 `tests/test_comment_swallow_guard.py` 钉住）。本文件原先另跑一遍
`server/tests` 全树（弱于 mjs 的 479 枚注释子集），两套判据并存会各自漂移，故收掉全树用例，
只留 py 工具自身的四形自证（0.05 s），防它改坏后无人发现。
"""

import sys
from pathlib import Path

R = Path(__file__).resolve().parent.parent  # tests/ → 项目根
sys.path.insert(0, str(R / 'scripts'))

from scan_unclosed_comments import scan  # noqa: E402

# Windows 控制台默认 GBK：本脚本自跑时的 ✅/❌ 汇总会抛 UnicodeEncodeError。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, 'reconfigure'):
        _s.reconfigure(encoding='utf-8', errors='replace')


def test_truly_unclosed_comment_is_red():
    """① 一路吞到文件尾 → 必红。"""
    src = '/** 用户字段集合\nconst USER_KEYS = [1, 2];\n'
    probs = scan(src)
    assert probs, '未闭合块注释漏报'
    assert 'L1' in probs[0] and '未闭合' in probs[0], probs


def test_prose_continuation_not_flagged():
    """② 已闭合 + 散文续行（不以 `*` 开头）→ 不报。"""
    src = (
        '/*\n'
        '  这是散文说明，续行没有星号前缀。\n'
        '  He said hello, then left.\n'
        '*/\n'
        'const X = 1;\n'
    )
    assert scan(src) == [], '散文续行被误报'


def test_two_line_close_swallows_code_is_red():
    """③ `/**` 开注释，下一行语句连 `*/` 一起被吞 → 必红。"""
    src = ('/** TeamDTO 固定字段集合\n'
           'const TEAM_DTO_FIXED_KEYS = new Set(["id"]); */\n'
           'const NEXT = 1;\n')
    probs = scan(src)
    assert probs, '两行闭合吞代码漏报'
    assert 'L2' in probs[0] and '未闭合' in probs[0], probs


def test_string_literal_fake_closer_not_misjudged():
    """④ 字符串里的 `*/` 不是收尾 → 不误判。"""
    src = 'const re = "a */ b";\nconst tail = 1;\n'
    assert scan(src) == [], '字符串内 `*/` 被当成块注释收尾'


def test_string_with_comment_opener_not_flagged():
    """④ 补充：字符串里的 `/*` 不开注释。"""
    src = "const path = '/api/*/x';\nconst tail = 2;\n"
    assert scan(src) == [], '字符串内 `/*` 被当成注释开头'
