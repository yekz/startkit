#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""check_canon_refs.py — canon 值级占位符引用审计（2026-08-21 建）。

两向审计（占位符 = 文档里的 `{{path.to.value}}`，值级注入档）：
  1. 正向（FAIL）：docs/ 所有 .md 中的 {{path}} 必须能在 canon 解析——
     引用坏路径 = 文档里写了一个不存在的 canon 值（幽灵占位符），fail-closed。
  2. 反向（WARN）：canon 公开叶子值中，「既无 {{path}} 引用、也无值本身出现」
     的路径 → 提示可能遗漏引用或 canon 冗余（WARN 不阻断，供人工清理）。

排除范围（与 docs_lint 一致）：docs/generated（整篇机器产物）/ docs/out /
archive 类目录（历史归档）/ 品牌色探索（探索稿）。
机密不参与：secrets.* / env.ownerOpenids.* / conventions.notify.openId 为真隐私，
文档本来就不该引用，反向审计跳过。

用法：
  python tools/check_canon_refs.py           # 全量（verify_ssot.sh / CI）
退出码 0=通过（可含 WARN） 1=FAIL（幽灵占位符） 2=用法错误
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from canon_schema import load_canon  # noqa: E402
import md_code_scan  # noqa: E402


def _disp(path, root=None):
    """守卫用的仓库相对路径（报告标签，POSIX 形）；跨盘退回绝对路径。

    同 gen_db_schema.py::_disp_path 口径：Windows 上 pytest tmp_path 与仓库可能
    不同盘，`os.path.relpath` 会抛 ValueError，不该让展示层崩掉判据。
    """
    try:
        return (os.path.relpath(path, root) if root else os.path.relpath(path)).replace(os.sep, "/")
    except ValueError:
        return os.path.abspath(path).replace(os.sep, "/")

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS_ROOT = os.path.join(REPO_ROOT, "docs")

VAR_RE = md_code_scan.VAR_RE

# 与 docs_lint.py EXCLUDE_DIRS 对齐的排除子串（生成物/归档/探索稿）
EXCLUDE_FRAGS = ("/generated/", "/out/", "/archive/", "/品牌色探索/")

# 剥离代码段后的正文（围栏 / 行内代码一律剔掉）——判据单源见 md_code_scan
_body_only = md_code_scan.body_only

# 机密路径前缀：文档不应引用，反向审计跳过
_PRIVACY_PREFIX = ("secrets.", "env.ownerOpenids.", "conventions.notify.openId")

# 代码消费型前缀：这些 canon 值由代码/部署/守卫/整篇机器文档消费（wxss token、
# 模板 ID、元数据、部署状态、UI 常量、领域事实 data.*），面向机器而非散文占位符
# 体系——反向审计跳过，避免噪音（它们的展示出口是 docs_dist/<板块>/ 整篇机器文档）。
_CODE_CONSUMED_PREFIX = (
    "meta.",
    "ui.",
    "design.coreTokens.",
    "data.",
)

# 强制引用白名单（建 /  扩）：这些是「散文文档跨多篇散落的标量易变事实」，
# 已收归 canon 但此前被散文裸写（违反 SSOT）。反向审计对它们从 WARN 升为 FAIL——
# 散文里必须出现 `{{canon.path}}` 占位符引用，禁止裸写值副本。
# 注意：deploy.* 已从 _CODE_CONSUMED_PREFIX 移出，仅下面列出的 deploy 子键强制；
# 其余 deploy.*（如 lastUploadDate/lastCommit）属机器审计出口，保持宽松。
# design.defaultTheme 未列入：它在散文里以「主题标识符/变量名」出现（DEFAULT_THEME='signal-ink'），
# 非易变事实裸写错值，强制占位符属噪音，故放开。
# design.coreTokens.* / design.platformChrome.* / ui.* ：token 契约在视觉规范里的「宣布定义」，
# 非散文裸写副本，强制 {{}} 自伤可读性，保持豁免（走整篇 DESIGN_CANON 机器文档出口）。
# data.enums.*.desc：字典定义在数据字典机器文档出口，散文引概念名即可。
# meta.* / deploy.lastUploadDate / deploy.lastCommit：机器审计出口，豁免。
# 同根因）。**canon.d/env.yaml 仍保留这 6 个事实**：它们是 canon.d/guards.yaml 中
_FORCED_REF_PATHS = (
    # --- 项目事实（project.*，收）---
    # project.brand / project.repo 已随初始化框架清理摘除（品牌位统一归
    # canon.d/config.yaml::system.project_name），故不再出现在强制引用面。
    "project.appId",                # 小程序 AppID（公开包标识）
    # --- AI 模型配置（ai.*，收 host）---
    "ai.vlModel",
    "ai.turboModel",
    "ai.host",
    # --- 设计契约（design.*，先收的 5 项）---
    "design.version",
    "design.components.count",
    "design.contrastBaseline.normalText",
    "design.contrastBaseline.largeText",
    # --- 部署（deploy.*，只强制体验版号）---
    "deploy.currentExperienceVersion",
)


def _resolve(d, path):
    cur = d
    for part in path.split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        else:
            raise KeyError(f"路径 {path} 不存在")
    return cur


def _leaf_paths(d, prefix=""):
    """递归收集 canon 全部叶子路径（dict 键点分路径；list 不展开）。"""
    out = []
    for k, v in d.items():
        p = f"{prefix}.{k}" if prefix else k
        if isinstance(v, dict):
            out.extend(_leaf_paths(v, p))
        else:
            out.append(p)
    return out


def _doc_files():
    out = []
    for dp, _dn, fns in os.walk(DOCS_ROOT):
        for fn in fns:
            if not fn.endswith(".md"):
                continue
            full = os.path.join(dp, fn)
            rel = _disp(full, REPO_ROOT)
            if any(frag in rel for frag in EXCLUDE_FRAGS):
                continue
            out.append(full)
    return out


def main():
    d = load_canon().model_dump()
    files = _doc_files()
    texts = {}
    for f in files:
        with open(f, "r", encoding="utf-8") as fh:
            texts[f] = fh.read()

    # ---- 正向：幽灵占位符（fail-closed；正文内 {{path}}，代码示例剔除） ----
    ghost = []
    for f, text in texts.items():
        rel = _disp(f, REPO_ROOT)
        for m in VAR_RE.finditer(_body_only(text)):
            path = m.group(1)
            try:
                _resolve(d, path)
            except KeyError:
                ghost.append(f"{rel}: {path}")
    if ghost:
        print(f"[check_canon_refs] ❌ 幽灵占位符 {len(ghost)} 处（{{{{path}}}} 引用了 canon 不存在的路径）：")
        for g in ghost[:30]:
            print("  " + g)
        print("[check_canon_refs] 修复：改为 canon 真实路径，或删除该占位符。")
        return 1

    # ---- 反向·强制引用项（FAIL 阻断）：散文易变事实必须 {{canon.path}} 引用 ----
    # 这些已收归 canon 的标量易变事实此前被散文裸写（违反 SSOT）。判定更严格：
    # 必须出现占位符 `{{path}}` 本身（仅出现过值字面量不算——那是裸写副本）。
    forced_missing = []
    for p in _FORCED_REF_PATHS:
        try:
            _resolve(d, p)
        except KeyError:
            continue  # 路径不存在则跳过（交给正向审计报错）
        # 必须存在 {{path}} 占位符；行内代码里的 {{path}} 也算引用（作者主动标注）
        hit = False
        for text in texts.values():
            if f"{{{{{p}}}}}" in _body_only(text):
                hit = True
                break
        if not hit:
            forced_missing.append(p)
    if forced_missing:
        print(f"[check_canon_refs] ❌ 强制引用 FAIL {len(forced_missing)} 处：以下易变事实必须在散文文档中以 `{{{{{p}}}}} form` 引用（禁止裸写值副本）：")
        for p in forced_missing:
            try:
                v = _resolve(d, p)
                print(f"  {p} = {v!r}")
            except KeyError:
                print(f"  {p} (路径不存在)")
        print("[check_canon_refs] 修复：在相关散文文档中加入 `{{" + "{path}}}` 占位符（path 为上方列表项）。")
        return 1

    # ---- 反向：canon 公开叶子零引用（WARN 不阻断） ----
    # 引用判定用「原始文本」（含行内/围栏代码里的值——值以任何形式出现都算引用），
    # 只有正向占位符扫描才剔除代码（{{}} 可能是模板语法示例）。
    leaves = [p for p in _leaf_paths(d)
              if not p.startswith(_PRIVACY_PREFIX)
              and not p.startswith(_CODE_CONSUMED_PREFIX)]
    zero_ref = []
    raw_joined = "\n".join(texts.values())
    for p in leaves:
        val = _resolve(d, p)
        if not isinstance(val, (str, int, float, bool)):
            continue
        # 引用判定：文档中出现 {{path}} 或值本身（str 值长度 >1 才比，防单字符噪音）
        if f"{{{{{p}}}}}" in raw_joined:
            continue
        if isinstance(val, str) and len(val) > 1 and val in raw_joined:
            continue
        zero_ref.append((p, val))
    if zero_ref:
        print(f"[check_canon_refs] ⚠️ 反向审计：canon {len(zero_ref)} 个公开叶子值在 docs/ 零引用（可能遗漏引用或 canon 冗余，WARN 不阻断）：")
        for p, v in zero_ref[:20]:
            vs = str(v)
            print(f"  {p} = {vs[:60]}")
    else:
        print("[check_canon_refs] ⚠️ 反向审计：全部 canon 公开叶子值均有引用")

    total_vars = sum(len(VAR_RE.findall(_body_only(t))) for t in texts.values())
    print(f"[check_canon_refs] ✅ 正向通过：扫描 {len(files)} 篇文档，{total_vars} 个正文 {{{{path}}}} 占位符全部可解析")
    return 0


if __name__ == "__main__":
    sys.exit(main())
