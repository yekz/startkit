# gen_display_names.py — 从 canon.d/display_names.yaml 生成展示文案单源三产物
#
# 生成目标（禁手改，改文案只改 canon.d/display_names.yaml 后重跑本脚本或 --all）：
#   - server/app/services/lib/display-names.generated.ts （server 读侧）
#   - miniprogram/utils/display-names.generated.ts       （小程序读侧）
#   - docs/data/展示名.md                                 （派生台账，整份由本脚本覆盖）
#
# 消费方现状：两端读侧产物已在位但业务代码仍走内联字面量（存量见 tools/check_display_names.py
# 的 INLINE_BASELINE）；迁移一条就把那条改读 DISPLAY_NAMES[key] 并同步压基线。
import os
import sys

import yaml

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CANON_PATH = os.path.join(REPO_ROOT, "canon.d", "display_names.yaml")
OUT_SERVER = os.path.join(REPO_ROOT, "server", "app", "services", "lib", "display-names.generated.ts")
OUT_MP = os.path.join(REPO_ROOT, "miniprogram", "utils", "display-names.generated.ts")
OUT_DOC = os.path.join(REPO_ROOT, "docs", "data", "展示名.md")

SURFACES = ("server", "mp", "admin")


def load_entries():
    """读登记面并做形状校验——坏条目一律 fail-closed，不让它带着空值流进产物。"""
    with open(CANON_PATH, encoding="utf-8") as f:
        data = yaml.safe_load(f)
    entries = (data or {}).get("entries")
    if not isinstance(entries, list):
        sys.exit("canon.d/display_names.yaml::entries 缺失或非列表")
    seen = set()
    out = []
    for i, e in enumerate(entries):
        key = e.get("key")
        zh = e.get("zh")
        surface = e.get("surface")
        if not isinstance(key, str) or not isinstance(zh, str):
            sys.exit(f"entries[{i}] 缺 key/zh（key={key!r} zh={zh!r}）")
        if surface not in SURFACES:
            sys.exit(f"entries[{i}]（{key}）surface={surface!r} 不在 {SURFACES}")
        if key in seen:
            sys.exit(f"entries[{i}] key 重复：{key}")
        seen.add(key)
        retired = e.get("retired") or []
        if not isinstance(retired, list) or any(not isinstance(r, str) for r in retired):
            sys.exit(f"entries[{i}]（{key}）retired 须为字符串列表")
        out.append({
            "key": key,
            "zh": zh,
            "surface": surface,
            "retired": retired,
            "note": e.get("note") or "",
        })
    return out


def _js_str(s):
    import json
    return json.dumps(s, ensure_ascii=False)


def render_ts(entries, header):
    lines = [
        f"// {header} — 自动生成，勿手改",
        "// 单一权威源：canon.d/display_names.yaml（改文案改那里，再跑 python tools/canon_orchestrator.py --all）",
        "// 校验面：tools/check_display_names.py（新鲜度对账 + 手写命中基线 + 退役串零容忍）",
        "",
        "export interface CanonDisplayName {",
        "  /** 稳定标识 `<域>.<槽位>` */",
        "  key: string",
        "  /** 现行展示文案（逐字） */",
        "  zh: string",
        "  surface: " + " | ".join(f"'{x}'" for x in SURFACES),
        "}",
        "",
        "export const DISPLAY_NAME_ENTRIES: CanonDisplayName[] = [",
    ]
    for e in entries:
        lines.append("  {")
        lines.append(f"    key: {_js_str(e['key'])},")
        lines.append(f"    zh: {_js_str(e['zh'])},")
        lines.append(f"    surface: {_js_str(e['surface'])},")
        lines.append("  },")
    lines.append("]")
    lines.append("")
    lines.append("/** 按 key 取现行文案；未登记直接抛错（fail-closed，禁静默回退到内联副本）。 */")
    lines.append("export function displayName(key: string): string {")
    lines.append("  const hit = DISPLAY_NAME_ENTRIES.find(e => e.key === key)")
    lines.append("  if (!hit) throw new Error(`[display_names] 未登记的文案 key: ${key}`)")
    lines.append("  return hit.zh")
    lines.append("}")
    lines.append("")
    # 不用 Object.fromEntries：小程序 tsconfig 的 lib 早于 es2019，用了会让 MP typecheck 恒红
    lines.append("export const DISPLAY_NAMES: Record<string, string> = (() => {")
    lines.append("  const out: Record<string, string> = {}")
    lines.append("  for (const e of DISPLAY_NAME_ENTRIES) out[e.key] = e.zh")
    lines.append("  return out")
    lines.append("})()")
    lines.append("")
    return "\n".join(lines) + "\n"


def render_doc(entries):
    lines = [
        "# 展示名（用户可见文案单源台账）",
        "",
        "> 本表是机器生成物（整份覆盖），唯一数据源 = 仓库根 `canon.d/display_names.yaml`。",
        "> 改文案改 canon 后跑 `python tools/canon_orchestrator.py --all`，**禁手改本表**。",
        "> 校验面 = `tools/check_display_names.py`（判据 A 新鲜度／判据 B 手写命中基线／判据 C 退役串零容忍）。",
        "",
        "本表只登记**已收口为单源**的槽位（术语改名批与物品名字段族）。",
        "未登记的文案仍散在代码字面量里，其存量按文件记在守卫的 `INLINE_BASELINE`，",
        "收编一条即把该文件数字压小（只减不增）。",
        "",
        "",
        "| key | 现行文案 | 可见端 | 退役旧叫法 | 登记来由 |",
        "|---|---|---|---|---|",
    ]
    for e in entries:
        retired = " · ".join(f"`{r}`" for r in e["retired"]) or "—"
        note = e["note"].replace("|", r"\|") or "—"
        lines.append(
            f"| `{e['key']}` | {e['zh']} | {e['surface']} | {retired} | {note} |"
        )
    lines += [
        "",
        "",
        "## 读侧与消费现状",
        "",
        "| 端 | 读侧产物 | 消费方式 |",
        "|---|---|---|",
        "| server | `server/app/services/lib/display-names.generated.ts` | `DISPLAY_NAMES[key]` / `displayName(key)` |",
        "| miniprogram | `miniprogram/utils/display-names.generated.ts` | 同上（两端各自打包，无跨端 import） |",
        "",
        "`@common` 契约层**未**登记 `displayNames` 键：文案是各端展示层事实，不入跨端 wire 契约；",
        "若将来要在契约里回传文案（如后台可编辑的提示语），届时另批按契约域立项，禁先建无消费方的副本（铁律 11.2）。",
    ]
    return "\n".join(lines) + "\n"


def write_if_changed(path, content):
    try:
        with open(path, encoding="utf-8") as f:
            if f.read() == content:
                print(f"[{os.path.basename(__file__)}] {os.path.relpath(path, REPO_ROOT)} 内容未变化，跳过写盘")
                return
    except FileNotFoundError:
        pass
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(content)
    print(f"[{os.path.basename(__file__)}] 生成 {os.path.relpath(path, REPO_ROOT)}")


def main():
    entries = load_entries()
    write_if_changed(OUT_SERVER, render_ts(entries, "display-names.generated.ts"))
    write_if_changed(OUT_MP, render_ts(entries, "display-names.generated.ts"))
    write_if_changed(OUT_DOC, render_doc(entries))


if __name__ == "__main__":
    main()
