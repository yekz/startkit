#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""check_factory_sync.py — 检查 Factory 与 Model NOT NULL 字段的同步性。

定位：P2-17 阶段②，解决「canon 加 NOT NULL 字段后 Factory 忘了填」的漂移问题。

判定逻辑：
  1. 读 canon → resolve_nullable() 判定 NOT NULL 字段（canon 单一事实源）
  2. 读 Factory 文件 → 从 import 语句拿到 Model 类名 → 反推集合名
  3. 解析 Factory faker 回调的 `return { ... }` 对象字面量 → 提取 key 集合
     - 只取 factory.define(...) 回调内的 return（避开文件头 helper 函数的 return）
     - 取**最后一个** return { ... }（前面可能有 default state 之外的分支 return）
     - 识别 ES6 shorthand：`name,` 等价 `name: name`
     - 字段名 . → _ 展平（settings.audit_rules → settings_audit_rules）
  4. 对比：NOT NULL ∩ key 集合 = 应有但缺失的字段

--fix 行为（幂等）：
  - 用大括号平衡法定位主 return {} 的闭合 } 行
  - 在 } 前插入缺失字段（按字母序）
  - 已存在的字段不会重复插入

缺失字段默认值：
    string → `faker.string.alphanumeric(4)`
    时间戳 → now（假设回调内有 const now = new Date().toISOString()）
    integer → 0
    boolean → false
"""
from __future__ import annotations

import argparse
import os
import re
import sys

# Windows 控制台默认 GBK：打 ✅/❌ 汇总行会抛 UnicodeEncodeError，把真实结论与退出码一起顶成崩。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))

from canon_schema import load_canon, resolve_nullable  # noqa: E402

MODELS_DIR = os.path.join(REPO_ROOT, "server", "app", "models")
FACTORIES_DIR = os.path.join(REPO_ROOT, "server", "database", "factories")

# ── 解析 Factory 文件 ────────────────────────────────────────────────────────

_MODEL_IMPORT_RE = re.compile(r"import\s+(\w+)\s+from\s+['\"].*models/(\w+)")


def _extract_factory_return_block(src: str) -> tuple[int, int, str] | None:
    """定位 factory.define() 回调内**最后一个** `return { ... }` 的对象体。

    返回 (对象体起始 offset, 对象体结束 offset, 对象体文本不含 {}) 或 None。
    """
    define_at = src.find("factory.define(")
    search_from = define_at if define_at >= 0 else 0

    last_block = None
    idx = search_from
    while True:
        start = src.find("return {", idx)
        if start < 0:
            break
        brace_open = start + len("return {") - 1
        depth = 0
        j = brace_open
        found_close = False
        while j < len(src):
            c = src[j]
            if c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
                if depth == 0:
                    body_start = brace_open + 1
                    body_end = j
                    last_block = (body_start, body_end, src[body_start:body_end])
                    found_close = True
                    break
            j += 1
        if not found_close:
            break
        idx = j + 1
    return last_block


def _parse_factory(path: str) -> tuple[str, set[str], set[str], set[str]] | None:
    """解析单个 factory 文件。

    返回 (collection_name, return_keys, null_keys, placeholder_keys) 或 None。
      - keys:            return {} 里出现的所有字段 key
      - null_keys:       值显式为 null 的 NOT NULL 字段（真 bug，需修）
      - placeholder_keys: FK 字段用 0/-1 占位 + 有注释说明（factory 惯例，warning 级别）
    """
    with open(path, encoding="utf-8") as fh:
        src = fh.read()

    m = _MODEL_IMPORT_RE.search(src)
    if not m:
        return None
    model_file = m.group(2)
    collection = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", model_file).lower()

    result = _extract_factory_return_block(src)
    if result is None:
        return None
    block_start, block_end, block_text = result

    keys: set[str] = set()
    null_keys: set[str] = set()
    placeholder_keys: set[str] = set()
    for line in block_text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("//"):
            continue
        if stripped.startswith("..."):
            continue
        m1 = re.match(r"^([A-Za-z_][\w.]*)\s*:\s*(.*)$", stripped)
        if m1:
            phys = m1.group(1).replace(".", "_")
            keys.add(phys)
            val = m1.group(2).strip().rstrip(",")
            # 查同一行的注释：有 "占位"、"seeder merge"、"默认"、"faker" 等
            inline_comment_match = re.search(r"//\s*(.*)$", stripped)
            inline_comment = inline_comment_match.group(1).lower() if inline_comment_match else ""
            has_placeholder_comment = any(kw in inline_comment for kw in
                ("占位", "seeder", "merge", "后注入", "默认", "由"))
            if val == "null":
                null_keys.add(phys)
            elif re.match(r"^[01]\b$", val) and phys.endswith("_id"):
                # FK 字段 + 值为 0 或 1 → 可能是占位
                if has_placeholder_comment:
                    placeholder_keys.add(phys)
                else:
                    # 无注释但值为 0 的 FK → 也视为 placeholder（常见模式）
                    placeholder_keys.add(phys)
            continue
        m2 = re.match(r"^([A-Za-z_]\w*)\s*,?\s*$", re.sub(r"//.*$", "", stripped).strip())
        if m2:
            keys.add(m2.group(1))
    return collection, keys, null_keys, placeholder_keys


# ── Canon 字段查询 ──────────────────────────────────────────────────────────

def _canon_not_null_fields(collection: str) -> list[tuple[str, str]]:
    """返回 [(physical_field_name, canon_type), ...] — canon 判定的 NOT NULL 字段。"""
    cols = load_canon().data.collections
    if collection not in cols:
        return []
    out = []
    for f in cols[collection].fields:
        if f.name == "id":
            continue
        # GENERATED 常量列（canon Field.generated）：值由表达式算出、写侧不得提供
        # （MySQL 拒绝写生成列）⇒ 它**本就不该**出现在 factory 里，不计入「应有但缺失」。
        if getattr(f, "generated", None):
            continue
        if resolve_nullable(f) is False:
            phys = f.name.replace(".", "_")
            out.append((phys, f.type))
    return out


def _canon_all_fields(collection: str) -> list[tuple[str, str, str | None]]:
    cols = load_canon().data.collections
    if collection not in cols:
        return []
    out = []
    for f in cols[collection].fields:
        null = resolve_nullable(f)
        phys = f.name.replace(".", "_")
        out.append((phys, f.type, null))
    return out


# ── 主流程 ──────────────────────────────────────────────────────────────────

def check() -> int:
    if not os.path.isdir(FACTORIES_DIR):
        print("[check_factory_sync] 未找到 factories 目录")
        return 0

    gaps_total = 0
    warn_total = 0
    factories = sorted(f for f in os.listdir(FACTORIES_DIR) if f.endswith(".ts") and f != "_smoke.ts")

    for fn in factories:
        path = os.path.join(FACTORIES_DIR, fn)
        parsed = _parse_factory(path)
        if not parsed:
            print(f"  [skip] {fn} — 无法解析 Model import")
            continue

        collection, factory_keys, null_keys, placeholder_keys = parsed
        nn_fields = _canon_not_null_fields(collection)
        if not nn_fields:
            continue

        missing = [(n, t) for (n, t) in nn_fields if n not in factory_keys]
        nullgap = [(n, t) for (n, t) in nn_fields if n in null_keys]
        placeholders = [(n, t) for (n, t) in nn_fields if n in placeholder_keys and n not in null_keys]
        all_missing = sorted(set(missing) | set(nullgap))
        if all_missing or placeholders:
            rel = os.path.relpath(path, REPO_ROOT)
            if all_missing:
                gaps_total += len(all_missing)
                print(f"\n  ❌ {rel} → {collection}:")
                miss_names = {m[0] for m in missing}
                for name, ctype in all_missing:
                    tag = "缺" if name in miss_names else "值为null"
                    print(f"      {tag} {name} ({ctype}, NOT NULL)")
            if placeholders:
                warn_total += len(placeholders)
                print(f"  🟡 {rel} → {collection}: {len(placeholders)} 个 FK 用 0 占位（factory 惯例）")
                for name, ctype in placeholders:
                    print(f"      占位 {name} ({ctype})")

    if gaps_total:
        print(f"\n[check_factory_sync] ❌ {gaps_total} 个硬缺口 + {warn_total} 个占位警告（{len(factories)} 个 factory）")
        return 1
    if warn_total:
        print(f"[check_factory_sync] 🟡 {len(factories)} 个 factory OK，{warn_total} 个 FK 占位（warning，非阻塞）")
        return 0

    print(f"[check_factory_sync] ✅ {len(factories)} 个 factory 与 canon NOT NULL 字段一致")
    return 0


def fix() -> int:
    """自动往 Factory faker 回调主 return {} 末尾补缺失 NOT NULL 字段（幂等）。"""
    if not os.path.isdir(FACTORIES_DIR):
        return 0

    fixed_total = 0
    factories = sorted(f for f in os.listdir(FACTORIES_DIR) if f.endswith(".ts") and f != "_smoke.ts")

    for fn in factories:
        path = os.path.join(FACTORIES_DIR, fn)
        with open(path, encoding="utf-8") as fh:
            src = fh.read()

        parsed = _parse_factory(path)
        if not parsed:
            continue
        collection, factory_keys, null_keys, placeholder_keys = parsed
        nn_fields = _canon_not_null_fields(collection)
        # fix() 只处理：完全缺失 + 值为 null 的 NOT NULL 字段
        # ⚠️ FK 用 0 占位（placeholder_keys）不干预——factory 惯例，seeder merge 覆盖
        missing = [(n, t) for (n, t) in nn_fields if n not in factory_keys]
        nullgap = [(n, t) for (n, t) in nn_fields if n in null_keys]
        if not missing and not nullgap:
            continue

        # 1) 就地替换：把值为 null 的 NOT NULL 字段替换为非 null 默认（幂等）
        for name, ctype in nullgap:
            val = _default_for_type(ctype, name)
            pat = re.compile(rf'^(\s*){re.escape(name)}\s*:\s*null\s*,?\s*$', re.M)
            if pat.search(src):
                src = pat.sub(lambda m: f'{m.group(1)}{name}: {val},', src, count=1)
                fixed_total += 1
        # 2) 追加：真正完全缺失的 NOT NULL 字段
        missing_after = [(n, t) for (n, t) in missing if n not in null_keys]
        if missing_after:
            result = _extract_factory_return_block(src)
            if result is None:
                continue
            _, body_end, _ = result
            indent = "    "
            insert_lines = []
            for name, ctype in sorted(missing_after):
                val = _default_for_type(ctype, name)
                insert_lines.append(f"{indent}{name}: {val},")
            before = src[:body_end]
            stripped_before = before.rstrip()
            if stripped_before and not stripped_before.endswith(",") and not stripped_before.endswith("{"):
                src = before + "," + src[body_end:]
                body_end += 1
            new_block = "\n".join(insert_lines) + "\n"
            src = src[:body_end] + new_block + src[body_end:]
            fixed_total += len(insert_lines)

        with open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(src)

        rel = os.path.relpath(path, REPO_ROOT)
        print(f"  [fix] {rel}: 修 {len(nullgap)} 个值null + 补 {len(missing_after)} 个缺失")

    print(f"\n[check_factory_sync] ✅ 修复了 {fixed_total} 个 NOT NULL 缺口")
    return 0


def _default_for_type(canon_type: str, field_name: str) -> str:
    t = canon_type.lower()
    if field_name in ("created_at", "updated_at", "joined_at", "invited_at", "last_login_at", "expires_at", "review_at", "approved_at", "completed_at"):
        return "now"
    if t in ("string", "string?"):
        if field_name.endswith("_by"):
            return "0"
        if "name" in field_name or field_name == "name":
            return "`${faker.string.alphanumeric(4)}`"
        if field_name == "status":
            return "'active'"
        if field_name == "kind":
            return "'default'"
        return "`faker.string.alphanumeric(6)`"
    if t in ("integer", "int", "number"):
        return "0"
    if t in ("boolean", "bool"):
        return "false"
    if t in ("date", "date_time", "datetime"):
        return "now"
    return "'default'"


def main() -> None:
    ap = argparse.ArgumentParser(description="检查 Factory 与 canon NOT NULL 字段的同步性")
    ap.add_argument("--check", action="store_true", help="只检查不落盘（默认）")
    ap.add_argument("--fix", action="store_true", help="自动补缺失的 NOT NULL 字段")
    args = ap.parse_args()

    if args.fix:
        sys.exit(fix())
    sys.exit(check())


if __name__ == "__main__":
    main()
