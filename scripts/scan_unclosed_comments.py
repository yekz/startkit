"""扫描 server/tests 下未闭合的块注释（一次性排查工具）。

为什么需要：仓库里出现过「编辑时截掉了 `*/`」导致的隐性坏死——块注释一路吞到底下的
`const` 声明，运行期才以 `X is not defined` 的形式暴露（`auth_session_user.spec.ts`
的 `USER_KEYS` 即此形态）。

判定口径（2026-11-09 收口，只报「未闭合」，不再按续行体例猜）：
  ① 找不到任何 `*/`：一路吞到文件尾 → 报「未闭合」。
  ② 找到的 `*/` 是假收尾 → 按未闭合处理，继续找下一条真收尾：
     - 落在行注释里（同一行 `*/` 之前以 `//` 开头）；
     - 落在字符串字面量里（同一行 `*/` 之前有按代码位开启、未闭合的引号）；
     - 收尾符与开注释**不在同一行**、且收尾符同行前缀本身就是代码语句
       （`const` / `let` / `function` / `}` …）——这是「`/**` 开注释、下一行
       代码连同 `*/` 一起被吞」的两行形态，真注释不会把语句紧贴在收尾符前面。
       同一行内开闭的 `/* … */` 一律视为正常闭合，避开 `} catch { /* 非 JSON */ }`
       这类单行注释的假红。
  已闭合的注释**不看续行形态**：散文续行（不以 `*` 开头）、示例代码块都不再误报。
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

TESTS = Path(__file__).resolve().parent.parent / 'server' / 'tests'

BS = chr(92)  # 反斜杠

# 代码语句起始词：出现在 `*/` 同行前缀里即视为「吞代码」。
CODE_START = re.compile(
    r'^(?:const|let|var|function|class|import|export|interface|type|enum|return|'
    r'if|for|while|switch|do|try|throw|await|async|break|continue|case|default|})'
)


def _is_code_prefix(text: str) -> bool:
    return bool(CODE_START.match(text.strip()))


def _fake_closer(src: str, j: int) -> bool:
    """`*/`（start_index=j）是否落在行注释或字符串里 = 假收尾。"""
    line_start = src.rfind(chr(10), 0, j) + 1
    prefix = src[line_start:j]
    # ① 行注释里的 `*/`：`// x */`（只认行首形态，避免把 URL 的 `://` 当注释）
    if prefix.lstrip().startswith('//'):
        return True
    # ② 字符串里的 `*/`：按代码位判定开启的引号（`it's` 的撇号不认）
    quote = None
    prev = ''
    k = 0
    while k < len(prefix):
        ch = prefix[k]
        if quote:
            if ch == BS:
                k += 2
                continue
            if ch == quote:
                quote = None
            k += 1
            continue
        if ch in ('"', "'", '`'):
            if prev == '' or not (prev.isalnum() or prev == '_'):
                quote = ch
        if not ch.isspace():
            prev = ch
        k += 1
    return quote is not None


def _find_closer(src: str, pos: int) -> tuple[int | None, str]:
    """从 pos（开注释 `/*` 之后）起找真收尾。返回 (下标, 'ok' | 'eof') 或 (下标, 'swallow')。

    「吞代码」判据只在收尾符与开注释**不在同一行**时生效。同一行内开闭的
    `/* … */`（如 `} catch { /* 非 JSON */ }`）的前缀必然包含开注释之前的代码，
    拿它判 code-start 会把单行注释全判成坏死。
    """
    open_line_start = src.rfind(chr(10), 0, pos) + 1
    j = pos
    while True:
        k = src.find('*/', j)
        if k < 0:
            return None, 'eof'
        if _fake_closer(src, k):
            j = k + 2
            continue
        line_start = src.rfind(chr(10), 0, k) + 1
        if line_start != open_line_start and _is_code_prefix(src[line_start:k]):
            return k, 'swallow'
        return k, 'ok'


def scan(src: str) -> list[str]:
    i, n = 0, len(src)
    line = 1
    problems: list[str] = []
    while i < n:
        ch = src[i]
        if ch == '\n':
            line += 1
            i += 1
        elif src.startswith('//', i):
            j = src.find('\n', i)
            i = n if j < 0 else j
        elif src.startswith('/*', i):
            start_line = line
            end, kind = _find_closer(src, i + 2)
            if kind == 'eof' or end is None:
                problems.append(f'L{start_line}: 块注释未闭合')
                break
            close_line = start_line + src.count('\n', i, end)
            if kind == 'swallow':
                body = src[i + 2:end]
                head = body.strip().split('\n')[-1][:70]
                problems.append(
                    f'L{close_line}: 块注释未闭合（`*/` 前同行是代码，疑吞代码）：{head}'
                )
            line = close_line
            i = end + 2
        elif ch in ('"', "'", '`'):
            quote = ch
            i += 1
            while i < n:
                if src[i] == BS:
                    i += 2
                    continue
                if src[i] == quote:
                    i += 1
                    break
                if src[i] == '\n':
                    line += 1
                i += 1
        else:
            i += 1
    return problems


def main() -> int:
    total = 0
    for p in sorted(TESTS.rglob('*.ts')):
        probs = scan(p.read_text(encoding='utf-8'))
        if probs:
            total += len(probs)
            print(f'{p} → {probs}')
    print(f'完成：{total} 处块注释问题')
    return 0 if total == 0 else 1


if __name__ == '__main__':
    sys.exit(main())
