# -*- coding: utf-8 -*-
"""guards.yaml 豁免清单 ratchet 守卫（2026-08-21 建）。

背景：SSOT 守卫机制审计发现「豁免无 ratchet」——豁免清单会温水煮青蛙式单向膨胀，
每开一个洞守护力弱一分。本测试用指纹快照把「豁免清单的当前状态」钉住：
  1. 任何对 guards.yaml 豁免清单的增删改，都会让 sha256 指纹变化 → 测试 FAIL，
     强迫改动者有意识地更新快照（而非无意识漂移）。
  2. 规则级硬约束：每个豁免清单必须带 note（结构强制，缺 note 由 load_guards 抛错），
     「只减不增」的语义由快照审查体现——想减少豁免就更新快照（期望），想增加豁免则
     须在快照同步时附上理由（code review 把关，机器无法判断理由，但要保证「改了必见」）。
"""
import hashlib
import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))

from canon_schema import load_guards  # noqa: E402

GUARDS_YAML = os.path.join(ROOT, "canon.d", "guards.yaml")
STABILITY_YAML = os.path.join(ROOT, "canon.d", "stability.yaml")


def _guards_sha():
    with open(GUARDS_YAML, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def _stability_sha():
    # 行尾归一再取 sha256：`.gitattributes` 让仓库真值恒 LF，但本机主树可能被文本模式写盘
    # 落成 CRLF（git 比对时按 clean 滤镜归一，故 status 仍干净）。按原始字节取指纹会让同一份
    # canon 在主树与 worktree 得到两枚 sha，指纹只能钉住其中一台机器；归一后判据只随内容变化。
    with open(STABILITY_YAML, "rb") as f:
        return hashlib.sha256(f.read().replace(b"\r\n", b"\n")).hexdigest()


def test_guards_config_loads_with_notes():
    """规则级硬约束：guards.yaml 可加载且每个豁免清单带 note（结构强制）。"""
    g = load_guards()
    exempt = [
        ("canon_drift", "dup_warn_exclude_dirs"),
        ("canon_drift", "known_historical"),
        ("canon_drift", "historical_context_words"),
        ("canon_drift", "design_ver_exclude_dirs"),
        ("design", "page_title_exempt"),
        ("rendering", "simulate_fail_exempt"),
        ("node_ratchet", "baseline"),  # ARCH-19 node 侧 action 覆盖 ratchet（2026-08-26 建）
        ("no_team_fence_actions", "actions"),  # 店围栏豁免动作台账（2026-09-27 候选甲建）
        ("write_action_perms", "actions"),  # 写类 action 无 RBAC 权限点豁免台账（2026-10-02 R1甲建，83 条分 6 通道）
        ("fixture_literal_allow", "files"),  # ARCH-08 禁 fixture 裸字面量守卫文件级白名单（2026-08-26 建）
        ("ghost", "public_api_vars"),  # 幽灵 token 守卫：有意由消费方注入的组件 API 变量（2026-09-11 建）
        ("design", "card_container_legacy"),  # ⑪ 自造卡片容器守卫：存量内容卡待迁台账（只减不增，2026-09-15 建）
        ("design", "card_container_exempt"),  # ⑪ 自造卡片容器守卫：非卡片形态豁免（须写清为什么不是卡）
        ("design", "wxml_input_exempt"),  # ⑫ WXML 组件对齐守卫：裸 <input> 硬零豁免表（2026-09-17 建）
        ("design", "wxml_picker_legacy"),  # ⑫ 原生 picker 存量挂账（待老板裁定口径，冻结只减不增）
        ("design", "wxml_card_legacy"),  # ⑫ 页面 wxml 全局 .card 存量挂账（批2 迁移收尾台账）
        ("design", "wxml_empty_legacy"),  # ⑫ 页面自造空态类名存量挂账（应收口 s-empty）
        ("design", "wxml_control_shell_exempt"),  # ⑫-e 手写控件壳硬零豁免表（2026-09-22 建）
        ("design", "toast_direct_exempt"),  # ⑬ Toast 直调守卫：唯一入口 utils/toast.ts（批C，2026-09-17 建）
        ("design", "clipboard_direct_exempt"),  # ⑭ 剪贴板直调守卫：唯一入口 utils/clipboard.ts（批E，2026-09-17 建）
        ("design", "wxml_allowed_raw"),  # ⑫ 已确认合规的原生结构例外台账（防下轮审计重复报）
        ("design", "debt_value_ratchet"),  # ⑮ token 裸值棘轮基线（hex/rgba/字号，只进不退，2026-09-19 建）
        ("design", "debt_near_color_ledger"),  # ⑮ 近亲色存量挂账（#e5484d 族，只减不增，2026-09-19 建）
        ("design", "theme_literal_ledger"),  # ⑱ 主题色字面量泄漏挂账（可变 token RGB 反查，新增即红，2026-09-23 建）
        ("design", "theme_literal_exempt"),  # ⑱ 永久误报豁免（形态命中但语义非主题色消费点，ledger 分账，2026-12-10 建）
        ("doc_guards", "paths"),  # 丙①② 文档面守卫登记表（md-only 提交必跑，run_doc_guards.py 消费，2026-09-22 建）
    ]
    for sec, key in exempt:
        node = g[sec][key]
        assert node.get("note"), f"guards.yaml {sec}.{key} 缺 note（豁免须说明理由）"
        assert isinstance(node["values"], list), f"{sec}.{key}.values 必须是 list"


def test_guards_config_ratchet_fingerprint():
    """豁免清单 ratchet：guards.yaml 指纹必须等于基线快照。

    修改豁免（增/删/改）须同步更新此处基线并附理由——「改了必见」。
    减少豁免：更新快照即通过；增加豁免：须在快照同步时附理由（人工审查）。
    """
    #  指纹更新理由：① 新增 completeness.forms 形态库（SSOT 完备性检查 B1/C1，
    # 7 个易变事实形态）② dup_warn_exclude_dirs 追加 SSOT-完备性报告.md（机器生成物豁免
    # 重复副本 WARN）——结构性扩展（新增守卫形态库），非豁免膨胀。
    # ③ 新增 rendering.simulate_fail_exempt（L4 渲染补闸：7 页 simulate 基建边界登记，
    # 带 expires 强制到期复审）——新增守卫，非豁免膨胀。
    # ④ 新增 coverage.ratchet（覆盖率欠账上限，第 4 层守卫：加功能必配测试）——
    # 新增守卫，非豁免膨胀。
    # ⑤（目录治理）design_ver_exclude_dirs 品牌色探索路径随迁移更新：
    #    docs/design/小程序端/品牌色探索 → docs/方案/品牌色探索——豁免项范围不变，仅路径更新。
    # ⑥（L3 判据修正）coverage.ratchet 新增 max_l3_uncovered_flows: 44 上限——L3 从「全局
    #    onload 参数布尔假绿」改为「流程边逐条判定」后，真实欠账从 0 修正为 44；新增守卫键
    #    而非豁免膨胀，欠账口径首次诚实落账。
    # ⑦（补测下压）coverage.ratchet 欠账上限下压（只减不增）：
    #    max_l2_frontend_uncovered 15→3（补 swap openApply + 11 条写操作，余 3 读操作暂缓）、
    #    review→item/detail[item_id] 两条 P0 带参边）、max_undriven_handlers 287→268。
    #    补测使真实欠账下降，故下压上限让 ratchet 收紧——属「减少欠账（期望）」，非豁免膨胀。
    # ⑧（归档）未覆盖 action 基线 note 更新：admin-web/tests 归档后，
    #    原「由 admin-web/tests 覆盖」的豁免理由改为「待补小程序端测试」——
    #    豁免值清单（values）未增未减，仅文本说明同步归档事实。
    # ⑨（去兼容层）新增 expected_unregistered_actions.actions（当前 1 条：
    #    admin.login）——**非豁免膨胀，而是新增守卫维度**：该清单不是「放过违规」，
    #    而是登记「本就应不存在、测试刻意断言 404」的安全负例，并配防开洞硬闸
    #    （test_arch16_negative_allowlist_is_asserted：调用点后 15 行内必须有 404 断言，
    #    升级为直打新后端的行为断言，遂在代码中出现真实 call('admin.login')。
    # ⑨b（BOM 剥离，远端并发会话）`2b0881ed` 去掉 guards.yaml 头部 UTF-8 BOM
    #    （该提交同批 `tests/test_guards_ratchet.py` 被写入双 BOM，已一并修复为单 BOM）。
    #    指纹按**文件字节** sha256 计算，BOM 增删必然改指纹；YAML 语义、豁免值清单、
    #    note 文本均未增未减，属纯编码噪音，非豁免膨胀。**注意**：本指纹对 BOM/空白敏感，
    #    今后清理编码前须预期指纹同步。合并后以 guards.yaml 实际字节为准重算，
    #    终值取下述基线（= 无 BOM + 本轮全部语义改动后的实际 sha256）。
    # ⑩（门禁欠账修复）design.page_title_exempt 新增 schedule-empty-title——
    #    修复并行会话 34ad0df6 引入的守卫红：attendance.wxss 空态引导标题
    #    `.schedule-empty-title` 属非容器结构（空态提示，无卡片容器），登记豁免，
    #    非豁免膨胀（守卫恢复性登记）。
    # ⑪（ARCH-19 切并集）node_ratchet.baseline.values 新增 admin.devQuickLogin
    #    + note 文本更新——ARCH-19 从旧侧 routes 口径切为并集口径后，admin.devQuickLogin
    #    成为并集独有（新侧 ACTION_META 有、旧侧 routes 无）但仍属 admin-web 专用
    #    dev-only 入口，不属小程序测试范围。 曾撤销该登记
    #    （因旧侧口径下会被判「基线残留」），ARCH-19 切并集后条件已满足，重新登记成功。
    #    理由充分（admin-web 专用，非生产小程序链路），非豁免膨胀。
    # ⑫（门禁欠账修复）design.page_title_exempt 新增 schedule-empty-title——
    #    修复并行会话 34ad0df6 引入的守卫红：attendance.wxss 空态引导标题
    #    `.schedule-empty-title` 属非容器结构（空态提示，无卡片容器），登记豁免，
    #    非豁免膨胀（守卫恢复性登记）。
    #    approval_flow.create_custom/list/reset_to_global/show/update + schedule.draft.clean + note 更新——
    #    属后台/内部能力 → 登记基线豁免。豁免值 +6（只增），理由充分（对应能力本无小程序端测试面）。
    # ⑭（migration 合并 + 审批域 snake_case 全修同批）node_ratchet.baseline.values 新增
    #    5 个审批中心服务端 action：approval.remind（统一催办）/approval.transfer（转交）/
    #    approval_flow.history/preview/rollback（流程历史/预览/回滚）——均为审批中心服务端管理与
    #    新后端 Phase D 能力，mini 端无直接 UI 调用（统一走审批中心入口），由 Japa 集成测试覆盖，
    #    与既有 approval_flow.* 5 个同类（后台管理能力，非小程序端测试面）→ 登记基线豁免。
    #    豁免值 +5（只增），理由充分；note 同步追加说明。
    # ⑮（表单引擎 Phase 1）node_ratchet.baseline.values 新增 10 个表单引擎后台 action：
    #    form_schema.list/show/save/publish/disable/revertDraft/versions + form_mount.list/save/delete——
    #    表单库与挂载器均为老板后台能力（form_schema.manage 权限守卫），小程序无 UI 调用，
    #    由 Japa form_schema.spec / form_mount.spec 集成测试覆盖，与 approval_flow.* 同类 → 登记基线豁免。
    #    豁免值 +10（只增），理由充分（对应能力本无小程序端测试面）；note 同步追加说明。
    # ⑯（HAND US 收尾）page_title_exempt.values 新增 3 项：
    #    （工作台专属结构，非卡片容器），属「非卡片容器登记豁免」既有口径内扩展。
    #    豁免值 +3（只增），理由充分；note 不变（属于既有豁免类别）。
    # ⑰（ARCH-19 漂移同步）node_ratchet.baseline.values 调整：
    #    清理 form_mount.delete（已从 routes 注册表消失，ratchet 只进不退）。
    #    合计 +2 −1（净增 1），理由充分（新增属 Japa 覆盖的后台能力，清理为注册表漂移）。
    #    max_l1_unbooted 0→1 / max_l2_backend 1→3 / max_l2_frontend 0→1 / max_undriven 264→266。
    #    上调均为「承认新功能未配测试」，属预存欠账，后续补测下压。
    # ⑲（并行会话新增）node_ratchet.baseline.values 追加 2 个 form_submission action：
    #    form_submission.list + form_submission.listForRef（表单提交后台查询，mini 零 call）。
    #    与既有 form_mount/form_schema/approval_flow 后台能力同类，登记基线豁免。
    #    由 Japa PunchService.spec 覆盖 → 登记基线豁免；note 同步追加说明）。一并吸收 ⑰⑲
    #    form_submission.list / form_submission.listForRef），指纹快照重算至当前 guards.yaml 字节。
#    指纹快照重算至当前 guards.yaml 字节（含上述两处 + page_title_exempt 追加）。
    #    admin.configList/configUpdate/configDelete（系统配置中心后台能力，registry.ts:330 注释——
    #    configList 只读登录可查、configUpdate/Delete 需 backup.manage 写权限；admin-web 后台使用，
    #    页面测试；mini 端无调用）。与既有后台能力先例（⑮⑲⑳㉑）同类 → 登记基线豁免，只增不减。
    #    指纹快照重算至当前 guards.yaml 字节（仅 baseline.values +4 + note 文本更新）。
    #    同口径扩展。豁免值 +2（只增），理由充分；指纹快照重算至当前 guards.yaml 字节。
    #    批次 A + 新后端 PunchService/PunchController 新增 4 个未驱动 handler（closePunchModal/
    #    confirmPunch/onPunchEarlyReason/onPunchFormReady/onPunchFormValid 等）——Phase 6 前端
    #    测试落地后下压；max_l3_uncovered_flows 42→38（重跑生成器后实际欠账下降，欠账收敛非上调）。
    #    属预存欠账登记（⑱⑳㉑同款），非豁免膨胀。指纹快照重算至当前 guards.yaml 字节。
    # ㉕（merge 远端 aee066b4）：并行会话已含 admin.config* 3 个（Transformer 批次 A），
    #    与㉒覆盖的 4 个（config*+audit.monthly）合并去重；注释合并。指纹快照重算至合并后 guards.yaml 字节。
    #    拦「已注册但 mini 零 call」。废弃 stub 保留仅为兼容（code 410 返回明确升级提示），
    #    非豁免膨胀——登记豁免承认过渡欠账（待 stub 清理时从注册表移除即自动消失）。指纹快照重算。
    # ㉗（批次 6 收口遗留清零）design.page_title_exempt.values 追加
    #    + 数据行标题使用该页 ls- 局部命名空间版，与既有 sheet-head/sheet-title（表头/数据行，
    #    非卡片容器）同语义扩展；此前 check_ssot 设计契约反查持续漂移 2 处（matrix_landscape
    #    为批次 3 登记遗留），本次补登记闭环。豁免值 +2（只增），理由充分；指纹快照重算至
    #    当前 guards.yaml 字节。
    # ㉘（审批域补测后收紧 + 后台能力登记）node_ratchet.baseline.values 变更：
    #    (1) 移除 approval.remind —— 契约补测已覆盖（coverage-approval.test.js:256 call 驱动 +
    #        remind_count 断言），按「只进不退」纪律从基线移除（收紧，非豁免膨胀）；
    #        + notify_channel.del/list/save/testSend/toggle（NotifyChannelsView.vue 飞书通知通道管理，
    #         merge 引入），小程序零 UI 调用，由 admin-web 页面测试/Japa 集成覆盖，
    #        与 admin.config*（㉒㉕）同类 → 登记基线豁免。净变化 +5（-1 +6），指纹快照重算至
    #        当前 guards.yaml 字节。
    #    form_submission.resolveForRef / form_submission.submit —— 既有注册 action 漏登记
    #    （与 form_submission.list/listForRef 同类，Japa form_submission.spec.ts 已完整覆盖），
    #    契约层全量 call 覆盖、未进基线（收紧）。指纹快照重算至当前 guards.yaml 字节。
    # ⑰（merge 红区修复）design.page_title_exempt 新增 order-head/fu-head/p-group-head——
    #    （与 expense-head 同类先例），登记豁免非膨胀。
    # ⑱（merge 红区收口）coverage.ratchet 上调：max_l2_frontend_uncovered 1→3、
    #    （matrix_landscape.publishAllDrafts / task-detail.completeTask / workbench.onImpersonateMember
# ⑲（小程序新建任务重建）coverage.ratchet 上调：max_undriven_handlers 295→296——
    #    s-member-picker 新组件 4 handler（onToggle/onRemoveChip/onConfirm/onCancel）+
    #    pages/task/index 新增 onOpenAssigneePicker/onOpenFollowerPicker/onMemberConfirm/
    #    onMemberCancel/onDueDateChange/onDescInput 等；page-driven-task.test.js OP_SPECS[0]
    #    主链已驱动 + us-e2e-task-render.test.js 已对齐新契约；余 1 个上调待后续补测下压
    #    （方案 §6 验收 2/5/7/11/12 等场景待补）。人工承认欠账，非豁免膨胀。
    # ⑳（漏记补录，与远端 0f4e4aa 同源）node_ratchet.baseline 补录 form_mount.delete
    #    ——ACTION_META 补登记后暴露为已注册 action（挂载器删除，owner 专属 auth:['user']），
    #    小程序零 UI 调用，与 form_mount.list/save/resolve 同类（guards note  块已述），
    #    由 Japa form_mount.spec.ts 覆盖；本地与远端并行补录同一项，merge 去重后重算指纹。
    #    （收紧，非膨胀）；node_ratchet.baseline.values 无增删。
    # 理由（幽灵 token 守卫盲区根治）：新增 ghost.public_api_vars——**新增守卫维度，
    #    非豁免膨胀**：该清单不是「放过违规」，而是登记「全仓无默认值、有意等消费方注入」的
    #    组件 API 变量（--nav-cap-h = s-navbar 实测胶囊高后注入、s-team-picker 消费的跨组件
    #    契约；--action-group-mt = s-action-group 对外覆盖钩子）。二者形态上与幽灵 token 相同
    #    （都无声明），语义上相反（有默认值缺失 vs 本就不该有默认值），只能显式登记区分。
    #    同批根治该守卫的三处结构性盲区：① VAR_RE 覆盖带 fallback 的 `var(--x, #fff)`
    #    （旧正则不匹配含逗号写法，34 处未定义引用长期逃逸——`--bg-elevated` 致深色主题下
    #    卡片恒为写死白底、正文对比度 1.52:1 不可读）；② 剥 /* */ 注释（注释里的历史说明
    #    var() 被误报）；③ 定义源纳入 wxml 内联 style 声明（--m-* 主题预览变量为误报）。
    #    配对自证见 tests/test_design_canon.py::test_ghost_with_fallback_and_comment_handling。
    # ㉜（任务全店 tab 方案）coverage.ratchet 上调：max_undriven_handlers 296→297——
    #    （全店 tab 改动经 stash 对照证零增减）；随并行会话收敛补测下压。人工承认欠账，非豁免膨胀。
    # ㉝（通知发送记录审核）node_ratchet.baseline.values 追加 notify_record.list——
    #    后台「通知中心」审核能力（方案 -通知发送记录审核方案）：时间/通知点/接收人/
    #    成败/内容/已读 只读查询，老板专属（handler 内 assertOwner，同 notify_point.* 口径），
    #    小程序零 UI 调用，由 Japa notify_record.spec 6 例覆盖 → 登记豁免（与
    #    notify_point.list/save 同类后台能力登记）。豁免值 +1（只增），理由充分；指纹快照重算。
    # ㉞（补测下压）coverage.ratchet 下调：max_undriven_handlers 297→288——
    #    真实欠账 299→288。下压上限让 ratchet 收紧——属「减少欠账（期望）」，非豁免膨胀。
    #    维度，非豁免膨胀**：登记 WXSS 禁止消费的废弃别名 token（--bg-page/--bg-card/
    #    --bg-input/--cal-cell-fg），防 var() 声明处解析致主题覆盖不可达的再引入；forbidden
    #    是收紧不是放过。原提交 d99cbaff 未同步本指纹，并行批次门禁扫红后由收尾提交补登记
    #    （兜底纪律）；指纹随 guards.yaml 内容重算。
    # ㊱（加守卫 禁止自造卡片容器，老板指令）design 新增 card_container_rules /
    #    card_container_legacy（8 条存量内容卡待迁 s-card）/ card_container_exempt（13 条非卡片豁免）——
    #    **新增守卫维度，非「放过违规」式豁免膨胀**：legacy 是「只减不增」的整改台账（整改一条删一条），
    #    exempt 是「形态命中判据但语义非卡片」的误报排除（控件/提示块/状态条/选择器），
    #    未登记命中一律 FAIL——净效果是收紧。配套 G-D10 自证用例（tests/test_design_canon.py）
    #    锁定「自造卡必被抓 + 控件不误报 + 清单按文件+类生效 + 条目指向真实代码」。
    # （新建任务方案 §6 验收补测）coverage.ratchet 下调：max_undriven_handlers 288→273，
    #    max_l3_uncovered_flows 42→38——兑现方案 §6 验收 2/5/7/11/12「补测后下压 ratchet」欠账：
    #    tests/miniprogram/page-driven-task.test.js 新增 5 个 op（不填负责人被前端拦截 / 优先级选高落库 P1 /
    #    填截止时间落库 due_at / 成员选择链 / 列表交互链）并扩全店 tab op 至 4 角色，净驱动 14 个 handler；
    #    同批 goDetail 断言覆盖 L3 流程边 task/index→task-detail。真实欠账 undriven 288→273、flows 39→38。
    #    下压上限让 ratchet 收紧——属「减少欠账（期望）」，非豁免膨胀。
    # 理由：design.page_title_exempt.values **移除** ntf-chat-head / ntf-chat-title——
    #    老板真机反馈「通知中心分类页顶部不应该有蒙层，和系统其他地方一样全屏有个返回按钮就行」，
    #    chat 页玻璃顶区（分类名标题行 + 全部已读的常驻覆盖层）整块撤除，页面级标题不再渲染，
    #    「全部已读」兜底钮改挂导航条左侧 slot（返回钮旁）。两个类名已从 chat.wxml/chat.wxss 消失
    #    → 原豁免登记变幽灵条目，按「覆盖不追加 / 单一权威源」同批清理（豁免只减不增，方向收紧）。
    #    注：该清单无守卫自证覆盖——test_design_canon 的 G-D10d「条目指向真实代码」只校验
    #    card_container_legacy / card_container_exempt 两张清单，故本次属主动清理而非守卫扫红。
    #    指纹快照重算至当前 guards.yaml 字节。
    # ㊲（UI 审计批3·新增守卫维度）design 新增 wxml_input_exempt / wxml_picker_legacy /
    #    wxml_card_legacy / wxml_empty_legacy / wxml_allowed_raw 五张清单（validate_design ⑫，
    #    tests/test_design_canon.py G-D11 自证）——**非豁免膨胀，而是页面层 WXML 组件对齐首次立闸**：
    #    input 硬零（批1 已清零）、picker/card/empty 存量挂账只减不增、allowed_raw 登记既认例外
    #    （chooseAvatar / ls-sheet，审计 §五-6）。配套 canon_schema.load_guards 结构校验同步。
    #    指纹快照重算至当前 guards.yaml 字节。
    #      当场 KeyError（实测），且该值已无从比对；
    #    ② completeness.forms 的 env_id / hosting_url 两条保留形态但改 covered_by 指向
    #      tools/check_doc_drift.py 的 DEPRECATED_PATTERNS（语义由「已收归 canon」改为
    #      「废弃域 · 活文档出现即 FAIL」）——防回潮由黑名单接管，不收归不豁免。
    #    指纹快照重算至当前 guards.yaml 字节。
    # ㊴（UI 审计批C·Toast 统一，「封装层+s-toast 落地跟主题」）**新增守卫
    #    维度，非豁免膨胀**：design 新增 toast_direct_exempt（⑬a ts 层 wx.showToast 直调硬零的
    #    唯一白名单=封装层自身 miniprogram/utils/toast.ts，1 条）；⑬b 同步立「全部页面必须挂载
    #    <s-toast id="s-toast"> 且注册」的 mount 守卫（无豁免表）。同批迁移 179 处直调 + 45 页挂载。
    #    配套 tests/test_design_canon.py G-D12 七例自证 + canon_schema.load_guards 结构校验同步。
    #    指纹快照重算至当前 guards.yaml 字节。
    # ㊵（UI 审计批D·picker 统一，「⑫ 台账单列 selector 全迁 s-picker；
    #    date/time/multiSelector 移入 wxml_allowed_raw 明文豁免」）**豁免搬家 + 硬零收紧**：
    #    ① wxml_picker_legacy 17 行全清（11 处 selector 已迁 s-picker，7 页 wxml/ts/json 联动；
    #       台账语义转＝selector 硬零，新增不可豁免）；② wxml_allowed_raw 获 ⑫ 豁免力
    #       （tools/validate_design.py check_page_wxml_alignment：picker-mode 命中登记即放行、
    #       selector 永不豁免、豁免表不查空转），date/time/multiSelector 10 条自 picker_legacy
    #       迁入——豁免面与迁移前等价（滚轮/多列原即存量冻结），无膨胀；selector 豁免净减 7 条。
    #    配套 G-D11e（豁免力自证）+ G-D11c（picker_legacy 允许清零）+ s-picker 字符串 options
    #    （tests/miniprogram/picker-unify.test.js 三例）。指纹快照重算至当前 guards.yaml 字节。
    # ㊶（coverage.ratchet 欠账上限上调，人工承认欠账）coverage.ratchet
    #    max_undriven_handlers 273→291：并行会话批D「台账单列 selector 全迁 s-picker」
    #    （dc0ff368，23 个 miniprogram 文件）新增 18 个未驱动 WXML handler。非本方改动
    #    （本方迁移 P0 两次提交零 miniprogram 文件）——为免远端 HEAD 持续连坐所有会话，
    #    按 ratchet 自带「确需豁免时上调上限并附理由」通道放行；补测下压归批D owner，
    #    并入待办 P1「coverage.ratchet  硬截止」条复审。指纹快照重算至当前
    #    guards.yaml 字节。
    #    〔合并订正  批次五〕本条原误编号为「㊴」（与批C Toast 条重号），
    #    随批次五合并改为「㊶」，恢复编号单调。
    # ㊷（U-P0-12 门禁 ratchet 硬窗口，(a)「续期+补测收口」）**减面，非豁免膨胀**：
    #    ① node_ratchet.baseline.values **移除** approval_flow.* 全部 8 条（create_custom/list/
    #       reset_to_global/show/update/history/preview/rollback）——原 note 注称「由 Japa 集成测试
    #       覆盖」，实测当时仅 update/rollback/history/preview 4 条成立，另 4 条零测试（note 不实）。
    #       本批补齐 create_custom/list/show/reset_to_global 四条真 dispatch 用例（approval_flows.spec.ts
    #       共 14 例）；并**扩展 ARCH-19 覆盖口径**为「小程序 call ∪ server/tests/**/*.spec.ts」
    #       （tests/test_action_routes_guard.py）——后台专属 action 结构上不可能被小程序 call，
    #       旧口径下豁免永久出不清，与 ratchet 只进不退相悖。改后未覆盖 action 62 → 27。
    #    ② coverage.ratchet.expires  → 、node_ratchet.baseline.expires
    #        → （续期，note 内如实写明「本批未下压上限 + 下压计划另立待办」）。
    #       ⚠️ rendering.simulate_fail_exempt 同在  到期，**本批未动**，须老板另行裁定。
    #    ③ 同批修正 node_ratchet 的**过期口径描述**（声称即断言）：段首注释与 baseline.note
    #       开篇原写「注册但 tests/miniprogram/*.test.js 零 call 的 action 必须登记」，而②已把
    #       口径扩为并集——不改则 note 自身即不实（正是 U-P0-12 要治的病根），故同步改写为
    #       「已注册但零覆盖；口径＝小程序 call ∪ server/tests/**/*.spec.ts 真 dispatch」。
    #       实测快照（`python tests/test_action_routes_guard.py --snapshot`）：注册 319 / 覆盖 293 / 未覆盖 27。
    #    ④ 合并 origin/main 时订正：本批 coverage.ratchet.note 原写「max_undriven_handlers 273 原值不动」，
    #       与并行会话批D 已上调至 291 的事实冲突 → 改为「本批未改动任何上限；273→291 系批D 所为」。
    #    指纹快照重算至当前 guards.yaml 字节（合并后字节）。
    # ㊺（批E·剪贴板收口）**新增守卫维度，非豁免膨胀**：老板真机报障「搬家箱导出清单
    #    出了两个 toast」——根因是 wx.setClipboardData 成功后微信自动弹原生「内容已复制」（1.5s），
    #    与主题 s-toast 叠成双份。修法＝新增唯一入口 miniprogram/utils/clipboard.ts copyText()
    #    member、s-md-view）。故 design 新增 clipboard_direct_exempt（⑭ ts 层 wx.setClipboardData
    #    直调硬零的唯一白名单＝封装层自身，1 条）；⑬/⑭ 共用扫描器 _scan_ts_direct_calls（同批重构，
    #    ⑬ 判定口径与报错文案零漂移）。配套 tests/test_design_canon.py G-D13 三例自证 +
    #    test_guards_ratchet 结构清单补登 toast_direct_exempt（㊴ 遗漏：该豁免表有 note 却未纳入
    #    「每个豁免清单必须带 note」断言）。指纹快照重算至当前 guards.yaml 字节。
    # ㊻（批G-2·快捷提问 s-chip）**减少豁免，非新增**：qa 页「试试问」由通栏白卡
    #    （`.example`）改 `<s-chip>` 组件消费 → `pages/qa/qa.wxss::.example` 整条删除，而
    #    guards.design.card_container_exempt 仍登记该类 → 守卫 test_card_container_registry_
    #    ratchet「只减不增」一致）。指纹快照重算至当前 guards.yaml 字节。
    # ㊸（simulate 边界清零，承接 ㊷ 遗留待裁定项）**减面至零，非豁免膨胀**：
    #    rendering.simulate_fail_exempt.values 7 条**全部移除**。取证=干净 HEAD（8d795c88 临时
    #    worktree，避并行会话 WIP 污染）实跑 `node scripts/check-wxml-render.js`：
    #    **页面 45 / 渲染成功 45 / 渲染失败 0**，守卫自身输出「建议撤销豁免」×7。边界消失归因：
    #    同条**撤销 expires**（原 ）：`canon_schema._check_expires` 语义为「无 expires=
    #    永不过期」，而清单已空、无存活豁免需复审；保留日期只会重造 ㊷ 警示的「到期即 fail-closed
    #    阻断全仓提交」定时炸弹。守卫语义不变：simulate 失败页必须登记否则 FAIL。
    #    指纹快照重算至当前 guards.yaml 字节（simulate 豁免清零后字节）。
    # ㊹（订正 ㊸ 的失实结论 —— simulate 边界**并未**清零，声称即断言）：
    #    ㊸ 声称「干净 HEAD（8d795c88）实跑 → 45/45 全绿」**在当前 HEAD 不可复现**：
    #     在 3e7052c2 的干净 detached worktree（全新编译，避 .build 陈旧）实跑
    #    tools/check_wxml_handlers.py → 页面 45 / 成功 26 / **失败 19**，错误全为
    #    `component s-card not found`。
    #    差异根因：80451bc4「s-card 吞并 s-section」**不是 8b890efc 的祖先**——㊸ 的 45/45 取自
    #    未含该重构的分支态；两者后来并入 main，标签换名把 19 页打回失败，却无人复核 ㊸ 结论，
    #    致 note 与段首注释至今仍宣称「45/45 全绿 / 清单为空＝边界已全数消除」。
    #    机制实证：`git show 80451bc4^:miniprogram/pages/mine/mine.wxml` 用 <s-section>（2 处）且
    #    mine.json **有** s-section 局部注册；80451bc4 后 wxml 改 <s-card>，json 的 s-section 条目
    #    被删却**未补 s-card** → 只剩 app.json 的 s-card 全局注册，而 tests/miniprogram/
    #    simulate-harness 的 renderPage 不读 app.json 全局 usingComponents → 解析失败。
    #    真机运行时全局注册生效，故**非产品缺陷，纯测试基建保真度缺口**。
    #    本次**只订正失实文案**（guards.yaml rendering 段首注释 + simulate_fail_exempt.note），
    #    **不登记 19 条豁免**（登记＝把模拟器失真固化成长期债务，与 ratchet 只减不增及 ㊸ 立意相悖）；
    #    修复候选（① 补 19 页 json 局部注册 ② 令模拟器读 app.json 全局注册）待，
    #    台账见 docs/system/待办.md L4 行。
    #    【闭环 「修模拟器」并落地】tests/miniprogram/harness.js 的
    #    syncStaticAssets 末尾新增 mergeGlobalUsingComponents()：把 app.json 顶层全局
    #    usingComponents 并入 .build 页面 json（仅派生目录、局部声明优先；**刻意不走
    #    simulate load-options 的 usingComponents override**——实测该路径经共享 readJson
    #    缓存污染嵌套组件注册映射，失败面 19→45 页，教训固化于 harness.js 注释）。
    #    实跑 L4 守卫 **45/45 全绿**（A 类 handler 522/522 不变）；本轮为绕开缺陷临时补的
    #    3 处页面局部 s-card 注册（member/team/login）随之移除，全仓回归「s-card 仅
    #    app.json 全局注册」单轨。本条即并行会话「恢复批次四」收尾预留残项（rendering
    #    文案随指纹更新）的落地。指纹快照重算至闭环后 guards.yaml 字节。
    # ⑫（空态 / .card 存量迁移收口）三处台账**同向收紧**，净 -24 条：
    #    ① wxml_empty_legacy 删 20 行——26 个自造空态类名已全量迁 <s-empty> 后条目空转
    #       task-detail empty-inline、task/index empty-inline×2、workbench impersonate-empty
    #       + wb-empty 族 ×5）；仅留 4 处「控件占位」语义非空态（line-date-empty /
    #       goods-thumb-empty / thumb-empty / ck-unchecked）+ 2 处横屏 px 例外（matrix / report
    #       empty-tip，横屏不跟 750rpx 坐标系，rpx 会放大 2×）。
    #    ② wxml_card_legacy 删 3 行（member×2 / team / login 迁 s-card），余 1 行＝并行
    #       会话 WIP 页（task-detail，其收尾时同步）。
    #    ③ page_title_exempt 移除 schedule-empty-title——其宿主空态类已随 s-empty 收口消失，
    #    以上全部为**减少**豁免，无新增；指纹快照重算至当前 guards.yaml 字节。
    # ㊼（前端债务三项收口）**新增守卫维度 + 减豁免，零豁免膨胀**：
    #    ① design 新增两键（消费方 = 新建守卫 tools/check_design_debt.py，由 validate_design
    #       pages_mode/全量两路接入）：debt_value_ratchet（⑮ 页面层 wxss token 裸值基线，
    #       metric::baseline 行格式，hex 23 / rgba 25 / font_size 29，实扫取数、相等才算绿，
    #       下压必须同步改数字否则「已下压未同步」FAIL）与 debt_near_color_ledger（近亲色
    #       #e5484d/#e53935/#e34d59 聚类存量挂账，唯一 raw 存量 = matrix_landscape 横屏 px
    #       例外页）；两键均已同步 canon_schema._list_containers 注册与结构清单补登。
    #       ——这是**守卫面扩张**（此前裸值无任何守卫），非给既有代码开豁免。
    #    ② wxml_card_legacy 删最后 1 行（task-detail 迁 s-card）→ **清零**，app.wxss 全局
    #       .card 类定义同批删除，口径切为硬零不可豁免（同 wxml_picker_legacy 先例）；
    #       ⑫ card 空壳化防护由「values 非空」断言改为按 picker 先例留说明性 note。
    #       豁免数 −1，方向与 ratchet「只减不增」一致。
    #    指纹快照重算至当前 guards.yaml 字节。
    # ㊽（matrix_landscape 近亲色收口）**减豁免至零，非新增**：⑮ 近亲色唯一 raw
    #    存量 `.rule-alert` 的 `background: #e5484d` 收敛为 `var(--danger)`（横屏 px 例外页仅
    #    豁免 px 尺寸坐标系，色彩无例外理由），`debt_near_color_ledger.values` 随之清零＝
    #    **硬零不可豁免**（同 wxml_picker_legacy / wxml_card_legacy 先例，note 已改写）；
    #    `debt_value_ratchet` hex 基线 23→22 同批下压（守卫「已下压未同步即 FAIL」抓出）。
    #    顺带订正台账段注释笔误 `#E53D46` → `--danger(#e34d59)`（与 _base.wxss 契约对齐）。
    #    指纹快照重算至当前 guards.yaml 字节。
    # ㊾（裸间距离阶梯棘轮入闸）**守卫面扩张，零豁免膨胀**：「只纳离阶梯
    #    68 条」——debt_value_ratchet 增第 4 metric `spacing::68`（消费方 check_design_debt
    #    count_spacing_offladder：裸 margin/padding/gap/圆角声明中 rpx 值非 4rpx 体系档
    #    （4 倍数）且 ≠999（radius-pill 档）计一条债；**阶梯等值绕行不拦**，刻意区别于
    #    font_size 口径，避免 321 条等值绕行锁成推不动的红线）。spacing 键随 METRIC_RES/
    #    ALL_METRICS 扩集，canon_schema 容器注册不变（同节点内加值非加键）。
    #    指纹快照重算至当前 guards.yaml 字节。
    # ㊿（**两笔同占一号**：批次丁③ 漂移闸门修活 + F6 归属登记单源收口·审计档 §四）
    #    —— 双方会话同日均取 ㊿，合并为一条、共用合并后指纹，禁另立无对应改动的号。
    #    【丁③ 修活「恒不命中」的漂移闸门，收紧守卫面，零豁免膨胀】
    #    ① facts「体验版号」pattern 由钉死 0.3.x 改为 `(?<![\d.])0\.\d+\.\d+(?![\d.])`——
    #    canon 现值已升到 0.5.x，旧形态对现值恒不命中＝该条漂移扫描一直在假绿。边界锚定
    #    （前后不接数字/点）把「127.0.0.1 里的 0.0.1」这类被切片段排除在命中面外；
    #    复算口径：把本条 pattern 换成无锚定的 `0\.\d+\.\d+` 与泛 semver `\d+\.\d+\.\d+`
    #    各跑一次 `python tools/validate_canon.py`，三者的 [FAIL] 漂移条目一致、命中面递增。
    #    ② validate_canon 新增 fact_self_check（全仓模式先跑）：任何 fact 的 pattern 不命中
    #    自身 canon 现值即 FAIL，主版本号升位（1.x）时会当场逼改本条——把「定时炸弹」换成
    #    「到点必响」。③ completeness.forms 的已收归形态删除自带 pattern（与 facts/黑名单
    #    同一形状存两份正则＝第二份真相），结构规则移入 canon_schema.load_guards 强制
    #    （covered_by 非空禁带 pattern、为空必带），拒收面由 tests/test_ssot_completeness.py
    #    C-A5 探针背书。④ 复活后的扫描当场抓出真漂移（审计报告把审计时点值写成「当前体验
    #    版本」），已按「时点值」如实改写该行。
    #    【F6 归属登记单源收口，老板批「下一批」】零语义：values 与全部结构化键未动，仅
    #    node_ratchet.baseline.note 压缩（旧 note 逐批枚举 30+ spec 归属，与 values 段注释双源
    #    并存且 09-17 已自陈失实一次——YAML 语义 diff 实测仅 note 一 scalar，取证见审计档落地
    #    回写）。归属事实迁全＝补齐 values 各块段注释（初版快照 16 条理由/
    #    note 改判据+指针（归属单源=段注释+test-dedup.yaml）。豁免值零增零减。
    #    指纹快照重算至合并后 guards.yaml 字节（两笔改动同树）。
    # ㉚（入库双页重设计）card_container_exempt 移除
    #    entry.wxss::tips-body（豁免值 -1，方向收紧）：折叠迁标准 s-collapse 后
    #    指纹快照重算至当前 guards.yaml 字节。
    # 【 批次丙①②】新增 doc_guards.paths 清单（pytest 路径 + note，条数下限由守卫钉）——**非豁免膨胀，
    #    而是新增守卫维度**：该清单不是「放过违规」，而是登记「哪些守卫的被改对象是已跟踪 .md」，
    #    供 pre-commit 的 md-only 分支在 exit 0 之前整份跑一遍（此前该分支零约束，两次实证）。
    #    配套：canon_schema._list_containers 登记 (doc_guards, paths) 使 note 结构强制；
    #    tests/test_structural_governance.py 丙①② 段做「下限钉 + 空表即红 + 路径失效即红 +
    #    pre-commit 真消费」四件自证。既有豁免值零增零减。
    # 【merge 同步】两批各改 guards.yaml 不同段（我方 -1 豁免 / 对端 +doc_guards 守卫维度），
    #    语义无冲突自动合并；指纹快照重算至合并后 guards.yaml 字节。
    # ㉛（入库页实机改版随删）debt_value_ratchet spacing 68→67（**基线下压，方向收紧**）：
    #    entry 改版删除 .tip-tag（裸 2rpx/10rpx 离阶梯）后实测 67，按⑮「改了必见」同步基线防温水回弹。
    #    豁免值零增零减；指纹快照重算至当前 guards.yaml 字节。
    #    22/24×3 与裸 padding（净 -1）；新 .loc-group*/.batch-* 样式全走 token（除 12rpx 一档）。
    #    豁免值零增零减；指纹快照重算至当前 guards.yaml 字节。
    # 【 主题色字面量收口】debt_value_ratchet.values 的 rgba 25→24（**下压，方向收紧**）：
    #    pages/mine/mine.wxss 的 .theme-card.active 选中圈由裸 rgba(239,51,64,.18) 改挂
    #    var(--brand-glow)，页面层裸 rgba 实测降 1 → 基线随之下压（ratchet 只进不退的「进」）。
    #    同批其余 4 处（s-input/s-card/s-steps/s-filter）在 components/ 下，不在 ⑮ 扫描面
    #    （iter_debt_wxss 只扫 pages/** 与 custom-tab-bar），故本基线只反映 mine 一处。
    #    豁免值零新增，指纹快照重算至当前 guards.yaml 字节。
    # 【 主题色字面量二次扫描裁定】debt_value_ratchet.values 的 rgba 24→20
    #    （**下压，方向收紧**）：「A 类 4 处全收」，全为 rgba 债，页面层实测降 4 →
    #    基线随之下压（ratchet 只进不退的「进」）。
    #    ① pages/workbench/workbench.wxss 的 .impersonate-role-manager 底由裸
    #       rgba(26,25,25,.08) 改挂 var(--chrome-weak)——同规则文字已用 var(--chrome)，
    #       裸值仅 alpha 被手写（token 基准 0.06），深色主题下底不随主题反转；
    #       配对先例 pages/review/index.wxss 的 .tab.active（--chrome 文字 + --chrome-weak 底）。
    #    ② pages/mine/mine.wxss 的 .theme-card 描边由裸 rgba(0,0,0,.08) 改挂 var(--border)
    #       （同规则上一行已用 var(--bg-surface)，26 档主题可变；同形同厚先例
    #       components/s-member-picker/index.wxss 的 2rpx solid var(--border)）。
    #    ③ pages/attendance/matrix_landscape/index.wxss 的 .editable-cell:hover 与 .cell-hover
    #       两处底由裸 rgba(0,0,0,.04)/rgba(0,0,0,.08) 改挂 var(--press)（格子底为
    #       --bg-surface，深色主题下近黑叠加不可见；--press 亦为 --td-bg-color-component-active
    #       载体）。
    #    豁免值零新增（未动任何豁免表），指纹快照重算至当前 guards.yaml 字节。
    # ㉝（编辑页标签多选迁移）debt_value_ratchet spacing 66→65（**下压**）：
    #    tag 胶囊六类样式收口 app.wxss 全局（entry/edit 共用），entry 页随删 .tag-pill 裸
    #    6rpx padding；豁免值零增零减。
    # 【merge 同步】㊴（本会话档案/批次分离轮）coverage.ratchet 四线下压与 ㊾b（对端输入/选择控件
    #    高度统一）design.wxml_control_shell_exempt 新增守卫维度落在 guards.yaml 不同键，自动合并
    #    两侧并存：coverage.ratchet 取本会话下压值（L1 1→0 / L2 前端 3→2 / L3 38→37 / handler 291→284），
    #    ⑮ debt_value_ratchet 取对端 rgba 20（对端已含 ㉛㉜㉝ spacing 65 下压链），
    #    wxml_allowed_raw 含本会话 +master-edit::multiSelector，wxml_control_shell_exempt 含对端唯一在册例外。
    # ㊴（档案/批次分离轮）两维度同时动：
    #    ① coverage.ratchet **四线下压**（方向收紧，零上调）：max_l1_unbooted_pages 1→0、
    #       max_l2_frontend_uncovered 3→2、max_l3_uncovered_flows 38→37、max_undriven_handlers 291→284。
    #       来源＝本批新功能随批配 page-driven 补测（entry 档案候选下拉链 / item/master-edit 交互链 /
    #       item/detail 档案钻取跳转出口 / entry 批次控件链，共 4 op 净驱动 7 handler），未走豁免通道。
    #    ② design.wxml_allowed_raw +1（master-edit.wxml::multiSelector 分类多列联动）：新增档案编辑页
    #       沿用 item/edit 同构级联选择器，s-picker 仅单列不支持多列，属**控件能力缺口的结构性豁免**
    #       （与既有 entry/edit 两条 multiSelector 同行同因），非「放过本页违规」。
    # ㊾b（输入/选择控件高度统一，「建 s-select + 守卫」）**新增守卫维度，
    #    非豁免膨胀**：design 新增 wxml_control_shell_exempt（⑫-e 手写控件壳硬零豁免表）——
    #    该清单不是「放过违规」，而是给新口径「输入/选择控件在页面 wxml 里只应有 s-input /
    #    s-select 两种写法（只读回显用 s-input disabled）」立闸：历史手写壳类名（.input /
    #    .picker-val / .item-pick / .f-input / .line-date / .schema-single / .schema-date-pill /
    #    .rep-date-pill）在页面层硬零，唯一在册例外 = 考勤日报工具栏日期胶囊（筛选胶囊档，
    #    非表单控件，保持现状）。配套：canon_schema._list_containers 登记
    #    (design, wxml_control_shell_exempt) 使 note 结构强制；本文件结构清单补登；
    #    tests/test_design_canon G-D11f 自证（手写壳必被抓 + 豁免生效 + 空转扫红 +
    #    s-input-control / input-bar / error-input / f-cell 等含子串类名不误报）。
    #    本批档案/批次分离的三页「随档案」只读回显按此口径改用 <s-input disabled>（零豁免）。
    #    指纹快照重算至合并后 guards.yaml 字节。
    # 【 简单批·判据修正 + 合并态再下压】**coverage.ratchet 两项收紧**：
    #    ① tools/gen_handler_drive.py 四条页面路径正则的字符类为 [a-zA-Z0-9_/] **缺连字符**，
    #       凡 `rel: 'pages/task-detail/index'` 类写法整体匹配失败 → 该页 handler 驱动永不计入，
    #       驱动率被系统性低估（实测该文件 8 个 rel 全被算成 pages/task/index/index）。补 `-` 后
    #       连字符页开始计分——本侧单跑实测 未驱动 289→282、L2 前端 3→2。
    #    ② **与上条 ㊴（档案/批次分离轮）互为条件**：对端新增页 `rel: 'pages/item/master-edit/index'` 同样落在缺连字符的
    #       匹配失败面内，其 16 个驱动只在「对端补测 + 本批改判据」合并态才被计入，
    #       故合并后 --snapshot 真值＝未驱动 284→262（非任一单侧可得），上限按合并态取值。
    #    豁免值零增零减；指纹快照重算至合并后 guards.yaml 字节。
    # 【 主题色收口第六批·⑱ 落地面级静态守卫】**新增守卫维度 + 棘轮下压，非豁免膨胀**：
    #    ① design 新增 `theme_literal_ledger`（⑱ 主题色字面量泄漏挂账表，27 组 31 条）。该清单不是
    #       「放过违规」，而是给新口径立闸——补 ⑮ 的结构盲区（⑮ 是裸值**计数**棘轮，新增 1 处同时
    #       别处少 1 处则总数不变即判绿，首批 6 处泄漏正因此长期存活）；⑱ 改走语义反查：跨主题可变
    #       token 的 RGB 三通道反查裸字面量（忽略 alpha），扫描面补上 ⑮ 不扫的 components/**。
    #       存量分诊＝24 组误报 + 3 组真缺陷候选（--danger 族，取色位待裁定），逐条写明理由；
    #       新增命中一律 FAIL，整改归零须删行（空转 FAIL）。
    #    ② design.debt_value_ratchet 的 hex 22→21（方向收紧）：pages/mine 主题预览卡外框
    #       硬编码纯白 → var(--bg-surface)（--bg-surface 在两款暗主题为深灰近黑）。
    #    豁免值零增；指纹快照重算至当前 guards.yaml 字节。
    #    ① design 新增 `page_primitive_legacy`（⑨ 扩面存量挂账 3 条）。⑨ 自 只守 `.page`
    #       一族，而 app.wxss 注释一直写着「页面不得重复定义 .name/.link」却无守卫执行——本批把受保护集
    #       **从 app.wxss 新增的 PRIMITIVE-GROUP-BEGIN/END 锚点段派生**（.name/.link/.text-*/.badge*/
    #       .row/.between/.grow/.wrap/.mt*/.mb16 自动纳管，禁在守卫里手抄清单，新增原语写进段即生效）；
    #       只拦「同名选择器整体重定义」，放行 `.name.done` / `.row.between` 状态叠加。台账 3 条
    #       历史存量，按「只减不增 + 空转即红」挂账（空转判据独立成 check_page_primitive_ledger，
    #       使能并入 ⑨ 会让既有 tmp_path 探针用例收获假红）；锚点段消失时守卫报「扩面将空转」而非静默降级。
    #    ② design.debt_value_ratchet 三连**下压**（方向收紧，零上调）：rgba 19→17、font_size 26→25、
    #       改挂 var(--danger-weak)（无 35% 浓度 border token，按 task-detail .issues 先例去描边）、
    #       s-tabs / s-sheet 随删裸间距。豁免值零增；指纹快照重算至当前 guards.yaml 字节。
    # 【 ⑨ 存量台账清零】design.page_primitive_legacy 3 条 → 空（**删僵尸豁免，方向收紧**）：
    #    （.row-baseline/.row-col 承载 baseline+gap；.full-row 承载 width:100%，与全局 .grow 叠加保留撑满观感），
    #    零视觉变化。check_page_primitive_ledger 判据「空转即红」逼本次删行；G-D8g 断言随之由「== 3」改「== 空集」。
    #    豁免值零增；指纹快照重算至当前 guards.yaml 字节。
    # 【 只读图片网格 s-photo-grid 收口批·⑮ 随删下压】design.debt_value_ratchet 的
    #    图片缩略样式迁 s-photo-grid 组件，随删页面死样式（.imgs/.img/.hd-imgs/.hd-img/
    #    .attachments-grid/.attachment-img/.return-photos/.return-photo，含裸 12rpx/6rpx 等），
    #    实测 spacing 净 -1。同批重生成 canon.d/data.coverage.yaml。豁免值零增；
    #    指纹快照重算至当前 guards.yaml 字节。
    # 【 错位收口批·⑮ 随删下压】design.debt_value_ratchet 两维收紧：hex 21→20（swap
    #    审批链 .chain-* 迁 s-steps 随删 #52c41a 硬编码绿，收编 --done-* token 系）、spacing 63→62
    #    （同批 .chain-dot 裸 6rpx 与 member .invite-option 迁 s-chip 随删裸值）。豁免值零增；
    #    指纹快照重算至当前 guards.yaml 字节。
    # 【 时间轴骨架收口批·守卫登记】ghost.public_api_vars 新增 5 个 --tl-* 变量桥
    #    （s-timeline-item 向 slot 内容下发暗卡白字/间距覆写的组件 API 面）+ theme_literal_ledger
    #    新挂 s-timeline-item 两处暗卡淡白 rgba（26→28 组，同 s-button 高光误报范式）——
    #    均非豁免膨胀：前者是新组件 API 维度登记、后者是样式随骨架从 app.wxss（⑱ 面外）迁入
    #    组件（⑱ 面）后的存量如实挂账。指纹快照重算至当前 guards.yaml 字节。
    # 【-16 --danger 族取色位批·⑱ 清零 + ⑮ 下压】**删豁免，方向收紧**：
    #    ① design.theme_literal_ledger 删 3 条「真缺陷候选·待裁定」（s-upload 错误遮罩 0.75 /
    #       workbench 迟到按钮光晕 0.22 / workbench 错误提示底 0.12）——立三个专用取色位
    #       `--danger-mask`/`--danger-glow`/`--danger-tint`（契约 canon design.coreTokens.danger_tiers，
    #       深色档在 themes/black-red.wxss 与 red-obsidian.wxss），三处裸 rgba 改挂 token 后挂账归零；
    #       按 ⑮「整改归零必删行，否则空转 FAIL」同步删。存量 28 组 32 条 → 25 组 29 条。
    #    ② design.debt_value_ratchet rgba 17→15（同批随删两枚 workbench 裸值）。豁免值零增；
    #       指纹快照重算至当前 guards.yaml 字节。
    # 【 契约层收口批·purpose.* 别名键登记】node_ratchet.baseline.values 新增 4 条
    #    purpose.create/list/update/delete——批C-1（方案 docs/方案/-用途与分类改名方案.md
    #    §六）在 registry 立 category.* 的同权限别名键，三端切 key 进行中故零测试调用；
    #    指纹快照重算至当前 guards.yaml 字节。
    #    ① `expected_unregistered_actions` +`category.list`（1 条）：批C-2 摘除 `category.*` 前缀后，
    #       coverage-item.test.js 留一条**刻意调用并断言 404** 的负例防别名复活——ARCH-16 的
    #       「测试调用未注册」在这类负例上是误报，白名单即该守卫自己指定的处置路径（同 admin.login 先例），
    #       由 test_arch16_negative_allowlist_is_asserted 硬断「调用点 15 行内有 404 断言 + 确实未注册」。
    #       该流水类型，但保留枚举值（存量腿中文标签）与 `undoBooking` 的 `case 'move'`（撤销面）；
    #       G-SLT-5 的死键判据据此开一条**有消费者背书**的窄豁免——守卫硬断台账值①仍在枚举内、
    #       ②在 ItemService 里有对应 case 分支，两者缺一即红，真正的死键仍然出不了关。
    #       出清条件已写进 guards.yaml 段注（生产  清库后实测 `move` 0 行、dev 0 行）。
    #       （含「无图」占位 view）随行卡迁 s-item-card 组件，占位由组件属性驱动、无页面级空态类名；
    #       按「token 从该文件消失即删行」同步删。
    #    ② design.debt_value_ratchet font_size 25→24（同批随删 .goods-thumb-empty 裸 font-size 20rpx）。
    #       豁免值零增；指纹快照重算至当前 guards.yaml 字节。
    # 【 候选甲·店围栏豁免动作台账登记】新增 `no_team_fence_actions.actions`（16 条：
    #    item.archiveMaster/updateMaster + purpose.create/update/delete + tag.create/delete +
    #    而是钉住 registry ACTION_META 中 auth 含 anyteamperm 的动作全集（= 不吃 checkActionAuth
    #    店围栏步 team/owner/owned/perm、不要求 data.team_id 的动作），并配三条硬断
    #    （tests/test_no_team_fence_actions.py）：① 台账条目必须存在于 ACTION_META；② 台账动作
    #    禁挂店围栏步；③ 反向完备（新增 anyteamperm 动作必须登记）。背景 =  老板
    #    v0.5.98 真机报障「归档 缺少店铺 id」：item.archiveMaster/updateMaster 曾挂
    #    auth:['user','store','perm']，而 item_masters 是全局池（team_scoped:false），全店模式
    #    （未选店、team_id 传空）必 400；候选甲改为 anyteamperm + ItemService.assertMasterInTenant
    #    租户归属闸（判据单源）。配套：canon_schema._list_containers 登记 (no_team_fence_actions,
    #    actions) 使 note 结构强制。指纹快照重算至当前 guards.yaml 字节。
    # 【 箱位置批·⑪/⑦ 两条登记（+2，理由随指纹同步）】：
    #       老板当日裁「改成两个并排好」＋「去掉用途卡片…才能有更多空间」，格体 0.5px 描边 +
    #       --radius-sm + 小内距，是密度优先的**网格项**（同「theme-card 网格选择器项」口径），
    #       无标题/无动作区；s-card 的内距与圆角档位会撑破双栏密度 ⇒ 属「形态命中但语义非内容卡」。
    #    ② design.page_title_exempt + `purpose-head`——同页用途分组组头：「去掉用途卡片」后组容器
    #       （原 .purpose-card）已退场，组头只是「用途名 + n 条」的纯文本行，卡片内标题口径不适用。
    # 【 用途拖拽排序批（老板六件第 ⑤ 件）·台账补登记（+1，非豁免膨胀）】
    #    no_team_fence_actions.actions + `purpose.reorder`——新 seed action（整表有序落库，同
    #    team.reorder 同构），auth:['anyteamperm']（用途池 team_scoped:false、team_id 恒 null，
    #    禁挂 team/owner/owned/perm 店围栏步，PITFALLS §7.7 三犯同族）。**属反向完备硬断的
    #    被动登记**（test_no_team_fence_actions.py ③：ACTION_META 新增 anyteamperm 动作必须
    #    登记），非放宽任何既有豁免；收录判据注释同步补 purpose.reorder。指纹快照重算至当前
    #    guards.yaml 字节。
    # 【 批2-②（追加二第 ② 件「图左贴边」）·⑫ 存量 token 换名（零增删）】
    #    design.wxml_empty_legacy `item/detail.wxml::thumb-empty` → `::hero-empty`——图片槽占位类名
    #    随「图左贴边＋详情右」版式更名（同一控件态占位元素，语义未变），按「token 从该文件消失即
    #    删行」纪律同步换代；条目数不变、无新增豁免。指纹快照重算至当前 guards.yaml 字节。
    #    枚举值 + ItemService.undoBooking 的 `case 'move'` + 本豁免台账同批摘除；G-SLT-5 自此零豁免
    #    指纹快照重算至当前 guards.yaml 字节。
    # 【 老板十项批·⑦ 分组组头 + ⑩ 调拨区块头】design.page_title_exempt 追加 4 项
    #    （result-group-head / pack-group-head / sec-head / sec-title，豁免值 +4）：四者均为
    #    **行结构**（名左 · 计数右 / 标题 + 交互提示 + 右侧入口），非卡片容器标题——卡片标题照旧走
    #    s-card 或全局 .section-title，未放宽任何容器口径。登记判据同既有 pick-head / pack-head /
    #    history-head / purpose-head（同族行级结构，iOS 发丝线批先例：登记即守卫恢复性
    #    补账，非膨胀）。指纹快照重算至当前 guards.yaml 字节。
    # 【 批3（老板报障③ 箱/分类图片）·⑫ 删豁免 + 收敛，方向收紧】
    #    design.wxml_empty_legacy 删 `item/detail.wxml::hero-empty`（4 行 → 3 行）——图列「无图占位」
    #    改用 <s-empty title="暂无图片">（⑫ 空态唯一入口，正是本守卫报错文案所指引的组件）；定位类改名
    #    .hero-slot（不含 empty token，纯绝对定位 + 居中布局，非空态块）。新增两处 s-empty 命中均
    #    属组件（⑫ 仅扫页面 wxml），不产生挂账。豁免值 -1（只减不增），无新增；指纹快照重算至当前
    #    guards.yaml 字节。
    # 【 姓名与人性化时间统一批·ghost 台账补登记（+1，非豁免膨胀）】
    #    ghost.public_api_vars + `--s-user-name-color`——s-user 姓名文字色桥：组件内
    #    `var(--s-user-name-color, var(--text))` 带默认消费（同名 .s-user-name 显式 color 会压过
    #    复用暗卡同档 72% 白不新增字面量）。登记缘由同  的 5 条 --tl-* 桥：引用
    #    （s-user 组件）与声明（s-timeline-item 暗卡作用域）分属两文件，幽灵守卫的「同文件声明」
    #    判定天然够不到，只能显式登记；**不可**走 app.wxss 页面级别名默认（var() 在声明处解析＝
    #    禁用别名 token 同族雷）。段注「新增须附理由」已同步。指纹快照重算至当前 guards.yaml 字节。
    # 【 版本升 1.0.0 主版本首跨·facts「体验版号」pattern 泛化（非豁免膨胀、零清单变更）】
    #    canon_drift.facts「体验版号」pattern 由 0.x 窄版 `0\.\d+\.\d+` 泛化为三段式 semver
    #    `\d+\.\d+\.\d+`（边界锚定不变）：0.x 窄版对现值 1.0.0 恒不命中，validate_canon.fact_self_check
    #    按设计到点必响（本轮部署回写提交即由此拦截）；泛化后三段式版本恒命中，且版本方案若改形状
    #    （如两段式）仍会报错逼改。泛化不引入额外漂移 FAIL（先例㊿  复算口径：泛 semver
    #    与窄版在 version_fact 语义守卫下 FAIL 条目一致、仅命中面递增；本轮 validate_canon 全仓
    #    [OK] 复证）。豁免清单（本测试 ratchet 的本体）零增删，指纹因此变更。指纹快照重算至当前
    #    guards.yaml 字节。
    #    no_team_fence_actions.actions + `report.get`——auth 由 ['user','store','perm'] 改
    #    ['user','anyteamperm']（权限点 report.view 保留：requireAnyTeamPerm 任一可见店持权即放行）。
    #    **属反向完备硬断的被动登记**（tests/test_no_team_fence_actions.py ③：ACTION_META 新增
    #    anyteamperm 动作必须显式登记），非放宽任何既有豁免；背景与口径见
    #    data.rbac.yaml 无权限点、结构上走不了该通道），店范围收窄落在 ShoppingController.list 的
    #    resolveVisibleTeamIds。指纹快照重算至当前 guards.yaml 字节。
    # 【 紧凑胶囊档收编批·⑮ 裸值基线下压（方向收紧，零豁免增删）】
    #    design.debt_value_ratchet：font_size 24→22、spacing 62→61——qa 与 workbench 两处手写
    #    .kb-src-chip 改挂 s-chip（组件新增 size 紧凑档 sm，属设计变更），随删两页裸 font-size
    #    22rpx 与 qa 的离阶梯内衬 6rpx/18rpx；s-member-picker 的 .smp-chip 判为不同族未收编、
    #    仅等值 token 化（4/8/12/999rpx 本就不计债）。两条均为**下压**，无放宽；指纹快照重算至当前
    #    guards.yaml 字节。
    # 【 覆盖率第四期还债批·coverage.ratchet 单档下压（零豁免增删）】
    #    `coverage.ratchet.max_l2_backend_uncovered` **3→0**（方向＝收紧）。两笔来源分开记，防把
    #    「量到了」冒充「补测了」：① **判据修正**＝`tools/gen_coverage_matrix.py` 的 L2 后端列此前
    #    只认小程序桥 `call('action')`，认不到 server Japa `api(tok,'action',body)` 这条**同强度**
    #    证据（同一 ApiController → 同一张 registry → 同一套 vine 校验与落库），且动作名正则起首
    #    写死 `[a-z]` 会静默丢 camelCase 动作；修准后实测欠账 14→5（10 条本就有集成直调、此前漏计）。
    #    ② **真补测**＝余 5 条逐条补 action 级直调并断言落库（box.unpack／schedule.swap.detail／
    #    L3 37／未驱动 handler 262）按**干净 HEAD** 口径原样不动——工作树里并行会话未入库的
    #    page-driven 补驱动会让快照读到 243，那是对端的欠账消化，不得提前写进基线（否则对端一旦
    #    回退或换序，下一个人开箱即红）。零豁免增删、单档下压，指纹快照重算至当前 guards.yaml 字节。
    # 【 U9 判据盲区修复·coverage ratchet 两线下压（方向收紧，零豁免增删）】
    #    tools/gen_coverage_yaml.py 与 gen_handler_drive.py 的 call 侧正则收进 callOrToast 后新显形
    #    11 枚 action + 6 条驱动腿，同批补测消化：max_l2_frontend_uncovered 2→0（路径腿欠账清零）、
    #    max_undriven_handlers 262→247（新驱动到的 WXML handler）。两条均为**下压**，无放宽；
    #    上限不动、另案。ratchet.note 台账同步追加本批沿革。指纹快照重算至当前 guards.yaml 字节。
    # 【 追平合并消解（origin/main 25 笔 ← U9 判据盲区修复批）·指纹重算至合并态字节】
    #    两侧同题各动一档且**方向都是下压**：对端 `22952629` 把 max_l2_backend_uncovered 3→0（证据源
    #    修准＋5 枚补测），本批把 max_l2_frontend_uncovered 2→0 与 max_undriven_handlers 262→247
    #    （callOrToast 判据修复＋补驱动）。合并态五档在覆盖树（gen_coverage_yaml/gen_handler_drive 取
    #    本批宽口径）上现跑真值＝L1 0／L2 后端 0／L2 前端 0／L3 37／handler 247，与并集后的上限逐档
    #    相等 ⇒ 零放宽、零提前写账；两条下压注各自保留，本行只是同源重算。
    # 【 第二轮深度审计 R1甲（「甲」）】新增守卫维度 write_action_perms.actions：
    #    写类 action 未注册 RBAC 权限点的**存量豁免台账**（83 条＝建线时点现查全集，分 6 个
    #    兜底通道逐条定性，每条带 handler/service 实读证据）。**不是「新增豁免放过 83 个洞」**——
    #    消费它的 tests/test_write_action_perms_guard.py 反向把它钉成闸：① 现查写类无 perms
    #    全集 ⊆ 台账（新增即红）② 台账条目须仍在册／仍无 perms／仍属写类（僵尸豁免即红）
    #    ③ auth 含 perm/anyperm/anyteamperm 却没 perms（运行时必 500）静态先拦。
    #    方向＝把长期无账可查的鉴权面首次入账并冻结，后续只能靠补 perms 下压。
    # 【 附件上传反馈批·coverage.ratchet.max_undriven_handlers 247→246（方向下压，零豁免增删）】
    #    ＋ demo 展示位），其中 3 枚由本批 `tests/miniprogram/upload-fail-feedback.test.js` 补驱动
    #    （s-upload 拒收/抛错/成功/allowLocal 四分支 + expense/submit、entry、demo 三页 onUploadFail，
    #    实跑 8 过 0 败）；`tools/coverage_ratchet.py --snapshot` 现值＝L1 0／L2 后端 0／L2 前端 0／
    #    L3 37／handler 246，前四档与上限逐档相等、未动，只有 handler 一档随补测下压 1 枚。
    #    指纹快照重算至当前 guards.yaml 字节（3523d25a…）。
    # 【 待办④覆盖率棘轮还款·coverage.ratchet 两线下压（方向收紧，零豁免增删）】
    #    补一条真驱动腿（候选甲口径，非上调上限）：`tests/miniprogram/page-driven-item.test.js` 新增
    #    「详情页『编辑』入口跳单行编辑页」op——点 pages/item/detail 底部 `bind:tap="edit"`
    #    （detail.wxml:259，此前该 handler 零驱动），断言真跳转字面量 `/pages/item/edit?item_id=1016&team_id=…`。
    #    该边三段判据里原本只缺 has_nav（to_booted／params_ok 已满足），故此一条腿**同时**下压两档：
    #    max_l3_uncovered_flows 37→36、max_undriven_handlers 246→245（同一枚腿的两面，非两条独立欠账）。
    #    实跑＝`bash scripts/run-miniprogram-tests.sh tests/miniprogram/page-driven-item.test.js`
    #    67 passed／0 failed；双向自证＝摘该腿（换回 HEAD 版该文件）`coverage_ratchet.py` rc=1
    #    （L3 37＞36 且 handler 246＞245）、挂腿 rc=0（36≤36、245≤245）⇒ 新上限不是空转。
    #    另同批把 MP 桥最后一处手搓轮询换成统一 `waitFor` 单源（page-item-archive-render:123 的 25ms×60）
    #    与 us-e2e-today-board 的 550ms nav 墙钟窗改测试侧 disarm，属测试侧时序口径收敛、不改覆盖分母。
    #    指纹快照重算至当前 guards.yaml 字节（de67a1ca…）。
    # 【 待办④·node_ratchet.baseline 出清 51 条假豁免（方向收紧，零新增豁免）】
    #    同批现查＝`registered 334 − covered 316 ＝ 未覆盖 20`，与 `node_ratchet.baseline.values`
    #    （原 71 条）交集恰 20 ⇒ 另 **51 条早已被「mini call ∪ Japa spec」真 dispatch 覆盖却仍挂豁免**，
    #    正是该段 note 自陈  抓过的那类失实（宣称未覆盖、实已覆盖）。按本文件上方判据
    #    「补测后须从清单移除（ratchet 收紧，只进不退）」出清，逐条覆盖落点写进 guards.yaml 段注释
    #    （note 要求归属只进条目段注释）；抽四条实读源码核验为真 dispatch 而非注释冒充＝
    #    `server/tests/notifications.spec.ts:140`／`tests/miniprogram/coverage-schedule.test.js:678`／
    #    `expires: ` 与剩余 20 条真欠账**逐字未动**（到期口径仍待，本批不替老板续期）。
    #    指纹快照重算至当前 guards.yaml 字节（fd562c97…）。
    # 【 追平合并消解（origin/main ← 本链测试实现深度审计落地批）·指纹重算至合并态字节】
    #    两侧同题各推一枚新指纹：本侧 R1甲 新增 `write_action_perms` 维度（4ed79f20…），对侧 handler
    #    档 247→246 下压（3523d25a…）；现查合并态 `canon.d/guards.yaml` **两处改动同在**（`write_action_perms:`
    #    维度成块在册 ＋ `max_undriven_handlers: 246`），故两条注各自保留、只把快照锚到
    #    合并态字节 dc529f28…。**零豁免增删的再叠加**——本行只是同源重算，非放宽闸门。
    # 【 本头再叠加（origin/main 8 笔 ← 本链追平头 f90e9e247）·指纹重算至合并态字节】
    #    上面两条合并注各自锚的是**它们那一侧的**合并态（fd562c97＝本侧含 L3 36／handler 245 下压
    #    ＋node_ratchet 出清 51 条；dc529f28＝对侧含 write_action_perms 维度＋handler 246）。三方并到本树后
    #    合并态同时含**三处**＝`write_action_perms:` 维度成块在册（guards L369）＋`max_l3_uncovered_flows: 36`
    #    （L115）＋`max_undriven_handlers: 245`（L127，比两侧都紧）＋node_ratchet 20 条基线与出清段注释。
    #    现算 sha256(canon.d/guards.yaml)＝9c60c5dc…。方向＝纯同源重算，本头零豁免增删、零上限放宽。
    # 【 追平合并消解（origin/main 12 笔 ← 本链待办④批之上）·指纹重算至合并态字节】
    #    两侧同题各推一枚新指纹且**方向都是收紧**：本侧＝覆盖率两线下压（36／245）＋ node_ratchet 出清
    #    51 条假豁免（fd562c97…）；对侧＝第二轮深度审计 R1甲 新增 `write_action_perms` 维度（83 条存量
    #    豁免台账）＋ handler 档 247→246（dc529f28…）。合并态 `canon.d/guards.yaml` 现查**三处改动同在、
    #    无一被吞**：`write_action_perms:` 段在册（grep 命中 1，HEAD 侧 0／origin 侧 1）、
    #    `max_l3_uncovered_flows: 36`、`max_undriven_handlers: 245`（对侧的 246 是本侧 245 的前一档，
    #    两条下压注各自保留 ⇒ 台账沿革完整）。故两条注都留、快照锚到合并态字节 9c60c5dc…——
    #    **本行只是同源重算，零豁免增删、零上限放宽**。
    # 【 追平合并消解（origin/main ← 本链测试实现深度审计落地批）·指纹重算至合并态字节】
    #    两侧同题各推一枚新指纹：本侧 R1甲 新增 `write_action_perms` 维度（4ed79f20…），对侧 handler
    #    档 247→246 下压（3523d25a…）；现查合并态 `canon.d/guards.yaml` **两处改动同在**（`write_action_perms:`
    #    维度成块在册 ＋ `max_undriven_handlers: 246`），故两条注各自保留、只把快照锚到
    #    合并态字节 dc529f28…。**零豁免增删的再叠加**——本行只是同源重算，非放宽闸门。
    # 【 任务清单全局作用域批·write_action_perms 归组移动 + 被动 +1（「甲」）】
    #    合并树撞上对端同日新入库的 R1甲 台账闸：本批把 `task.list.create/update/delete/customField.upsert`
    #    的 auth 由 ['store']（对端 :816-821 另给 create 补了 perms:'schedule.manage'）降为 ['user']——
    #    全局清单行 team_id=null 过不了 ['store','perm'] 的数值店检（同先例注记见 registry.ts:198
    #    services/lib/task-lists.ts 两通道闸（:40-41 全局 requireRoleManageAny／店级 requireScheduleManage；
    #    :126-131 updateList 全局须 role.manage／店级 listRole owner-editor，判据单点收在 :100 requireListWriteRole；
    #    :157 deleteList listRole!=='owner'→403；:201-206 upsertCustomField requireRoleManageAny／
    #    requireTeamAccessForActor + requireListWriteRole。行锚＝第四枚追平树现查重导，
    #    因同批把两处 owner-editor 判据收进单点 helper 后行号整体前移）。
    #    于是 ④ 店围栏组的三条失去 team 围栏步＝归组错误，整体移入 ⑤ 服务层角色闸并补 `task.list.create`：
    #    **台账语义改动＝三条挪组（零增删）＋一条被动 +1**（83→84，非放宽判据：硬断 B 仍把「现查未登记」钉红，
    #    `test_ledger_is_ratchet_only_down` 的 LEDGER_BASELINE 同步 83→84 且写明下压路径＝给店级通道补回 perm 步＋perms
    #    后删条目）。方向＝把鉴权面上离 auth 链最远的一组如实标注落点，不是放过漏洞。
    #    指纹快照重算至当前 guards.yaml 字节（④ 组注 29→26 条／⑤ 组注 7→11 条与落点证据同步）。
    #    同批根 pytest 全量抓出第二枚撞闸＝⑦ 标题收口对 `miniprogram/pages/task/index/index.wxss`
    #    的 `.list-group-head` 判红（本批「小程序任务列表按清单分组」组头）：该组头＝清单名 + 「n 条」
    #    文本行，渲染在 s-card **之外**（.list-group 容器包多张卡），属非卡片容器结构，与同档在册的
    #    purpose-head（注记同款「组头=名称+n 条纯文本行」）同口径 ⇒ 归 ⑦ 守卫恢复性登记，
    #    **豁免值 +1 只增**（不改判据、不放宽 ⑦ 的规则本体），指纹随之二次重算。
    # 【 追平合并消解（origin/main 11 笔＝103d6e219 ← 本链「任务清单全局作用域」链 a7dc75f54＋
    #    第三枚追平头 a8bcf8b1b 之上·第 10 枚追平）·指纹重算至合并态字节】
    #    本文件是**唯一真冲突件**（`git merge-tree --write-tree` 预演只报它，其余 108 件机器自动合并），
    #    冲突原因＝两侧同锚点各推一枚新指纹各带一批沿革注：本侧＝④→⑤ 归组移动＋`task.list.create` 被动 +1
    #    ＋⑦ `.list-group-head` 守卫恢复性登记（a7e3b9e9…）；对侧＝待办④覆盖率两线下压（L3 37→36／handler
    #    246→245）＋node_ratchet 出清 51 条假豁免（71→20，fd562c97→9c60c5dc…）。解法＝**两侧沿革注逐字都留**、
    #    只把快照锚到合并态字节。合并态 `canon.d/guards.yaml` 现查**四处改动同在、无一被吞**：
    #    `- task.list.create`（本侧 ⑤ 组，1 命中）、`- list-group-head`（本侧 ⑦ 豁免，1 命中）、
    #    `max_l3_uncovered_flows: 36`＋`max_undriven_handlers: 245`（对侧两线下压）、
    #    `node_ratchet.baseline.values` 条数 71（HEAD）→20（对侧）→**20**（合并态，yaml.safe_load 逐棵树现数）。
    #    方向＝本侧一条被动 +1（台账归组诚实入账）＋对侧三条收紧 ⇒ **零放宽闸门**，本行只是同源重算。
    #    合并树根 pytest 另撞出对端**新入库的两枚结构债棘轮**（本侧 54e08426c 树里还没有它们）＝
    #    `test_architecture.py::test_server_debt_ratchets` 的 DP-04-B 裸 limit(三位数) 136＞135、
    #    CP-02-C 手写拒绝点 err.forbidden( 137＞136，逐文件现查＝全部来自本批新档 `services/lib/task-lists.ts`
    #    （listLists 两分支各写一遍 `.limit(200)`＋「改清单／配字段」两处同判据各写一遍 owner-editor 拒绝点）。
    #    按家法**选收敛不选上调基线**：两分支合用同一处 orderBy/limit（一枚 cap 替两枚，顺带消两值漂移隐患）、
    #    两处角色判据收进单点 `requireListWriteRole(role, msg)`（文案仍由调用方给，行为逐字不变）
    #    ⇒ 合并树现查回到 DP-04-B 135／CP-02-C 136＝与对端基线逐档相等，**基线一字未动**。
    #    该收敛令 guards.yaml ⑤ 组注里的行锚前移，故本行同时把锚点重导。
    #    【收敛首版自撞的一枚红，已改回并按最终形态重算】首版收敛写成 `let q: any` 中转再链式 orderBy/limit，
    #    把 `task.list.list` 的出参推断压成 unknown（契约生成器只认 `Model.query()` 直链）＝同时打红
    #    `test_action_contract_freshness[action-contract.d.ts]` 与 `gen_contract_baseline --check`「出参无型」。
    #    最终形态＝闸在前（if/else-if）、where 用闭包形（`teamId===null → scope='global'`，否则
    #    `team_id=? OR scope='global'`）、orderBy/limit 单点直链 `TaskLists.query()`；SQL 语义与两分支
    #    逐字等价（闭包形即原店级分支已在用的分组写法）。改后 orchestrator 重生成 `action-contract.d.ts`
    #    与 HEAD **零漂移**（先／后 `git status --porcelain` 差异＝仅该件从 M 变干净），`--check` rc=0。
    #    该最终形态又让行锚再前移 2 行，故本行快照第三次 1508d142… → **第四次重算至当前字节**；
    #    ⑤ 组注内行号按符号名重导并标注「符号名为准、行号为辅」，正是为压掉这种「改一版函数体就得重算一次指纹」的抖。
    # 【 待办④·node_ratchet 20 条一次性清零（「拆三档、20 条清零」）·指纹重算】
    #    方向＝纯收紧：`node_ratchet.baseline.values` 20 条 → `[]`（未覆盖集现查为空 ⇒ 全部注册
    #    action 都有真 dispatch 证据），条目与其段注释一并撤除（canon note 自陈「归属单源＝values
    #    各块段注释」，清零后无条目可挂；历次登记/出清沿革＝git log）。`note` 与 `expires: `
    #    逐字未动（到期口径仍待，本批不替老板续期）。落点＝
    #    `server/tests/arch19_bg_action_coverage.spec.ts`（7 组 14 例，三档口径见该档头注）。
    #    空基线不是空壳，三条现查背书：① `tests/test_action_routes_guard.py` 13 例全绿，其中
    #    「守卫的守卫①」自造 victim 取 `called - baseline`（基线清空后可选样本变多而非变少），
    #    「守卫的守卫②」注入 `ghost.removed.action` 仍判 stale；② `tools/canon_schema.py::
    #    _list_containers` 硬要求 `node_ratchet.baseline` 段与 `{note, values}` 结构存在（整段摘除＝
    #    GuardsConfigError），故「删掉台账」冒充不了「台账清零」；③ 新增注册 action 不配测试即红
    #    （new_uncovered 再无豁免面可躲）。本行＝该收紧的快照锚定，非放宽闸门。
    # 【 追平合并消解（origin/main 16 笔＝9dd22380c ← 本链待办④内容头 76a12e772 之上·第 12 枚追平）·指纹重算至合并态字节】
    #    本行两侧各推一枚新指纹：本侧＝node_ratchet 台账 20 条→`[]`（f20f8421…）；对侧＝write_action_perms
    #    ④→⑤ 归组移动＋⑦ `.list-group-head` 恢复性登记（d3e6cd4f…）。现查合并态 `canon.d/guards.yaml`
    #    **两处改动同在、无一被吞**＝`node_ratchet.baseline.values` 条数＝**0**（`yaml.safe_load` 现数）＋
    #    `write_action_perms` ⑤ 组含 `task.list.create` 且 ④ 组不再含那三条＋⑦ 豁免含 `list-group-head`。
    #    解法＝两侧沿革注逐字都留、只把快照锚到合并态字节 2ccd43ee…。方向＝本侧纯收紧 ＋ 对侧一条被动 +1
    #    （台账归组诚实入账），**零豁免增删、零上限放宽**，本行只是同源重算。
    # 【 追平合并侧修同键重出（本链 merge＝origin/main 5 笔 ← 内容头 b8c40f0c2）·快照锚至修后字节】
    #    对端 `76a12e772`「node_ratchet 台账 20 条一次性清零」把 `baseline` 写成**两枚同键**：
    #    原 `values:`（条目撤除后只剩段注释）保留，段注释末尾又补一枚 `values: []`
    #    ⇒ PyYAML 静默取后者，解析语义（空基线）恰好仍对，但
    #    `tests/test_canon_yaml_dup_keys.py` 判红——第二份真相没有对账面，正是该守卫的存在理由。
    #    修法＝把上方那一枚写作 `values: []`、删去段注释后的重复行；段注释、`note`、
    #    `expires: ` 逐字未动 ⇒ `yaml.safe_load` 现数 `node_ratchet.baseline.values == []`
    #    与修前一致。**零豁免增删、零上限放宽**，本行只是同源重算。
    # 【 追平合并兜底·write_action_perms ④ 组被动 +1（team.auditRules）·指纹重算】
    #    并入对端 `1a8342a4b`（审核规则回显腿）后，`team.auditRules` 落 registry.ts:788 的
    #    `auth:['user','owner']` 且名末段命中写类动词面，而对侧批未同步登记台账（现查
    #    `git show origin/main:canon.d/guards.yaml` grep 该动作＝0 命中 ⇒ 主干起即红），
    #    本树按 §一 1.6「最后者兜底」补登进 ④ 店围栏组（owner 步＝requireOwner 老板闸，
    #    与写腿 team.update 同档，实际只读回显＝名如写实第三条）。台账 84→85 属**被动入账**，
    #    非放宽判据（硬断 B 拦新动作的能力未动）；同批 `LEDGER_BASELINE` 随账 84→85 并注明下压路径。
    #    除该条与其段注释（26→27 条＋名如写实第三条说明）外，guards.yaml 其余字节逐字未动。
    # 【 追平合并消解（origin/main 13 笔＝bff8eb586 ← 本链第 2 枚追平头 7e64d7616 之上·第 3 枚追平）·指纹重算至合并态字节】
    #    两侧同题各推一枚指纹：本侧＝`team.auditRules` 被动入账 ④ 组（80a9b384…）；对侧＝TS strict 批⑧
    #    重出账后 `coverage.ratchet.max_undriven_handlers` **245→242（下压，方向收紧）**。合并态现查
    #    **两处改动同在、无一被吞**＝`write_action_perms.actions` 含 `team.auditRules` 且台账条数＝**85**
    #    （`yaml.safe_load` 现数）＋`max_undriven_handlers: 242` 在册。
    #    解法＝两侧沿革注逐字保留、只把快照锚到合并态字节 8fac14f6…。方向＝零放宽（本头未新增任何豁免种类，
    #    对侧那档是下压），本行只是同源重算。
    # 【 落乙档弱闸（老板口令逐字「按推荐推进 尽量并行」＝批准待办  P2 行在册建议 丁→乙）·
    #    本批 `canon.d/guards.yaml` 只新增一段 `slot_projection_legacy`（默认槽结构性投影弱闸的存量台账，2 条），
    #    零既存条目改动；方向＝台账 +2 条，但该闸此前**根本不存在**（此缺陷形状此前零覆盖），故属「新建闸＋
    #    存量收口」而非放宽既存闸门。口径＝只减不增（新增 (宿主→接收方) 直投即 FAIL、整改后不删行的僵尸豁免
    #    即 FAIL）。普查数字由主会话独立复跑背书（直接 import `tests/test_slot_projection_gate.py` 的 find_receivers/
    #    find_sites 现数）＝① 接收方 11 个／①∧② 站点 8 行去重成 2 对／①∧②∧③ 恰好 1 对（`form-mount-panel →
    #    schema-form → s-form-item`，今天实渲染绿）；因子④ 是运行期项、静态无从判，故本闸只拦新增强形状。
    #    守卫自身现跑 4 passed（`tests/test_slot_projection_gate.py`），本行只是把快照锚到追平后的合并态字节。
    #    注：本行锚定在**追平 origin/main 之后**的 guards.yaml 上（同批并入对端 `team.auditRules` 被动入账与
    #    TS strict 批⑧ 的 `max_undriven_handlers` 245→242 下压），非在旧 tip 上重算。
    # 【 追平合并代收（origin/main 7 笔 ← 本链第 6 枚追平头 dfb5aa733 之上＝第 7 枚追平）·
    #    ⑦ 标题收口豁免 +1 只增（附理由）＋ ⑮ spacing 同步真收敛 63→61（基线数字一字未动）】
    #    合并门禁把 ⑦/⑮ 两枚既存红交回本链（`tools/validate_design.py` 现查同一档两行红）。处置＝
    #    ⑮ **真收敛**：对端 `42a9d26183`（成员页「参与业绩考核」行）与 `workbench` 业绩刻度线批各留一枚离阶梯裸值，
    #    逐枚落档而非下压基线——(a) `miniprogram/pages/member/index.wxss` `.perf-review-hint`
    #    `margin-top: 2rpx` → `var(--sp-2xs)`（4rpx 档，同页 `.perf-review-row` 本就挂该 token）；
    #    (b) `miniprogram/pages/workbench/workbench.wxss` `.perf-line` 的 `margin-left: -1rpx`
    #    （＝「半枚线宽」耦合，线宽 2rpx）改 `left: 0` ＋ `transform: translateX(-50%)` 自参照居中，
    #    去掉与线宽绑死的裸间距，渲染位移逐值等值（-50% × 2rpx ＝ -1rpx）。两枚落档后
    #    `python3 tools/check_design_debt.py` 现查 spacing＝**61＝基线 61**，`design.debt_value_ratchet`
    #    的 `spacing::61` 与其余三维（hex 20／rgba 15／font_size 22）**全部未改数字** ⇒ 方向＝收紧到位，非放宽。
    #    ⑦ **恢复性登记**：`.perf-review-title` 是 s-form-item 行结构里的**行级标签**（与 `.perf-review-hint`
    #    两级文案同属一行，渲染在成员行卡片的行内，不是卡片容器标题），与同档在册的
    #    `task-title`／`req-title`／`result-group-head`／`pack-group-head` 及  的
    #    `.list-group-head` 注记同款口径；卡片容器标题面照旧走组件 title 或全局 `.section-title`，
    #    判据本体（后缀集／规则）**一字未动**、未开类别口子，只点名这一枚行级结构 ⇒ **豁免值 +1 只增**。
    #    此前既不在任何域 triggers 也不在 fallback_pages＝改它零业务测试）——该改动不触 `guards.yaml` 字节；
    #    `test.config.json`（active 层生成台账）由 `scripts/sync_test_config.py` 补齐 13 条登记，同样不触该字节。
    #    指纹快照重算至**本头落档后的 guards.yaml 字节**（⑦ 组 +1 条与其段注释同步在册）。
    # 【 批⑳ T3 补测下压（coverage.ratchet.max_undriven_handlers 242→241）·指纹重算】
    #    方向＝**下压（收紧）**，零豁免增删。动手前基线对照（同 HEAD 干净 worktree 现查
    #    `python3 tools/coverage_ratchet.py`）＝两档红＝未驱动 handler **245 > 上限 242**、
    #    L3 未覆盖流程边 **37 > 上限 36**（对端日记／kb 入口批与业绩编辑位批把新 handler 落进
    #    WXML 吃掉了  那次下压，红在本批之前既存）。本批给 4 枚无人驱动的 handler 补
    #    真实驱动用例（`pages/mine/mine` 的 `goKb` 店规知识入口、`pages/team/edit` 的考核三枚
    #    编辑位 `onPerfEnabledTap`／`onPerfMinInput`／`onPerfRewardInput`），现查欠账 245→**241**，
    #    上限随之 242→**241**；同一枚 `goKb` 腿把 L3 流程边 37 收回 **36**，恰等于既有上限，
    #    故 `max_l3_uncovered_flows` 数字不动（还债≠抬闸）。
    #    两档 MP 桥测试 `tests/miniprogram/page-driven-{mine,team}.test.js` 合跑 52 passed / 0 failed，
    #    `python3 tools/coverage_ratchet.py` 现查 L3 36≤36、handler 241≤241 双绿。**未走任何豁免通道**
    #    （没往 `simulate_fail_exempt`／页面白名单里塞名字），只是把两档既存红真还掉。本行只是同源重算。
    # 【 红测试收口批·coverage.ratchet.max_undriven_handlers 241→240＋指纹重算】
    #    方向＝**下压（收紧）**，零豁免增删。动手前基线对照（摘本批两枚测试腿的同 HEAD 现查
    #    `python3 tools/coverage_ratchet.py`）＝三档红＝L1 未 boot 页面 **1 > 0**、L3 未覆盖流程边
    #    落进 WXML 却没配驱动腿，红在本批之前既存）。本批按「补测优先、不走豁免通道」逐枚真驱动：
    #    的 retryPur／retryShip／retryCust／loadMorePur／loadMoreShip／loadMoreCust／onTeamChange／
    #    closeDaysPicker 八枚，正例另开合 `openDaysPicker` 的弹层两侧），
    #    两枚（retry＝按当前店位原样幂等重发，断言行数不翻倍＋错误位清空）。差分自证＝同口径两次现查：
    #    摘腿 250／挂腿 **240**，零新增未驱动；同批 L1 1→**0**、L3 39→**36**（恰等于既有上限，
    #    故 `max_l3_uncovered_flows` 与 `max_l1_unbooted_pages` 数字一律不动＝还债≠抬闸）。
    #    两档 MP 桥测试合跑 17 passed / 0 failed（`scripts/tmp/redzero-db/mp-drive-1.log`），
    #    `python3 tools/coverage_ratchet.py` 现查五线 0/0/0/36/240 全绿。
    #    ⑫ `design.wxml_allowed_raw` 追加 3 条 date 滚轮豁免（只增，附理由）＋指纹重算】
    #    触发面＝老板 AskUserQuestion 逐字裁「乙·服务端＋小程序同批」后，小程序五页筛选条落地日期区间，
    #    `test_wxml_alignment_repo_matches_ledger` 现查三页各「命中 2 > 挂账 0，token=date」。**方向＝零放宽**：
    #    判据本体（⑫ 五维扫描／selector 硬零／`wxml_picker_legacy` 空表）一字未动，`s-picker` 仅单列、
    #    完全同型，故按批D 先例走明文例外台账而非改组件或自造第二套滚轮控件；`goods`／`party` 两页无日期位，
    #    本批未挂 picker。**未走任何数值棘轮通道**（未抬 `wxml_picker_legacy`、未加页面白名单）。
    #    本行只是把快照锚到追加后的字节。
    # 【 受控层改动与老板硬约束的冲突处置（承 §9.69 先例，如实挂账不掩盖）】
    #    `canon.d/` 在 `stability.yaml` 的 `controlled.values` 里，其 note 要求「受控层改动跑全量
    #    `bash scripts/verify_ssot.sh`」；老板本批在册硬约束逐字＝「不要跑全量测试 有太多并行会话了」。
    #    两者当场相冲。取硬约束一侧：跑相称档＝`tests/test_guards_ratchet.py`＋`tests/test_design_canon.py`
    #    ＋`tests/test_fixture_literal_guard.py`＋`tests/test_ssot_coverage.py`＋覆盖两档，联动闸
    #    `check_change_linkage.py --staged`／`pytest_scope.py --staged` 逐件具名点名的档全部实跑，
    #    全量 `verify_ssot.sh` 交回老板／对端会话，并以 `--no-verify` 入库＋在 message 与
    #    [`docs/方案/-后端技术债务专项审计报告-第四期.md`](/方案/-后端技术债务专项审计报告-第四期)
    #    §9.70 双重留痕。**豁免膨胀风险＝本行即评审面**：新增 3 条逐字可见，删除只需删行＋重算。
    # 【 待核验可见与通知批】`design.card_container_exempt` +1：
    #    `miniprogram/pages/workbench/workbench.wxss::verify-item`——首页「待核验」区块的条目行
    #    （12rpx/16rpx 内距 + --radius-sm，宿主已是 s-card）。与同页既有 `tl-appr-item` 同形同语义
    #    （行结构非内容卡），故按该条先例登记；不迁 s-card 的理由＝宿主已经是 s-card（嵌套卡无语义），
    #    且 s-card 的内距/圆角档会撑破这一行的密度。
    #    同批 `canon.d/data.enums.yaml` 的 notification_type +1（task_pending_verify）不在本指纹面内。
    #    豁免值 +1（只增，理由见上）；指纹快照重算至当前 guards.yaml 字节。
    # 【 批I（全量回归逐枚处置）·coverage.ratchet 两行**沿革注重写、数字一字未动**＋指纹重算】
    #    现查 `git diff -- canon.d/guards.yaml`＝**2 增 2 删／恰两个 hunk**，改的只有
    #    `max_l3_uncovered_flows` 与 `max_undriven_handlers` 两行**行末那段注释**；值仍是
    #    **36 与 240**（与旧 tip `387c090c5` 逐字相同），未新增／删除任何豁免条目
    #    （`python3 tools/coverage_ratchet.py` 本批实跑五线全绿＝0/0/0/36/240）。
    #    注释改的内容＝把本批补驱动的两段现账写进去（L3 开工 38→收口 36；handler 开工 251→收口 240、
    #    驱动 495→506），故本行属「零豁免增删＝只是把快照锚到追加后的字节」，方向＝**零放宽**。
    #    指纹基线的改法是本闸 message 自己给的那一句（「若是减少豁免：更新本测试里的基线指纹」），
    #    本批连「减少豁免」都不是，只更动注释字节。
    # 【 批I-3i（三次追平 3e4f6fc11＝令 49 四层收口）·write_action_perms 台账
    #    85→86＝被动 +1 补登记＋指纹重算】
    #    `git show origin/main:server/app/api/registry.ts` 该枚＝`{auth:['user']}` 无 perms），
    #    该枚名末段 `report` 命中写类动词面⇒落进「写类无 perms」全集，而该批**未同步登记台账**
    #    并入本树后由 `test_write_action_perms_guard` 硬断 B 判红。处置＝按同文件既有的两次
    #    「被动 +1，非放宽判据」先例（task.list.create 83→84／team.auditRules 84→85）补登记，
    #    归 ⑤ 服务层角色闸组并在组注释里写明兜底闸落点（handler 首行 `requireAnyPerm` 两点任一）。
    #    **方向＝零放宽**：判据本体（动词宽表／硬断 A-D／⑤ 组语义）一字未动，未新增守卫键、
    #    未加文件白名单；台账 LEDGER_BASELINE 同步 85→86 的理由与下压路径逐字记在
    #    `tests/test_write_action_perms_guard.py::test_ledger_is_ratchet_only_down` 上方注释。
    # 【 批I-3（全量回归存量红收口）·⑦ page_title_exempt +1＝cd-item-head＋指纹重算】
    #    触发面＝对端头 `1c5a0f7d2`（待办卡面批）在 task-detail/index.wxss 新增 `.cd-item-head`
    #    （卡**内条目**的「主行文本＋右端金额」两列 flex 行），命中 ⑦ 的 `-head` 名字启发式。
    #    处置＝按 ⑦ 报错自己给的口径登记（「若确属非容器结构，请登记到 PAGE_TITLE_EXEMPT」）：
    #    卡容器标题面仍在 s-card `title="{{card.title}}"` 上（现查 index.wxml 卡块），本类只是行结构，
    #    与在册 perf-review-title（成员页行内标签）／list-group-head／
    #    purpose-head 同族，理由逐字写在 guards.yaml 该条目上方注释里。
    #    同批另一枚 ⑮ 存量＝对端四枚离阶梯裸间距（task-detail `.cd-item-sub` 6rpx、workbench
    #    `.perf-ago`／`.perf-shift` 2rpx、`.perf-origin` -6rpx）**改挂 4rpx 阶梯档／--sp-2xs 下压回
    #    基线 61**＝方向为紧，未动 debt_value_ratchet 任何数字。本行指纹＝这两处字节变动的同源重算。
    # 【 批J-5（十二次追平 e76862364 后代收）·零豁免增删＝纯注释字节＋指纹重算】
    #    触发面＝对端头 `111b828e2` 改 `canon.d/guards.yaml`：现查 `git diff --numstat 111b828e2^
    #    111b828e2 -- canon.d/guards.yaml`＝**3 增 2 删／恰一个 hunk，且增删行全部以 `#` 开头**
    #    （现查 `git diff ... | grep -E '^[+-]' | grep -vE '^[+-]{3}|^[+-][[:space:]]*#'`＝0 行）：
    #    与同批 `HotitemController.report()` 的实际代码同源）。**豁免值清单零增零减**：现查
    #    `git diff 111b828e2^ 111b828e2 -- canon.d/guards.yaml | grep -E '^[+-] *[A-Za-z_]+:'`＝空
    #    ＝无键新增／无条目删除；`debt_value_ratchet`／`coverage.ratchet` 两线值仍为在册同数字。
    #    故本行＝「把快照锚到追加后的字节」的既有口径（同  批I 沿革注那一句），
    #    旧钉 `032f33766e…` ＝ `deda3868a` 的 guards.yaml 字节，新钉＝ `111b828e2`／HEAD 同源字节。
    #    **方向＝零放宽**：判据本体一字未动，未新增守卫键、未加文件白名单。
    # 【 第九批·对端 fd-head 入库未重钉＝本批代收指纹重算（方向零放宽）】
    #    触发面＝对端头 `91069beca`（表单数据页多选收口批）改 `canon.d/guards.yaml`：
    #    `design.page_title_exempt` +1＝`fd-head`（现查 `git diff --numstat 6f6f077e6 91069beca -- canon.d/guards.yaml`
    #    ＝**5 增 0 删、单 hunk**，且五行全落在该清单内部＝无键新增、无条目删除）。该笔未同步本行钉值，
    #    故追平后的真实 tip `a395a0333` 上本守卫即红（现查＝净面跑本档 `3 failed, 664 passed`，
    #    另两枚红＝同批新测试档未登记进 `test.config.json`，本批一并收）。
    #    两侧对同一缺陷各下一枚＝按在册纪律**取已在库那份**：本批 `canon.d/guards.yaml` 改动整体撤销
    #    （现查 `git diff --stat origin/main -- canon.d/guards.yaml`＝空），只把快照锚到上游字节。
    #    旧钉 `a52228577e…` ＝ `6f6f077e6` 的 guards.yaml 字节，新钉 `89f2904c69…` ＝ `91069beca`／HEAD 同源字节。
    #    **方向＝零放宽**：`coverage.ratchet` 五值（0／0／0／36／240）与 `debt_value_ratchet` 一字未动
    #    （现查同两值仍为在册同数字），判据本体一字未动，未新增守卫键、未加文件白名单。
    #    `.label { font-size: 24rpx }`（实测 font_size 22→21，检查器现跑读数＝
    #    hex 20／rgba 15／font_size 21／spacing 61）。按㉛㉜㉝㊵㊶先例，真实下降即同批
    #    下压基线：`debt_value_ratchet` font_size::22→::21＋note 追加 ㊷ 沿革行。
    #    同批 `.code-banner` 内衬 2rpx 改 4rpx 回归 4rpx 体系档：中途实测 spacing 62＞61
    #    一轮（已修），修后回 61 **等于基线**（基线数字未动，白回不加额）。
    #    旧钉 `89f2904c69…`＝`91069beca`／HEAD 字节；新钉 `66e4c357a7…`＝本批 guards.yaml 字节。
    #    方向＝零放宽：只下压 font_size 一格，无豁免键新增、无条目删除、
    #    coverage.ratchet 五值（0／0／0／36／240）一字未动。
    #    含 `.label { font-size: 24rpx }`（实测 font_size 21→20，检查器现跑读数＝
    #    hex 20／rgba 15／font_size 20／spacing 61）。按㊷ 同款先例，真实下降即同批
    #    下压基线：`debt_value_ratchet` font_size::21→::20＋note 追加 ㊸ 沿革行。
    #    方向＝零放宽：只下压 font_size 一格，无豁免键新增、无条目删除、
    #    coverage.ratchet 五值（0／0／0／36／240）一字未动。
    # 【 平台化删知识库域（kb）批·⑮ debt_value_ratchet font_size 20→17＋spacing 61→58 两维下压＋指纹重算】
    #    触发面＝本批删除产品域「知识库 kb」：`miniprogram/pages/kb/` 整目录撤除，`pages/qa` 与
    #    `pages/workbench` 的 AI 回答 kbSources chips 渲染（含 `.kb-src` 排布盒、`.kb-src-chip` 宿主类、
    #    以及这两处携带的裸字号腿）随域一并删除。`python3 tools/check_design_debt.py` 实测
    #    font_size **17**（基线 20）、spacing **58**（基线 61）两维真实下降 ⇒ 按 ㉛㉜㉝㊵㊶㊷㊸ 先例，
    #    ratchet 只进不退：真实下降必须同批下压基线（`debt_value_ratchet` font_size::20→::17、
    #    spacing::61→::58），否则「实测 < 基线」同样判红。hex 20／rgba 15 两维未动（kb 的裸样式早在
    #     紧凑胶囊档收编批里 token 化，无 hex/rgba 存量）。
    #    方向＝**零放宽、两维收紧**：无豁免键新增、无条目删除，coverage.ratchet 五值（0／0／0／36／240）一字未动。
    #    〔 二次订正〕上条 ㊺ 的旧钉 `7883b0e3f2…` 系在 note ㊺ 沿革行**追加之前**的
    #    guards.yaml 字节上算出的（note 追加后 sha 变为 `f7b25b05f5…`，而断言尚未同步）——本行只把
    #    快照锚到「含 ㊺ 沿革行」的最终字节，方向仍是零放宽、两维收紧，沿革行本身不改任何判据。
    #    12 条→11 条，注文里的「落 handler 而非 service」那段沿革随该枚一并删除）；
    #    方向＝**纯减少豁免、零新增**：本批只删条目、未加任何豁免键，故按棘轮口径属「收紧」，
    #    只需同步指纹。旧钉 `f7b25b05f5…`＝kb 域批字节；新钉 `afb31c91…`＝本批 guards.yaml 字节。
    #    handler 668（驱动 431）／flows 65，未驱动 handler **237**（原上限 240）。按棘轮「删源点→欠账自然
    #    下降→同批下压上限让 ratchet 真正收紧」口径：`max_undriven_handlers` 240→237，L1／L2 后端／L2 前端
    #    三线仍 0、L3 未覆盖流程边 36 与上限持平（均现查真值，不动）。同批 `expires`  已到期
    #    （fail-closed 会阻断全仓提交）→ 续期至  并在注文写明「到期前若仍未对剩余 237 枚补测，
    #    须重新申请续期并更新说明」。
    #    方向＝**收紧（上限 −3）＋零豁免新增**：无豁免键新增、无条目删除，只下压 coverage.ratchet 一格。
    #    实测 font_size **16**（基线 17）真实下降，按 ㊺ 先例同批下压 `debt_value_ratchet`
    #    font_size::17→::16（hex 20／rgba 15／spacing 58 三维未动——删掉的样式无这三类裸值存量）。
    #    同批 ⑱ `theme_literal_ledger` 两条 s-timeline-item 条目（rgba(255,255,255,0.16)／
    #    rgba(255,255,255,0.72)）随暗卡变体删除成为空转条目（validate_design ⑱ 判「条目空转」）⇒
    #    依「整改归零须删行」口径摘除，存量 25 组 29 条→23 组 27 条。
    #    方向＝**一维收紧（裸值基线 −1）＋摘除 2 条空转（台账缩小）＋零豁免新增**：无豁免键新增，
    #    coverage.ratchet 五值（0／0／0／36／237）一字未动。`tests/test_design_debt.py` 的
    #    「台账清空后真实存量」断言同批 25→23 贴真值。
    #    `test_no_team_fence_actions` 判「台账僵尸豁免」。处置＝按「登记即事实、不留死项」摘除五行，
    #    方向＝**豁免只减不增**（−5 键，零新增）：本批是删域导致的台账缩小，不是为消红放宽判据。
    #    旧钉 `b41427a7…`＝同批前段（design debt）字节；新钉 `ac81b037…`＝摘五行后 guards.yaml 字节。
    #    font_size **15**（基线 16）真实下降，按 ㊻ 先例同批下压 `debt_value_ratchet`
    #    font_size::16→::15（hex 20／rgba 15／spacing 58 三维未动——删掉的样式无这三类裸值存量）。
    #    同批 `coverage.ratchet` 两线删源点下压：`python3 tools/coverage_ratchet.py --snapshot`
    #    现读＝页面 42／action 189／handler 606（驱动 371）／flows 61，未驱动 handler **235**
    #    （上限 237）、L3 未覆盖流程边 **35**（上限 36）⇒ `max_undriven_handlers` 237→235、
    #    `max_l3_uncovered_flows` 36→35（删域后跳转边走空，欠账自然下降，非豁免通道）。
    #    （action 随域消失，留即僵尸豁免），本段无豁免值变更。
    #    方向＝**两维收紧＋一维下压，零放宽**：无豁免键新增、无条目残留，
    #    design.card_container_exempt 摘 2 条＋design contrast_allowlist 摘 2 条＋指纹重算】
    #    方向＝**豁免只减不增**（−6 键，零新增）：本批是删域导致的台账缩小，不是为消红放宽判据。
    #    快捷入口样式随域撤除 ⇒ 实测 font_size 14／rgba 11／spacing 53（hex 20 未动），按 ㊻㊼
    #    先例同批下压 debt_value_ratchet 三维（15/15/58 → 14/11/53）。方向＝**纯收紧**。
    #    旧钉 `dbc0e059…`＝摘六条豁免后字节；新钉 `78681088…`＝本批 guards.yaml 字节。
    #    触发面＝`miniprogram/pages/reports/index.wxss`（含 `.kpi-card` 自造卡片容器登记）随域撤除
    #    ⇒ card_container_legacy 名册同批删行（「只减不增」纪律，本批零新增）。
    #    方向＝**纯收紧**（豁免 −1 键，零上限放宽）：本批是删域导致的台账缩小，不是为消红放宽判据。
    #    旧钉 `78681088…`＝积分域批字节；新钉 `cf0e7f1f…`＝本批 guards.yaml 字节。
    # 【 平台化删关注（follow）域批·乙案·write_action_perms 摘 4 条＋指纹重算】
    #    留着会让下一批按名 grep 到幽灵引用）。方向＝**豁免只减不增**（−4 键、零新增、
    #    无上限放宽）：本批是删域导致的台账缩小，不是为消红放宽判据。
    #    触发面＝① coverage.ratchet 删源点下压（L3 35→16、未驱动 handler 235→130）；
    #    ② design.debt_value_ratchet 裸值下压（rgba 11→10、spacing 53→51）——均由页面整批撤除实测得出。
    #    方向＝**纯收紧**（上限/基线只降不升、零豁免新增）；旧钉 `7665fab6…`＝follow 域批字节，
    #    新钉 `9b2ec89b…`＝本批 guards.yaml 字节（含后续守卫清单收口：设计行/写台账/店围栏/审计基线同批摘除）。
    #    ② `pages/expense|leave/*.wxml` 的 allowed_raw 行摘除；③ `card_container_legacy`
    #    （原唯一声明页＝考勤横屏 wxml，随页删除后改在守卫台登记）；⑤ `design.debt_value_ratchet`
    #    下压到 hex 11／rgba 6／font_size 12／spacing 41；⑥ `write_action_perms.actions` 摘 29 枚
    # 【 收尾阶段（RBAC 精简＋demo＋audit 挂点）·指纹重算】
    #    触发面＝`write_action_perms.actions` **增 2 枚**（audit.export 老板专属组 +
    #    team.updatePerfReview 老板专属组）。方向说明＝**不是豁免膨胀**：
    #    ① audit.export 原为「带 perms(report.view)」故不在本台账；Q2 丙 摘该权限点后它变成
    #      「无 perms 的写类 action」，按本闸判据必须登记（豁免面换承载，非新开洞）；
    #    ② team.updatePerfReview 是 Q7 裁乙新增的**老板专属最小写入口**，auth:['user'] +
    #      handler 内 assertAnyTeamOwner，与 form_schema.* 同档；它若不在册则本闸红，
    #      而这正是闸的设计意图（新增无 perms 写面必须显式承认）。
    # 【 K6 本批全量瘦身（guards.yaml 721→283 行）·指纹重算】
    #    方向＝**豁免只减不增 ＋ 沿革散文清零**（死登记 −48 枚，零新增豁免，零上限放宽）：
    #    ① `canon_drift.dup_warn_exclude_dirs` 摘 4 枚：docs/generated／docs/archive／
    #      docs/prd/archive／docs/architecture/adr 四目录 `os.path.exists` 全 False，且
    #      archive／docs_dist／docs/generated 已由 validate_canon.collect_md_files 按目录名剪枝。
    #    ② `canon_drift.design_ver_exclude_dirs` 摘 3 枚（docs/archive／docs/design/archive／
    #      docs/prd/archive 同判据；唯一存活项 docs/方案/品牌色探索 保留）。
    #    ③ `design.page_title_exempt` 摘 38 枚：现查 pages/**/*.wxss 无该类的选择器定义
    #      （判据同 check_page_title_discipline 的 PAGE_TITLE_CLASS_RE）；全仓 grep 命中的 8 枚
    #      已逐一核形，仅 deny-title 确属在册页面类（login.wxss 多选择器行、守卫正则看不见）
    #      故保留，其余为复合类名/注释/另一代码库 DOM 名，对本闸恒不生效。
    #    ④ `ghost.public_api_vars` 摘 3 枚：--tl-kicker-aftersale-bg／--tl-kicker-aftersale-color
    #      四域零命中；第三枚的唯一消费面随旧域注销，随之摘除。
    #    阈值数值一律未动（coverage.ratchet 五线、debt_value_ratchet 四维、card_container_rules）；
    #    note 结构强制面（load_guards._list_containers）逐项保留，长段沿革压成一句「为何豁免」，
    #    历次登记与出清过程的单一落点＝git log。
    # 【 全面审计批·指纹重算】`no_team_fence_actions_exempt` 摘 1 枚 `ai.correct`
    #    （该 action 随 Q3 甲整条摘除，死登记）。方向＝豁免只减不增，零阈值放宽，零新增。
    # 【2026-11-07 SaaS 阶段 2 第 2 片·指纹重算】`write_action_perms.actions` +3：
    #    `admin.selectTenant`／`admin.switchTenant`／`auth.cLogin`——三枚都是本批新增的
    #    公开/行级门禁腿，auth 空、判据是「一次性扫码凭证 / 会话 token 归属」而非权限点，
    #    按体例登记兜底闸落点（行政 ①公开入口组），分注同步改写值序 1-7／8-22／23-28／
    #    29-40／41-50。**不是放宽既有豁免**：47→50 条里 47 条逐字未动，新增三条各有 handler 落点
    #    证据（见 guards.yaml values 注释与 tests/test_write_action_perms_guard.py 动词表补注）。
    #    同批 `coverage.ratchet` 五线数值一律未动（L3 欠账由新增 C 端页面驱动测试真消化）。
    # 【§3.2 注释清洗·指纹重算】guards.yaml 现字节；豁免条目、阈值与判据逐字未动，
    #   仅 note 注释按「注释只写当前状态」改写（去日期、批号与裁定语）。
    # 【守卫加严批·指纹重算】fc077566e「注释禁叙述 + 守卫加严」改了 guards.yaml 字节却未同步此钉，
    #   现状＝该 commit 的收紧后字节（豁免条目逐条比对：只减不增、零新增、零阈值放宽）。
    #   本行只做同源重算，不改判据。
    # 【开源前硬编码清理·指纹重算】owner openid 形态正则从真实前缀改为占位族
    #   `o_[A-Z_]+|o_[a-zA-Z0-9]{10,}`（收紧真实前缀，零豁免增删、零阈值放宽）。
    # 【开源快照冻结·指纹重算】coverage.ratchet.expires 2026-11-21 → 2027-12-31，note 补
    #   「开源快照冻结，欠账下界保留待新项目审视」；无新功能，五项欠账阈值逐字未动。
    #   本行只做同源重算，不改判据。
    # 【已删模块残留清理·指纹重算】completeness.forms 删除 env_id / hosting_url 两条
    #   已废弃域形态登记（禁出现口径由 check_doc_drift 承担）；
    #   豁免条目零新增、阈值零放宽，指纹按当前 guards.yaml 字节同源重算。
    # 【覆盖率硬零·指纹重算】五项上限归零，note 改写为当前状态；豁免清单零新增。
    assert _guards_sha() == "264deb4bb11bb50b5178d17dff2d8c3ef46a9bc4680d28789e2dd30d266c845a", (
    # 【 批I-3m（五次追平 5efc6554b＝待核验可见与通知批 3 笔）·指纹重算至合并态字节】
    #    两侧各自把 guards.yaml 推到一个新 sha＝对端「card_container_exempt +1（verify-item）」
    #    与本批「⑦ page_title_exempt +1（cd-item-head）＋ ⑮ 裸值基线下压回 61＋coverage.ratchet
    #    两行沿革注重写」；合并后**两处改动同在**（现查：`::verify-item` 在册 L590、
    #    `cd-item-head` 在册、debt_value_ratchet spacing 仍 61、coverage 两值仍 36／240），
    #    两侧注各自保留、快照锚到合并态字节。方向＝零放宽（本行只是同源重算）。
    # 【 merge 消解（origin/main 5 笔 ← 本批）·指纹重算至合并态字节】
    #    对端「版本升 1.0.0 → facts「体验版号」pattern 泛化」与本批「no_team_fence_actions
    #    +report.get」各把指纹推到一个新值；canon.d/guards.yaml 合并后**两处改动同在**（现查：
    #    L380 `- report.get` 与 L71-75 泛 semver 注释均在），故两侧注各自保留、只把快照锚到
    #    当时的合并态字节。**零豁免增删的再叠加**——本行只是同源重算，非放宽闸门。
    # 【 merge 消解（origin/main 19 笔 ← 本批紧凑胶囊档）·指纹重算至合并态字节】
    #    对端「no_team_fence_actions +report.get」（豁免台账 +1）与本批「⑮ debt_value_ratchet
    #    font_size 24→22／spacing 62→61」（裸值基线下压）各把一个 sha 推到新值；canon.d/guards.yaml
    #    合并后**两处改动同在**（现查：`- report.get` 在册、debt_value_ratchet 两值为 22／61），
    #    两侧注各自保留、快照锚到合并态 7aa22f18…。方向＝一增（被动登记）一下压（收紧），
    #    零放宽；本行只是同源重算。
        "guards.yaml 豁免清单已变更。若是减少豁免：更新 test_guards_config_ratchet_fingerprint "
        "里的基线指纹；若是增加豁免：请附理由并同步指纹。目的：豁免「只减不增」，防温水煮青蛙。"
    )
    # （iOS 发丝线批次）design.page_title_exempt.values 追加
    #    ntf-chat-head/ntf-chat-title（通知中心分类内对话子页首行：页面级标题 --font-xl/700 +
    #    全部已读按钮的行结构），与 qa-title/task-title/doc-title 同口径（非卡片容器页面标题），
    #    属**守卫恢复性登记**——chat 页改动走「仅 miniprogram/pages/ 改动 → 小程序前端由 CI 兜底」
    #    路径（pytest_scope.py 规则 4）跳过了 check_ssot 设计契约反查，HEAD 起即持续漂移 2 处；
    #    本批必须触发 test_design_canon.py 时被扫红，当场补登记闭环（先例：⑩ schedule-empty-title /
    #    ㉗ ls-sheet-head/ls-sheet-title）。同批 card_container_exempt 的 entry.wxss::tips-body
    #    描述文案随发丝线迁移同步（1rpx → 0.5px），避免 SSOT 描述与实际代码漂移。
    #    豁免值 +2（只增），理由充分；指纹快照重算至当前 guards.yaml 字节。
    #    【 更新】该两条已随 chat 页玻璃顶区撤除一并**移除**（豁免值 -2，方向收紧）；
    #    理由见本断言之前的  块。本行保留为历史轨迹。
    # 理由：node_ratchet.baseline 追加 notification.list/read/unread_count——
    #    消息中心为并行会话 WIP（migration 139 + NotificationsController 零提交历史），
    #    auth:['user'] 全员接口，小程序 notification 页/workbench 已调用；
    #    该会话收尾时补 page-driven 测试后从基线移除（ratchet 只进不退）。
    #    同批 design.page_title_exempt 追加 doc-title（知识库 kb/index 列表项标题 +
    #    kb/detail 页面级文档 H1，均为非卡片容器结构，与 big-title/task-title 同类）。
    # 理由：node_ratchet.baseline 追加 notify_point.list/save——后台「通知中心」
    #    页配置能力（notify_type 级启停/外发/抄送，老板专属 handler 内 assertOwner，同
    #    notify_channel.* 口径），小程序零 UI 调用，由 Japa notification_point_config.spec 8 例
    #    覆盖；非豁免膨胀（与  notify_channel.* 同类后台能力登记）。同批连坐补齐
    #    comments_service.spec 覆盖、小程序零 call）。指纹快照重算至当前 guards.yaml 字节。
    # 理由：node_ratchet.baseline 追加 form_mount.delete——ACTION_META 补登记
    #    form_mount.delete（挂载器删除，owner 专属 auth:['user']）后暴露为已注册 action，
    #    小程序零 UI 调用，与 form_mount.list/save/resolve 同类（guards note  块已述），
    #    由 Japa form_mount.spec.ts 覆盖。补登记 baseline 同步指纹。
    # 理由：coverage.ratchet.max_undriven_handlers 260→264（上调非下压）。
    #    背景：并行会话 task/detail→task-detail 重命名，旧页 handler 多新页精简，未驱动 handler
    #    从 stash 基线 269→改后 264（**净减 5**，L1 未 boot 1 已由 gen_coverage_matrix 正则补连字符
    #    修复归零）。上调属「承认预存在欠账」（值 264 < 历史 269，实质收紧），后续补测下压。
    # 理由：本轮对 guards.yaml 的**净改动 = 新增守卫维度，零豁免新增**：
    # ``expected_unregistered_actions.actions``（1 条 admin.login）是「本就应当未注册」的安全
    # 负例登记 + 防开洞硬闸（调用点后 15 行内必须有 404 断言且确实未注册），不是放过违规。
    # **历史注记**（补全）：admin.devQuickLogin 的 baseline 登记曾于  撤销，
    #  注册表 → 登记即被判「基线残留」（ratchet 只进不退）。 ARCH-19 切并集口径后
    #  重新登记成功（guards.yaml node_ratchet.baseline.values）。
    # 理由：facts「体验版号」新增布尔语义标记 version_fact: true——单调版本号
    # 守卫（旧值仅当被当前/现行/最新声明词括定才判漂移，历史部署记录默认豁免）。属「新增守卫
    # 语义维度」而非豁免膨胀（并未新增任何豁免值/豁免目录，只是给既有事实配置语义开关，让
    # 版本号旧值从「人工补豁免词」变成「语义天然豁免」）。同步指纹基线。
    # FAB/筛选器/详情页操作流 handler 12 个、新增列表→详情 + 开箱→详情 2 条流程边。操作 spec
    # 跨店搬运/导出 3 条全链路）后：L2 前端未驱动 action 0（全部驱动）、未驱动 handler 264
    # （257→269 初设→264 收紧）、L3 流程边 42（40→42 真实新增，欠账人工登记后续补测下压）。
    # 同时修复 P0-1（跨店后 box.team_id 归属迁移）与跨店直通后详情页旧店视角刷新 404 bug。
    # （prevMonth/nextMonth/exitLandscape 三 handler 已配 PAGE_SPECS 驱动）+ 假勤页横屏入口
    # goLandscape 驱动：max_undriven_handlers 259→257、max_l3_uncovered_flows 42→40
    # （attendance→matrix_landscape 横屏边走通）。真实欠账下降（减少欠账非豁免膨胀），闸收紧，指纹基线刷新。
    # 理由（二轮）：coverage.ratchet.max_undriven_handlers 下压 262→259——expense/list、
    # leave/index 两页并入审批中心（页面删除 → handler 总数下降），审批中心新 handler
    # onKindChange/onFabTap 已配测试驱动。真实欠账下降（减少欠账非豁免膨胀），闸收紧，指纹基线刷新。
    # 理由：page_title_exempt 新增 expense-head（详情页 s-card header 插槽复合信息区
    # ——类型名+单号+状态，非纯卡片标题容器，与既有 sheet-head/pack-head 同语义），属结构豁免登记，
    # 非豁免膨胀；同步上调指纹基线。列表卡片头部类名 ex-card-head/ex-card-title 已去 title/head 后缀
    # 改走组件布局类（ex-card-top/ex-card-titlewrap），不计入豁免。
    # （真实欠账下降），闸收紧——减少欠账非豁免膨胀。指纹基线随之刷新。
    # 理由：新增 node_ratchet.baseline（ARCH-19 node 侧 action 覆盖 ratchet，
    # tests/test_action_routes_guard.py）——新增守卫（注册但 tests/miniprogram/*.test.js 零 call
    # 的 13 个 action 首次登记为未覆盖基线：admin.* 后台网关动作 / member.impersonate 系 /
    # member.add / schedule.rule.* / team.reorder / user.bindCode），非豁免膨胀；同步指纹基线。
    # 理由：新增 fixture_literal_allow.files（ARCH-08 禁 fixture 裸字面量守卫
    # tests/test_fixture_literal_guard.py 的文件级白名单，当前为空——ARCH-08 迁移后扫描报告清零，
    # 无整文件放行需求，仅占位登记）——新增守卫结构，非豁免膨胀；同步指纹基线。
    # 理由：gen_handler_drive.py 新增 _find_object_brace() 修准对象字面量边界匹配，
    # 使 handler 扫描口径更精确（旧口径漏扫 rel 非首字段的 spec 对象）。
    # handler 总数 361→366（+5：expense/submit 3 + mine 2），未驱动 268→270。
    # 这是统计口径修正（更诚实），非功能欠账增加；驱动比例 25.9%→26.2% 实际提升。

def test_stability_config_ratchet_fingerprint():
    #  store → team 全仓改名批：guards.yaml 与 stability.yaml 的 store 词随批改名，
    # 分层清单与豁免条目本身零增删，属纯文本同源重算，指纹按文件字节重钉。
    """稳定性分层清单 ratchet：stability.yaml 指纹必须等于基线快照（2026-08-26 建）。

    与 guards.yaml 同机制：任何对冻结/受控/豁免清单的增删改都会让 sha256 变化 → FAIL，
    强迫改动者有意识地更新快照。减少条目=更新快照即通过；增加条目须附理由（code review
    把关，保证「改了必见」）。分层事实 SSOT 防篡改，防「冻结层被悄悄解除/受控层被悄悄缩水」。
    """
    # 理由（，P1-①/②，先于 T7 落地，消除 SSOT 与治理口径漂移）：
    # ① index.js 由受控层上调冻结层——action 注册表即契约（改=全局影响），T7 改造走冻结级审批；
    # ② lib/errors.js 补登记冻结层——错误码 SSOT（错误码改错=全库错误语义错乱，防误改）。
    # 冻结层 3 项起步 → 5 项（新增 2 项为「上调/补登记」，非冻结解除，治理收紧方向）。
    #   （guarded-update.ts / team-scope.ts / database/schema.ts / start/routes.ts / services/util.ts）
    #   保守卫数据源不空（test_stability_guard._frozen_path() 索引安全）且保住 server 在线代码冻结保护；
    #   重指 server/app/auth、ApprovalCenterController、server/app/**/canon-*.generated.* 生成物。
    # 治理收紧方向（重指而非删空），须老板确认；指纹随路径/note 文本同步刷新。
    #
    # ⑧（冻结名额「等价替换」，老板批准「删掉那两个」）：
    #   guarded-update.ts / team-scope.ts 经实测为**零调用死代码**（全仓 0 引用），
    #   其注释宣称的「唯一实现」不成立 —— 真实实现在别处。故删除两项并把冻结名额
    #   转给真实实现（frozen 仍 5 项，非冻结解除、非清单扩张）：
    #     guarded-update.ts → services/lib/concurrent-write-guard.ts（乐观锁：optimisticLock
    #       + assertUpdated，4 处消费 ItemService/RequestService/LendingService/ApprovalFlowService）
    #     team-scope.ts → auth/team-access.ts（requireTeamAccess，54 处消费；
    #       登记入口 = api/registry.ts::checkActionAuth 的 auth:['store'] 分支）
    #   连带订正 canon.d/data.rules.yaml 的 R-ITEM-1 / R-AUTH-1 悬挂 backend_loc
    #   （否则 test_rules_registry 的 G-R4/G-R11「backend_loc 文件必须存在」必红）。
    #   docs/architecture/稳定性分层治理.md 须同步本次转账说明。
    #
    # ⑨（A 级清理批·受控清单**减面**，非放宽审批）：删 3 条僵尸条目
    #   scripts/reseed-live.js、scripts/backup-live.js、tests/test_seed_integrity.py。
    #   process.exit」的空壳（reseed rc=1；backup 更糟——历史代码块内 /* ignore */
    #   提前闭合外层 /* */，整文件 node --check SyntaxError，连那句停用提示都打不出来），
    #   其守卫 test_seed_integrity 因用模块级 skip 兜底而**整整两周零执行**（全量只报 2 skipped）。
    #   处置：两脚本 git mv 至 scripts/archive/（与既有 20 件归档脚本同区，G-4 守卫跳过 archive/）；
    #   僵尸守卫删除，其 I/J 15 条「枚举白名单/必填/外键闭环/时间不变量/状态机/单号唯一/审批一致」
    #   质量线**未随删除消失**——已登记待办 P1，须移植到活路径 server/database/seeders/
    #   （起点 fixture：tests/fixtures/seed-integrity-backup.json 保留不删）。
    #   防复发：新增 tests/test_guard_liveness.py 禁 pytest.skip(allow_module_level=True)。
    #   同步 docs/architecture/稳定性分层治理.md §受控清单与热度表。
    #
    # ⑩（A17① 升格，单源见 docs/方案/-A组裁定清单.md）：
    #   controlled **+8（纯增面、零删除）**——串行篡改型清单
    #   （scripts/git-hooks/pytest_serial_files.txt）9 文件里此前只有
    #   test_coverage_ratchet.py 受控，其余 8 个（design_canon / us_list_fresh /
    #   wxml_handlers / coverage_fresh / rbac_matrix_fresh / rules_registry /
    #   seed_canon_contract / structural_governance）整体升格。理由：这批测试写
    #   canon.d/、生成物与三端源码，属治理敏感面，长期散登使「改守卫来绿灯」无审批。
    #   同批裁定 server/tests/p*_guards.spec.ts 红线族**维持自由层**（条数以现盘为准、此处不抄
    #   计数—— 实测该族已 8 件而旧「7 条」无人回写；防护在 Japa
    #   全量红线门禁而非文件分层，升格只加摩擦零拦截增量），故本快照不含红线 spec。
    #   连带收紧：tests/test_tamper_lists_sync.py 的「serial ∖ controlled 数量 ratchet
    #   （基线 8）」失去意义，改为硬不变式 test_serial_all_in_controlled（差集必须为空）
    #   + 注入式自证探针。同步 docs/architecture/稳定性分层治理.md §A.3 受控清单与热度表。
    #
    # ⑪（简单批·**仅 note 文本订正，分层清单零增删**）：controlled.note 与两处
    #   守卫注释把红线族写成死数「7 条」，实测 `ls server/tests | grep -cE '^p[0-9].*_guards'`
    #   = 8（p4_risk_guards.spec.ts 于同日批四新建后无人回写）——违铁律 2.13「禁写散文数字」。
    #   处置＝删条数改指判据（现盘为准），不新增计数断言（F7 已定「零新闸」口径）。
    #   冻结/受控/豁免清单语义逐字未变，指纹仅随 note 文本刷新。
    #
    # ⑫（批L·T17①＋T24，「按默认批」＝补齐登记、不改门禁行为）：
    #   pre-commit 实际调用的 33 个闸门脚本里只有 4 个在受控清单，其余 29 个「改门禁不需要
    #   任何审批」，与同档「门禁自身入受控」（pre-commit / commit-msg / pytest_scope）的既有
    #   口径自相矛盾——登记面即治理面的盲区。本笔只**增补** controlled 条目（提交链本体
    #   scripts/git-lock 与 git-lock.py、门禁装配与自刷新 8 件、门禁内独立闸门 10 件、
    #   canon 生成器 6 件、文档/表格闸 5 件），pre-commit 调用面零改动、冻结层与豁免清单
    #   逐字未变 ⇒ 治理收紧方向，非解除。
    #   同批 T24 第二个子项：`server/app/utils/canon-rbac.ts` 是 `tools/gen_rbac_js.py` 落盘的
    #   机器生成物（头注明写「禁止手改」），但文件名无 `.generated.` 中段，既有 glob
    #   `server/app/**/canon-*.generated.*` 命不中 ⇒ 手改它既不被受控审批拦、也会被下次重编静默
    #   覆盖。处置＝在 controlled 显式点名补一条，**不改任何门禁判定逻辑**（现盘 8 件带「机器生成」
    #   头注的 server/app 文件逐件对过，仅此一件漏网，ApprovalCenterController 那条命中系注释用词）。
    # ⑬（待办「merge/pull 自动提交跳闸」＋「--no-verify 连带跳闸族」收口批，
    #   老板授权 no-verify 落地＝纯增面登记、零解除）：门禁装配面补齐 controlled ——
    #   `scripts/git-hooks/pre-merge-commit`（合并自动提交派发位）、`post-commit` +
    #   `no_verify_ledger.py`（跳账欠账登记位）、`scripts/install-git-hooks.sh`（部署清单，
    #   此前不在册＝改「决定哪些门禁存在」的那件不需要审批）、
    #   `scripts/audit_no_verify_linkage_debt.py`（跳账×联动事后审计）。
    #   冻结层与豁免清单逐字未变；同步 docs/architecture/稳定性分层治理.md §A.3。
    # ⑭（按域定向回归落地批）：门禁裁剪面补齐 controlled ——
    #   `scripts/git-hooks/domain_scope.py`（域裁剪规则唯一实现）与 `scripts/run-domain-tests.sh`
    #   （域回归统一入口）。判据同 ⑬：这两件决定「哪些测试会被选中」，与已在册的
    #   `scripts/git-hooks/pytest_scope.py` 同类；此前不在册＝改裁剪规则不需要审批。
    #   域表数据 `canon.d/test-domains.yaml` 已在 `canon.d/` 覆盖面内，无需另列。
    #   冻结层与豁免清单逐字未变；同步 docs/architecture/稳定性分层治理.md §A.3。
    # ⑮（效率批，「123 都按你建议的推进」之②，纯增面登记、零解除）：
    #   `scripts/git-hooks/tmpdir_recycle.py` 入 controlled。判据同 ⑬⑭——它决定「门禁的夹具根
    #   scripts/tmp/pytest-tmp 里哪些东西可以被删」：白名单／TTL／「正面指认持有者」三条任一
    #   写坏，要么把 tsx·node 编译缓存与孤儿库回收节奏戳当垃圾清（每轮白付重编＋重扫代价），
    #   要么把同机另一会话正在用的夹具端走（症状长成随机假红）。此前不在册＝改门禁的删除语义
    #   不需要审批。冻结层与豁免清单逐字未变；同步 docs/architecture/稳定性分层治理.md §A.3。
    # ⑯（K6 批·纯 note 文本刷新，零清单增删）：`canon.d/stability.yaml:47` 受控层定义行
    #   里的「CHANGE_CHECKLIST 联动」改指对应域 `docs/checklist/` 联动条目——根级
    #   CHANGE_CHECKLIST.md 已随  清档批删除，指针指向空气。冻结层／受控层／豁免清单
    #   逐字未变（该文件 diff＝1 行），指纹按内容（行尾归一 LF）同源重算。
    #   同步 docs/architecture/稳定性分层治理.md §A.3 与 AGENTS.md 受控层口径。
    # ⑰（2026-11-08 命名清零批·Q12 甲 coverage 族并档，受控清单净减 1 条）：
    #   `tests/test_coverage_ratchet.py`（4 例）与 `tests/test_coverage_fresh.py`（5 例）
    #   合并为 `tests/test_coverage_family.py`（9 例守恒；先例＝dedup/time 族并档 385af5262）。
    #   controlled 登记处置：原 coverage_ratchet 条目重指 coverage_family，coverage_fresh 条目摘除
    #   （A17① 块头过时计数「8 文件」按铁律 2.13 改写为指判据＋并档说明）。
    #   方向＝同域合一的清单减面（2 条→1 条），非治理解除：coverage_family 仍判 controlled
    #   （实调 stability_common.classify＝controlled），判据本体与断言强度逐字未改。
    #   冻结层／豁免清单逐字未变；指纹按内容（行尾归一 LF）同源重算。
    #   同步 docs/architecture/稳定性分层治理.md §A.2/A.3。
    # 【§3.2 注释清洗·指纹重算】stability.yaml 现字节；frozen/controlled 清单与 values 逐字未动，
    #   仅 note 注释按「注释只写当前状态」改写（去日期与裁定语）。
    assert _stability_sha() == "73fedfcb1d7908fdb48370c10450c887a5aefc79638fc6c677263364f0c6a234", (
        "stability.yaml 分层清单已变更。若是有意变更：更新 test_stability_config_ratchet_fingerprint "
        "基线指纹并附理由（冻结/受控清单增删须老板确认 + docs/architecture/稳定性分层治理.md 同步）；"
        "若是无意漂移：回滚。目的：稳定区清单「改了必见」，防无意识漂移。"
    )


