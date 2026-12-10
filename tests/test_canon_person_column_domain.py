# -*- coding: utf-8 -*-
"""canon 人员列取值域守卫：关系面声明为 `members` 的列，其叙述不得再称 `users.id`。

【为什么要有这一条】
身份域归一（openid 锚迁移）后，业务表的人员外键一律引用 `members.id`——一行＝一个微信在
一个租户里的身份（canon `members.id` 的 desc 原文：「业务表的人员外键一律引用本列」）。
但 canon 集合定义里有 18 处字段叙述仍写着「users.id」：**叙述与强制它的物理 FK／ORM 关系面
相反**——照着 desc 写代码的人会把 users.id 塞进人员列，落库即撞外键；更坏的一档是撞上
「同号却无关的席位行」（members.id 与 users.id 取值域重叠但不同源）。
2026-11-07 那批已把 18 处叙述改正，本闸把「叙述不得回潮」钉住。

【判据口径（DB-free，纯 canon 内部自洽）】
事实源两份：
  ① `canon.d/data.relations.yaml` 的 `belongsTo … to: members` 关系面（ORM 关系＝权威取值域声明）；
  ② `canon.d/data.collections.yaml` 的字段 `desc`（叙述）。
规则：凡 ① 声明 `to: members` 的列 ⇒ 其 ② 不得出现「users.id」／「users 表」字样。
多态身份列（`admin_login_qrs.user_id`／`admin_sessions.user_id`）本来就多腿（登录腿 users.id／
租户会话 members.id），其 desc 未作任何单腿断言（空 或「可空…无用户」）⇒ 本闸自然放行，
不替它们做口径裁决。

【为什么不用「查库比对 FK」】
库里的 FK 会随迁移漂、且测试库由模板克隆而来（生产未发布的迁移不进库）；canon 关系面是
**SSOT 自身**的声明，与之对照才能在「叙述 vs 声明」这一层就把漂按住，且不依赖任何外部环境。

【自证（防空壳）】把某列 desc 改成「关联 users.id」必红；改成 members.id 必绿。
"""
import os

import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COLLECTIONS = os.path.join(ROOT, "canon.d", "data.collections.yaml")
RELATIONS = os.path.join(ROOT, "canon.d", "data.relations.yaml")

#: 叙述里出现即判漂移的字样（叙述侧对 users 域的旧称）
STALE_MARKERS = ("users.id", "users 表")


def _load(path):
    with open(path, encoding="utf-8") as fh:
        return yaml.safe_load(fh)


def member_domain_columns(relations):
    """关系面里 `belongsTo … to: members` 的列 → {(模型, 外键列)}。

    多态列（no_db_fk 且 desc 未作单腿断言）同样进这里——它们本来就没有 users.id 断言，
    进来也只是「不判红」，不产生误报。
    """
    out = set()
    for r in relations or []:
        if not isinstance(r, dict):
            continue
        if r.get("type") == "belongsTo" and r.get("to") == "members" and r.get("foreign_key"):
            out.add((r.get("model"), r.get("foreign_key")))
    return out


def _desc_of(collections, model, column):
    cdef = (collections or {}).get(model) or {}
    for f in (cdef.get("fields") or []):
        if f.get("name") == column:
            return f.get("desc") or ""
    return None


def violations(collections, relations):
    """返回叙述与「members 取值域」相悖的条目清单（空＝绿）。"""
    bad = []
    for model, column in sorted(member_domain_columns(relations)):
        desc = _desc_of(collections, model, column)
        if desc is None:
            # canon 集合里没有这一列（关系面与集合定义不同源）——不判，交由 SSOT 对账闸管
            continue
        hit = [m for m in STALE_MARKERS if m in desc]
        if hit:
            bad.append(f"{model}.{column}: 叙述仍称 {hit[0]!r}（关系面声明 to: members）——{desc[:60]}")
    return bad


def test_person_column_desc_not_stale_users_id():
    """关系面声明 to: members 的列，其 desc 不得再称 users.id／users 表。"""
    bad = violations(_load(COLLECTIONS), _load(RELATIONS))
    assert not bad, (
        "canon 人员列叙述回潮（叙述与关系面/物理 FK 相反）：\n" + "\n".join(bad)
    )


def test_probe_stale_desc_is_caught():
    """自证：把某列 desc 改回「关联 users.id」必被本闸抓到（防空壳）。"""
    collections = _load(COLLECTIONS)
    relations = _load(RELATIONS)
    cols = sorted(member_domain_columns(relations))
    assert cols, "关系面里已无 to: members 的列——本闸的判据对象消失了（须同步改判据口径）"
    # 取第一列「有叙述」的（多态列可能 desc 为空，改它抓不到）
    picked = [(m, c) for m, c in cols if _desc_of(collections, m, c) is not None]
    assert picked, "关系面里 to: members 的列全无 desc——本闸无判据对象（须同步改判据口径）"
    model, column = picked[0]

    # 就地篡改副本（不落仓库文件）
    for f in (collections[model].get("fields") or []):
        if f.get("name") == column:
            f["desc"] = "关联 users.id（INTEGER 化后替代 openid 隔离）"
            break
    bad = violations(collections, relations)
    assert any(model + "." + column in b for b in bad), (
        "把 desc 改回 users.id 仍未被判红＝本闸是哑测"
    )
