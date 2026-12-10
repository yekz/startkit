#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
validate_canon.py — 校验 canon 事实源自洽性 + 全文档漂移扫描。

两层检查：
  1) 结构/类型校验：交由 tools/canon_schema.py 的 Pydantic 模型（类型即文档，
     extra='forbid' 防冗余/笔误字段）。
  2) 全文档漂移扫描（生成式 SSOT 的核心护栏）：
     - 真漂移（FAIL，退出码 1）：任何文档里出现「长得像 canon 管理值、但 ≠ canon」的事实
       （AppID / 版本号 0.3.x / owner openid）。说明有人手改了文档而没改 canon。
     - 重复副本（WARN，不致命）：非生成、非历史文档里直接写了 canon 值、却无「canon.yaml」指针，
       提示应改为引用 canon 而非维护副本（防止日后漂移）。

退出码：0=通过，1=校验失败（真漂移/结构错误/机密缺失），2=运行错误。
用法：python tools/validate_canon.py
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from canon_schema import load_canon, load_guards, GuardsConfigError

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS_DIR = os.path.join(REPO_ROOT, "docs")

# 守卫配置单一事实源（canon.d/guards.yaml）：豁免目录/语境词/已知历史值/事实清单。
# 原散落硬编码已收口——一律经 load_guards() 读取，不再各自维护副本。
_GUARDS = load_guards()
_CD = _GUARDS["canon_drift"]

EXCLUDE_DUP_WARN_DIRS = set(_CD["dup_warn_exclude_dirs"]["values"])
KNOWN_HISTORICAL = set(_CD["known_historical"]["values"])
HISTORICAL_CONTEXT_WORDS = tuple(_CD["historical_context_words"]["values"])
EXCLUDE_DESIGN_VER_DIRS = set(_CD["design_ver_exclude_dirs"]["values"])
_FACTS_CFG = _CD["facts"]


_HISTORICAL_RE = (
    re.compile("|".join(re.escape(w) for w in HISTORICAL_CONTEXT_WORDS))
    if HISTORICAL_CONTEXT_WORDS else None
)


def is_historical_line(line):
    """该行是否属于历史/复盘语境（含显式 canon-allow 豁免标记也算）。

    词表非空时走单条编译正则：与逐个 `w in line` 等价，但整行只扫一遍。
    词表为空时恒 False —— 与 `any(… for w in ())` 同义，禁退化成空模式恒真。
    """
    if _HISTORICAL_RE is None:
        return False
    return _HISTORICAL_RE.search(line) is not None


def collect_md_files():
    files = []
    for root, dirs, fnames in os.walk(DOCS_DIR):
        rel_root = os.path.relpath(root, REPO_ROOT).replace(os.sep, "/")
        # 剪枝：跳过生成目录（不再递归进去），历史/ADR 仍递归但会被 EXCLUDE_DUP_WARN 处理
        # docs_dist = 统一编译产物目录（方案 V1 §5.3，git 不跟踪）；docs/generated、docs/out = 遗留产物
        # archive = 「已完成项的原文留档」层（自述仅供溯源、不作现行依据），其内容**本职就是抄录
        # 当时的旧值**（旧版号 / 旧 envId / 旧 AppID），拿现行 canon 去比对必然假红；
        # 与 AGENTS.md「禁扫区 docs/architecture/archive」+ docs_lint 的 archive 豁免同一口径。
        dirs[:] = [d for d in dirs
                   if (rel_root + "/" + d) not in ("docs/generated", "docs/out")
                   and d not in ("docs_dist", "archive")]
        for fn in fnames:
            if fn.endswith(".md"):
                files.append(os.path.join(root, fn))
    for fn in os.listdir(REPO_ROOT):
        if fn.endswith(".md") and os.path.isfile(os.path.join(REPO_ROOT, fn)):
            files.append(os.path.join(REPO_ROOT, fn))
    return files


# ---------------- 代码层扫描（加固） ----------------
# 代码里的「声明性版本」同样受 canon 单源约束（theme.ts 主题描述、demo 页文案等
# 用户可见文本），但 envId/AppID 等运行时消费值在代码里是合法使用（config.ts 拼
# URL 等），不能按文档口径判漂移——故代码文件只跑「设计版本声明」检查。
# 扩展名/跳过目录收口到 guards.yaml canon_drift.code_exts/code_skip_dirs。
CODE_EXTS = tuple(_CD["code_exts"])
CODE_SKIP_DIRS = set(_CD["code_skip_dirs"])


def collect_code_files():
    """收集业务代码文件（miniprogram/server/admin-web/src），排除依赖包/构建产物。

    """
    files = []
    for root in ("miniprogram", "server", "admin-web/src"):
        base = os.path.join(REPO_ROOT, root)
        if not os.path.isdir(base):
            continue
        for dirpath, dirnames, fnames in os.walk(base):
            dirnames[:] = [d for d in dirnames if d not in CODE_SKIP_DIRS]
            for fn in fnames:
                if fn.endswith(CODE_EXTS):
                    files.append(os.path.join(dirpath, fn))
    return files


# ---------------- 单文件模式（--files，门禁前置化 P3） ----------------
# 用法：python tools/validate_canon.py --files docs/方案/YYYY-MM-DD-标题.md [更多...]
# 语义：只对给定文件跑「真漂移扫描」，跳过全仓 collect_md_files 遍历 + 重复副本 WARN。
# ----------------------------------------------------------------------------
# SSOT 泛化（建的 build_facts 表驱动，收口进 guards.yaml）：
# 漂移扫描的事实清单不再硬编码在本文件——改由 canon.d/guards.yaml 的 canon_drift.facts
# 驱动（名称/形态正则/取值路径/dup_warn 标记）。canon 里有什么值，守卫就扫什么；
# 新增收归值只需在 guards.yaml facts 加一条，即被全仓漂移扫描自动罩住。
# 设计系统版本：匹配「现行/权威/当前/版本」语境后的 V3.x，与 canon.d/design.yaml
# version 比对——文档把非现行设计版本标为现行即 FAIL。只匹配「声称现行」的写法，
# 不扫历史版本演进表（那会被 is_historical_line 整行豁免）。
# 容忍 markdown 加粗（**V3.1**）与引号（「V3.1」）包裹。
DESIGN_VER_RE = re.compile(
    r"(?:现行|当前|权威|唯一基准|版本[:：])\s*(?:为|是)?\s*[*\s\"'「『【·]*\s*(V\d+\.\d+)"
)


def _resolve_path(d, path):
    """按点路径（如 project.appId）从 canon dict 取值。"""
    cur = d
    for part in path.split("."):
        cur = cur[part]
    return cur


def build_facts(d):
    """从 guards.yaml 的 canon_drift.facts 配置 + canon 模型构建可漂移校验的事实清单。

    返回 list[dict]：{name, regex, expected, dup_warn, version_fact}。
      - expected=None 表示「集合判定」（出现值必须在 canon 某集合内，如 ownerOpenids）。
      - dup_warn=True 表示该值是「唯一标识类」→ 文档直写而无指针时触发重复副本 WARN。
      - version_fact=True 表示该值为「单调递增版本号」→ 旧值仅当被当前/现行/最新等
        声明词括定时才判漂移（见 scan_drift_file 的版本号语义守卫，2026-08-25 建）。
    新增 canon 事实的登记方式：在 canon.d/guards.yaml 的 facts 追加一条。
    """
    facts = []
    for cfg in _FACTS_CFG:
        expected = None if cfg.get("collection") else _resolve_path(d, cfg["path"])
        facts.append({
            "name": cfg["name"],
            "regex": re.compile(cfg["pattern"]),
            "expected": expected,
            "dup_warn": bool(cfg.get("dup_warn")),
            "version_fact": bool(cfg.get("version_fact")),
        })
    return facts


def fact_self_check(facts, members=None):
    """事实形态必须命中自己的 canon 现值——否则该条闸门「恒不命中」，扫多少文档都不会红（假绿）。

    失效形态：canon 值演进（版本号升位、openid 前缀更换）而 guards.yaml 的 pattern 停在旧形状，
    人和 CI 都看不出来，只会误以为「漂移守卫罩着这个事实」。
    标量事实（如体验版号/AppID）要求现值命中；集合事实（expected=None，如 owner openid）
    要求集合内至少一个成员命中。
    """
    errs = []
    for f in facts:
        if f["expected"] is None:
            if members and not any(f["regex"].search(str(v)) for v in members):
                errs.append(
                    f"事实形态失效 {f['name']}: pattern {f['regex'].pattern!r} "
                    "不命中 canon 该集合任一成员（漂移闸门恒不命中，改 guards.yaml facts 该条）"
                )
            continue
        if not f["regex"].search(str(f["expected"])):
            errs.append(
                f"事实形态失效 {f['name']}: pattern {f['regex'].pattern!r} "
                f"不命中 canon 现值 {f['expected']}（漂移闸门恒不命中，改 guards.yaml facts 该条）"
            )
    return errs


def _fact_by_name(facts, name):
    """按名称取 facts 中的 expected（打印摘要用）。"""
    for f in facts:
        if f["name"] == name:
            return f["expected"]
    return None


def _is_current_claim(line):
    """行内是否含「声明当前版本」语境词（版本号语义守卫用）。

    普通事实（AppID/envId/owner openid）任何旧值都是漂移，行级历史豁免由
    is_historical_line 处理；但版本号事实语义不同——版本单调递增，旧版本号出现
    在文档里几乎总是历史部署记录/中性引用（合法），只有被「当前/现行/最新/本次
    上线为」等声明词括定（声称某旧版是现行）才是真漂移。2026-08-25 根治：
    部署升版本号后，PROJECT_STATE 历史部署记录（v0.3.92 等旧值）全部豁免，
    无需再人工补「（此前版本）」豁免词；幽灵声明旧版仍会被抓。
    """
    return any(w in line for w in (
        "当前部署", "当前版本", "当前体验版", "当前线上", "当前正式",
        "目前版本", "现行版本", "现行体验版", "现行线上", "最新版本", "最新体验版",
        "最新线上", "本次上线为", "本次部署为", "本版为",
    ))


def scan_drift_file(path, facts, errors, openids=None, design_ver=None, code_mode=False):
    """对单个文件跑真漂移扫描（--files 模式与全仓模式共用的判定口径，不新建口径）。
    facts: build_facts() 构建的事实清单；design_ver: canon design.version（如 "3.1"），
    传入则启用设计系统版本漂移检查。
    code_mode: 代码文件模式——只跑「设计版本声明」检查（envId/AppID 等运行时消费
    值在代码里是合法使用，不判漂移）。"""
    rel = os.path.relpath(path, REPO_ROOT).replace(os.sep, "/")
    try:
        with open(path, "r", encoding="utf-8") as f:
            text = f.read()
    except Exception:  # noqa
        return
    openids = openids or set()
    # 设计版本判据只依赖 rel / design_ver，与行无关 —— 循环外算一次（原来逐行重算）。
    _dv_active = design_ver is not None and not any(
        rel == x or rel.startswith(x + "/") for x in EXCLUDE_DESIGN_VER_DIRS
    )
    _dv_want = f"V{design_ver}" if design_ver is not None else None
    # 真漂移（FAIL）——逐行扫描，命中「历史/复盘语境」的行整行豁免
    for ln_no, line in enumerate(text.splitlines(), 1):
        if is_historical_line(line):
            continue
        if not code_mode:
            for f in facts:
                regex, expected = f["regex"], f["expected"]
                version_guard = f.get("version_fact") and expected is not None
                for m in regex.findall(line):
                    if expected is None:
                        if m not in openids:
                            errors.append(
                                f"owner openid 漂移 {rel}:{ln_no}: 出现 {m} 不在 canon.env.ownerOpenids"
                            )
                    elif m != expected and m not in KNOWN_HISTORICAL:
                        # 版本号语义守卫：旧版本号仅当被「当前/现行/最新」声明词括定才判漂移；
                        # 历史部署记录/中性引用的旧值默认豁免（版本单调递增，旧值必是回叙）。
                        # 例外：非版本号事实（AppID/envId/openid）仍保持「任何旧值即 FAIL」口径。
                        if version_guard and not _is_current_claim(line):
                            continue
                        errors.append(f"{f['name']} 漂移 {rel}:{ln_no}: 出现 {m} ≠ canon {expected}")
        # 设计系统版本漂移：文档把非现行设计版本标为现行 → FAIL
        # （探索/归档历史目录豁免——那里「现行 V2.1」指探索当时的对比基准，非当前声明）
        if _dv_active:
            for m in DESIGN_VER_RE.findall(line):
                if m != _dv_want:
                    errors.append(
                        f"设计版本漂移 {rel}:{ln_no}: 将 {m} 标为现行（现行应为 {_dv_want}，"
                        f"SSOT=canon.d/design.yaml version）"
                    )


def _parse_files_mode(argv):
    """解析 --files 后的文件名列表；未给 --files 返回 None（全仓模式）。"""
    if "--files" not in argv:
        return None
    idx = argv.index("--files")
    paths = [a for a in argv[idx + 1:] if not a.startswith("-")]
    if not paths:
        sys.stderr.write("validate_canon --files 模式需要至少一个文件路径\n")
        sys.exit(2)
    out = []
    for p in paths:
        cand = p if os.path.isabs(p) else os.path.join(REPO_ROOT, p)
        if not os.path.isfile(cand):
            sys.stderr.write("validate_canon --files：文件不存在 %s\n" % p)
            sys.exit(2)
        out.append(os.path.abspath(cand))
    return out


def main():
    try:
        c = load_canon()
    except Exception as e:  # noqa
        print(f"[FAIL] ❌ canon 契约源损坏（fail-closed）：canon.yaml / canon.d/*.yaml "
              f"或 canon.secrets.yaml 结构非法，守卫无法建立事实清单。\n"
              f"    详情：{e}\n"
              f"    该告警优先级最高——先修复 canon 源，再重跑守卫；"
              f"守卫对漂移的判定依赖 canon 事实，源坏则守卫无意义。",
              file=sys.stderr)
        return 2

    try:
        guards = load_guards()
    except GuardsConfigError as e:
        print(f"[FAIL] ❌ 守卫配置源损坏（fail-closed）：canon.d/guards.yaml 结构非法。\n"
              f"    详情：{e}", file=sys.stderr)
        return 2

    d = c.model_dump()
    facts = build_facts(d)
    design_ver = d.get("design", {}).get("version")
    owner_openids = d["env"]["ownerOpenids"]
    openids = set(owner_openids.values()) if owner_openids else set()

    errors = []

    # 2) 全文档漂移扫描 / 单文件定向扫描（--files）
    files_mode = _parse_files_mode(sys.argv)
    warns = []
    if files_mode is None:
        # 先做事实形态自证：pattern 与 canon 现值脱钩时，「扫描 0 命中」的含义是
        # 「闸门失效」而不是「文档干净」——不先钉住这点，漂移扫描会一路假绿。
        errors.extend(fact_self_check(facts, members=openids))
    if files_mode is not None:
        # 单文件模式：只对给定文件跑真漂移，跳过重复副本 WARN（全局概念）
        for path in files_mode:
            rel = os.path.relpath(path, REPO_ROOT).replace(os.sep, "/")
            # 口径与全仓一致：漂移扫描的领域 = docs + 业务代码
            # 元层（测试自证样本如 G-D5b 故意注入「现行 V2.1」、守卫自身注释里的规则
            # 说明），全仓不扫，--files 增量同样跳过，防自证误报。
            if rel.startswith(("tests/", "tools/", "scripts/")):
                continue
            # 代码文件 → code_mode（只扫设计版本声明）；.md → 全量
            code_mode = path.endswith(CODE_EXTS)
            scan_drift_file(path, facts, errors, openids=openids,
                            design_ver=design_ver, code_mode=code_mode)
    else:
        for path in collect_md_files():
            scan_drift_file(path, facts, errors, openids=openids, design_ver=design_ver)
            rel = os.path.relpath(path, REPO_ROOT).replace(os.sep, "/")
            # 重复副本（WARN，非致命）：非生成/非历史文档直接写 canon 值却无指针
            if rel not in EXCLUDE_DUP_WARN_DIRS and not any(
                rel.startswith(x + "/") or rel == x for x in EXCLUDE_DUP_WARN_DIRS
            ):
                try:
                    with open(path, "r", encoding="utf-8") as f:
                        text = f.read()
                except Exception:  # noqa
                    continue
                if "canon.yaml" not in text:
                    # 仅「唯一标识类」事实（facts 里 dup_warn=True 的 AppID/envId）提示改引用；
                    # 版本号是文档自身元数据（视觉规范自述「版本：V3.1」），不算 canon 值副本，不 WARN。
                    for f in facts:
                        if f["dup_warn"] and f["expected"]:
                            if f["expected"] in text:
                                warns.append(
                                    f"重复副本 {rel}: 直接写了 canon 值 {f['expected']}，建议改为引用 canon.yaml"
                                )
        # 代码层：只扫「设计版本声明」（用户可见文案/注释），运行时消费值（envId 等）豁免
        for path in collect_code_files():
            scan_drift_file(path, facts, errors, openids=openids,
                            design_ver=design_ver, code_mode=True)

    for w in warns:
        print(f"[WARN] {w}", file=sys.stderr)

    if errors:
        for e in errors:
            print(f"[FAIL] {e}", file=sys.stderr)
        return 1

    if warns:
        ver = _fact_by_name(facts, "体验版号")
        appid = _fact_by_name(facts, "AppID")
        print(
            f"[OK] canon 校验通过（{len(warns)} 处重复副本 WARN，见 stderr；不阻断）"
            f" | 版本 {ver} | AppID {appid}"
            + (f" | 设计版本 V{design_ver}" if design_ver else ""),
            file=sys.stderr,
        )
    else:
        ver = _fact_by_name(facts, "体验版号")
        appid = _fact_by_name(facts, "AppID")
        ws = d["ui"]["weekStrip"]
        print(
            f"[OK] canon 校验通过 | 版本 {ver} | AppID {appid} | "
            f"设计版本 V{design_ver} | "
            f"weekStrip gap={ws['gapRpx']} "
            f"peek={ws['peekPx']} | 日标签「{ws['dayTagText']}」",
            file=sys.stderr,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
