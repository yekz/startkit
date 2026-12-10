# -*- coding: utf-8 -*-
"""deploy.yaml 两端 commit 对账守卫（待办：「两端同一 commit」对账，2026-09-27 实证候选乙）。

背景：deploy.sh 的 MP / SRV 回写此前只有 lastCommit 单值，无「MP 包 commit == SRV
release commit」断言——两会话并发发布互相覆盖时（后发者盖掉前者回写行），落库 skew
磁盘无痕。现 deploy.sh `record_batch_commits` 每次成功批回写 mpCommit / srvCommit /
lastBatchUnits，本守卫对账。

判据边界（两种形态之间的选择与理由）：
  - 两端**确实可能合法不同批**（MP 单侧改动时 SRV 未发）→ 不做「一律相等」红判；
  - 收紧为：① 同一批双端发布（lastBatchUnits=MP+SRV）两端 commit 必须一致——并发
    覆盖恰好把某端回写盖掉时该断言必红（这就是判据要的报红形态）；
    ② 两端不一致只能来自显式单侧批（lastBatchUnits ∈ {MP, SRV}，即登记依据）；
    ③ 批内宣称发过的端其 commit 必须非空（缺账=覆盖丢单）；
    ④ 未登记（units 空）时出现双端不一致 → 红（不一致必须可归因）。
"""
import os
import re
import subprocess
import sys

import yaml

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _arch_util import ROOT  # noqa: E402

_YAML = os.path.join(ROOT, "canon.d", "deploy.yaml")
_DEPLOY = os.path.join(ROOT, "scripts", "deploy.sh")
_SCHEMA_DIR = os.path.join(ROOT, "tools")

_HEX = re.compile(r"^[0-9a-f]{7,40}$")
_UNITS_ALLOW = {"", "MP", "SRV", "MP+SRV"}


def check_pairing(doc):
    """返回违规描述列表；空 = 一致。口径与本文件头注释 1:1。"""
    errs = []
    mp = str(doc.get("mpCommit", "") or "")
    srv = str(doc.get("srvCommit", "") or "")
    units = str(doc.get("lastBatchUnits", "") or "")
    for name, v in (("mpCommit", mp), ("srvCommit", srv)):
        if v and not _HEX.match(v):
            errs.append("%s 格式非法（应为 HEAD 短 sha hex 或空串）: %r" % (name, v))
    if units not in _UNITS_ALLOW:
        errs.append("lastBatchUnits 非法枚举值: %r（应为 %s）" % (units, sorted(_UNITS_ALLOW - {""})))
    unit_set = set(units.split("+")) if units else set()
    if "MP" in unit_set and not mp:
        errs.append("lastBatchUnits 含 MP 但 mpCommit 未登记（疑似回写被覆盖）")
    if "SRV" in unit_set and not srv:
        errs.append("lastBatchUnits 含 SRV 但 srvCommit 未登记（疑似回写被覆盖）")
    if units == "MP+SRV" and mp and srv and mp != srv:
        errs.append(
            "同一批双端发布但 commit 不一致：mpCommit=%s != srvCommit=%s"
            "——并发发布互相覆盖的典型签名（后发者盖掉前者回写行）" % (mp, srv)
        )
    if mp and srv and mp != srv and units not in ("MP", "SRV"):
        errs.append(
            "两端 commit 不一致但无单侧发布登记依据：mpCommit=%s srvCommit=%s "
            "lastBatchUnits=%r（不一致必须落在显式单侧批 MP/SRV）" % (mp, srv, units)
        )
    return errs


def _yaml_text(**overrides):
    with open(_YAML, encoding="utf-8") as f:
        doc = yaml.safe_load(f)
    doc.update(overrides)
    return doc


# ---------- 真实现状 ----------

def test_real_deploy_yaml_is_consistent():
    """现场对账：仓库 canon.d/deploy.yaml 当前登记必须绿。"""
    with open(_YAML, encoding="utf-8") as f:
        doc = yaml.safe_load(f)
    assert check_pairing(doc) == [], "deploy.yaml 两端 commit 对账红：\n"


def test_canon_schema_accepts_pairing_fields():
    """deploy.yaml 形状由 canon_schema.Deploy（extra=forbid）权威校验——新字段必须登记进模型。"""
    sys.path.insert(0, _SCHEMA_DIR)
    import canon_schema
    with open(_YAML, encoding="utf-8") as f:
        doc = yaml.safe_load(f)
    m = canon_schema.Deploy.model_validate(doc)  # extra=forbid：模型漏字段直接 ValidationError
    assert m.mpCommit == doc["mpCommit"]
    assert m.srvCommit == doc["srvCommit"]
    assert m.lastBatchUnits == doc["lastBatchUnits"]


# ---------- 合法形（禁做成一律红） ----------

def test_both_batch_same_commit_passes():
    doc = _yaml_text(mpCommit="abc1234", srvCommit="abc1234", lastBatchUnits="MP+SRV")
    assert check_pairing(doc) == []


def test_single_side_batch_mismatch_passes():
    """合法单侧发布：MP 单侧批换包后 mpCommit 新、srvCommit 旧——units=MP 即登记依据，不红。"""
    doc = _yaml_text(mpCommit="def5678", srvCommit="abc1234", lastBatchUnits="MP")
    assert check_pairing(doc) == []
    doc = _yaml_text(mpCommit="def5678", srvCommit="abc1234", lastBatchUnits="SRV")
    assert check_pairing(doc) == []


def test_legacy_unregistered_pair_passes():
    """字段尚未回写过（全空）——缺账豁免，等 deploy.sh 首登后生效。"""
    doc = _yaml_text(mpCommit="", srvCommit="", lastBatchUnits="")
    assert check_pairing(doc) == []


# ---------- 坏形自证（判据：守卫能对覆盖签名报红） ----------

def test_both_batch_diverged_commit_is_red():
    """主判据坏形：并发覆盖把 SRV 回写盖掉 → 同批双端但 srvCommit 落后 → 必红。"""
    doc = _yaml_text(mpCommit="abc1234", srvCommit="9999999", lastBatchUnits="MP+SRV")
    errs = check_pairing(doc)
    assert errs and any("同一批双端发布但 commit 不一致" in e for e in errs), \
        "覆盖签名未被报红，守卫失效：\n" + "\n".join(errs)


def test_diverged_without_registration_is_red():
    """不一致且无单侧批登记（units 空）→ 红。"""
    doc = _yaml_text(mpCommit="abc1234", srvCommit="9999999", lastBatchUnits="")
    errs = check_pairing(doc)
    assert errs and any("无单侧发布登记依据" in e for e in errs), \
        "无依据不一致未被报红：\n" + "\n".join(errs)


def test_batch_claims_unit_but_commit_missing_is_red():
    """批内宣称发过 SRV 但 srvCommit 为空（回写被整行盖没）→ 红。"""
    doc = _yaml_text(mpCommit="abc1234", srvCommit="", lastBatchUnits="MP+SRV")
    errs = check_pairing(doc)
    assert errs and any("srvCommit 未登记" in e for e in errs), \
        "缺账未被报红：\n" + "\n".join(errs)


def test_illegal_values_are_red():
    doc = _yaml_text(mpCommit="ZZZ", srvCommit="abc1234", lastBatchUnits="BOTH")
    errs = check_pairing(doc)
    assert any("格式非法" in e for e in errs) and any("枚举值" in e for e in errs), \
        "非法值未被报红：\n" + "\n".join(errs)


# ---------- 防空壳：deploy.sh 真的回写 ----------

def _extract_pairing_py(src):
    """从 deploy.sh 抠出 record_batch_commits 的 PY 段（行为级测试，防「接线了但写坏文件」）。"""
    start = src.index("record_batch_commits() {")
    m = re.search(r"<<'PY'\n(.*?)\nPY\n\}", src[start:], re.S)
    assert m, "record_batch_commits 的 PY 段结构漂移，提取失败"
    return m.group(1)


def test_record_batch_commits_rewrites_yaml_safely(tmp_path):
    """双端批回写：键保留冒号、行尾注释不丢、回写后对账仍绿、可重复执行。"""
    with open(_DEPLOY, encoding="utf-8") as f:
        src = f.read()
    code = _extract_pairing_py(src)
    work = tmp_path / "repo"
    (work / "canon.d").mkdir(parents=True)
    import shutil
    shutil.copyfile(_YAML, str(work / "canon.d" / "deploy.yaml"))
    env = dict(os.environ, BATCH_HEAD="abc1234", BATCH_MP="1", BATCH_SRV="1", BATCH_UNITS="MP+SRV")
    for _ in range(2):  # 幂等：跑两遍结果一致（deploy.sh 每次成功批都会调用）
        r = subprocess.run([sys.executable, "-c", code], cwd=str(work), env=env,
                           capture_output=True, text=True, timeout=30)
        assert r.returncode == 0, r.stderr
    out = (work / "canon.d" / "deploy.yaml").read_text(encoding="utf-8")
    assert re.search(r'(?m)^mpCommit: "abc1234"', out), "mpCommit 回写坏形（冒号/引号丢失）：\n" + out
    assert re.search(r'(?m)^srvCommit: "abc1234"', out), "srvCommit 回写坏形：\n" + out
    assert re.search(r'(?m)^lastBatchUnits: "MP\+SRV"', out), "lastBatchUnits 回写坏形：\n" + out
    assert "# MP 端最近一次成功上传" in out, "行尾内联注释被回写吞掉"
    doc = yaml.safe_load(out)
    assert check_pairing(doc) == []
    # 既有键未被波及：以「与源文件同值」为判据，禁硬编码现值（版本号/lastCommit 每次真实发布都会动，
    # 写死即把守卫变成「发布批的随附改动」，下一批发完必假红）
    with open(_YAML, encoding="utf-8") as f:
        before = yaml.safe_load(f.read())
    for key in ("currentExperienceVersion", "lastCommit", "lastUploadDate", "uploadTool"):
        assert doc[key] == before[key], "回写波及了既有键 %s（源=%r 回写后=%r）" % (key, before[key], doc[key])


def test_record_batch_commits_single_side_keeps_other_old(tmp_path):
    """MP 单侧批：srvCommit 保留旧值 + units=MP → 不一致但已登记，守卫仍绿。"""
    with open(_DEPLOY, encoding="utf-8") as f:
        src = f.read()
    code = _extract_pairing_py(src)
    work = tmp_path / "repo"
    (work / "canon.d").mkdir(parents=True)
    (work / "canon.d" / "deploy.yaml").write_text(
        'currentExperienceVersion: "9.9.9"\nlastCommit: "abc1234"\n'
        'mpCommit: "abc1234"\nsrvCommit: "abc1234"\nlastBatchUnits: "MP+SRV"\n',
        encoding="utf-8",
    )
    env = dict(os.environ, BATCH_HEAD="def5678", BATCH_MP="1", BATCH_SRV="0", BATCH_UNITS="MP")
    r = subprocess.run([sys.executable, "-c", code], cwd=str(work), env=env,
                       capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    doc = yaml.safe_load((work / "canon.d" / "deploy.yaml").read_text(encoding="utf-8"))
    assert doc["mpCommit"] == "def5678" and doc["srvCommit"] == "abc1234"
    assert doc["lastBatchUnits"] == "MP"
    assert check_pairing(doc) == [], "合法单侧批被判红：\n" + "\n".join(check_pairing(doc))


def test_deploy_sh_writes_pairing_fields():
    with open(_DEPLOY, encoding="utf-8") as f:
        src = f.read()
    assert "record_batch_commits()" in src, "deploy.sh 缺 commit 对账回写函数（守卫防的是假绿）"
    for key in ("mpCommit", "srvCommit", "lastBatchUnits"):
        assert key in src, "deploy.sh 回写未覆盖字段 %s" % key
    assert "record_batch_commits \"$batch_head\"" in src, "汇总前必须实际调用回写"
