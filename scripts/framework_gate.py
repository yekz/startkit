#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
框架能力复用门禁（启发式 WARN 模式）— 2026-09-01 老板裁定 A：WARN 先行

职责：扫描 staged diff 中 server/app/**/*.ts 的【新增行】，启发式检出「绕过框架能力」的反模式，
      编号与 docs/方案/2026-09-01-框架能力优先开发规范.md 的 R 编号一致，给出 WARN。
      WARN 语义由调用方（pre-commit）裁定：默认不阻断，设 FRAMEWORK_GATE_STRICT=1 转 fail-closed。

检出项（v1，宁缺毋滥）：
  R5  新增 console.log( → 应走 logger（先例 app/services/feishu.ts）
  R7  手写日期拼串（getFullYear/getMonth/getDate/padStart(2,'0')/toISOString 切串）→ 应走 @app/common fmt
  R2  新增 controller 文件未出现 validateSchema → 应走 app/validators（存量先例 19/29 控制器）
  R1  新增 whereIn + Map/Set 组合（疑似两段式名称反查）→ 应走 preload；
      若命中规范 §2 例外（范围过滤/权限解析/timeline JSON/withTrashed 保留已删店名）属不改场景，
      本检查提示人工对照即可。

不可机械检出（v1 不做，记入规范演进）：R3 transformer 绕过、R6 自研锁、R4 Drive 绕过。

退出码：0 = 无警告；1 = 有警告（是否阻断由调用方决定）。
"""

import re
import subprocess
import sys
from pathlib import Path

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROPES = {
    'R5': ('新增 console.log( 裸日志', '应走 logger（先例 app/services/feishu.ts:47）——规范 R5'),
    'R7': ('手写日期格式化拼串', '应走 @app/common fmt（east8Today/formatDate/pad）——规范 R7'),
    'R2': ('新增 controller 未使用 validateSchema', '应走 app/validators/validate.js 的 validateSchema ——规范 R2'),
    'R1': ('whereIn + Map/Set 组合疑似名称反查', '应走 Lucid preload；如属范围过滤/权限解析/timeline JSON/withTrashed 例外则对照规范 §2 保留并注释理由'),
}

_COMMENT_START = ('//', '/*', '*', '#')
_RE_CONSOLE = re.compile(r'console\.log\s*\(')
_RE_DATE = re.compile(r"getFullYear\(\)|getMonth\(\)|getDate\(\)|padStart\(\s*2\s*,\s*['\"]0['\"]\s*\)|toISOString\(\).{0,20}slice\(")
_RE_WHEREIN = re.compile(r'\bwhere(In|NotIn)\s*\(')
_RE_NEW_MAP = re.compile(r'new\s+Map\s*(?:<|\()')
_RE_SET = re.compile(r'\.set\s*\(')


def parse_diff(diff_text: str):
    """把 `git diff --cached -U3` 输出切分为文件段：{path, is_new, added[]}"""
    files, cur = [], None
    for line in diff_text.splitlines():
        if line.startswith('diff --git'):
            if cur:
                files.append(cur)
            m = re.match(r'diff --git a/(.*?) b/(.*)$', line)
            cur = {'path': m.group(2) if m else '?', 'is_new': False, 'added': []}
        elif cur is not None:
            if line.startswith('new file mode'):
                cur['is_new'] = True
            elif line.startswith('+') and not line.startswith('+++'):
                cur['added'].append(line[1:])
    if cur:
        files.append(cur)
    return files


def _is_comment(line: str) -> bool:
    return line.lstrip().startswith(_COMMENT_START)


def scan_file(f: dict) -> list[dict]:
    """对一个文件段做全部启发式检查，返回 [{rule, path, reason, hint, sample}]"""
    out = []
    path = f['path']
    added = f['added']

    # R5 / R7：逐新增行（注释行跳过）
    for ln in added:
        if _is_comment(ln):
            continue
        if _RE_CONSOLE.search(ln):
            out.append({'rule': 'R5', 'path': path, 'reason': ROPES['R5'][0], 'hint': ROPES['R5'][1], 'sample': ln.strip()[:120]})
        if _RE_DATE.search(ln):
            out.append({'rule': 'R7', 'path': path, 'reason': ROPES['R7'][0], 'hint': ROPES['R7'][1], 'sample': ln.strip()[:120]})

    # R2：新增 controller 整文件未消费 validateSchema
    # 新文件无旧版本 → diff 全部行都是 + 行（无 context 行），added 即完整内容，无需读磁盘。
    if f['is_new'] and re.search(r'app/controllers/[^/]+\.ts$', path):
        content = '\n'.join(added)
        if 'validateSchema' not in content:
            out.append({'rule': 'R2', 'path': path, 'reason': ROPES['R2'][0], 'hint': ROPES['R2'][1], 'sample': ''})

    # R1：新增区既有 whereIn 又出现 new Map( 或 .set( 填充（疑似两段式名称反查）
    if any(_RE_WHEREIN.search(l) for l in added) and (
        any(_RE_NEW_MAP.search(l) for l in added) or any(_RE_SET.search(l) for l in added)
    ):
        out.append({'rule': 'R1', 'path': path, 'reason': ROPES['R1'][0], 'hint': ROPES['R1'][1], 'sample': ''})

    return out


def scan(diff_text: str) -> list[dict]:
    warns = []
    for f in parse_diff(diff_text):
        warns.extend(scan_file(f))
    return warns


def main() -> int:
    diff_text = subprocess.run(
        ['git', '-c', 'core.quotePath=false', 'diff', '--cached', '-U3', '--', 'server/app'],
        capture_output=True, text=True,
        encoding="utf-8", errors="replace",
    ).stdout

    warns = scan(diff_text)
    if not warns:
        print('[framework_gate] ✅ 无框架能力反模式（staged server/app/*.ts）')
        return 0

    for w in warns:
        loc = f"{w['path']}" + (f"  →  {w['sample']}" if w['sample'] else '')
        print(f"[framework_gate] ⚠️ [{w['rule']}] {w['reason']}：{loc}")
        print(f"                 ↳ {w['hint']}")
    print(f'[framework_gate] 发现 {len(warns)} 处警告；WARN 模式由 pre-commit 裁定（FRAMEWORK_GATE_STRICT=1 转严格）')
    return 1


if __name__ == '__main__':
    sys.exit(main())