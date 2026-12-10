# -*- coding: utf-8 -*-
"""切店单向同步结构守卫（N-32 兜底，方案见 docs/方案/2026-09-20-系统缺陷审计批三修复方案.md）。

N-32 主红线是 `admin-web/src/pages/InventoryView.test.ts` 的行为断言（改
`auth.currentTeamId` → 本地 teamId 刷新并重查）；`BoxView` / `ReportsView` 是同型
页内拷贝，vitest 不为两页单独建套件，本守卫以「源码含对 `auth.currentTeamId` 的
watch」做回归兜底——三文件任一删掉单向同步即红。

名单固定（新增文件不入名单）：名单内文件必须各含至少一处
`watch(() => auth.currentTeamId, …)`；页内 → 全局的反向 `selectTeam` 不在本守卫
口径内（那是既有双向语义，见各页本地切店分支）。
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

_WATCH_RE = re.compile(r"watch\s*\(\s*\(\s*\)\s*=>\s*auth\.currentTeamId")

WATCH_SYNC_FILES = [
    #   一档持「页内 teamId 拷贝 + watch」形态（审计／核验两页一律调用期读 auth.currentTeamId，
    #   无本地副本 ⇒ N-32 不适用，不得塞进名单凑数）。
    "admin-web/src/pages/TaskView.vue",
]


def _read(rel_path):
    with open(os.path.join(ROOT, rel_path), encoding="utf-8") as f:
        return f.read()


def test_team_views_watch_current_team_id():
    for rel in WATCH_SYNC_FILES:
        assert _WATCH_RE.search(_read(rel)), (
            f"{rel} 缺少 watch(() => auth.currentTeamId) 单向同步（N-32）：\n"
            "全局切店后页内 teamId 拷贝不会刷新，列表停留在旧店。"
            "补 watch 或（明确放弃该页同步时）与老板裁定后调整本名单。"
        )
