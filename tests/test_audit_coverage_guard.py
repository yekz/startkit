"""R-AUDT-1（全量审计日志）写侧覆盖守卫——老板 2026-10-18 裁「乙」口径的执法面。

判据＝静态反查，禁按 action 名动词分类（不引入命名约定债）：
  1. 取 `server/app/api/registry.ts` 的 ACTION_META 全集（action 唯一在册源）；
  2. 逐枚解析 handler（前缀 → 模块，ACTION_TO_HANDLER 覆盖优先，聚合出口按 re-export 追真身）；
  3. 方法体内出现 DB 写原语＝写腿；出现 `audit(`＝该写腿已落 audit_logs；
  4. 写腿且无 audit ⇒ 必须整批命中 `tests/audit_write_coverage_baseline.txt`（等式棘轮，
     新增即红、修好不删条目也红）；team_id 由 audit() 从 ctx 注入，基线不豁免读路径。
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REGISTRY = ROOT / 'server' / 'app' / 'api' / 'registry.ts'
CTRL_DIR = ROOT / 'server' / 'app' / 'controllers'
BASELINE = ROOT / 'tests' / 'audit_write_coverage_baseline.txt'

WRITE_RE = re.compile(
    r"\.(?:create|createMany|save|insert|update|updateOrCreate|delete|deleteById?|patch|truncate)\s*\("
    r"|\bINSERT\s+|\bUPDATE\s+\w+\s+SET|\bDELETE\s+FROM|\.execute\(\)"
)
AUDIT_RE = re.compile(r"\b(?:audit|auditLog|logAudit)\s*\(")


def _block(src: str, marker: str) -> str:
    i = src.index(marker)
    j = src.index('{', src.index('=', i))
    depth = 0
    for k in range(j, len(src)):
        if src[k] == '{':
            depth += 1
        elif src[k] == '}':
            depth -= 1
            if depth == 0:
                return src[j:k + 1]
    raise AssertionError('registry.ts 花括号不配对：%s' % marker)


def _method_body(text: str, method: str) -> str:
    m = re.search(rf"(?:async\s+)?{re.escape(method)}\s*\(.*?\)\s*(?::[^={{]*)?\{{", text, re.S)
    if not m:
        return ''
    start = m.end() - 1
    depth = 0
    for k in range(start, len(text)):
        if text[k] == '{':
            depth += 1
        elif text[k] == '}':
            depth -= 1
            if depth == 0:
                return text[start:k + 1]
    return text[start:]


def _resolve(file: Path, method: str, depth: int = 0):
    if not file.exists():
        return None, ''
    text = file.read_text(encoding='utf-8')
    body = _method_body(text, method)
    if body:
        return file, body
    if depth >= 3:
        return None, ''
    for m in re.finditer(r"export\s*\{([^}]*)\}\s*from\s*'\./([\w./-]+?)\.js'", text, re.S):
        names = [n.strip().split(' as ')[-1].strip() for n in m.group(1).split(',')]
        if method in names:
            found, b2 = _resolve(file.parent / (m.group(2) + '.ts'), method, depth + 1)
            if b2:
                return found, b2
    return None, ''


def scan() -> tuple[set[str], set[str], set[str]]:
    """返回 (未解析 action, 写腿 action, 写腿且无 audit 的 action)。"""
    src = REGISTRY.read_text(encoding='utf-8')
    imports = dict(re.findall(r"import \* as (\w+) from '\.\./controllers/([\w./-]+?)\.js'", src))
    modules = dict(re.findall(r'^\s{2}(\w+):\s(\w+),', _block(src, 'ACTION_TO_MODULE: Record'), re.M))
    explicit = {
        m.group(1): (m.group(2), m.group(3))
        for m in re.finditer(
            r"'([\w.]+)':\s*\{\s*module:\s*(\w+),\s*method:\s*'(\w+)'", _block(src, 'ACTION_TO_HANDLER: Record')
        )
    }
    actions = set(re.findall(r"^\s{2}'([\w.]+)':\s*\{", _block(src, 'ACTION_META: Record'), re.M))
    unresolved, writes, write_no_audit = set(), set(), set()
    for act in sorted(actions):
        prefix, _, tail = act.partition('.')
        module, method = explicit.get(act, (modules.get(prefix), tail))
        if not module or module not in imports:
            unresolved.add(act)
            continue
        file, body = _resolve(CTRL_DIR / (imports[module] + '.ts'), method or '')
        if not body:
            unresolved.add(act)
            continue
        if WRITE_RE.search(body):
            writes.add(act)
            if not AUDIT_RE.search(body):
                write_no_audit.add(act)
    return unresolved, writes, write_no_audit


def load_baseline() -> dict[str, str]:
    out: dict[str, str] = {}
    for raw in BASELINE.read_text(encoding='utf-8').splitlines():
        line = raw.strip()
        if not line or line.startswith('#'):
            continue
        parts = line.split('|')
        assert len(parts) == 3, '基线行须为 `类别|action|归因` 三段：%s' % line
        kind, action, reason = (p.strip() for p in parts)
        assert kind in ('exempt', 'gap'), '基线类别只许 exempt/gap：%s' % line
        assert reason, '基线条目必须带归因，禁空壳登记：%s' % line
        assert action not in out, '基线重复登记同一 action：%s' % action
        out[action] = '%s:%s' % (kind, reason)
    return out


def diff_against_baseline(derived: set[str], baseline: dict[str, str]) -> tuple[set[str], set[str]]:
    """(基线外的新缺口, 基线内已不成立的条目)。"""
    return derived - set(baseline), set(baseline) - derived


def test_registry_actions_all_resolve():
    unresolved, writes, _ = scan()
    assert not unresolved, (
        'ACTION_META 有 %d 枚 action 解析不到 handler（注册表与控制器漂移，审计覆盖闸失去判据）：%s'
        % (len(unresolved), sorted(unresolved)[:10])
    )
    assert writes, '扫描未命中任何写腿＝判据正则失效，禁以「零缺口」冒充通过'


def test_write_side_audit_matches_baseline():
    _, _, write_no_audit = scan()
    baseline = load_baseline()
    new_gaps, stale = diff_against_baseline(write_no_audit, baseline)
    assert not new_gaps, (
        '新增写侧未落 audit_logs 的 action（补 audit( 或经老板裁后带归因入基线）：%s' % sorted(new_gaps)
    )
    assert not stale, '基线内条目已落 audit( 或不复存在，必须删条目随批提交：%s' % sorted(stale)


def test_baseline_gap_leg_is_enforced():
    """守卫的守卫：喂一份「基线外多一枚写侧 action」的输入，比对腿必须报红。"""
    missing, stale = diff_against_baseline({'team.create'}, {'item.save': 'gap:示例'})
    assert missing == {'team.create'} and stale == {'item.save'}, (
        '等式棘轮比对失效＝基线成了摆设（missing=%s stale=%s）' % (sorted(missing), sorted(stale))
    )
    ok_missing, ok_stale = diff_against_baseline({'item.save'}, {'item.save': 'gap:示例'})
    assert not ok_missing and not ok_stale
