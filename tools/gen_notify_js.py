# gen_notify_js.py — 由 canon.yaml 的 data.wx_employee_templates 生成
#   server/app/services/lib/canon-notify.generated.js
#
# 把「微信用工关系消息模板登记」下沉到代码：canon 是权威源，本脚本把它渲染成 server 端
# 可直接 require 的 JS 模块（WX_EMPLOYEE_TEMPLATES）。生成物标「禁止手改」。
#
# 消费方：server/app/services/wechat.ts、server/app/services/wxSubscription.ts
#        —— `require('./lib/canon-notify.generated.js')`
#
# 守护闸门：
#   ① 新鲜度  ：G-2①（tests/test_structural_governance.py 的 G2_GEN_DOMAINS「通知模板」行）逐行比对，
#              有 diff 即红（禁手改生成物 / 禁忘重生成）
#   本域不含模板 ID / 环境变量字段——订阅消息模板占位面（env_var / subscribe_template 及
#   canon.d/data.wx_employee_templates.yaml（WX_EMPLOYEE_TEMPLATES）。
#   canon.d/data.notify_types.yaml 的消费方只有文档块与守卫，无运行期消费方；
#   该 yaml 的键集由守卫钉在与 notification_type 枚举逐名相等。
#
# 用法：python tools/gen_notify_js.py            # 写入生成物
#      python tools/gen_notify_js.py --stdout   # 只打印（闸门比对用，不落盘）
import json
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_SERVER = os.path.join(REPO_ROOT, "server", "app", "services", "lib", "canon-notify.generated.js")


def _js_str(s):
    """JSON 即合法 JS 字符串字面量（含中文/标点转义，双引号）。"""
    return json.dumps(s, ensure_ascii=False)


def render():
    """把 canon 的 data.wx_employee_templates 渲染为 JS 文本。纯函数、无副作用、无时间戳（保证可重复比对）。"""
    sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
    from canon_schema import load_canon
    nts_wx = load_canon().data.wx_employee_templates

    # WX_EMPLOYEE_TEMPLATES：[{ key, title, configKey, notifyTypes, declaredDailyQuota, fieldMap, desc }, ...]
    # 微信用工关系模板登记（canon data.wx_employee_templates）→ wechat.ts 建「通知点 → 模板」映射。
    # declaredDailyQuota = mp 平台侧申报的「收件人 × 模板 × 东八区自然日」日额度，
    #   消费方 = notification.ts 日额度闸（与通知点级 wechat_rate_limit_seconds 窗口限流并列）。
    arr2 = []
    for wt in nts_wx:
        arr2.append({
            "key": wt.key,
            "title": wt.title,
            "configKey": wt.config_key,
            "notifyTypes": list(wt.notify_types),
            "declaredDailyQuota": wt.declared_daily_quota,
            "fieldMap": {slot: list(cands) for slot, cands in wt.field_map.items()},
            "desc": wt.desc,
        })
    wx_templates = _js_str(arr2)

    L = []
    L.append("// 机器生成 · 禁止手改 · 由 tools/gen_notify_js.py 从 canon.d/data.wx_employee_templates.yaml 生成")
    L.append("// 单一事实源 = canon.d/data.wx_employee_templates.yaml（经 canon_schema 校验）。")
    L.append("// 改模板登记 → 改该 yaml → 跑 python tools/gen_notify_js.py（或 canon_orchestrator --all）。")
    L.append("// 消费方 = server/app/services/wechat.ts、server/app/services/wxSubscription.ts。")
    L.append("// 本件只导出 WX_EMPLOYEE_TEMPLATES：NOTIFY_TYPES 这枚导出 2026-10-16 退役（无运行期消费方），")
    L.append("// 通知点清单改由 canon.d/data.notify_types.yaml 直供文档块与守卫（键集与枚举逐名相等的守卫在册）。")
    L.append("// declaredDailyQuota = mp 平台侧申报的「收件人 × 模板 × 东八区自然日」日额度；")
    L.append("// 消费方 = server/app/services/notification.ts 日额度闸（真值改 canon yaml，勿在此改）。")
    L.append("'use strict';")
    L.append("")
    L.append("const WX_EMPLOYEE_TEMPLATES = %s;" % wx_templates)
    L.append("")
    L.append("module.exports = { WX_EMPLOYEE_TEMPLATES };")
    L.append("")
    return "\n".join(L)


def main():
    text = render()
    if "--stdout" in sys.argv:
        sys.stdout.write(text)
        return
    os.makedirs(os.path.dirname(OUT_SERVER), exist_ok=True)
    with open(OUT_SERVER, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    print("[gen_notify_js] written: %s" % os.path.relpath(OUT_SERVER, REPO_ROOT))


if __name__ == "__main__":
    main()
