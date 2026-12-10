#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""幻影列对账闸门：拦「`as any).<标识符>` 宣称库里有某列、canon 里根本没有」的静默缺陷。

背景判据（单源叙述见 docs/system/archive/待办归档-2026-09.md 的「UI 与读侧引用了库结构中
不存在的字段」归档行）：`as any` 天然遮蔽类型检查，`tsc --noEmit` 恒绿；读一个库里不存在的
列不报错、只恒 `undefined`——一次性人肉对账拦不住下次，故升成可重跑命令 + pre-commit 快闸。

判据（逐条）：
  1) 扫描式：在 server/app/**/*.ts 内取 `as any).<标识符>` 形态的属性标识符
     （正则 `as any\)\.([A-Za-z_][A-Za-z0-9_]*)`，与登记口径的 grep 等价）；
  2) 归一：标识符 camelCase → snake_case（如 `itemMaster` → `item_master`）；
  3) 对账：与 canon 集合定义（data.collections.yaml ＋ xprj 域份 data.xprj.collections.yaml
     同一命名空间按份合并装配）**全部**集合的字段名比对；canon 里的点号字段名
     （如 `settings.inventory_public`）其物理列名是拍平形态（`settings_inventory_public`），
     两种形态都算在册；
  4) 只报「像列名的形状、但 canon 里一个都没有」的：
     - 属性位后紧跟 `(` 的是方法调用（`whereRaw(`、`toString(` 一类），不是列读取，不报；
     - JS 内建成员（`JS_MEMBER_STOP`）不报；
     - 四类噪声白名单（每条必须带书面理由，见 WHITELIST）之外的命中一律判红——
       新增噪声须带理由入表，禁止为降噪放宽白名单。

进档两个数：全仓命中数 与 白名单外命中数（后者必须为 0）。

用法：
  python3 tools/check_phantom_columns.py            # 扫本仓，输出两数与分类统计
  python3 tools/check_phantom_columns.py --ident-stats   # 附逐标识符命中表（取证用）
  python3 tools/check_phantom_columns.py --root <dir>    # 指定仓根（回归夹具用）

退出码：0=白名单外命中为 0  1=检出幻影列  2=用法/读取错误
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

try:
    import yaml
except ImportError:  # pyyaml 缺失时给出明确指引，不当幻影报
    print("[phantom-columns] 错误：需要 pyyaml（`pip install pyyaml` 或用项目托管解释器）。")
    sys.exit(2)

REPO_ROOT = Path(__file__).resolve().parent.parent
SCAN_GLOB = "server/app/**/*.ts"
CANON_FILE = "canon.d/data.collections.yaml"
# 同一 data.collections 命名空间现由三按份合并装配（canon.d/data.yaml 的 !include_merge）：
CANON_FILES = (CANON_FILE, "canon.d/data.xprj.collections.yaml")

# 扫描式：与归档判据 `grep -rn "as any)\.\([A-Za-z_][A-Za-z0-9_]*\)" server/app` 等价
HIT_RE = re.compile(r"as any\)\.([A-Za-z_][A-Za-z0-9_]*)")

# JS/语言内建成员：属性读取但不是数据形状（「非列形状如 .toString、.length 不报」的显式集）
JS_MEMBER_STOP = {
    "toString", "toLocaleString", "valueOf", "hasOwnProperty", "isPrototypeOf",
    "propertyIsEnumerable", "constructor", "prototype", "length",
    "apply", "bind", "call",
}

# 四类噪声白名单：标识符 → (类别, 书面理由)。入表前提是「canon 无此列名且非方法调用」；
# 每条理由须说明它「实际是什么」，禁写「不是列」这类同义反复。
WHITELIST: dict[str, tuple[str, str]] = {
    # ① 框架属性：AdonisJS / Lucid / 驱动 / 中间件挂在对象上的内部字段
    "body_": ("①", "AdonisJS Request 的内部 body 字段（本项目经 json_body_middleware 读出请求体）"),
    "raw_body_": ("①", "json_body_middleware 挂上的原始 body 字符串字段，框架内部形态"),
    "_body": ("①", "同 body_ 族的 Request 内部字段别名"),
    "auth_user": ("①", "鉴权中间件挂到 HttpContext 上的当前登录者（框架扩展属性，非表列）"),
    "real_auth_user": ("①", "同族：顶替态下仍保留的真实操作者"),
    "impersonating": ("①", "同族：是否处于顶替（代操作）态的旗标"),
    "state": ("①", "AdonisJS HttpContext.state 鉴权作用域对象"),
    "ctx": ("①", "内部包装对象上挂回的 HttpContext 引用（ReportsController 兜底链）"),
    "_autoKey": ("①", "Lucid Model 写入前打键流程的内部旗标"),
    "boot": ("①", "Lucid Model 静态 boot 流程句柄（`.boot.call(...)` 形态）"),
    "booted": ("①", "Lucid Model 静态 boot 完成位"),
    "jsonArrayColumns": ("①", "AppBaseModel 静态配置列名数组（模型层元数据，非表列）"),
    "insertId": ("①", "mysql2 驱动结果集字段（raw query 返回值，非表列）"),
    "perms": ("①", "ctx.state.perms 框架属性；该命中仅存在于 ai-perms.ts 的历史叙述注释行"),
    # ② Lucid 关系 / preload 名：模型 relation 属性，不是列
    "box": ("②", "Boxes 关系 / preload 名（如 Lendings→box）"),
    "store": ("②", "Teams 关系 / preload 名"),
    "user": ("②", "Users 关系 / preload 名"),
    "purpose": ("②", "Purposes 关系 / preload 名"),
    "location": ("②", "Locations 关系 / preload 名"),
    "creator": ("②", "创建人关系 / preload 名（Items→creator）"),
    "itemMaster": ("②", "ItemMasters 关系 / preload 名（归一后 item_master 非列，本体是 relation）"),
    "boxItems": ("②", "box_items 关联的 hasMany/preload 名（归一后 box_items 是联接表名非本表列）"),
    # ③ 派生计数：经 $extras 或内存回填的聚合数，非表列
    "item_count": ("③", "LocationsController 列表按 COUNT 回填的派生计数（$extras/内存注入）"),
    "grant_count": ("③", "RolesController 按授权行数回填的派生计数（内存注入）"),
    "cnt": ("③", "聚合查询经 $extras 返回的计数别名"),
    # ④ API/文档 payload 键：JSON 报文/AST/文档形态里的键，非表列
    "errcode": ("④", "企业微信 API 响应错误码键"),
    "errmsg": ("④", "企业微信 API 响应错误文案键"),
    "msg": ("④", "企微/飞书 API 响应文案键"),
    "tenant_access_token": ("④", "飞书 API 响应凭证键"),
    "access_token": ("④", "企业微信 API 响应凭证键"),
    "expires_in": ("④", "企微 token 响应有效期键"),
    "expire": ("④", "企微 token 响应有效期键（旧字段名）"),
    "url_link": ("④", "企微「获取小程序链接」接口响应 URL 键"),
    "card": ("④", "飞书消息卡片响应结构键"),
    "data": ("④", "三方 API 响应外层 data 包键"),
    "tokens": ("④", "marked/markdown AST 节点内联 token 数组键（services/lib/markdown.ts 解析器 payload）"),
    "text": ("④", "marked/markdown AST 叶子节点文本键（同上，解析器 payload）"),
    "form_content": ("④", "action 请求体入参键（validators 以 `form_content` 登记、经 body_ 读出，非表列）"),
    "need_punch": ("④", "time_slots JSON 列内元素对象的开关键（形态定义在 schedule-template.ts，非表列）"),
    "_id": ("④", "admin-backup 导出文档 JSON 的 id 兜底键（备份文档形态，非表列）"),
}

CATEGORY_NAMES = {
    "①": "框架属性",
    "②": "Lucid 关系/preload 名",
    "③": "派生计数",
    "④": "API/文档 payload 键",
}


def camel_to_snake(s: str) -> str:
    """camelCase / PascalCase → snake_case；已是 snake 的原样小写。"""
    step1 = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", s)
    step2 = re.sub(r"(?<=[A-Z])(?=[A-Z][a-z])", "_", step1)
    return step2.lower()


def load_canon_columns(root: Path) -> set[str]:
    """canon 集合定义里的全部字段名；点号字段名同时收录拍平形态。

    命名空间 = CANON_FILES 三按份合并（canon.d/data.yaml 用 `!include_merge` 装配同一命名空间，
      本工具走 safe_load 故须自己按份并；域份缺失不影响运行＝旧 fixture / 旧检出根目录）。
    """
    cols: set[str] = set()
    for rel in CANON_FILES:
        path = root / rel
        if not path.is_file():
            continue
        try:
            data = yaml.safe_load(path.read_text(encoding="utf-8"))
        except (OSError, yaml.YAMLError) as e:
            print(f"[phantom-columns] 错误：读取 canon 失败 {path}: {e}")
            sys.exit(2)
        for body in (data or {}).values():
            if not isinstance(body, dict):
                continue
            for fld in body.get("fields") or []:
                if isinstance(fld, dict) and isinstance(fld.get("name"), str):
                    name = fld["name"]
                    cols.add(name)
                    if "." in name:
                        cols.add(name.replace(".", "_"))
    return cols


def scan_hits(root: Path) -> list[tuple[str, int, str, bool]]:
    """返回 (相对文件路径, 行号, 标识符, 是否调用位) 全集；扫描式等价于判据 grep。
    调用位 = 标识符后紧跟 `(`（如 `whereRaw(`）：那是方法调用不是列读取。"""
    hits: list[tuple[str, int, str, bool]] = []
    for f in sorted(root.glob(SCAN_GLOB)):
        try:
            text = f.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as e:
            print(f"[phantom-columns] 错误：读取 {f} 失败: {e}")
            sys.exit(2)
        rel = f.relative_to(root).as_posix()
        for ln, line in enumerate(text.splitlines(), 1):
            for m in HIT_RE.finditer(line):
                hits.append((rel, ln, m.group(1), line.startswith("(", m.end())))
    return hits


def classify(hit: tuple[str, int, str, bool], canon_cols: set[str]) -> str:
    """单条命中的归类：canon列 / 方法调用或内建 / 白名单①..④ / 幻影。"""
    _rel, _ln, ident, is_call = hit
    if camel_to_snake(ident) in canon_cols:
        return "canon列"
    if is_call or ident in JS_MEMBER_STOP:
        return "方法调用/内建"
    return "白名单" + WHITELIST[ident][0] if ident in WHITELIST else "幻影"


def analyze(root: Path) -> dict:
    """核心对账：返回两数（total / phantoms 列表）与逐标识符分类计数。"""
    canon_cols = load_canon_columns(root)
    hits = scan_hits(root)
    buckets: dict[str, int] = {}
    per_ident: dict[str, tuple[str, int]] = {}
    phantoms: list[tuple[str, int, str]] = []
    for h in hits:
        bucket = classify(h, canon_cols)
        buckets[bucket] = buckets.get(bucket, 0) + 1
        per_ident[h[2]] = (bucket, per_ident.get(h[2], ("", 0))[1] + 1)
        if bucket == "幻影":
            phantoms.append((h[0], h[1], h[2]))
    return {
        "total": len(hits),
        "canon_cols": len(canon_cols),
        "buckets": buckets,
        "per_ident": per_ident,
        "phantoms": phantoms,
    }


def render_report(res: dict, ident_stats: bool) -> str:
    lines = [
        f"[phantom-columns] canon 在册列名：{res['canon_cols']} 个（含点号字段拍平形态）",
        f"[phantom-columns] 全仓命中数：{res['total']}（模式 `as any).<标识符>` @ {SCAN_GLOB}）",
    ]
    order = ["canon列", "方法调用/内建", "白名单①", "白名单②", "白名单③", "白名单④", "幻影"]
    for b in order:
        n = res["buckets"].get(b, 0)
        if b.startswith("白名单") and n:
            cat = b[-1]
            lines.append(f"  - {b}（{CATEGORY_NAMES[cat]}）：{n}")
        elif n:
            lines.append(f"  - {b}：{n}")
    lines.append(f"[phantom-columns] 白名单外命中数：{len(res['phantoms'])}")
    if ident_stats:
        lines.append("[phantom-columns] 逐标识符命中表：")
        for ident in sorted(res["per_ident"], key=lambda i: (-res["per_ident"][i][1], i)):
            bucket, n = res["per_ident"][ident]
            lines.append(f"  {ident:30} x{n:<4} {bucket}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="幻影列对账闸门（判据见模块头注）")
    parser.add_argument("--root", default=None, help="仓根目录（默认工具所在仓）")
    parser.add_argument("--ident-stats", action="store_true", help="输出逐标识符命中表（取证用）")
    args = parser.parse_args(argv)
    root = Path(args.root).resolve() if args.root else REPO_ROOT
    if not (root / CANON_FILE).is_file():
        print(f"[phantom-columns] 错误：{root} 下找不到 {CANON_FILE}（--root 指错？）")
        return 2

    res = analyze(root)
    print(render_report(res, args.ident_stats))
    if res["phantoms"]:
        print("[phantom-columns] ❌ 检出白名单外命中（像列名、canon 一个都没有）：")
        for rel, ln, ident in res["phantoms"]:
            print(f"  {rel}:{ln}  [as any).{ident}]")
        print("[phantom-columns] 处置：改回真实列名/在 canon.d/data.collections.yaml（xprj_* 域改 canon.d/data.xprj.collections.yaml）登记该列；"
              "确属四类噪声的，在 WHITELIST 带书面理由登记后重跑。")
        return 1
    print("[phantom-columns] ✅ 无幻影列（白名单外命中为 0）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
