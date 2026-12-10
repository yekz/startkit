# -*- coding: utf-8 -*-
"""canon_orchestrator.py 统一归口入口契约单测（2026-08-25 建）。

铁律 §2.14：改 canon/生成器后统一跑 `python tools/canon_orchestrator.py --all`。
本测试守卫「动作表不自漂移」——守卫的守卫：
  1. ALL_ACTIONS 全部注册于 _RUNNERS（未知动作会静默失败）；
  2. 已接线生成器（ORCHESTRATED_GENERATORS = canon_js 并行集 + theme_code 独立生成器）每个文件真实存在于 tools/（缺文件=subprocess 启动即败）；
  3. 数据域生成器与 01-canon-ssot 对照表保持同集（docs/checklist/01-canon-ssot.md 登记的真源脚本必须全部被 orchestrator 跑到）。
"""
import os
import re
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))

import canon_orchestrator as co  # noqa: E402


def test_all_actions_all_registered():
    """--all 动作全集必须全部有 runner（未知动作会降级为 error，静默吞掉重编）。"""
    for a in co.ALL_ACTIONS:
        assert a in co._RUNNERS, f"ALL_ACTIONS 含未注册动作 {a!r}（_RUNNERS 缺 {a}）"


def test_canon_js_generators_exist():
    """已接线生成器清单每个文件都必须存在于 tools/。"""
    for g in co.ORCHESTRATED_GENERATORS:
        assert os.path.isfile(os.path.join(ROOT, "tools", g)), f"缺生成器文件 tools/{g}"


def test_canon_js_matches_checklist():
    """01-canon-ssot「生成物与消费方映射」表登记的每个 tools/gen_*.py 都必须真被 orchestrator 跑到。

    只取表格段（## 生成物与消费方映射 → ## 失败表现），避免把「失败表现」踩坑示例里的
    gen_coverage_yaml.py 等独立动作误纳入数据域生成器清单。
    """
    checklist = os.path.join(ROOT, "docs", "checklist", "01-canon-ssot.md")
    text = open(checklist, encoding="utf-8").read()
    m = re.search(r"## 生成物与消费方映射(.*?)(?=\n## )", text, re.S)
    assert m, "01-canon-ssot 缺「生成物与消费方映射」表格段"
    listed = set(re.findall(r"tools/(gen_[a-z_]+\.py)", m.group(1)))
    assert listed, "对照表未解析到生成脚本引用（表格结构可能变动）"
    missing = listed - set(co.ORCHESTRATED_GENERATORS)
    assert not missing, f"对照表登记但 orchestrator 未接线（docs 声称了不存在的重编路径）：{sorted(missing)}"


def test_field_docs_src_exists():
    """COLLECTION_FIELDS 户籍模板必须存在（field_docs 回写目标）。"""
    assert os.path.isfile(co.FIELD_SRC), f"缺户籍模板 {co.FIELD_SRC}"
    text = open(co.FIELD_SRC, encoding="utf-8").read()
    assert len(co._GEN_BLOCK_RE.findall(text)) == 1, "GEN:BLOCK collections 锚点应恰好 1 处"


def test_relations_doc_src_exists():
    """RELATIONS 关系户籍模板必须存在（relations_doc 回写目标，2026-09-01 新增）。"""
    assert os.path.isfile(co.RELATIONS_SRC), f"缺户籍模板 {co.RELATIONS_SRC}"
    text = open(co.RELATIONS_SRC, encoding="utf-8").read()
    assert len(co._GEN_BLOCK_RELATIONS_RE.findall(text)) == 1, "GEN:BLOCK relations 锚点应恰好 1 处"
    # 回写源必须与渲染器一致（幂等）：渲染 → 重写区间 → 应与现文件逐字节相同
    import sys as _sys
    _sys.path.insert(0, os.path.join(ROOT, "tools"))
    from gen_relations_doc import render as _render  # noqa: PLC0415
    body = _render().rstrip("\n")

    # 回写闭包取生产实现（禁在测试里再抄一份 _sub——两份会各自漂）
    new, n = co._GEN_BLOCK_RELATIONS_RE.subn(co._gen_block_sub(body), text)
    assert n == 1
    assert new == text, "RELATIONS.md 与 gen_relations_doc.render() 不一致（G-2 fresh 红，跑 canon_orchestrator --all 重编）"

