# -*- coding: utf-8 -*-
"""③ 列表容器间距观测守卫的测试（WARN 版·非硬零，2026-09-30 建）。

铁律 D7：扫描型守卫必配 _catches_violation，否则无法证明它不是空壳。本文件的
`..._catches_violation` 履行该义务；`test_list_container_spacing_census_is_observation`
跑真仓普查并**打印候选**（观测版不做零候选断言——老板裁「先评估误报面」）。
工具本体见 tools/check_list_container_spacing.py。
"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import check_list_container_spacing as L  # noqa: E402

MP = os.path.join(ROOT, "miniprogram")


def _mk(root, rel, content):
    p = os.path.join(root, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        f.write(content)


def test_list_container_spacing_flex_column_classes():
    """选择器级判定：只认 flex+column，纯 row 或无 flex 的不算；类名跨行/带后代选择器都能取。"""
    wxss = (
        ".stack { display: flex;\n  flex-direction: column; }\n"
        ".row { display: flex; flex-direction: row; }\n"
        ".pad { padding: 8rpx; }\n"
        ".card-list .inner { display:flex; flex-direction:column; }\n"
    )
    assert L.flex_column_classes(wxss) == {"stack", "card-list", "inner"}


def test_list_container_spacing_catches_violation(tmp_path):
    """D7 守卫的守卫：flex-column 类包 s-card 的页面必须被普查命中；块流页面不误报。"""
    root = str(tmp_path)
    # bad：.stack 是 flex-column 且同页 wxml 用到它并含 <s-card>
    _mk(root, "pages/bad/index.wxss", ".stack{display:flex;flex-direction:column;}\n")
    _mk(root, "pages/bad/index.wxml", '<view class="stack"><s-card title="x"><s-steps/></s-card></view>\n')
    # good：块流包裹（无 flex），同样含 s-card，不应命中
    _mk(root, "pages/good/index.wxss", ".list{padding:8rpx;}\n")
    _mk(root, "pages/good/index.wxml", '<view class="list"><s-card title="x"></s-card></view>\n')
    hits = L.scan(root)
    assert ("pages/bad/index.wxml", "stack") in hits, hits
    assert all(rel != "pages/good/index.wxml" for rel, _ in hits), hits


def test_list_container_spacing_census_is_observation(capsys):
    """真仓普查（WARN·不阻断）：打印当前候选误报面；本断言只确保工具在真仓可跑通、不崩。
    转硬零门禁前须逐页消解这些候选（见工具 docstring）。"""
    hits = L.scan(MP)
    print("\n[③ 列表容器间距观测版] 候选误报面 = %d 项：" % len(hits))
    for rel, c in hits:
        print("   - %s  .%s" % (rel, c))
    assert isinstance(hits, list)
