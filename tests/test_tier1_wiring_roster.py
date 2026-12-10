#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""tests/test_tier1_wiring_roster.py —— 档一 8 枚接线名册的防回退守卫（批 L-46）。

背景：`docs/方案/2026-10-19-契约层丙专项-运行时入参校验立项方案.md` §七 第 7 枚经老板裁定后，
按推荐档把「未接线半径名册」的档一 24 枚 handler 接上运行期 `validateSchema` 消费腿
（档一判据＝schema 顶层键全 `vine.any(...).optional()` ＋ handler 体内已有 `actionBody` 变量）。
接线前它们是「契约表绑了一张没人运行时校验的 schema」，接线后契约与运行期同源。

沿革（2026-10-22 平台化删售后域）：原 24 枚中 `aftersale.detail`／`aftersale.followup.list`
两枚随 `AfterSaleController.ts` 整档删除而退役（controller、validators schema、action 注册
三处同批摘除）⇒ 名册 24→**22**。这是域删除导致的真实减面（棘轮「只进不退」允许的下压），
不是接线回退。

本守卫钉四件事：
  1) 名册与在册单源一致：每枚 action 在 `server/app/validators/*.ts` 的 `*_ACTIONS` 表里
     仍绑着名册那枚 schema（名册抄错／表被改绑即红）；
  2) 每枚的 handler 函数体内确有且仅有一处 `await validateSchema(<schema>, body…)`，
     且同一函数体内有 `const body = actionBody(` 读取入口（接线点必须在 handler 内，
     放函数体外＝另一枚 handler 的校验，判红）；
  3) 宿主文件 import 了该 schema（防「名字对上了但没引」这种 tsc 才抓得到的形态）；
  4) 非空现证：自建最小样本树跑同一把扫描函数——已接线样本必须命中 1 处、未接线样本必须
     命中 0 处，证明本守卫不是恒真（禁「扫不到也算过」的假绿）。

口径不在本文件复制：未接线判据与 handler 定位规则单源＝`tools/survey_contract_in_blast.js`
（`--check` 的「绑定无运行时消费方」计数）与 `docs/system/待办取证.md` 批 L-44 节 §七／§八。
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VALIDATOR_DIR = ROOT / "server" / "app" / "validators"

# 档一 8 枚名册：action → (schema, controller 相对 server 路径, handler 函数名)
# 取号当日现查自 scripts/tmp/l44z_radius.json 的 bucket=='one' 面（见批 L-46 取证节）。
ROSTER: tuple[tuple[str, str, str, str], ...] = (
    ("admin.logout", "adminLogoutSchema", "app/controllers/admin-auth.ts", "logout"),
    ("approval_flow.list", "approvalFlowListSchema", "app/controllers/ApprovalFlowsController.ts", "list"),
    ("form_mount.list", "formMountListSchema", "app/controllers/FormMountsController.ts", "list"),
    ("notify_channel.del", "notifyIdSchema", "app/controllers/NotifyChannelsController.ts", "del"),
    ("notify_channel.toggle", "notifyIdSchema", "app/controllers/NotifyChannelsController.ts", "toggle"),
    ("task.list.customField.upsert", "taskCustomFieldUpsertSchema", "app/controllers/TasksController.ts", "listCustomField"),
    ("task.template.list", "taskTemplateListSchema", "app/controllers/TasksController.ts", "tplList"),
    ("user.prefs.set", "userPrefsSetSchema", "app/controllers/UserPrefsController.ts", "set"),
)

# `*_ACTIONS` 表内的一行绑定：'action.name': someSchema,
TABLE_ROW_RE = re.compile(r"^\s*'([^']+)':\s*([A-Za-z_$][\w$]*)\s*,\s*$")
# 顶层函数声明（本仓 controller 一律函数导出，无 class handler 形态）
FUNC_DECL_RE = re.compile(r"^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(")


def actions_table(validator_dir: Path = VALIDATOR_DIR) -> dict[str, str]:
    """在册单源：action → 绑定的 schema 符号名（跨全部 validators 文件汇总）。"""
    table: dict[str, str] = {}
    for ts in sorted(validator_dir.glob("*.ts")):
        for line in ts.read_text(encoding="utf-8").splitlines():
            m = TABLE_ROW_RE.match(line)
            if m:
                table[m.group(1)] = m.group(2)
    return table


def function_body(lines: list[str], handler: str) -> tuple[int, int] | None:
    """返回 handler 函数体的行区间 [start, end)（1 起，含首末）；找不到返回 None。

    边界＝该声明行起，到下一条顶层函数声明前一位。同文件内嵌套函数不另算边界
    （嵌套行有缩进，FUNC_DECL_RE 只认行首）。
    """
    starts = [(i, FUNC_DECL_RE.match(ln)) for i, ln in enumerate(lines)]
    names = [(i, m.group(1)) for i, m in starts if m]
    hit = [i for i, n in names if n == handler]
    if not hit:
        return None
    begin = hit[0]
    later = [i for i, n in names if i > begin]
    end = later[0] if later else len(lines)
    return begin + 1, end


def wiring_sites(path: Path, handler: str, schema: str) -> list[int]:
    """该文件 handler 函数体内 `validateSchema(<schema>,` 的行号（1 起）。"""
    lines = path.read_text(encoding="utf-8").splitlines()
    body = function_body(lines, handler)
    if body is None:
        return []
    begin, end = body
    call = re.compile(rf"validateSchema\(\s*{re.escape(schema)}\s*,")
    return [i + 1 for i in range(begin - 1, end) if call.search(lines[i])]


# ---------- 1) 名册与在册 `*_ACTIONS` 表一致 ----------

def test_a_roster_matches_single_source_table():
    table = actions_table()
    missing = [a for a, *_ in ROSTER if a not in table]
    assert not missing, f"名册里的 action 在 validators `*_ACTIONS` 表查不到绑定：{missing}"
    drift = [(a, table[a], s) for a, s, *_ in ROSTER if table[a] != s]
    assert not drift, f"名册 schema 与在册表绑定漂移（表被改绑或名册抄错）：{drift}"


# ---------- 2+3) 逐枚实读：消费腿在 handler 体内、变量名对得上、import 齐全 ----------

def test_b_tier1_wiring_present_in_handler_body():
    problems: list[str] = []
    for action, schema, rel, handler in ROSTER:
        path = ROOT / "server" / rel
        if not path.exists():
            problems.append(f"{action}｜controller 文件不存在：{rel}")
            continue
        lines = path.read_text(encoding="utf-8").splitlines()
        if function_body(lines, handler) is None:
            problems.append(f"{action}｜{rel} 里定位不到函数声明 `{handler}`")
            continue
        sites = wiring_sites(path, handler, schema)
        if len(sites) != 1:
            problems.append(
                f"{action}｜{rel}#{handler} 体内 `validateSchema({schema},` 命中 {len(sites)} 处（应为 1 处）"
            )
            continue
        ln = lines[sites[0] - 1]
        if not re.search(rf"await\s+validateSchema\(\s*{re.escape(schema)}\s*,\s*body\b", ln):
            problems.append(f"{action}｜{rel}:{sites[0]} 不是 `await validateSchema({schema}, body…)` 形态：{ln.strip()}")
        begin, end = function_body(lines, handler)  # type: ignore[misc]
        region = lines[begin - 1 : end]
        if not any(re.search(r"const\s+body\s*=\s*actionBody\(", x) for x in region):
            problems.append(f"{action}｜{rel}#{handler} 体内没有 `const body = actionBody(` 读取入口")
        if not any(schema in x and x.lstrip().startswith("import ") for x in lines):
            problems.append(f"{action}｜{rel} 未 import `{schema}`")
    assert not problems, "档一接线面回退（消费腿缺失／错位／形态不符）：\n" + "\n".join(problems)


def test_c_roster_size_pinned():
    assert len(ROSTER) == 8, f"档一名册应为 8 枚，实得 {len(ROSTER)}"
    assert len({a for a, *_ in ROSTER}) == 8, "名册 action 不得重复"


# ---------- 4) 非空现证：同一把扫描函数在样本树上必须「命中 1」且「命中 0」 ----------

WIRED_TS = """\
import { validateSchema } from '../validators/validate.js'
import { thingSchema } from '../validators/thing.js'
import { actionBody } from '../api/action-body.js'

export async function list({ request }: any) {
  const body = actionBody(request)
  await validateSchema(thingSchema, body)
  return body
}

export async function other({ request }: any) {
  const body = actionBody(request)
  return body
}
"""


def test_d_self_proof_scanner_hits_and_misses(tmp_path):
    ctrl = tmp_path / "ThingController.ts"
    ctrl.write_text(WIRED_TS, encoding="utf-8")
    assert wiring_sites(ctrl, "list", "thingSchema") == [7], "已接线样本必须命中第 7 行（守卫恒假）"
    assert wiring_sites(ctrl, "other", "thingSchema") == [], "未接线样本必须命中 0 处（守卫恒真）"
    assert wiring_sites(ctrl, "nonexistentHandler", "thingSchema") == [], "定位不到 handler 必须返回空集"


def test_e_live_tree_scanner_is_not_vacuous():
    """活树上名册每枚都必须真命中一处；同时给一枚「名册外、handler 内无消费腿」的反例，
    证明同一把函数在活树上也能报 0（禁扫不到就算过）。"""
    hits = sum(len(wiring_sites(ROOT / "server" / rel, handler, schema)) for _a, schema, rel, handler in ROSTER)
    assert hits == 8, f"活树名册命中总数应＝8（每枚 1 处），实得 {hits}"
    # 反例现查：这两枚仍在未接线面（在册 --check 的「无运行时消费方」计数里），本守卫必须能报 0
    negatives = [
        ("notify_channel.list", "notifyListSchema", "app/controllers/NotifyChannelsController.ts", "list"),
    ]
    for action, schema, rel, handler in negatives:
        assert wiring_sites(ROOT / "server" / rel, handler, schema) == [], (
            f"反例 {action} 本应未接线却扫到消费腿＝名册边界被改动，须重跑盘点并同步本守卫"
        )
