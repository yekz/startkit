# gen_schema_js.py — 由 canon.yaml 的 data.collections / data.enums 派生「字段级 schema」
#
# 把「集合字段定义单一事实源」下沉到代码：canon 是权威源，本脚本把它渲染成
# 测试 fixture 工厂可直接 require 的 JSON（字段名 / 类型 / 必填 / 枚举初值）。
# 生成物标「禁止手改」。
#
# 背景（A+B 任务 · 测试 fixture canon 化）：
#   此前 tests/miniprogram/*.test.js 里 324 处 db.seed('test_X', [{手写字面量}]) 全部是写死的
#   模拟数据，canon 改了字段/加集合，这些字面量不会红，只会静默测旧世界。
#   现新增本脚本，产出字段级 schema，由 tests/miniprogram/fixtures/canon-fixture.js 的
#   makeRecord/seedCanon 工厂消费——canon 一变，重跑本脚本，fixture 自动跟进。
#
# 守护闸门（tests/test_structural_governance.py G-2 · schema 新鲜度）：
#   重新生成后与仓内生成物逐字节比对，有 diff 即红（禁手改生成物 / 禁忘重生成）。
#   另见 tests/test_seed_canon_contract.py：扫描所有 db.seed，断言集合名 + 字段键名都在
#   canon 里有定义，且禁止裸字面量 seed（强制走工厂）。
#
# 用法：python tools/gen_schema_js.py            # 写入生成物
#      python tools/gen_schema_js.py --stdout   # 只打印（闸门比对用，不落盘）
import json
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_SERVER = os.path.join(REPO_ROOT, "server", "app", "services", "lib", "canon-schema.generated.json")


def render():
    """把 canon 的 data.collections / data.enums 渲染为 JSON 文本。

    纯函数、无副作用、无时间戳（保证可重复比对）。返回 JSON 字符串。
    """
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon, resolve_nullable

    canon = load_canon()
    cols = canon.data.collections
    enums = canon.data.enums
    if not cols:
        sys.exit("canon.yaml data.collections 未解析到集合")

    def required_of(f):
        # 必填 = 不可空。可空性的唯一判定入口是 canon_schema.resolve_nullable()
        # （显式 `nullable` 键优先，缺省回落 `X?` 后缀）—— 统一。
        # 原先只解析 `?` 后缀，导致关系库新增的 `nullable: true` 字段在本产物里
        # 仍被渲染成 required:true，与 canon 自相矛盾（同一事实两个真源）。
        # 未登记可空性（None）沿用历史口径判必填，既有 37 处 `X?` 与非 `?` 字段输出不变。
        return resolve_nullable(f) is not True

    collections = {}
    for name, c in cols.items():
        fields = []
        for f in c.fields:
            fields.append({
                "name": f.name,
                "type": f.type,
                "required": required_of(f),
                "enum": f.enum,
                # default（补出）：此前本产物只输出 enum/name/required/type，
                # canon 的 `default` 被丢弃，下游无从判断「NOT NULL 但有默认值」。
                # 后果：NOT NULL DEFAULT 的字段（如 item_masters.unit 默认『件』）
                # 在各类完整性守卫里被一律当成「缺必填」，与 DB 真实语义相悖。
                # 新增键、向后兼容：缺省 None，既有消费者按「无默认值」处理，输出不变。
                "default": f.default,
            })
        collections[name] = {
            "team_scoped": bool(c.team_scoped),
            "owner_scoped": bool(c.owner_scoped),
            "fields": fields,
        }

    enum_defs = {}
    for ename, e in enums.items():
        initial = e.initial[0] if (e.initial and len(e.initial) > 0) else (
            e.values[0].value if e.values else None
        )
        enum_defs[ename] = {
            "values": [v.value for v in e.values],
            "initial": initial,
            "terminal": list(e.terminal) if e.terminal else [],
        }

    doc = {"collections": collections, "enums": enum_defs}
    return json.dumps(doc, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def main():
    text = render()
    if "--stdout" in sys.argv:
        sys.stdout.write(text)
        return
    for out in (OUT_SERVER,):
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with open(out, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        n_cols = len(json.loads(text)["collections"])
        n_enums = len(json.loads(text)["enums"])
        print("written: %s (%d collections, %d enums)" % (
            os.path.relpath(out, REPO_ROOT), n_cols, n_enums))


if __name__ == "__main__":
    main()
