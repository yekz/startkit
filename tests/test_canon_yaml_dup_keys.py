# -*- coding: utf-8 -*-
"""canon.d YAML 重复键守卫（2026-10-02 建）。

背景（本仓实测，非假想）：PyYAML 对同一 mapping 内的重复键**静默后值覆盖前值**，
既不报错也不告警。2026-10-02 现查 canon.d 全档＝**4 处存量双写**，分落两档：
  · `data.rules.yaml` 三条规则的 `note:` 各写两次（R-SCHD-5 行 102/103、R-SCHD-9
    行 179/180、R-AUDT-2 行 662/663，两份内容逐字相同，系历史手工/合并残留）；
  · `data.collections.yaml` 行 2985/2986 把 `desc:` 写两次——这一处**两份内容不同**，
    后者「归属店 / 来源模板」把前者「来源模板；手动任务（origin='manual'）无模板 =
    NULL（2026-09-09 可空化，见迁移 130）」整段打掉，导致派生件
    `docs/data/COLLECTION_FIELDS.md` 与 `server/app/models/TaskInstances.ts` 的列注释
    长期显示的是错的那一句。
即**双写不可见**：值相同时只是冗余，值不同时直接吞掉真话，而 canon 是 SSOT，分叉没有对账面。

判据：canon.d/*.yaml 全量解析，任一 mapping 出现同名键即 fail-closed。
只判「键重复」，不判「值是否相同」——值相同也要拦，因为双写本身就是第二份真相。

豁免：无。真需同名结构（极少见）应改数据结构（合并成列表），不开白名单口子。
"""
import os

import pytest
import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CANON_DIR = os.path.join(ROOT, "canon.d")


class _DupKeyLoader(yaml.SafeLoader):
    """SafeLoader + 重复键检测（构造 mapping 时逐键比对）。"""


def _construct_mapping(loader, node, deep=False):
    mapping = loader.construct_mapping(node, deep=deep)
    seen = set()
    for key_node, _ in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if isinstance(key, (str, int, float, bool)) or key is None:
            if key in seen:
                raise ValueError(
                    f"重复键 {key!r}（行 {key_node.start_mark.line + 1}）"
                )
            seen.add(key)
    return mapping


_DupKeyLoader.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _construct_mapping
)
# 装配壳 canon.d/data.yaml 用 `!include <相对路径>` 拉各域档（真实现见 tools/canon_schema.py）。
# 本守卫只判「同一 mapping 内键是否重复」，展开与否不影响判据，故占位消费该标签——
# 若真去 include，同一段内容会被两份文件各扫一遍，报错落点反而说不清。
_DupKeyLoader.add_constructor("!include", lambda loader, node: loader.construct_scalar(node))
# `!include_merge a.yaml b.yaml`（同一命名空间多份合并）同属装配标签，占位消费、不展开。
_DupKeyLoader.add_constructor("!include_merge", lambda loader, node: loader.construct_scalar(node))


def _canon_yaml_files(canon_dir=CANON_DIR):
    return sorted(
        os.path.join(canon_dir, fn)
        for fn in os.listdir(canon_dir)
        if fn.endswith(".yaml") or fn.endswith(".yml")
    )


def _disp(path):
    """报错用相对路径更短，但 Windows 下 tmp_path 常与仓库不同盘（C: vs E:），
    `os.path.relpath` 跨盘直接抛 `ValueError: path is on mount ...`——那会让守卫的
    自证用例在 Windows 上必然崩（崩溃点是展示，不是判据）。故回退绝对路径。"""
    try:
        return os.path.relpath(path, ROOT)
    except ValueError:
        return path


def _dup_key_errors(paths):
    """返回 [(显示路径, 错误信息)]；解析本身失败也计入（坏档同样必须拦）。"""
    errs = []
    for p in paths:
        try:
            with open(p, encoding="utf-8") as fh:
                yaml.load(fh.read(), Loader=_DupKeyLoader)
        except (yaml.YAMLError, ValueError) as e:
            errs.append((_disp(p), str(e).splitlines()[0]))
    return errs


def test_canon_yaml_has_no_duplicate_keys():
    """canon.d 全档不得有重复键（PyYAML 静默覆盖＝第二份真相无对账面）。"""
    paths = _canon_yaml_files()
    assert paths, "canon.d 下一份 yaml 都没扫到——扫描面失效，判红"
    errs = _dup_key_errors(paths)
    assert not errs, "canon.d 出现重复键（后者会静默覆盖前者）：\n" + "\n".join(
        f"  {rel}: {msg}" for rel, msg in errs
    )


# ======================================================================
# 合并命名空间的**跨文件**重名守卫
# `!include_merge a.yaml b.yaml`（tools/canon_schema.py）是后者覆盖前者的**静默**深合并：
#   同一命名空间里两文件各写一枚同名集合时，PyYAML 的重复键检测看不见（不同文件、不同 mapping），
#   这枚跨文件口子是新增的，故必须当场配闸。参与份的文件名一律从装配档读出，不在本档硬编码。
# ======================================================================

def _merged_namespace_groups(canon_dir=CANON_DIR):
    """从 canon.d/data.yaml 读出各条 `!include_merge` 的参与文件（返回 [[路径,…],…]）。"""
    with open(os.path.join(canon_dir, "data.yaml"), encoding="utf-8") as fh:
        lines = fh.read().splitlines()
    groups = []
    for line in lines:
        if "!include_merge" not in line:
            continue
        tokens = line.split("!include_merge", 1)[1].split()
        groups.append([os.path.join(canon_dir, t) for t in tokens])
    return groups


def _top_level_names(path):
    with open(path, encoding="utf-8") as fh:
        doc = yaml.safe_load(fh.read()) or {}
    return set(doc.keys()) if isinstance(doc, dict) else set()


def _collision_errors(groups):
    """返回跨文件同名键的报错清单；缺档跳过（旧检出没有 xprj 份属正常）。"""
    errs = []
    for group in groups:
        seen = {}
        for path in group:
            if not os.path.isfile(path):
                continue
            for name in _top_level_names(path):
                if name in seen:
                    errs.append(
                        f"{name}：{os.path.basename(seen[name])} 与 {os.path.basename(path)} 双写"
                        "（!include_merge 后者静默覆盖前者）"
                    )
                else:
                    seen[name] = path
    return errs


def test_merged_canon_namespace_has_no_cross_file_collision():
    """被 !include_merge 合并的每一份，命名空间键不得跨文件重复。"""
    groups = _merged_namespace_groups()
    assert groups, "canon.d/data.yaml 里没有 !include_merge——扫描面失效，判红"
    errs = _collision_errors(groups)
    assert not errs, "合并命名空间出现跨文件同名键：\n" + "\n".join(f"  {e}" for e in errs)


# ======================================================================
# 守卫的守卫（防空壳）——同仓惯例：无自证的守卫等于没装
# ======================================================================

def _write_yaml(dir_path, name, body):
    dir_path.mkdir(parents=True, exist_ok=True)
    p = dir_path / name
    p.write_text(body, encoding="utf-8")
    return p


def test_guard_catches_planted_duplicate_key(tmp_path):
    """种一份 note 双写的档，必须被本守卫抓到（否则守卫是空壳）。"""
    _write_yaml(
        tmp_path, "planted_dup.yaml",
        "- id: R-X-1\n  note: 第一份\n  note: 第二份\n  status: implemented_no_test\n",
    )
    errs = _dup_key_errors([str(tmp_path / "planted_dup.yaml")])
    assert errs and "重复键" in errs[0][1], f"重复键未被抓到（守卫空壳）：{errs}"


def test_guard_passes_clean_single_key(tmp_path):
    """反向防误伤：单份键的合法档必须放行（否则守卫会把正常提交全拦红）。"""
    _write_yaml(
        tmp_path, "clean.yaml",
        "- id: R-X-1\n  note: 唯一一份\n  status: implemented_no_test\n",
    )
    assert _dup_key_errors([str(tmp_path / "clean.yaml")]) == []


def test_guard_catches_duplicate_even_when_values_identical(tmp_path):
    """值逐字相同也要拦：双写＝第二份真相，不是可以留的冗余。"""
    _write_yaml(
        tmp_path, "same_value.yaml",
        "- id: R-X-1\n  note: 完全相同\n  note: 完全相同\n",
    )
    assert len(_dup_key_errors([str(tmp_path / "same_value.yaml")])) == 1


def test_collision_guard_catches_planted_cross_file_dup(tmp_path):
    """种两份同名集合的档喂合并闸，必须抓到（否则 !include_merge 的闸是空壳）。"""
    a = _write_yaml(tmp_path, "a.yaml", "xprj_shops:\n  fields: []\n")
    b = _write_yaml(tmp_path, "b.yaml", "xprj_shops:\n  fields: []\n")
    errs = _collision_errors([[str(a), str(b)]])
    assert errs and "xprj_shops" in errs[0], f"跨文件重名未被抓到（合并闸空壳）：{errs}"


def test_collision_guard_passes_disjoint_files(tmp_path):
    """反向防误伤：前后缀相邻但不同名的两份必须放行。"""
    a = _write_yaml(tmp_path, "a.yaml", "shops:\n  fields: []\n")
    b = _write_yaml(tmp_path, "b.yaml", "xprj_shops:\n  fields: []\n")
    assert _collision_errors([[str(a), str(b)]]) == []


def test_collision_guard_skips_missing_part(tmp_path):
    """参与份缺失＝旧检出尚未拆档，属正常，不得判红。"""
    a = _write_yaml(tmp_path, "a.yaml", "shops:\n  fields: []\n")
    assert _collision_errors([[str(a), str(tmp_path / "absent.yaml")]]) == []


def test_merged_namespace_group_reader_parses_real_manifest(tmp_path):
    """`!include_merge` 的参与文件名从装配档读出，本档不硬编码文件名——故读档逻辑自身要自证。"""
    _write_yaml(
        tmp_path, "data.yaml",
        "collections: !include_merge data.a.yaml data.b.yaml\n",
    )
    assert _merged_namespace_groups(canon_dir=str(tmp_path)) == [
        [str(tmp_path / "data.a.yaml"), str(tmp_path / "data.b.yaml")]
    ]


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
