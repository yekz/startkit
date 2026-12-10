#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""framework_gate 自证测试（守卫的守卫）。

验证 scripts/framework_gate.py 的启发式：
  - 能检出 console.log / 手写日期 / R1 whereIn+Map / R2 新 controller 无 validateSchema
  - 不误伤注释里的 console.log、合法 preload 用法、不含 whereIn 的文件（FULL staging 退化场景）
"""
import sys
from pathlib import Path

R = Path(__file__).resolve().parent.parent  # tests/ → 项目根
sys.path.insert(0, str(R / 'scripts'))

from framework_gate import parse_diff, scan  # noqa: E402

# Windows 控制台默认 GBK：本脚本自跑时的 ✅/❌ 汇总会抛 UnicodeEncodeError，
# 把「哪条判据失败」整块吞掉。范式见 tools/canon_orchestrator.py:42-44。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")


def make_diff(files):
    """把文件段字典拼成 git diff 文本（含 + 行/minus 行）"""
    lines = []
    for f in files:
        lines.append(f'diff --git a/{f["path"]} b/{f["path"]}')
        lines.append(f'--- a/{f["path"]}')
        lines.append(f'+++ b/{f["path"]}')
        for line in f['added']:
            lines.append('+' + line)
        if f.get('is_new'):
            lines.insert(1, 'new file mode 100644')
    return '\n'.join(lines)


def files(**kw):
    return [{'path': 'server/app/controllers/NewCtrl.ts', 'added': [], **kw}]


def test_parse_diff_splits_files():
    d = make_diff([
        {'path': 'server/app/controllers/A.ts', 'added': ['const a = 1']},
        {'path': 'server/app/controllers/B.ts', 'added': ['const b = 2']},
    ])
    parsed = parse_diff(d)
    assert len(parsed) == 2, parse_diff(d)
    assert parsed[0]['added'] == ['const a = 1']
    assert parsed[1]['added'] == ['const b = 2']


def test_detects_console_log():
    d = make_diff(files(added=['  console.log("debug")']))
    warns = scan(d)
    assert any(w['rule'] == 'R5' for w in warns), warns


def test_ignores_console_log_in_comment():
    d = make_diff(files(added=['  // console.log("commented")']))
    assert scan(d) == []


def test_detects_manual_date_formatting():
    d = make_diff(files(added=[f'  const d = `${{date.getFullYear()}}-${{date.getMonth()}}`']))
    warns = scan(d)
    assert any(w['rule'] == 'R7' for w in warns), warns


def test_detects_wherein_plus_map():
    d = make_diff(files(added=[
        "  const ids = rows.map(r => r.user_id)",
        "  const m = new Map()",
        "  await Users.query().whereIn('id', ids)",
    ]))
    warns = scan(d)
    assert any(w['rule'] == 'R1' for w in warns), warns


def test_new_controller_without_validator():
    # is_new 且未用 validateSchema → R2；added 即完整内容，纯内存判定不读磁盘
    d = make_diff(files(added=['  export default class NewCtrl {}'], is_new=True))
    warns = scan(d)
    assert any(w['rule'] == 'R2' for w in warns), warns


def test_new_controller_with_validator_ok():
    d = make_diff(files(added=['  const data = await validateSchema(s, b)'], is_new=True))
    assert scan(d) == []


def test_no_wherein_in_diff_no_warn():
    # 只有 preload 合法用例，无 whereIn → 不触发 R1
    d = make_diff(files(added=[
        "  await TeamMembers.query().preload('user').where('team_id', 1)",
    ]))
    assert scan(d) == []


if __name__ == '__main__':
    fns = [v for k, v in sorted(globals().items()) if k.startswith('test_') and callable(v)]
    failed = 0
    for fn in fns:
        try:
            fn()
            print(f'✅ {fn.__name__}')
        except AssertionError as e:
            failed += 1
            print(f'❌ {fn.__name__}: {e}')
    sys.exit(1 if failed else 0)