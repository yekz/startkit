# -*- coding: utf-8 -*-
"""
tests/test_rbac_builtin_roles_sync.py — 内置角色权限单源链守卫（2026-09-10 权限漂移修复配套）

背景（生产实锤）：canon.d/data.rbac.yaml 权限演进（points.manage 重划、售后/报损扩权）
后，生产 roles.permissions 停留在建库时的旧值——内置角色权限落库通道只有
BaselineSeeder（仅 fresh 库）与角色管理页手动保存，canon 改动不会同步存量库。
修复 = seeder 改读 canon 生成物（内置角色权限的唯一落库通道）。
本守卫钉死修复后的单源链，防止未来任何人回潮「第二份权限字面量」。

断言：
  R1  内置角色对账：canon.d/data.rbac.yaml 的 builtin 角色 ⇄ 生成物
      server/app/utils/canon-rbac.ts 的 BUILTIN_ROLES 集合与权限点一致
      （解析口径复用 test_ssot_coverage._generated_constants，禁第三套正则；
      「漏跑生成器」由 test_g2_generated_module_is_fresh[RBAC] 逐字节兜底）。
  R2  BaselineSeeder 禁权限字面量：不得再出现手写 permissions 数组
      （'team.view' 等串在 seeder 中零命中）；必须 import canon-rbac.js。
  R3  BaselineSeeder 同源消费 canon：import canon-rbac.js + builtin-role-ids.js，
      且插 roles 的 id 走 builtinRoleIdOf 显式映射（禁散落字面量／禁靠自增值）。
  R4  BUILTIN_ROLE_IDS 覆盖 canon 全部内置角色 slug（新增角色须同步映射表）。
"""
import os
import re

import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CANON_RBAC = os.path.join(ROOT, "canon.d", "data.rbac.yaml")
GENERATED = os.path.join(ROOT, "server", "app", "utils", "canon-rbac.ts")
SEEDER = os.path.join(ROOT, "server", "database", "seeders", "01_BaselineSeeder.ts")
ROLE_IDS_TS = os.path.join(ROOT, "server", "app", "auth", "builtin-role-ids.ts")


def _canon_builtin_roles():
    """canon YAML → {role_id: [perms]}（仅 builtin: true 的角色）"""
    with open(CANON_RBAC, encoding="utf-8") as f:
        data = yaml.safe_load(f)
    out = {}
    for r in data.get("builtin_roles", []):
        if r.get("builtin") is True:
            out[r["id"]] = list(r.get("permissions") or [])
    return out


def _generated_builtin_roles():
    """生成物 canon-rbac.ts BUILTIN_ROLES → {role_id: [perms]}（set 语义，不判顺序）。

    2026-09-20 F3·D3-5 去重复解析器：原自写一套正则读同一张表，与
    tests/test_ssot_coverage.py 的 `_generated_constants()`（S3 各锁的数据源）重复。
    现复用其解析口径，本文件只保留「canon ⇄ 生成物」的对账语义；
    新鲜度兜底另有 test_g2_generated_module_is_fresh[RBAC]（跑生成器逐字节比对，
    严格超集，实测同一 canon 篡改双报）。
    """
    from test_ssot_coverage import _generated_constants

    _all_perms, roles = _generated_constants()
    return {("role_builtin_%s" % rid): sorted(perms) for rid, perms in roles.items()}


def test_R1_canon_and_generated_in_sync():
    canon = _canon_builtin_roles()
    gen = _generated_builtin_roles()
    assert canon, "canon.d/data.rbac.yaml 无 builtin 角色（解析异常）"
    assert set(gen) == set(canon), (
        "生成物与 canon 内置角色集合不一致（跑 python tools/canon_orchestrator.py --all 重生成）\n"
        f"canon={sorted(canon)} gen={sorted(gen)}"
    )
    for rid, perms in canon.items():
        assert set(gen[rid]) == set(perms), (
            f"{rid} permissions 漂移：canon 与生成物不一致（漏跑 gen_rbac_js？）\n"
            f"canon={perms}\ngen ={gen[rid]}"
        )


def test_R2_seeder_has_no_perm_literals():
    with open(SEEDER, encoding="utf-8") as f:
        src = f.read()
    # 任何权限点串（canon 全点）出现在 seeder 字面量中 = 回潮第二份权限源
    with open(CANON_RBAC, encoding="utf-8") as f:
        canon_all = yaml.safe_load(f)
    perms = set(canon_all.get("all_perms") or [])
    if not perms:
        for r in canon_all.get("builtin_roles", []):
            perms.update(r.get("permissions") or [])
    leaked = sorted(p for p in perms if f"'{p}'" in src or f'"{p}"' in src)
    assert not leaked, f"BaselineSeeder 出现权限点字面量 {leaked}（权限唯一源=canon 生成物，禁手写副本）"
    assert "canon-rbac.js" in src, "BaselineSeeder 应 import canon-rbac.js 读内置角色"


def test_R3_baseline_seeder_consumes_canon():
    """内置角色落库通道唯一：BaselineSeeder 直读 canon 生成物 + 显式 id 映射（禁散落字面量）。"""
    with open(SEEDER, encoding="utf-8") as f:
        src = f.read()
    assert "canon-rbac.js" in src, "BaselineSeeder 必须 import BUILTIN_ROLES（canon 生成物）"
    assert "builtin-role-ids.js" in src, "BaselineSeeder 必须 import 显式 id 映射（禁散落字面量）"
    assert "builtinRoleIdOf(" in src, (
        "BaselineSeeder 插 roles 须走 builtinRoleIdOf 取显式 id（漏了＝靠自增值落库，"
        "user_role_teams / 角色引用的 id 会随灌数顺序漂）"
    )


def test_R4_role_ids_cover_canon():
    """内置角色 id 映射表与 canon 逐名相等（单向只挡「新增角色没登记」，漏掉「退役角色没摘」）。"""
    with open(ROLE_IDS_TS, encoding="utf-8") as f:
        src = f.read()
    canon_ids = set(_canon_builtin_roles())
    for rid in canon_ids:
        assert rid in src, f"builtin-role-ids.ts 缺 {rid}（新增内置角色须同步显式 id 映射表）"
    mapped = set(re.findall(r"^\s*(role_builtin_\w+):", src, re.M))
    stale = mapped - canon_ids
    assert not stale, (
        "builtin-role-ids.ts 有 canon 已不存在的角色 id：%s——留着会让播种链按退役角色授权，"
        "并使 user_role_teams.role_id 指向不存在的库行（tests/test_seeder_quality Q4 判 FK 孤儿）"
        % sorted(stale))
    assert mapped, "映射表里一枚 role_builtin_* 都没解析到——正则失配，本判据会退化成恒真"
