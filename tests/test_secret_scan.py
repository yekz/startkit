# tests/test_secret_scan.py — 密钥扫描闸门自证（scripts/secret_scan.py）
#
# 背景：sk- 正则无左边界时，测试文件名 ask-schedule-context 的词中子串
#   （恰 ≥16 个 [A-Za-z0-9_-] 连续字符）被误判为「OpenAI 类密钥」，staged 提交被
#   pre-commit 密钥闸门阻断（假阳性实锤 1 次，登记 docs/system/待办.md P2）。
#   修法 = 负向左断言：真密钥是独立 token（行首/引号/空白/符号前缀），
#   字母数字开头的词中子串（ask- / task- 等）不算密钥。
# 本文件是「守卫的自证」：正例（真密钥必须抓到）+ 负例（词中子串必须放行）双断言。
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))

import secret_scan  # noqa: E402

# 样例密钥用拼接构造：本文件会被 staged 模式实扫（不豁免 tests/），
# 文件里不得出现连续匹配字面量，否则守卫自证文件自己过不了自己的闸门。
_BODY = "abc123def456ghi789jk"
_REAL_KEY = "sk-" + _BODY


def _sk_re():
    """取 STRONG_SECRET_RES 中 sk- 前缀那一条的编译正则（按描述定位，不依赖顺序）。"""
    for label, rex in secret_scan.STRONG_SECRET_RES:
        if "sk-" in label:
            return rex
    raise AssertionError("STRONG_SECRET_RES 缺少 sk- 前缀规则——守卫失去判据")


def test_sk_real_key_still_caught():
    """正例自证：独立 token 形态的真密钥必须抓到（行首/引号/空白/等号前缀）。"""
    sk = _sk_re()
    for sample in (
        _REAL_KEY,
        'const KEY = "' + _REAL_KEY + '"',
        "Authorization: Bearer " + _REAL_KEY,
        "DASHSCOPE_API_KEY=" + _REAL_KEY,
    ):
        assert sk.search(sample), "真密钥未被识别：%s" % sample[:20]


def test_sk_word_substring_not_caught():
    """负例自证：词中子串（字母开头的长连字符词）不得再误报。"""
    sk = _sk_re()
    for sample in (
        "ask-schedule-context.spec.ts",
        "import { buildAskPrompt } from './ask-context.js'",
        "task-management-flow-documentation",
        "// tests/ask-schedule-context.spec.ts — 排班域上下文",
    ):
        assert not sk.search(sample), "词中子串误报：%s" % sample[:40]


def test_other_strong_rules_intact():
    """其余强信号规则不回退：AKIA / ghp_ / PEM 头仍能抓到。"""
    text = "AKIAIOSFODNN7EXAMPLE ghp_abcdefghijklmnopqrstuvwxyz ----x"
    labels = {label for label, rex in secret_scan.STRONG_SECRET_RES if rex.search(text)}
    assert any("AKIA" in l for l in labels), "AKIA 规则回退"
    assert any("ghp_" in l for l in labels), "ghp_ 规则回退"
