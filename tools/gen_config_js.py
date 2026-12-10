# gen_config_js.py — 从 canon.d/config.yaml 生成系统配置注册表 TS
#
# 生成目标：server/app/services/lib/canon-config.generated.ts（ESM TS，server 端 import）
# 消费方：server/app/services/ConfigService.ts（注册表唯一数据源）
#
# 单一权威源：canon.d/config.yaml — 改 yaml 后重跑本脚本或 python tools/canon_orchestrator.py --all
# 生成物禁手改。本产物上没有 GEN:BLOCK 标记（该机制只用于 docs/*.md 的块替换）；
# 整份新鲜度对账走 `--stdout`＋tests/test_structural_governance.py 的逐字节守卫。
import json
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(REPO_ROOT, "server", "app", "services", "lib", "canon-config.generated.ts")


def _js_str(s):
    return json.dumps(s, ensure_ascii=False)


def _js_num(v):
    """数值字面量：整数值省略小数尾巴（0.0 → 0），其余保留原样（0.5 → 0.5）。"""
    f = float(v)
    return str(int(f)) if f == int(f) else repr(f)


def _load():
    """从 canon 加载 config 域（Config 类由 canon_schema.py 定义）。"""
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    canon = load_canon()
    cfg = getattr(canon, 'config', None)
    if not cfg:
        sys.exit("canon.yaml config 域未解析")
    return cfg


def main():
    cfg = _load()
    keys = cfg.keys or []
    categories = cfg.categories or {}

    # ── TS 生成 ──
    lines = []
    lines.append("// canon-config.generated.ts — 自动生成，勿手改")
    lines.append("// 单一权威源：canon.d/config.yaml")
    lines.append(f"// 生成时间：{_js_str(cfg.note or '')}")
    lines.append("")

    # 类型定义
    lines.append("export interface CanonConfigKey {")
    lines.append("  key: string")
    lines.append("  default: unknown")
    lines.append("  type: 'string' | 'number' | 'boolean' | 'json'")
    lines.append("  description: string")
    lines.append("  category: string")
    lines.append("  /** 数值域下限（仅 type=number 且 canon 已声明时存在；缺省 = 不约束） */")
    lines.append("  min?: number")
    lines.append("  /** 数值域上限（同上） */")
    lines.append("  max?: number")
    lines.append("  /** 步长——值须为本值的整数倍（同上） */")
    lines.append("  multiple_of?: number")
    lines.append("  /** 敏感标记——true = 值承载凭据/口令/个人标识，API 回显必须脱敏（canon 显式声明，禁正则猜） */")
    lines.append("  sensitive?: boolean")
    lines.append("  /** 覆盖层级——tenant = 租户可覆盖平台值；缺省字段 = platform（平台级单一值） */")
    lines.append("  scope?: 'platform' | 'tenant'")
    lines.append("}")
    lines.append("")

    lines.append(f"export const CONFIG_CATEGORIES: Record<string, string> = {json.dumps(categories, ensure_ascii=False, indent=2)}")
    lines.append("")

    # keys 注册表
    lines.append("export const CONFIG_KEYS: CanonConfigKey[] = [")
    for k in keys:
        default_json = json.dumps(k.default, ensure_ascii=False)
        lines.append("  {")
        lines.append(f"    key: {_js_str(k.key)},")
        lines.append(f"    default: {default_json},")
        lines.append(f"    type: {_js_str(k.type)},")
        lines.append(f"    description: {_js_str(k.description)},")
        lines.append(f"    category: {_js_str(k.category)},")
        # 数值域约束：仅当 canon 声明了至少一项时输出（缺省字段 = 不约束，保持生成物紧凑）
        constraints = [c for c in ('min', 'max', 'multiple_of') if getattr(k, c, None) is not None]
        if constraints:
            parts = ", ".join(f"{c}: {_js_num(getattr(k, c))}" for c in constraints)
            lines.append(f"    {parts},")
        # 敏感标记：仅当 canon 显式 sensitive: true 时输出（缺省字段 = 非敏感，保持生成物紧凑）
        if getattr(k, 'sensitive', None):
            lines.append("    sensitive: true,")
        # 覆盖层级：仅 tenant 显式输出（缺省字段 = platform，保持生成物紧凑）
        if getattr(k, 'scope', 'platform') == 'tenant':
            lines.append("    scope: 'tenant',")
        lines.append("  },")
    lines.append("]")
    lines.append("")

    # Map 索引（ConfigService 用）
    lines.append("export const CONFIG_KEYS_MAP: Map<string, CanonConfigKey> = new Map(")
    lines.append("  CONFIG_KEYS.map(k => [k.key, k])")
    lines.append(")")
    lines.append("")

    content = "\n".join(lines) + "\n"

    # --stdout：把产物原样吐到 stdout 供守卫逐字节对账（tests/test_structural_governance.py
    # 的 test_g2_canon_config_generated_is_fresh）。走 buffer 而非 text 层＝避开 Windows 侧
    # 的行尾归一，否则守卫会读出「全不匹配」的假漂移。
    if "--stdout" in sys.argv:
        sys.stdout.buffer.write(content.encode("utf-8"))
        return

    # 写盘（幂等：内容一致则跳过）
    try:
        with open(OUT_PATH, encoding="utf-8") as f:
            if f.read() == content:
                print(f"[{os.path.basename(__file__)}] 内容未变化，跳过写盘")
                return
    except FileNotFoundError:
        pass

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8", newline="\n") as f:
        f.write(content)
    print(f"[{os.path.basename(__file__)}] 生成 {OUT_PATH}（{len(keys)} keys）")


if __name__ == "__main__":
    main()
