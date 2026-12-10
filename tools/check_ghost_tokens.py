# -*- coding: utf-8 -*-
"""全仓幽灵 token 扫描：miniprogram 业务层 wxss 中 var(--x) 引用，交叉核对定义。
排除三方库（node_modules / miniprogram_npm 的 TDesign 内部 token 自洽）。

**为什么带 fallback 的引用同样要查**（2026-09-11 修，本次盲区根治）：
`var(--x, #fff)` 在小程序里不报错、也不回退到「无值」——它**静默取兜底值**。于是
「引用一个从不存在的 token」这件事被兜底值完美掩盖：写的人以为「有兜底更安全」，
实际是把主题失效藏进了兜底值里（实例：`--bg-elevated` 全仓无定义 → 深色主题下
卡片恒为写死白底 → 卡片正文浅灰压白底，对比度 1.52:1 不可读）。
故本守卫对**带 fallback 与不带 fallback 的引用一视同仁**，只判「该 token 到底有没有定义」。

**三处定义源**（CSS 自定义属性随继承链生效，凡能到达引用点的都算定义）：
  1. `styles/themes/*.wxss` + `app.wxss` —— 主题/全局层，随 page 继承链到达所有节点；
  2. 同文件内的 `--x:` 声明 —— 文件局部定义；
  3. 全仓 wxml 内联 style 里的 `--x:` 声明 —— 页面/组件在元素上注入（如 mine 页主题预览
     小卡把 11 个 `--m-*` 内联写在 `<view style="...">` 上供本页 wxss 消费）。
另有 `canon.d/guards.yaml` 的 `ghost.public_api_vars`：全仓无默认值、**有意**等消费方
注入的组件 API 变量（形态与幽灵 token 相同，只能显式登记，见该段 note）。

用法：
  python tools/check_ghost_tokens.py                  # 全量（CI / pytest G-D4 兜底）
  python tools/check_ghost_tokens.py --files X.wxss … # 增量：只扫给定文件
增量正确性：定义集（GLOBAL）来自 themes/ + app.wxss + wxml 内联声明（定义源），它们要么
本次变更触发全量、要么上次已验——定义集可信；只扫变更文件的 var() 引用即可判定有效性。
退出码 0=通过 1=FAIL"""
import os
import re
import glob
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from canon_schema import load_guards

ROOT = r'miniprogram'
# 只取 token 名，忽略其后的 fallback——`var(--a, var(--b, #fff))` 这类嵌套兜底也稳
VAR_RE = re.compile(r'var\(\s*(--[\w-]+)')
DECL_RE = re.compile(r'--[\w-]+\s*:')
# 排除目录/公开变量收口到 canon.d/guards.yaml ghost 段（原 SKIP_DIRS 硬编码）
_G = load_guards()["ghost"]
SKIP_DIRS = tuple(_G["skip_dirs"])
PUBLIC_API_VARS = set(_G["public_api_vars"]["values"])
# 禁用别名 token（guards.yaml ghost.forbidden_vars）：WXSS 中 var() 在声明处（page 元素）解析，
# 主题覆盖不可达、恒为基层浅色值——引用即正确性缺陷（非幽灵形态，但同属「引用该被拦下」的判定面）
FORBIDDEN_VARS = set(_G["forbidden_vars"]["values"])


def is_skippable(path):
    return any(s in path.replace(os.sep, '/') for s in SKIP_DIRS)


def strip_comments(text):
    """剥 /* */ 注释（保留行数）。

    不剥注释会**误报**：注释里常留「原 var(--page-bg, #F4F4F4) 已改 --soft」这类
    历史说明，其中的 var() 早已不是真实引用（pages/demo/index.wxss 实测命中）。
    """
    return re.sub(r'/\*.*?\*/', lambda m: '\n' * m.group(0).count('\n'), text, flags=re.S)


def declared_tokens(text):
    return {t.rstrip(':').strip() for t in DECL_RE.findall(strip_comments(text))}


# 收集所有定义（key 统一绝对路径，与 scan_file 的 abspath 匹配）
local_defs = {}
for path in glob.glob(os.path.join(ROOT, '**', '*.wxss'), recursive=True):
    if is_skippable(path):
        continue
    abs_path = os.path.abspath(path)
    local_defs[abs_path] = declared_tokens(open(abs_path, encoding='utf-8').read())

# 全局定义源 = themes/ + app.wxss（定义集可信：本次变更触发全量 / 上次已验）
GLOBAL = set()
for path in glob.glob(os.path.join(ROOT, 'styles', 'themes', '*.wxss')) + [os.path.join(ROOT, 'app.wxss')]:
    GLOBAL |= local_defs.get(os.path.abspath(path), set())

# 定义源 3：wxml 内联 style 声明（元素级注入，随继承链到达子树）
WXML_DECLARED = set()
for path in glob.glob(os.path.join(ROOT, '**', '*.wxml'), recursive=True):
    if is_skippable(path):
        continue
    WXML_DECLARED |= declared_tokens(open(path, encoding='utf-8').read())
GLOBAL |= WXML_DECLARED

# 公开 API 变量：全仓无声明但有意由消费方注入（见 guards.yaml 该段 note）
GLOBAL |= PUBLIC_API_VARS


def scan_file(path):
    """扫单个文件（绝对/相对路径均可），返回该文件的幽灵引用清单。"""
    abs_path = os.path.abspath(path)
    if not os.path.isfile(abs_path):
        return [f"文件不存在: {path}"]
    rel = os.path.relpath(abs_path, ROOT).replace(os.sep, '/')
    local = local_defs.get(abs_path, set())
    out = []
    for i, line in enumerate(strip_comments(open(abs_path, encoding='utf-8').read()).split('\n'), 1):
        for m in VAR_RE.finditer(line):
            tok = m.group(1)
            if tok in FORBIDDEN_VARS:
                out.append(f"{rel}:{i} 禁用别名 token {tok}（var() 在声明处解析，恒为基层浅色；直用对应角色语义 token）  <- {line.strip()[:70]}")
            elif tok not in GLOBAL and tok not in local:
                out.append(f"{rel}:{i} 引用未定义 token {tok}  <- {line.strip()[:70]}")
    return out


def main():
    if '--files' in sys.argv:
        idx = sys.argv.index('--files')
        files = [a for a in sys.argv[idx + 1:] if not a.startswith('-')]
        if not files:
            print("check_ghost_tokens --files 需要至少一个文件路径", file=sys.stderr)
            return 2
        # 只扫业务 wxss（定义源本就在 GLOBAL 里，无需单独扫；跳过非 wxss/三方库）
        issues = []
        for f in files:
            if not f.endswith('.wxss') or is_skippable(f):
                continue
            issues += scan_file(f)
        print(f"全局定义 {len(GLOBAL)} 个 token（增量模式，扫描 {len(files)} 个文件）")
        if issues:
            print(f"\n[FAIL] 幽灵引用 {len(issues)} 处：")
            for it in issues[:50]:
                print("  " + it)
            return 1
        print("[OK] 无幽灵引用（所有 var() 均有定义）")
        return 0

    # 全量模式
    issues = []
    for path in sorted(local_defs):
        rel = os.path.relpath(path, ROOT).replace(os.sep, '/')
        if rel.startswith('styles'):
            continue
        issues += scan_file(path)

    print(f"全局定义 {len(GLOBAL)} 个 token（含 wxml 内联声明 {len(WXML_DECLARED)} 个、"
          f"公开 API 变量 {len(PUBLIC_API_VARS)} 个）")
    if issues:
        print(f"\n[FAIL] 幽灵引用 {len(issues)} 处：")
        for it in issues[:50]:
            print("  " + it)
        return 1
    print("[OK] 无幽灵引用（所有 var() 均有定义）")
    return 0


if __name__ == '__main__':
    sys.exit(main())
