# -*- coding: utf-8 -*-
"""批E·W-附1 红线：app.json 分包键名统一微信官方大小写 + 守卫禁双兼容。

二检报告 §三 W-附1（老板裁-13「键名统一为微信官方大小写，守卫改单判、禁双兼容」）。
实测纠偏（2026-09-25，WebFetch 微信官方 app.json 配置文档）：官方文档字段名即为
小写 `subpackages`（并注明「写成 subPackages 也支持」）——二检报告「官方契约为
subPackages」的前提不成立。故：
  - miniprogram/app.json 必须使用官方键 `subpackages`（现状即官方形态，禁改驼峰）；
  - 全仓治理/守卫脚本禁再写 `data.get("subpackages") or data.get("subPackages")`
    双兼容（双兼容 = 放弃键名校验）；一律单判官方键。
"""
import json
import os
import re

from _arch_util import ROOT

_APP_JSON = os.path.join(ROOT, "miniprogram", "app.json")

# 二检点名的 4 处「双兼容」守卫（裁-13 处置对象）
GUARD_FILES = [
    "scripts/check_change_linkage.py",
    "tests/test_mp_switchtab_guard.py",
    "tests/test_mp_page_registration.py",
    "tests/test_notify_page_route_guard.py",
]

# 双兼容回退形态：... or data.get("subPackages" ... / get("subPackages")
DUAL_FALLBACK_RE = re.compile(r'or\s+\w+\.get\(\s*"subPackages"')


def test_app_json_使用微信官方小写键():
    with open(_APP_JSON, encoding="utf-8") as f:
        data = json.load(f)
    assert "subpackages" in data, "app.json 必须含官方键 subpackages"
    assert "subPackages" not in data, "app.json 禁同时/改用驼峰 subPackages（官方文档键名为小写）"
    assert isinstance(data["subpackages"], list) and data["subpackages"], "subpackages 必须为非空数组"


def test_守卫禁双兼容键名读取():
    offenders = []
    for rel in GUARD_FILES:
        path = os.path.join(ROOT, rel)
        with open(path, encoding="utf-8") as f:
            src = f.read()
        if DUAL_FALLBACK_RE.search(src) or '"subPackages"' in src:
            offenders.append(rel)
    assert not offenders, (
        f"以下守卫仍做 subPackages 大小写双兼容（= 放弃键名校验，裁-13 禁）：{offenders}"
    )


def test_判据自身可抓到违规():
    """自证：若某守卫回退成双兼容写法，本判据必须命中（防恒绿假守卫）。"""
    bad = 'for sub in data.get("subpackages", []) or data.get("subPackages", []):'
    assert DUAL_FALLBACK_RE.search(bad), "双兼容回退样例必须能被正则命中"
    good = 'for sub in data.get("subpackages", []):'
    assert not DUAL_FALLBACK_RE.search(good) and '"subPackages"' not in good
