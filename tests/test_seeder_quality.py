# -*- coding: utf-8 -*-
"""BaselineSeeder 数据质量守卫。

定位：连接 live DB（`server/.env` 的 DB_DATABASE），直接断言 BaselineSeeder +
ApprovalFlowSeeder 产出的基准数据完整。守卫只跑在开发活库，不跑在隔离测试库。

数据源：
  - server/database/seeders/01_BaselineSeeder.ts —— teams / members / platform_admins /
    users（C 端）/ roles / invitations
  - server/database/seeders/02_ApprovalFlowSeeder.ts —— approval_flows（全局默认流程）

运行：python -m pytest tests/test_seeder_quality.py -v
"""
from __future__ import annotations

import os
import re
import sys
from pathlib import Path

import pymysql
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools"))

from check_dev_db_baseline import (  # noqa: E402  基线契约单源，禁在本文件重复手写
    APPROVAL_FLOW_TYPES,
    MEMBER_REMOVED_MIN,
    MEMBER_ROLES,
    ROLE_NAMES,
    ROW_BASELINE,
    read_env_value,
)

# 连接参数单源＝`server/.env`（与 `tools/check_dev_db_baseline.py` 同源）。
# 库名由 .env 决定；写死库名会让本档对着旧库断言、与 canon 契约静默脱节。
_ENV = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "server", ".env")
DB_HOST = read_env_value(_ENV, "DB_HOST") or "127.0.0.1"
DB_PORT = int(read_env_value(_ENV, "DB_PORT") or 3306)
DB_USER = read_env_value(_ENV, "DB_USER")
DB_PASSWORD = read_env_value(_ENV, "DB_PASSWORD")
DB_NAME = read_env_value(_ENV, "DB_DATABASE")

REPO_ROOT = Path(__file__).resolve().parents[1]
EXPECTED = dict(ROW_BASELINE)



@pytest.fixture(scope="module")
def db():
    conn = pymysql.connect(
        host=DB_HOST, port=DB_PORT, user=DB_USER, password=DB_PASSWORD,
        database=DB_NAME, charset="utf8mb4",
    )
    try:
        yield conn
    finally:
        conn.close()


def _count(db, table):
    cur = db.cursor()
    cur.execute("SELECT COUNT(*) FROM `" + table + "`")
    n = cur.fetchone()[0]
    cur.close()
    return n


# ─── Q1 行数完整性 ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("table,expected", list(EXPECTED.items()))
def test_Q1_row_counts(db, table, expected):
    """Q1：每张基准表行数 ≥ BaselineSeeder 硬编码值。"""
    actual = _count(db, table)
    assert actual >= expected, (
        "%s 行数 %d < 预期 %d —— BaselineSeeder 可能被跳过或数据损坏"
        % (table, actual, expected)
    )


# ─── Q2 成员行角色覆盖 ─────────────────────────────────────────────────────

TENANT_ROLE_SLUGS = MEMBER_ROLES  # 单源 tools/check_dev_db_baseline.py


def _builtin_role_ids():
    """内置角色 slug ↔ 整型 id 换算，单源读 server/app/auth/builtin-role-ids.ts。"""
    src = (REPO_ROOT / "server" / "app" / "auth" / "builtin-role-ids.ts").read_text(encoding="utf-8")
    return dict(re.findall(r"(role_builtin_\w+):\s*(\d+)", src))


def test_Q2_members_cover_tenant_roles(db):
    """Q2：members 的 role_id 覆盖租户档三枚内置角色，且不越层持平台档／C 端档。"""
    ids = _builtin_role_ids()
    tenant_ids = {int(ids["role_builtin_" + slug]) for slug in TENANT_ROLE_SLUGS}
    other_ids = {v for k, v in ((k.replace("role_builtin_", ""), int(v)) for k, v in ids.items())
                 if int(v) not in tenant_ids}
    cur = db.cursor()
    cur.execute("SELECT DISTINCT role_id FROM members WHERE role_id IS NOT NULL")
    seen = {r[0] for r in cur.fetchall()}
    cur.close()
    missing = tenant_ids - seen
    assert not missing, "members 未覆盖租户档角色 id %s，实得 %s" % (sorted(tenant_ids), sorted(seen))
    leaked = seen & other_ids
    assert not leaked, "租户成员行持有非租户档角色（越层授权）：%s" % sorted(leaked)


# ─── Q3 成员行 status 覆盖 ────────────────────────────────────────────────

def test_Q3_members_have_removed_sample(db):
    """Q3：members 至少 1 条 removed（软删读侧用例依赖离职样本）。"""
    cur = db.cursor()
    cur.execute("SELECT COUNT(*) FROM members WHERE status='removed'")
    removed = cur.fetchone()[0]
    cur.close()
    assert removed >= MEMBER_REMOVED_MIN, (
        "members removed=%d < 契约下界 %d —— BaselineSeeder 播种含离职场景，被刷成 0 是半量播种签名"
        % (removed, MEMBER_REMOVED_MIN)
    )


# ─── Q4 跨表 FK 完整性 ──────────────────────────────────────────────────────

def test_Q4_teams_creator_resolves(db):
    """Q4a：teams.created_by 必须是真实成员行（建档人是租户内身份，不是 C 端用户）。"""
    cur = db.cursor()
    cur.execute(
        "SELECT t.id, t.created_by FROM teams t "
        "LEFT JOIN members m ON m.id = t.created_by WHERE m.id IS NULL"
    )
    orphans = cur.fetchall()
    cur.close()
    assert not orphans, "teams.created_by 孤儿：%s" % orphans


def test_Q4_members_fks_resolved(db):
    """Q4b：members 的 team_id / role_id 都有对应行。"""
    cur = db.cursor()
    cur.execute(
        "SELECT m.id, m.team_id, m.role_id FROM members m "
        "LEFT JOIN teams t ON t.id = m.team_id "
        "LEFT JOIN roles r ON r.id = m.role_id "
        "WHERE m.team_id IS NOT NULL AND t.id IS NULL"
    )
    orphan_teams = cur.fetchall()
    cur.execute(
        "SELECT m.id, m.role_id FROM members m "
        "LEFT JOIN roles r ON r.id = m.role_id "
        "WHERE m.role_id IS NOT NULL AND r.id IS NULL"
    )
    orphan_roles = cur.fetchall()
    cur.close()
    assert not orphan_teams and not orphan_roles, (
        "members FK 孤儿：team=%s role=%s" % (orphan_teams, orphan_roles)
    )


def test_Q4_platform_admins_and_invitations_fks_resolved(db):
    """Q4c：platform_admins.role_id 与 invitations 的 team_id / role_id 必须存在。"""
    cur = db.cursor()
    cur.execute(
        "SELECT pa.id, pa.role_id FROM platform_admins pa "
        "LEFT JOIN roles r ON r.id = pa.role_id WHERE r.id IS NULL"
    )
    orphan_pa = cur.fetchall()
    cur.execute(
        "SELECT i.id, i.team_id, i.role_id FROM invitations i "
        "LEFT JOIN teams t ON t.id = i.team_id "
        "LEFT JOIN roles r ON r.id = i.role_id "
        "WHERE t.id IS NULL OR r.id IS NULL"
    )
    orphan_inv = cur.fetchall()
    cur.close()
    assert not orphan_pa and not orphan_inv, (
        "platform_admins 孤儿=%s / invitations 孤儿=%s" % (orphan_pa, orphan_inv)
    )


def test_Q4_members_openid_is_unique_per_team(db):
    """Q4d：唯一键 (openid, team_id) 必须真在库里生效——同一微信在同一租户不得两条身份行。"""
    cur = db.cursor()
    cur.execute(
        "SELECT openid, team_id, COUNT(*) c FROM members "
        "WHERE openid IS NOT NULL GROUP BY openid, team_id HAVING c > 1"
    )
    dup = cur.fetchall()
    cur.close()
    assert not dup, "members (openid, team_id) 重复：%s" % dup
    cur = db.cursor()
    cur.execute(
        "SELECT DISTINCT index_name FROM information_schema.statistics "
        "WHERE table_schema=DATABASE() AND table_name='members' AND non_unique=0"
    )
    uniq = {r[0] for r in cur.fetchall()}
    cur.close()
    assert any("openid" in n and "team" in n for n in uniq), (
        "members 上没有 (openid, team_id) 唯一索引，实得唯一索引：%s" % sorted(uniq)
    )


# ─── Q5 角色 ID 硬约束 ──────────────────────────────────────────────────────

EXPECTED_ROLES_BY_ID = ROLE_NAMES  # 单源 tools/check_dev_db_baseline.py（值与 canon.d/data.rbac.yaml 对齐）


def test_Q5_role_ids_exact(db):
    """Q5：roles 行数与 id/name 逐一对账内置角色契约。"""
    cur = db.cursor()
    cur.execute("SELECT id, name FROM roles ORDER BY id")
    rows = cur.fetchall()
    cur.close()
    assert len(rows) == len(EXPECTED_ROLES_BY_ID), (
        "roles 应恰好 %d 行（契约 id 数），实得 %d" % (len(EXPECTED_ROLES_BY_ID), len(rows))
    )
    seen = {rid: name for rid, name in rows}
    assert seen == EXPECTED_ROLES_BY_ID, (
        "roles id/name 不匹配：%s != %s" % (seen, EXPECTED_ROLES_BY_ID)
    )


# ─── Q6 approval_flows 全局默认完整性 ──────────────────────────────────────

EXPECTED_FLOW_TYPES = APPROVAL_FLOW_TYPES  # 单源 tools/check_dev_db_baseline.py


def test_Q6_approval_flows_global_defaults(db):
    """Q6：approval_flows 有 4 条 team_id=NULL 的全局默认流程（leave/expense/stock/swap）。"""
    cur = db.cursor()
    cur.execute(
        "SELECT business_type FROM approval_flows WHERE team_id IS NULL AND is_active = 1"
    )
    types = {r[0] for r in cur.fetchall()}
    cur.close()
    missing = EXPECTED_FLOW_TYPES - types
    assert not missing, "approval_flows 缺全局默认流程：%s" % missing


# ─── Q7 守卫只跑在 app ─────────────────────────────────────────────────────

def test_Q7_running_against_live_db(db):
    """Q7：守卫确认连接的是 app（不是 japa_test 之类的隔离库）。"""
    cur = db.cursor()
    cur.execute("SELECT DATABASE()")
    actual_db = cur.fetchone()[0]
    cur.close()
    assert actual_db == DB_NAME, (
        "守卫应跑在 server/.env 指向的开发库 %s，但当前连接 %s —— 请手动切换或排除隔离库"
        % (DB_NAME, actual_db)
    )
