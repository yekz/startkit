#!/usr/bin/env python3
# gen_approval_registry.py — 由 data.capabilities.yaml 生成审批类型注册表 TS 常量
#
# 生成目标：server/app/approval-registry.generated.ts
#   导出 APPROVAL_REGISTRY（kind → {label, visible_in_center, capabilities}）
#       REGISTRY_KINDS（= Object.keys(APPROVAL_REGISTRY)，参数校验白名单）
#       REGISTRY_PUBLIC（= REGISTRY_KINDS 中 visible_in_center=true 的子集，前端可见）
#
# 能力矩阵计算：
#   - common 数组所有项 → 全域 true
#   - domains.{kind}.optional 列出的项 → 该域 true
#   - 其余能力（含 optional 未列的） → false
#
# 用法：python tools/gen_approval_registry.py --write   # 写入生成物
#      python tools/gen_approval_registry.py --stdout  # 只打印文本
#
# 接入新审批类型流程（完整清单见 docs/services/审批注册表与接入流程.md）：
#   1. canon.d/data.capabilities.yaml → domains.{new_kind} 加条目
#   2. python tools/canon_orchestrator.py --all → 本脚本自动生成注册表
#   3. ApprovalCenterController.ts 的 OP_DISPATCH 加 handler（approve/reject/rollback/... 各加一行）
#   4. ApprovalCenterController.detail() 加 domain 数据组装 collector
#   5. 前端零改动（kindOptions 从 approval.registry 动态获取）
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

try:
    from canon_schema import load_canon
except ImportError:
    sys.path.insert(0, REPO_ROOT)
    from tools.canon_schema import load_canon


def _bool_cap(name: str, caps_common: list, opt_in_domain: list) -> str:
    """生成 TS 布尔字面量：common 全域 true；optional 里列出 → true；否则 false"""
    if name in caps_common:
        return 'true'
    if name in opt_in_domain:
        return 'true'
    return 'false'


def render() -> str:
    canon = load_canon()
    caps = canon.data.capabilities

    # 收集全部能力 key（common + optional）
    common_keys = list(caps.common.keys())
    optional_keys = list(caps.optional.keys())
    all_keys = common_keys + optional_keys

    L = []
    L.append('// approval-registry.generated.ts — 审批类型注册表（机器生成，禁止手改）')
    L.append('// 源：canon.d/data.capabilities.yaml（common + optional + domains）')
    L.append('// 命令：python tools/canon_orchestrator.py --all')
    L.append('//')
    L.append('// 消费方：server/app/controllers/ApprovalCenterController.ts')
    L.append('//   - validateOpParams 白名单：REGISTRY_KINDS')
    L.append('//   - buildActions 能力判断：APPROVAL_REGISTRY[kind].capabilities.canXxx')
    L.append('//   - approval.registry API：REGISTRY_PUBLIC → 前端列表筛选 tab')
    L.append('')

    # 类型定义
    L.append('export interface ApprovalCapability {')
    for k in all_keys:
        L.append(f'  {k}: boolean')
    L.append('}')
    L.append('')
    L.append('export interface ApprovalKindConfig {')
    L.append('  kind: string')
    L.append('  label: string')
    L.append('  visible_in_center: boolean  // 是否在审批中心列表筛选 tab 展示')
    L.append('  admin_perms: string[]       // 全店可见（管理视角）所需权限点，任一命中即可；owner 恒可见')
    L.append('  capabilities: ApprovalCapability')
    L.append('}')
    L.append('')

    # 注册表常量
    L.append('/** 审批类型注册表（SSOT：canon.d/data.capabilities.yaml） */')
    L.append('export const APPROVAL_REGISTRY: Record<string, ApprovalKindConfig> = {')

    for kind, dv in caps.domains.items():
        visible = getattr(dv, 'visible_in_center', True)
        optional_list = list(getattr(dv, 'optional', []) or [])
        admin_perms = list(getattr(dv, 'admin_perms', []) or [])
        L.append(f'  {kind}: {{')
        L.append(f"    kind: '{kind}',")
        L.append(f"    label: '{dv.label}',")
        L.append(f'    visible_in_center: {"true" if visible else "false"},')
        L.append(f"    admin_perms: [{', '.join(repr(p) for p in admin_perms)}],")
        L.append('    capabilities: {')
        for k in all_keys:
            v = _bool_cap(k, common_keys, optional_list)
            L.append(f'      {k}: {v},')
        L.append('    },')
        L.append('  },')

    L.append('}')
    L.append('')

    # 派生常量
    L.append('/** 注册表 kind 白名单（参数校验用；含 visible_in_center=false 的类型，如 stock） */')
    L.append('export const REGISTRY_KINDS: string[] = Object.keys(APPROVAL_REGISTRY)')
    L.append('')
    L.append('/** 前端审批中心可见快照（仅 visible_in_center=true；stock 走独立审核中心 review/index） */')
    L.append('export const REGISTRY_PUBLIC = Object.values(APPROVAL_REGISTRY)')
    L.append('  .filter((c) => c.visible_in_center)')
    L.append("  .map(({ kind, label, capabilities }) => ({ kind, label, capabilities }))")
    L.append('')

    return '\n'.join(L)


def main():
    stdout_only = '--stdout' in sys.argv
    write = '--write' in sys.argv or '--apply' in sys.argv

    text = render()

    if stdout_only or not write:
        sys.stdout.write(text)
        if not write:
            sys.exit(0)

    out_path = os.path.join(REPO_ROOT, 'server', 'app', 'approval-registry.generated.ts')
    os.makedirs(os.path.dirname(out_path), exist_ok=True)

    if os.path.exists(out_path):
        with open(out_path, 'r', encoding='utf-8') as f:
            old = f.read()
        if old == text:
            print(f'[gen_approval_registry] 无 diff，跳过写入 {out_path}')
            return

    with open(out_path, 'w', encoding='utf-8') as f:
        f.write(text)
    size = len(text.encode('utf-8'))
    print(f'[gen_approval_registry] 写入 {out_path}（{size} bytes）')


if __name__ == '__main__':
    main()
