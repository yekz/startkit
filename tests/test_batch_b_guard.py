# tests/test_batch_b_guard.py
# 批次B 静态守卫（U-P2-01 / U-P2-02 / U-P2-10）——见 docs/方案/-必然触发缺陷批次B方案.md §三
# 钉死三件事：① approval_form 枚举单源一致（canon ↔ 生成物）且 save 的 ref_id 形态闸放行其 null；
# ② 挂载优先级只允许一个真值源 resolveEffectiveMounts（禁读写两侧再各自长出本地优先级表）；
# ③ FlowEngine 条件分支 eq/ne 必须严格相等（宽松相等曾致 '' == 0 / undefined == null 假命中）。
import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
ENUMS_CANON = ROOT / 'canon.d/data.enums.yaml'
ENUMS_GEN = ROOT / 'server/app/canon-enums.generated.ts'
MOUNT_SVC = ROOT / 'server/app/services/FormMountService.ts'
SUBMIT_SVC = ROOT / 'server/app/services/FormSubmissionService.ts'
FLOW_ENGINE = ROOT / 'server/app/services/lib/FlowEngine.ts'


def _code_lines(text: str):
    out = []
    for i, line in enumerate(text.splitlines(), 1):
        stripped = line.strip()
        if stripped.startswith('//') or stripped.startswith('*') or stripped.startswith('/*'):
            continue
        out.append((i, line))
    return out


def test_files_exist():
    for p in (ENUMS_CANON, ENUMS_GEN, MOUNT_SVC, SUBMIT_SVC, FLOW_ENGINE):
        assert p.exists(), f'守卫目标文件不存在（被移动？同步更新本守卫）: {p}'


def test_enum_approval_form_in_canon_and_generated():
    data = yaml.safe_load(ENUMS_CANON.read_text(encoding='utf-8'))
    values = [v['value'] for v in data['form_mount_ref_type']['values']]
    assert 'approval_form' in values, 'U-P2-01：canon 枚举 form_mount_ref_type 必须含 approval_form'
    gen = ENUMS_GEN.read_text(encoding='utf-8')
    m = re.search(r'form_mount_ref_type:\s*\[([^\]]*)\]', gen)
    assert m, '生成物缺 form_mount_ref_type VALUES 行'
    gen_values = re.findall(r'"([^"]+)"', m.group(1))
    assert set(gen_values) == set(values), (
        f'枚举 canon ↔ 生成物漂移：canon={sorted(values)} gen={sorted(gen_values)}（跑 canon_orchestrator --all）'
    )


def test_save_allows_null_ref_id_for_approval_form():
    text = MOUNT_SVC.read_text(encoding='utf-8')
    assert "NULL_REF_TYPES" in text and re.search(r"\['global',\s*'approval_form'\]", text), (
        'U-P2-01：save() 的 ref_id 形态闸必须把 approval_form 与 global 同列 null-ref 层，否则种子挂载仍不可编辑'
    )


def test_priority_single_source_both_sides():
    mount = MOUNT_SVC.read_text(encoding='utf-8')
    submit = SUBMIT_SVC.read_text(encoding='utf-8')
    assert 'export function resolveEffectiveMounts' in mount, '层级单源函数必须在 FormMountService 导出'
    assert 'resolveEffectiveMounts(rows)[0]' in mount, '读侧 resolveMount 必须经层级单源取首行'
    assert "from './FormMountService.js'" in submit and 'resolveEffectiveMounts(mounts)' in submit, (
        '写侧 resolveMounts 必须 import 并调用层级单源'
    )
    assert 'isHigherPriority' not in submit, 'U-P2-02：写侧禁再长出本地优先级表（第二真值源）'
    assert 'orderByRaw' not in mount or 'CASE ref_type' not in mount, (
        'U-P2-02：读侧禁用 SQL 内嵌 CASE 优先级绕开单源'
    )


def test_flow_engine_strict_equality():
    text = FLOW_ENGINE.read_text(encoding='utf-8')
    body = re.search(r'export function evaluateCondition\(.*?\n\}', text, re.S)
    assert body, 'evaluateCondition 函数体未找到'
    code = body.group(0)
    assert re.search(r"case 'eq': return fv === ev", code), 'eq 分支必须 ==='
    assert re.search(r"case 'ne': return fv !== ev", code), 'ne 分支必须 !=='
    assert not re.search(r'==\s*expr\.value|!=\s*expr\.value', code), (
        'U-P2-10：条件评估禁宽松相等（== / != 与 expr.value 比较）'
    )
    # 点号路径取值已抽成 readInstanceField（CP-01 批：FlowEngine 的 team.owner_id 分支要复用它）；
    # 判据不变——路径缺失须落 undefined 交回 switch 继续判，禁在取值处短路 return false。
    walker = re.search(r'export function readInstanceField\(.*?\n\}', text, re.S)
    assert walker, 'readInstanceField 函数体未找到（点号路径取值不得内联回 evaluateCondition）'
    wcode = walker.group(0)
    assert 'cur == null ? undefined' in wcode, '点号路径缺失须落 undefined 继续判定，禁短路 return false'
    assert 'return false' not in wcode, '取值函数不得自行判失败（判定权在 evaluateCondition 的 switch）'
