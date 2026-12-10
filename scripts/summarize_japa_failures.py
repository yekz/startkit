"""从 Japa 日志里把失败用例与首条错误配对，按错误族聚合成一张归因表。

用法：node --import tsx tests/run_japa.ts > japa.log 2>&1
      python scripts/summarize_japa_failures.py japa.log        # 缺省读工作目录下的 japa.log
"""

from __future__ import annotations

import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ANSI = re.compile(r'\x1b\[[0-9;]*m')


def classify(msg: str) -> str:
    m = msg
    if 'admin_sessions_user_id_foreign' in m:
        return 'A 身份域：admin_sessions 外键（auth.login 写 users.id）'
    if "Cannot read properties of null (reading 'user_id')" in m or "Cannot read properties of null (reading 'token')" in m:
        return 'A 身份域：登录失败的下游空指针'
    if re.search(r'insert into `(task_instances|form_schemas|approval_tasks|audit_logs|comments|ai_conversations)`', m):
        return 'A 身份域：其它人员列外键指向 members'
    if 'Duplicate entry' in m:
        return 'B 造数唯一键冲突'
    if 'unsupported image format' in m:
        return 'C 图片解码（sharp 夹具）'
    if 'is not defined' in m:
        return 'D 常量/导入缺失'
    if m.startswith('Expected') or m.startswith('The expression evaluated'):
        return 'E 断言漂移（契约/取值域）'
    return 'Z 其它'


def main() -> int:
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path('japa.log')
    text = ANSI.sub('', path.read_text(encoding='utf-8', errors='replace'))
    lines = text.split('\n')

    failures: list[tuple[str, str]] = []
    cur: str | None = None
    for line in lines:
        if line.startswith('> '):
            cur = line[2:].strip()
        elif cur and line.startswith('ℹ '):
            failures.append((cur, line[2:].strip()))
            cur = None

    # 同名用例可能重复出现（含 Setup hook 变体），去重保序
    seen: set[tuple[str, str]] = set()
    uniq = [f for f in failures if not (f in seen or seen.add(f))]

    fam: Counter[str] = Counter()
    per_family: dict[str, list[str]] = defaultdict(list)
    for name, msg in uniq:
        k = classify(msg)
        fam[k] += 1
        per_family[k].append(f'{name}  ←  {msg[:80]}')

    print(f'失败用例 {len(uniq)} 条，分 {len(fam)} 族：\n')
    for k, n in fam.most_common():
        print(f'[{n:>3}] {k}')
    print()
    for k, _ in fam.most_common():
        print(f'── {k} ──')
        for item in per_family[k][:12]:
            print('   ' + item)
        if len(per_family[k]) > 12:
            print(f'   … 另有 {len(per_family[k]) - 12} 条')
        print()
    return 0


if __name__ == '__main__':
    sys.exit(main())
