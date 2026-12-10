# -*- coding: utf-8 -*-
"""列表容器间距「观测版」守卫（③·WARN-only，2026-09-30 建）。

缘起：待办「列表卡片间距审计」另册 ③——禁「包裹层 `display:flex` + `flex-direction:column`
且子卡依赖相邻 margin 折叠」这一组合。s-card 的外边距单源为 `margin: var(--sp-md2) 0`（上下各
28rpx），在**块流**里相邻卡片的上下 margin 折叠成 28rpx 行距；一旦把卡片放进 flex 列容器，
flex item 的相邻 margin **不折叠**，两侧叠加成 56rpx → 间距翻倍（2026-09-18 该批即因此删掉了
原 aftersale/defect 的 `.card-stack` flex 包裹层）。

本工具当前是**观测（WARN）版**，不做硬零门禁：老板裁「先建只 WARN 不阻断的观测版评估误报面，
一轮后再决定是否转硬零」。它粗筛「同页 wxss 有 flex-column 类 × 该页 wxml 用到该类且含 `<s-card>`」
的候选，全为**误报候选**（静态判定无法确证 s-card 真落在该 flex-column 容器直系子层），候选量
＝可转硬零前须逐页人工核的误报面。用法：
  python tools/check_list_container_spacing.py            # 全量普查，退出码恒 0（WARN）
  python tools/check_list_container_spacing.py --strict    # 有候选即退出码 1（暂不接入）
"""
import os
import re
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MP = os.path.join(ROOT, "miniprogram")
SKIP_DIRS = ("node_modules", "miniprogram_npm", "components")

_RULE_RE = re.compile(r"([^{}]+)\{([^}]*)\}")          # 「选择器 { 声明体 }」
_CLASS_TOKEN_RE = re.compile(r"\.([A-Za-z][\w-]*)")     # 选择器里的单个类名
_ATTR_CLASS_RE = re.compile(r'class\s*=\s*"([^"]*)"')   # wxml 元素 class 值
_SCARD_RE = re.compile(r"<s-card[\s/>]")


def flex_column_classes(wxss_src):
    """返回该 wxss 中「display:flex 且 flex-direction:column」的规则里出现的类名集合。"""
    out = set()
    for sel, body in _RULE_RE.findall(wxss_src):
        b = body.replace(" ", "")
        if "display:flex" not in b:
            continue
        if re.search(r"flex-direction:\s*column", body.replace("\n", " ")) is None and "flex-direction:column" not in b:
            continue
        out.update(_CLASS_TOKEN_RE.findall(sel))
    return out


def scan(root=MP):
    """普查候选：[(相对路径, 类名)]。同目录 wxss 定义 × wxml 使用且文件内含 <s-card>。"""
    hits = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        # POSIX 形相对路径＝本工具的站点身份键；os.path.relpath 在 Windows 上给反斜杠，
        # 与后面 "%s/%s" 拼出混合分隔符（pages\\bad/index.wxml），比对必失（实测）。
        rel_dir = os.path.relpath(dirpath, root).replace(os.sep, "/")
        wxss_cls = {}
        for fn in filenames:
            if not fn.endswith(".wxss"):
                continue
            p = os.path.join(dirpath, fn)
            cls = flex_column_classes(open(p, encoding="utf-8").read())
            for c in cls:
                wxss_cls.setdefault(c, os.path.relpath(p, root).replace(os.sep, "/"))
        if not wxss_cls:
            continue
        for fn in filenames:
            if not fn.endswith(".wxml"):
                continue
            p = os.path.join(dirpath, fn)
            wsrc = open(p, encoding="utf-8").read()
            if not _SCARD_RE.search(wsrc):
                continue
            used = set()
            for val in _ATTR_CLASS_RE.findall(wsrc):
                used.update(val.split())
            for c in sorted(wxss_cls):
                if c in used:
                    hits.append(("%s/%s" % (rel_dir, fn), c))
    return hits


def main():
    strict = "--strict" in sys.argv
    hits = scan()
    if not hits:
        print("列表容器间距观测：无候选（flex-column 包 s-card 组合零命中）。")
        return 0
    print("⚠️ 列表容器间距观测版（WARN·不阻断）——候选误报面 %d 项，须逐页人工核 s-card 是否真落在该 flex-column 直系子层：" % len(hits))
    for rel, c in hits:
        print("   - %s  类 .%s" % (rel, c))
    print("（转硬零前请消解上述候选的误报，再在 tests/ 内加真断言。）")
    return 1 if strict else 0


if __name__ == "__main__":
    sys.exit(main())
