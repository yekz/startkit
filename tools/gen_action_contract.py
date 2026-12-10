#!/usr/bin/env python3
"""gen_action_contract.py — 从 server/app/validators/*.ts 的 *_ACTIONS 映射块
+ api/registry.ts 的 ACTION_META 键集，生成 packages/common/action-contract.d.ts。

用法：
  python tools/gen_action_contract.py              # dry-run
  python tools/gen_action_contract.py --write       # 写入文件

职责（两段式，勿合并）：
  1) 一致性预检：validator *_ACTIONS 绑定的 action 必须都在 ACTION_META 登记
     （孤儿/拼写错误 → FAIL 阻断）。这是守卫，不可绕过。
  2) --write 时才委托 server/scripts/gen_action_types.ts（TS compiler API）生成精确 in/out。
     Python 侧只产出「无精确类型」的粗版，实际落盘以 TS 版为准。
  3) --write 同批生成两端共享的 `action-keys.generated.ts`（运行时按键白名单），
     判据单源＝tools/survey_contract_in_blast.js 的 legalKeysOf()，两份目标件按字节同步。

2026-09-06 修正（P1）：ACTION_META 的读取路径从
  server/app/controllers/ApiController.ts  →  server/app/api/registry.ts
原因：2026-09-06「四重注册表抽到 api/registry.ts」重构后 ApiController 仅剩 re-export，
导致 parse_action_meta() 返回空集 → 58 个绑定全判为孤儿 → 预检 exit(1) 空转，
新增 action 无法进入 ActionName 联合类型。
"""
from __future__ import annotations
import re, sys, os
from pathlib import Path

# Windows 控制台默认 GBK：⚠️/❌ 那两行**正是失败时才打**的汇总，崩在这里等于把门禁结论吞掉
# （实测 ：ACTION_META 缺登记，真实清单永远打不出来）。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
SERVER = ROOT / 'server'
VAL = SERVER / 'app' / 'validators'
# ACTION_META 于  从 ApiController.ts 迁入 api/registry.ts（ApiController 仅 re-export）
API_REGISTRY = SERVER / 'app' / 'api' / 'registry.ts'
OUT = ROOT / 'packages' / 'common' / 'action-contract.d.ts'
# 两端运行时「按键白名单断言」的共享产物：同一份字节落两处（type-only 契约之外的第二枚生成物）
ACTION_KEYS_OUTS = (
    ROOT / 'admin-web' / 'src' / 'api' / 'action-keys.generated.ts',
    ROOT / 'miniprogram' / 'utils' / 'action-keys.generated.ts',
)
SURVEY = ROOT / 'tools' / 'survey_contract_in_blast.js'
KEYS_TMP_DIR = ROOT / 'scripts' / 'tmp' / 'action-keys'

def parse_action_meta() -> set[str]:
    """从 api/registry.ts 提取 ACTION_META 里的所有 action 名"""
    content = API_REGISTRY.read_text(encoding='utf-8')
    actions = set()
    in_block = False
    for line in content.split('\n'):
        if 'const ACTION_META' in line:
            in_block = True
            continue
        if in_block:
            if line.strip().startswith('}'):
                break
            m = re.match(r"\s*'([^']+)'\s*:\s*\{", line)
            if m:
                actions.add(m.group(1))
    return actions

def parse_validator_actions() -> dict[str, tuple[str, str]]:
    """扫所有 validator 文件的 *_ACTIONS 块，返回 { action_name: (validator_filename, schema_name) }"""
    result = {}
    for vf in VAL.glob('*.ts'):
        if vf.name == 'validate.ts':
            continue
        content = vf.read_text(encoding='utf-8')
        # 找 _ACTIONS 常量块
        for cm in re.finditer(r"export const (\w+_ACTIONS)\s*=\s*\{([^}]+)\}", content, re.DOTALL):
            block = cm.group(2)
            # 逐行匹配 'action.name': SchemaName
            for am in re.finditer(r"\s*'([^']+)'\s*:\s*(\w+)", block):
                action = am.group(1)
                schema = am.group(2)
                result[action] = (vf.stem, schema)  # 用 stem（不含 .ts）
    return result

def generate_dts(meta_actions: set[str], validator_bindings: dict) -> str:
    """生成 action-contract.d.ts 内容"""
    lines = [
        '// ───────────────────────────────────────────────────────────────',
        '// action-contract.d.ts — 自动生成，勿手动修改',
        '// Source: server/app/validators/*_ACTIONS + ApiController ACTION_META',
        '// Generator: tools/gen_action_contract.py',
        '// ⚠️ 注意：本文件是消费侧纯类型，不依赖 server/node_modules 的 @vinejs/vine',
        '//    入参类型暂为 Record<string, unknown>（VineInfer 精确类型待 Phase 2 展开）',
        '// ───────────────────────────────────────────────────────────────',
        '',
        '/** 单个 action 的契约：入参 in + 出参 out */',
        'export interface ActionContractEntry {',
        '  /** action 入参（Vine schema 校验后字段；精确类型待 Phase 2 从 VineInfer 展开） */',
        '  in: Record<string, unknown>',
        '  /** action 出参（Transformer 返回类型；未完成时为 unknown） */',
        '  out: unknown',
        '}',
        '',
        '/** 全局 ActionContract 接口：每个 action 一个键 */',
        'export interface ActionContract {',
    ]

    # 按 action 名排序
    sorted_actions = sorted(meta_actions)

    # 统一生成 ActionContractEntry（入参暂为 Record<string, unknown>，schema 绑定仅注释标记）
    # Phase 2 再从 Vine schema 展开精确字段类型（避免消费侧依赖 @vinejs/vine）
    for action in sorted_actions:
        if action in validator_bindings:
            val_stem, schema = validator_bindings[action]
            lines.append(f"  '{action}': ActionContractEntry  // schema: {val_stem}.{schema}")
        else:
            lines.append(f"  '{action}': ActionContractEntry")

    lines += [
        '}',
        '',
        '/** 所有 action 名的联合类型 */',
        'export type ActionName = keyof ActionContract',
        '',
    ]

    return '\n'.join(lines)

def emit_action_keys() -> None:
    """生成两端共享的按键白名单产物，并把同一份字节同步到 admin-web／miniprogram。

    判据单源＝`tools/survey_contract_in_blast.js --emit-keys`（内部复用 legalKeysOf()，
    即契约 `in` ∪ registry defaults ∪ 实体 id 键）。产物落 `scripts/tmp/action-keys/` 后
    逐字节复制，避免两端各生成一次产生漂移。任一环节失败即抛错，禁留下半边产物。
    """
    import shutil, subprocess

    KEYS_TMP_DIR.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        ['node', str(SURVEY), '--emit-keys', str(KEYS_TMP_DIR)],
        cwd=str(ROOT),
        capture_output=True, text=True, encoding='utf-8',
    )
    print(result.stdout)
    if result.returncode != 0:
        print(f"❌ --emit-keys 失败 (rc={result.returncode})")
        print(result.stderr)
        sys.exit(1)

    produced = KEYS_TMP_DIR / 'action-keys.generated.ts'
    if not produced.is_file():
        print(f"❌ --emit-keys 退出 0 但产物缺失：{produced}")
        sys.exit(1)
    for out in ACTION_KEYS_OUTS:
        shutil.copyfile(produced, out)
        print(f"✅ 已同步 {out.relative_to(ROOT).as_posix()}（{out.stat().st_size} bytes）")


def main(write=False):
    meta_actions = parse_action_meta()
    validator_bindings = parse_validator_actions()

    print(f"ACTION_META: {len(meta_actions)} actions")
    print(f"_ACTIONS bindings: {len(validator_bindings)} actions")

    # 一致性校验
    unknown_actions = set(validator_bindings.keys()) - meta_actions
    if unknown_actions:
        print(f"\n⚠️  FAIL: *_ACTIONS 中存在 ACTION_META 未登记的 action ({len(unknown_actions)}):")
        for a in sorted(unknown_actions):
            print(f"  - '{a}'")
        print("→ 这些 action 可能是废弃或拼写错误，请检查后再运行")
        sys.exit(1)

    unbound_actions = meta_actions - set(validator_bindings.keys())
    if unbound_actions:
        print(f"\n⚠️  WARN: ACTION_META 中有 {len(unbound_actions)} 个 action 无 schema 绑定（走硬编码参数或无入参）")
        # 打印前 10 个作为参考
        for a in sorted(unbound_actions)[:10]:
            print(f"  - '{a}'")
        if len(unbound_actions) > 10:
            print(f"  ... 还有 {len(unbound_actions) - 10} 个")

    # 生成
    if write:
        # --write → 委托 TS compiler API 脚本（精确类型提取）
        import subprocess
        ts_script = ROOT / 'server' / 'scripts' / 'gen_action_types.ts'
        print(f"\n🚀 委托 TS 脚本生成精确类型版...")
        result = subprocess.run(
            ['node', '--import', 'tsx', str(ts_script)],
            cwd=str(ROOT / 'server'),
            capture_output=True, text=True
        )
        print(result.stdout)
        if result.returncode != 0:
            print(f"❌ TS 脚本失败 (rc={result.returncode})")
            print(result.stderr)
            sys.exit(1)
        print(f"✅ action-contract.d.ts 已由 TS 脚本重生成")
        emit_action_keys()
    else:
        # dry-run → 自己生成简单版做预览
        dts_content = generate_dts(meta_actions, validator_bindings)
        print(f"\n📋 dry-run（简单版预览；--write 调 TS 脚本生成精确版）")
        print(f"   简单版内容长度 {len(dts_content)} bytes")
        print("\n--- 预览（前 20 行）---")
        for line in dts_content.split('\n')[:20]:
            print(line)
        print("...")

if __name__ == '__main__':
    write = '--write' in sys.argv
    main(write=write)
