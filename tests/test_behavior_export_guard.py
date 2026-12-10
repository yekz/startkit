# -*- coding: utf-8 -*-
"""ARCH-SHARE Behavior 导出陷阱守卫（tests/test_behavior_export_guard.py，2026-09-11 建）。

## 为什么有这个文件

2026-09-11 全仓解锁小程序转发时，把分享工具函数挂在 Behavior 模块导出上：

    module.exports = Behavior({ methods: {...} });
    module.exports.shareTitle = shareTitle;   // ← 真机崩

小程序运行时 `Behavior(...)` 返回的是一个**字符串 id**（如 `"/4/7004a61a"`），
往字符串上挂属性 → 真机抛
`Cannot create property 'shareTitle' on string '/4/7004a61a'`，页面白屏。

这类 bug **tsc / eslint / pytest 全不报**（类型上是 `any`，语法合法），只有真机才崩，
是「门禁全绿但线上炸」的典型盲区。按工程纪律 §5.5③（测试体系反思）固化为机器守卫。

## 不变量

任何 `module.exports = Behavior({...})` 的文件，禁止再出现 `module.exports.<name> =`。
工具函数应拆到独立纯模块（如 utils/share.ts），由 behavior 与页面各自 require。

## 守卫的守卫

临时造违规样本（Behavior 导出 + 挂属性）必须被拦下，合规样本（只导出 Behavior）必须放行，
防本文件空壳化（规则正则匹配不到任何东西）。
"""
import os
import re

from _arch_util import ROOT, prod_py, relpath, read_text

# 扫描面：小程序源码树（Behavior 是小程序专有 API；server/admin-web 不会用）。
MP_ROOT = os.path.join(ROOT, "miniprogram")

# 违规模式：同一文件内先 `module.exports = Behavior(` 后又 `module.exports.<name> =`。
# [\s\S] 跨行；非贪婪到第一处挂属性即命中。
_BAD_RE = re.compile(
    r"module\.exports\s*=\s*Behavior\s*\([\s\S]*?module\.exports\.\w+\s*="
)


def _scan(root=None):
    """返回违规文件的相对路径清单（基于 root；空 = 通过）。

    root 可注入（守卫的守卫用 tmp_path 测试）。默认 miniprogram 子树。
    """
    base = root or MP_ROOT
    out = []
    for p in prod_py(base, exts=(".ts", ".js")):
        if _BAD_RE.search(read_text(p)):
            out.append(relpath(p, base))
    return sorted(out)


def test_no_behavior_export_property_assignment():
    """Behavior 导出后禁止挂属性（真机 TypeError 陷阱）。"""
    offenders = _scan()
    assert not offenders, (
        "以下文件 `module.exports = Behavior(...)` 后又挂 `module.exports.xxx =`，"
        "真机会抛 Cannot create property on string（Behavior 返回字符串 id）：\n  "
        + "\n  ".join(offenders)
        + "\n修法：把工具函数拆到独立纯模块（如 utils/share.ts），behavior 与页面各自 require。"
    )


def test_guard_catches_violation(tmp_path):
    """守卫的守卫：违规样本必须被拦下，合规样本必须放行（防空壳）。"""
    utils = tmp_path / "utils"
    utils.mkdir()
    # 违规：Behavior 导出 + 挂属性
    (utils / "bad.ts").write_text(
        "module.exports = Behavior({ methods: { foo() {} } });\n"
        "module.exports.shareTitle = shareTitle;\n",
        encoding="utf-8",
    )
    # 合规：只导出 Behavior
    (utils / "ok.ts").write_text(
        "module.exports = Behavior({ methods: { bar() {} } });\n",
        encoding="utf-8",
    )
    offenders = _scan(root=str(tmp_path))
    assert "utils/bad.ts" in offenders, "守卫失效：违规样本未被拦下"
    assert "utils/ok.ts" not in offenders, "守卫误报：合规样本被拦下"
