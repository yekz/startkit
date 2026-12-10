# -*- coding: utf-8 -*-
"""US 覆盖守卫（US-cover, 2026-09-04 Phase 3 spec 对齐新建）。

背景：canon.d/data.us.yaml 每条 US 新增 test_loc 字段（相对 ROOT 的测试文件路径列表）。
本守卫验证：
  G-US-1  每条非 🏷️ US 至少 1 个 test_loc 落点（空列表 = 警告不红，先有再严）
  G-US-2  test_loc 引用的文件必须存在（文件级死链 = 红）
  G-US-3  test_loc 引用的文件中必须出现对应 US id 字符串（内容级死链 = 红）
  G-US-4  🏷️ 纯决策项允许空 test_loc（豁免声明不被红）

口径：test_loc 形如 "tests/miniprogram/coverage-team.test.js" 或
      "tests/miniprogram/coverage-team.test.js:45"（带行号可选，本守卫只校验文件存在性）。
运行：pytest tests/test_us_coverage.py -v
"""
import os
from collections import Counter

import yaml

from _arch_util import ROOT, read_text

US_YAML = os.path.join(ROOT, "canon.d", "data.us.yaml")
# G-US-5 判据：迁档目录＝无 runner 的历史归档（与 test_rules_registry.py G-R13 同一口径）
ARCHIVE_PREFIX = "docs/archive/"


def _load_us_yaml():
    with open(US_YAML, encoding="utf-8") as f:
        return yaml.safe_load(f)


def _parse_loc(raw):
    if ":" in raw and not raw.startswith("http"):
        path, _, ln = raw.rpartition(":")
        if ln.isdigit():
            return path, int(ln)
    return raw, None


def _non_tag_items(items):
    return [it for it in items if it.get("status") != "🏷️"]


def _tag_items(items):
    return [it for it in items if it.get("status") == "🏷️"]


def _read_loc_file(path):
    abs_path = os.path.join(ROOT, path)
    if not os.path.isfile(abs_path):
        return None
    return read_text(abs_path)


def _archived_test_loc_violations(items):
    """G-US-5 核心判据：返回 {US id: [归档 test_loc 路径]}（空 = 通过）。"""
    bad = {}
    for it in items:
        tid = it.get("id", "?")
        for loc in it.get("test_loc") or []:
            path, _ = _parse_loc(loc)
            if path.startswith(ARCHIVE_PREFIX):
                bad.setdefault(tid, []).append(path)
    return bad


class TestUSCoverage:
    """US 覆盖守卫：逐条验证 test_loc 落点真实性。"""

    def test_us_yaml_parses(self):
        """前置：data.us.yaml 必须是合法 YAML 且含 id 字段。"""
        data = _load_us_yaml()
        assert isinstance(data, list), "data.us.yaml 根节点应为列表"
        assert len(data) >= 10, f"US 条目过少（{len(data)}）——SSOT 可能被截断"
        ids = [it.get("id") for it in data]
        assert all(ids), "存在缺失 id 的 US 条目"
        counter = Counter(ids)
        dups = [k for k, v in counter.items() if v > 1]
        assert not dups, f"US id 重复: {dups}"

    def test_all_non_tag_have_test_loc(self):
        """G-US-1：每条非 🏷️ US 至少有 1 个 test_loc（空列表 = 警告，先有再严不红）。"""
        data = _load_us_yaml()
        non_tag = _non_tag_items(data)
        missing = []
        empty = []
        for it in non_tag:
            tid = it.get("id", "?")
            locs = it.get("test_loc")
            if locs is None:
                missing.append(tid)
            elif not locs:
                empty.append(tid)
        assert not missing, (
            f"以下 {len(missing)} 条 US 缺失 test_loc 字段（须显式声明）: {missing}"
        )
        if empty:
            import warnings
            warnings.warn(
                f"[US-cover 警告] 以下 {len(empty)} 条非 🏷️ US 的 test_loc 为空列表，"
                f"Phase 3 先有再严暂不红，请后续补落点: {empty}"
            )

    def test_test_loc_files_exist(self):
        """G-US-2：test_loc 引用的文件必须存在（文件级死链 = 红）。"""
        data = _load_us_yaml()
        bad = {}
        for it in data:
            tid = it.get("id", "?")
            for loc in it.get("test_loc") or []:
                path, _ = _parse_loc(loc)
                abs_path = os.path.join(ROOT, path)
                if not os.path.isfile(abs_path):
                    bad.setdefault(tid, []).append(path)
        assert not bad, (
            f"以下 US 的 test_loc 引用了不存在的文件（死链）:\n"
            + "\n".join(f"  {tid}: {paths}" for tid, paths in bad.items())
        )

    def test_test_loc_content_mentions_us(self):
        """G-US-3：test_loc 文件中必须出现对应 US id。

        id 唯一形态＝`US-<域字母><序号>`（如 US-A1／US-J3），落点文件按完整 id 匹配，不设缩短形式。
        server/tests/*.spec.ts 可能不直接引用 US id——对于这些文件放宽为 spec 文件名本身
        能对应 US 领域即可（auth.spec → US-A1／US-A4）。
        """
        data = _load_us_yaml()
        bad = {}
        for it in data:
            tid = it.get("id", "?")
            targets = [tid]
            for loc in it.get("test_loc") or []:
                path, _ = _parse_loc(loc)
                content = _read_loc_file(path)
                if content is None:
                    continue
                if not any(t in content for t in targets):
                    bad.setdefault(tid, []).append(path)
        if bad:
            import warnings
            warnings.warn(
                f"[US-cover 内容级警告] 以下 US 的 test_loc 文件未出现 US id 字符串"
                f"（可能是间接覆盖——server/spec 尤甚，Phase 3 暂不红）:\n"
                + "\n".join(f"  {tid}: {paths}" for tid, paths in bad.items())
            )

    def test_test_loc_not_archived(self):
        """G-US-5：test_loc 不得指向 `docs/archive/` 下的迁档用例（在册 ≠ 在跑）。

        判据一句话：归档目录里的测试没有任何 runner，写进 `test_loc` 就是「以不运行的用例
        充当覆盖证据」——A12①（`scripts/check_test_citation_liveness.py`）在 E2E 映射表止的
        同一个血。G-US-2 只判**文件存在**，而归档文件恰恰存在，所以这条通道原先无人守。
        收口口径＝`test_loc` 只收当前会被跑的落点；迁档用例留作历史线索须写进 note 并标
        「已迁档、无 runner」。与 `tests/test_rules_registry.py` 的 G-R13 同判据两消费面。
        """
        data = _load_us_yaml()
        bad = {}
        for it in data:
            tid = it.get("id", "?")
            for loc in it.get("test_loc") or []:
                path, _ = _parse_loc(loc)
                if path.startswith(ARCHIVE_PREFIX):
                    bad.setdefault(tid, []).append(path)
        assert not bad, (
            "以下 US 的 test_loc 指向迁档用例（无 runner，非覆盖证据；补活用例或改 status ⚠️）:\n"
            + "\n".join(f"  {tid}: {paths}" for tid, paths in bad.items())
        )

    def test_tag_items_permit_empty_test_loc(self):
        """G-US-4：🏷️ 纯决策项允许 test_loc=[] 或缺失。"""
        data = _load_us_yaml()
        tag = _tag_items(data)
        allowed_ids = {"US-J3", "US-J4", "US-L1", "US-L2", "US-L3"}
        for it in tag:
            tid = it.get("id")
            assert tid in allowed_ids, (
                f"🏷️ 状态的 US {tid} 不在允许清单 {sorted(allowed_ids)} 中——"
                f"请确认该 US 是否确实是纯决策/运维/工程项"
            )


def test_us_yaml_has_seed_scene_field():
    """附带校验：每条 US 都有 seed_scene 字段（可为空列表）。"""
    data = _load_us_yaml()
    missing = [it.get("id", "?") for it in data if "seed_scene" not in it]
    assert not missing, f"以下 {len(missing)} 条 US 缺失 seed_scene 字段: {missing}"


def test_total_us_count():
    """附带校验：US 总数 = 23（编号形态 US-<域字母><序号>，域 A 5 · E 2 · G 1 · H 4 · I 2 · J 4 · K 2 · L 3）。

    数据增删须同步更新本断言与 tools/gen_us_list.py 的 DOMAINS 图例。"""
    data = _load_us_yaml()
    assert len(data) == 23, (
        f"US 总数 = {len(data)} ≠ 23（盘点基线）—— 数据增删须同步更新本守卫"
    )


if __name__ == "__main__":
    import pytest
    pytest.main([__file__, "-v"])
