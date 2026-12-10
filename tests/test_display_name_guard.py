# -*- coding: utf-8 -*-
"""G-DN：展示名守卫（admin-web 模板层 + server 侧 nickname 非 display_name 优先拦）。
背景：2026-09-14 老板需求——后台正式界面显示名统一 display_name（微信昵称默认
「微信用户」失真），仅后台用户列表昵称专列与「微信昵称」标签专展豁免。
2026-09-30 扩展到 server 侧：生产实锤老板已改 users.display_name，外发通知仍写
「原收件人：微信用户」——拼名代码只读 nickname，而守卫当时只扫 admin-web 模板，
server 侧零拦截。判据与豁免见 tools/check_nickname_priority.py 头注释（单一真相，此处不复制规则）。"""
import os
import sys

import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "tools"))


def test_display_name_guard_passes():
    """G-DN1：全量通过——admin-web 模板层无「仅 nickname / nickname 优先」展示，
    server 侧违规不得超出 SERVER_BASELINE（只减不增）。"""
    import check_nickname_priority
    code = check_nickname_priority.main()
    assert code == 0, "展示名守卫 FAIL（模板层存在 nickname 非 display_name 优先的展示）"


def test_display_name_guard_catches_nickname_only(tmp_path):
    """G-DN2（自证）：模板 `{{ u.nickname }}`（无 display_name 兜底）必须被抓。
    防守卫空壳：若守卫不再扫「单独 .nickname」，本用例即 FAIL。"""
    import check_nickname_priority
    probe = tmp_path / "probe.vue"
    probe.write_text(
        "<template>\n"
        "  <div>{{ u.nickname }}</div>\n"
        "</template>\n"
        "<script setup lang=\"ts\"></script>\n",
        encoding="utf-8",
    )
    assert check_nickname_priority.scan_issues(str(probe)), "守卫放过了仅 nickname 的模板展示"


def test_display_name_guard_allows_display_first(tmp_path):
    """G-DN3（自证）：`{{ u.display_name || u.nickname }}` 必须通过（合规范式）。"""
    import check_nickname_priority
    probe = tmp_path / "probe.vue"
    probe.write_text(
        "<template>\n"
        "  <div>{{ u.display_name || u.nickname }}</div>\n"
        "</template>\n"
        "<script setup lang=\"ts\"></script>\n",
        encoding="utf-8",
    )
    assert not check_nickname_priority.scan_issues(str(probe)), "守卫误报 display_name 优先的合规写法"


def _ts_probe(tmp_path, body):
    p = tmp_path / "probe.ts"
    p.write_text(body, encoding="utf-8")
    return str(p)


def test_server_guard_catches_nickname_only_and_reversed(tmp_path):
    """G-DN4（自证）：server 侧两类失真必须被抓——
    ① 单读 `x.nickname`（生产「原收件人：微信用户」即此）；② `nickname || display_name` 优先序反了。"""
    import check_nickname_priority
    found = check_nickname_priority.scan_ts_issues(_ts_probe(tmp_path, (
        "export function f(u: any) {\n"
        "  const origName = u.nickname || `用户#${u.id}`\n"
        "  const name = u.nickname || u.display_name || ''\n"
        "  return [origName, name]\n"
        "}\n"
    )))
    assert len(found) == 2, f"应抓到单读 + 反序两条，实际 {found}"


def test_server_guard_allows_compliant_and_exempt(tmp_path):
    """G-DN5（自证反向）：合规范式与四类豁免不得误报——
    display_name 优先 / 写端回写 / 占位判定 / wire 昵称专列键 / 入参解析 / 注释。"""
    import check_nickname_priority
    found = check_nickname_priority.scan_ts_issues(_ts_probe(tmp_path, (
        "// u.nickname 是微信昵称，展示一律 display_name 优先\n"
        "export function f(u: any, body: any) {\n"
        "  const name = u.display_name || u.nickname || ''\n"
        "  u.nickname = '新昵称'\n"
        "  const complete = !!(u.nickname && u.nickname !== '微信用户')\n"
        "  const dto = { nickname: u.nickname, id: u.id }\n"
        "  const input = typeof body.nickname === 'string' ? body.nickname : ''\n"
        "  return [name, complete, dto, input]\n"
        "}\n"
    )))
    assert not found, f"误报：{found}"


def test_server_guard_zero_tolerance_for_unregistered_file():
    """G-DN6：SERVER_BASELINE 是「只减不增」闸——基线外的文件一旦有违规，全量档必红。
    样本基线由本用例自造（monkeypatch），禁读真实存量：收编一条就把某文件从基线删掉，
    挂在真实文件上会让守卫测试跟着进度一起红（那不是回归，是测试写了易变量）。"""
    import check_nickname_priority as c
    rel = "server/app/controllers/__probe_registered__.ts"
    c.SERVER_BASELINE[rel] = 2
    try:
        over = [f"{rel}:{i} 单独读 .nickname" for i in range(3)]
        assert c.gate_ts(rel, over), "条数超基线未被拦（棘轮可被静默放宽）"
        assert not c.gate_ts(rel, over[:2]), "条数等于基线被误报"
        fresh = ["server/app/services/brand_new.ts:7 单独读 .nickname"]
        assert c.gate_ts("server/app/services/brand_new.ts", fresh) == fresh, "基线外新文件违规被放过"
    finally:
        del c.SERVER_BASELINE[rel]