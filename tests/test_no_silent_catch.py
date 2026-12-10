# -*- coding: utf-8 -*-
"""静默 catch 守卫（2026-09-16 建，DEBT-A5 / DEBT-A7 闭环）。

背景（第三期技术债务报告的 DEBT-A5 + A7）：
  server/app 存在 34 处「catch 块内无任何有效语句」（10 处纯空 `catch {}` +
  24 处仅注释 `catch { /* 忽略 */ }`），异常被静默吞掉、零留痕 → 线上问题不可观测、
  不可归因。且**无防复发机制**：2026-08-26 曾做「静默 catch 专项」把 8 处收口，
  十天后再采回升到 10 处（现口径 34 处）——「治了存量、没治增量」。

本守卫把「有意静默」从**默认行为**变成**显式声明**：
  · catch 块内必须含**有效语句**（logger/throw/return/赋值/函数调用…）；仅注释不算；
  · 真属无副作用探测的，写 `// catch-allow: <理由>` 显式豁免（理由必填）；
  · 两者皆无 → fail-closed（附「补 logger」与「写 catch-allow」两条修法）。

豁免标记沿用项目既有惯例（`tests/test_fixture_literal_guard.py` 的 `fixture-allow`、
`tests/test_test_db_naming_convention.py` 的 `test-db-allow`）——「行内标记 + 理由」是
本项目表达「有意为之」的统一语法，不另造机制。

扫描面 = `server/app/**/*.ts`（DEBT-A5 原始范围）。前端两侧（`admin-web/src` 14 处、
`miniprogram` 32 处「仅注释」）另立债务条目，不在本守卫范围——避免一次改三端放大回归面。
"""
import os
import re

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCAN_ROOT = os.path.join(ROOT, "server", "app")

_SKIP_DIRS = {"node_modules", "__pycache__"}

# catch 关键字；捕获块体由平衡括号提取（正则无法可靠配平嵌套花括号）
_CATCH_OPEN_RE = re.compile(r"catch\s*(\([^)]*\))?\s*\{", re.S)

# 同类形态：Promise 空 catch —— `.catch(() => {})` / `.catch(() =>{})`
# （实测 server/app 有 7 处：4 处抄送节点失败静默 + 2 处 rollback + 1 处 seed）
_PROMISE_EMPTY_CATCH_RE = re.compile(r"\.catch\s*\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)")

# 行内豁免标记：`// catch-allow: <理由>`
_ALLOW_RE = re.compile(r"catch-allow\s*:\s*(\S[^\n]*)")


def _strip_comments(text):
    """剥块注释与行注释（保留换行以维持行号）。"""
    text = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.S)
    text = re.sub(r"//[^\n]*", "", text)
    return text


def _iter_ts_files(root):
    for dp, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in _SKIP_DIRS]
        for fn in files:
            if fn.endswith(".ts"):
                yield os.path.join(dp, fn)


def _scan_file(path):
    """返回违规清单：[{line, kind, text}]；kind ∈ {empty, comment_only}。"""
    raw = open(path, encoding="utf-8").read()
    raw_lines = raw.splitlines()
    out = []

    # 形态 ②：Promise 空 catch `.catch(() => {})`（同类，先扫——避免被 ① 的括号配对吞掉）
    for m in _PROMISE_EMPTY_CATCH_RE.finditer(raw):
        line = raw[:m.start()].count("\n") + 1
        probe = raw_lines[line - 1] if line - 1 < len(raw_lines) else ""
        if _ALLOW_RE.search(probe):
            continue
        out.append({"line": line, "kind": "promise_empty",
                    "text": ".catch(() => {}) Promise 空捕获"})

    for m in _CATCH_OPEN_RE.finditer(raw):
        # 平衡括号提取 catch 块体
        i = m.end()
        depth = 1
        while i < len(raw) and depth > 0:
            if raw[i] == "{":
                depth += 1
            elif raw[i] == "}":
                depth -= 1
            i += 1
        body = raw[m.end():i - 1]
        line = raw[:m.start()].count("\n") + 1

        # 豁免标记：catch 所在行 或 块体首行（同行写法 `catch { ... } // catch-allow: x`
        # 通常落在同一物理行；多行写法一般写在 catch 行尾）
        allow_probe = (raw_lines[line - 1] if line - 1 < len(raw_lines) else "") + "\n" + body
        if _ALLOW_RE.search(allow_probe):
            continue

        if body.strip() == "":
            out.append({"line": line, "kind": "empty", "text": "catch {} 纯空"})
        elif _strip_comments(body).strip() == "":
            snippet = " ".join(body.split())[:50]
            out.append({"line": line, "kind": "comment_only",
                        "text": "catch { %s } 仅注释、无有效语句" % snippet})
    return out


def _scan_all():
    """返回 [(relpath, violations)]，仅含存在违规的文件。"""
    results = []
    for p in _iter_ts_files(SCAN_ROOT):
        v = _scan_file(p)
        if v:
            results.append((os.path.relpath(p, ROOT), v))
    return results


def test_no_silent_catch_in_server_app():
    """静默 catch：server/app 的 catch 块不得「无有效语句」（须留痕或显式 catch-allow）。"""
    violations = _scan_all()
    if not violations:
        return
    lines = []
    total = 0
    for rel, vs in violations:
        for v in vs:
            total += 1
            lines.append("  %s:%d [%s]" % (rel, v["line"], v["kind"]))
    detail = "\n".join(lines)
    assert False, (
        "server/app 出现静默 catch（%d 处）—— 异常被吞、零留痕，线上不可观测：\n%s\n"
        "修法（二选一）：\n"
        "  ① 补留痕（首选）：catch 块内加 logger.debug/warn（logger 单源：\n"
        "     import logger from '@adonisjs/core/services/logger'）\n"
        "     —— 兼容/降级类用 debug；业务流程失败用 warn 并写清后果。\n"
        "  ② 显式豁免：该行写 catch-allow 标记 + 理由（理由必填，禁空理由）。\n"
        "背景与分档口径见 docs/方案/2026-09-16-静默catch收口方案.md。"
        % (total, detail)
    )


# ======================================================================
# 守卫的守卫（防空壳）——本仓  刚因「无锚定断言」写出过空壳，故强制三向自证
# ======================================================================

def _scan_text(tmp_path, name, content):
    """把内容写进临时目录并复用 _scan_file 扫描（真实走同一实现，非复制逻辑）。"""
    d = tmp_path / "probe"
    d.mkdir(parents=True, exist_ok=True)
    p = d / name
    p.write_text(content, encoding="utf-8")
    return _scan_file(str(p))


def test_guard_catches_bare_empty_catch(tmp_path):
    """守卫的守卫①：纯空 `catch {}` 必须被拦下。"""
    v = _scan_text(tmp_path, "a.ts", "async function f() {\n  try { await g() } catch {}\n}\n")
    assert v and v[0]["kind"] == "empty", "守卫未能识别纯空 catch —— 守卫是空壳"


def test_guard_catches_comment_only_catch(tmp_path):
    """守卫的守卫②：仅注释 `catch { /* 忽略 */ }` 必须被拦下（报告原口径漏掉的一类）。"""
    v = _scan_text(tmp_path, "b.ts", "async function f() {\n  try { await g() } catch { /* ignore */ }\n}\n")
    assert v and v[0]["kind"] == "comment_only", "守卫未能识别仅注释 catch —— 空壳"


def test_guard_allows_catch_allow_exemption(tmp_path):
    """守卫的守卫③：带 `// catch-allow: <理由>` 必须放行（防守卫过严阻断合法豁免）。"""
    v = _scan_text(
        tmp_path, "c.ts",
        "async function f() {\n  try { await g() } catch { /* 探测无副作用 */ } // catch-allow: 纯探测不关心结果\n}\n",
    )
    assert not v, "合法 catch-allow 豁免被误报：%s" % (v,)


def test_guard_allows_catch_with_logger(tmp_path):
    """守卫的守卫④：有 logger 留痕必须放行（确认「有效语句」判定不误伤）。"""
    v = _scan_text(
        tmp_path, "d.ts",
        "async function f() {\n  try { await g() } catch (e) { logger.debug('降级: %s', e) }\n}\n",
    )
    assert not v, "有 logger 留痕的 catch 被误报（判定过严）：%s" % (v,)


def test_guard_catches_promise_empty_catch(tmp_path):
    """守卫的守卫⑤：Promise 空捕获 `.catch(() => {})` 必须被拦下（同类形态）。"""
    v = _scan_text(
        tmp_path, "e.ts",
        "async function f() {\n  await g().catch(() => {})\n}\n",
    )
    assert v and v[0]["kind"] == "promise_empty", "守卫未能识别 .catch(() => {}) —— 同类缺口"


def test_guard_allows_promise_catch_with_logger(tmp_path):
    """守卫的守卫⑥：`.catch((e) => logger.warn(...))` 必须放行（不误伤合法写法）。"""
    v = _scan_text(
        tmp_path, "f.ts",
        "async function f() {\n  await g().catch((e) => logger.warn({ err: e }, 'fail'))\n}\n",
    )
    assert not v, "合法的 .catch(logger) 被误报：%s" % (v,)


if __name__ == "__main__":
    pytest.main([__file__, "-v"])