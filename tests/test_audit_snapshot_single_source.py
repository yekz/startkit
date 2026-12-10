# -*- coding: utf-8 -*-
"""审计快照单源守卫（2026-10-18 批 WB52 · WB50 棘轮连坐兜底）。

存在理由（真实事故，不是假想）：
  WB50 给 8 件 controller 的 13 枚写腿补 `audit(`，变更前/后快照一律写成 `row.toJSON()`。
  那 17 枚出现次数把守卫 `tests/test_architecture.py::DP-02-A`（扫描根＝`server/app/controllers`，
  判据＝`.toJSON()` 出现次数，基线 46）顶到 63 ⇒ 主干上该条恒红，而 DP-02-A 真正要管的是
  「出网字段手拼」，审计快照被同形误计。修法取收敛而非放宽：快照腿并进单源件
  `services/lib/audit-snapshot.ts`，controller 侧只写 `auditSnapshot(行)`，计数回到 46。

判据（全部静态读源码，不连库、不跑测试）：
  G-AS-1  承载位在册：`auditSnapshot` 从 `services/lib/audit-snapshot.ts` 导出，且三面形状锁死
          ＝空行返回 null（新建无前台／删除无后态）、返回浅拷贝（脱敏禁回写模型实例）、
          凭据值按 URL 末段折起（`***redacted***`）。
  G-AS-2  审计腿直取 `toJSON()` 的残留枚数按文件在册，只进不退；本批收口的 7 件基线为 0，
          回退＝快照又长回 controller（单源失效）。
  G-AS-3  基线为 0 的件必须 import 单源件（只删直取不接单源＝快照腿被摘干净，审计读空）。
  G-AS-4  凭据列脱敏不许随搬家丢失：`NotifyChannelsController` 的 `CREDENTIAL_COLUMNS`
          必须点名 `webhook_url` 且逐枚传进 `auditSnapshot(` 第二参。
  G-AS-5  自带算式自证：直取形态报红、单源形态不误伤（纯字符串入参，禁落盘）。

运行：python3 -m pytest tests/test_audit_snapshot_single_source.py -q
"""
from __future__ import annotations

import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CTRL_DIR = os.path.join(ROOT, "server", "app", "controllers")

LIB_REL = "server/app/services/lib/audit-snapshot.ts"
LIB_IMPORT = "from '../services/lib/audit-snapshot.js'"

# 承载位形状（G-AS-1）
LIB_SHAPE = {
    "空行返回 null": r"if\s*\(\s*!row\)\s*return null",
    "返回浅拷贝": r"const snap = \{ \.\.\.row\.toJSON\(\) \}",
    "凭据按名脱敏": r"for \(const key of redact\)",
    "末段折起哨兵": r"\*\*\*redacted\*\*\*",
}

# G-AS-2 名册：文件 → 审计腿直取 `toJSON()` 的允许枚数（只进不退；0＝本批已收口）
AUDIT_LEG_BASELINES = {
    "FormMountsController.ts": 0,
    "FormSchemasController.ts": 0,
    "NotifyChannelsController.ts": 0,
    "NotifyPointController.ts": 0,
}

AUDIT_CALL = re.compile(r"\baudit\(")
BEFORE_SNAP = re.compile(r"\bbefore\s*=")
TO_JSON = ".toJSON()"


def _read(path: str) -> str:
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def audit_leg_offenders(text: str):
    """审计腿直取 `toJSON()` 的行（`audit(...)` 参数位或 `before =` 快照位，注释行不算）。"""
    hits = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith(("//", "*", "/*")):
            continue
        if TO_JSON not in line:
            continue
        if AUDIT_CALL.search(line) or BEFORE_SNAP.search(line):
            hits.append(stripped)
    return hits


def test_snapshot_carrier_exists_with_the_right_shape():
    """G-AS-1 承载位在册且形状锁死。"""
    src = _read(os.path.join(ROOT, LIB_REL))
    assert re.search(r"^export function auditSnapshot\(", src, re.M), \
        "auditSnapshot 未从单源件导出＝快照口径没有权威落点"
    for label, pat in LIB_SHAPE.items():
        assert re.search(pat, src, re.M), "承载位缺少「%s」面（%s）" % (label, pat)
    assert "redact: readonly string[] = []" in src, \
        "脱敏列必须由调用方点名（默认不脱敏）＝新表接快照时不会被静默改写"


def test_audit_legs_do_not_reinline_tojson():
    """G-AS-2 直取枚数只进不退。"""
    viol = []
    for name, baseline in AUDIT_LEG_BASELINES.items():
        path = os.path.join(CTRL_DIR, name)
        if not os.path.isfile(path):
            viol.append("%s 不在册（改名要同步名册）" % name)
            continue
        hits = audit_leg_offenders(_read(path))
        if len(hits) > baseline:
            viol.append("%s 审计腿直取 toJSON() %d 枚 > 基线 %d：%s"
                        % (name, len(hits), baseline, hits[:3]))
    assert not viol, "\n".join(viol)


def test_converged_files_import_the_carrier():
    """G-AS-3 已收口（基线 0）的件必须 import 单源件。"""
    for name, baseline in AUDIT_LEG_BASELINES.items():
        if baseline != 0:
            continue
        src = _read(os.path.join(CTRL_DIR, name))
        assert LIB_IMPORT in src, "%s 收口后未引用单源件＝审计快照腿凭空消失" % name
        assert re.search(r"auditSnapshot\(", src), "%s 引了单源件却没有调用点" % name


def test_credential_redaction_survives_the_move():
    """G-AS-4 notify_channels 的 webhook_url 仍逐枚脱敏（审计快照禁落凭据明文）。"""
    src = _read(os.path.join(CTRL_DIR, "NotifyChannelsController.ts"))
    m = re.search(r"const CREDENTIAL_COLUMNS = \[(.*?)\] as const", src)
    assert m, "凭据列清单被摘＝webhook_url 会以明文进审计库"
    assert "webhook_url" in m.group(1), "凭据列清单没点名 webhook_url"
    calls = re.findall(r"auditSnapshot\(([^)]*)\)", src)
    assert calls, "NotifyChannelsController 里 auditSnapshot 调用消失"
    bad = [c for c in calls if "CREDENTIAL_COLUMNS" not in c]
    assert not bad, "以下快照调用未传脱敏清单（凭据明文入库）：%s" % bad
    assert "function auditSnapshot" not in src, \
        "本件仍自带一份 auditSnapshot＝脱敏算法出现第二处实现（单源件是权威落点）"


def test_guard_itself_catches_the_regression():
    """G-AS-5 反证：直取形态报红，单源形态不误伤。"""
    sample = "\n".join([
        "  const before = loc.toJSON()",
        "  await audit({ user_id: uid }, 'x.update', 't', id, before, row.toJSON())",
        "  const out = { ...row.toJSON(), extra: 1 } // 非审计腿，本守卫不管（归 DP-02-A）",
        "  // 注释里写 row.toJSON() 不算命中",
        "  const after = auditSnapshot(row)",
    ])
    hits = audit_leg_offenders(sample)
    assert len(hits) == 2, "反证失效：直取审计腿应命中 2 枚，实得 %d 枚（%s）" % (len(hits), hits)
    assert all(TO_JSON in h for h in hits)
