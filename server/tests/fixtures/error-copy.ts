// tests/fixtures/error-copy.ts — 服务端错误文案的**测试侧单源**（OD-12-C 批 1／批 2／批 4／批 5-A／批 5-B／批 5-C／批 5-D）
//
// 为什么要这一件：canon `data.error_codes.yaml` 只有 0/400/401/403/404/409/500 七枚粗码，同码不同因
// 是常态（「搬家箱不存在」与「店铺不存在」都是 404），所以**断 code 不能替代断文案**；而文案在服务端
// 是调用点字面量（`err.notFound('搬家箱不存在')`），没有稳定标识符——spec 只能各抄一份，改一句话要翻
// 几十处测试（现查＝错误提示桶 77 行／39 支）。本件把「测试认的那句话」收在一处：
//   · 断「包含」的位点用 `COPY.<语义名>`（由 `COPY_TEXT` 派生的 RegExp）；
//   · 断「逐字相等」的位点用 `COPY_TEXT.<语义名>`（字符串本体）；
//   · 真·形态类（动态后缀／多支交替，不是逐字面值）用 `COPY_RE.<语义名>`——枚数随批次增长，别把本行当基线。
// 并且**同一处断言必须同时断 code**＝取自 `../../app/services/util.js` 的 `ERROR_CODES`（禁写数字字面量）
// ＝语义一条不减（比原先多钉住一枚码），文案漂移只在这一处指认。
// 例外＝服务端不经错误契约产出的串（AI prompt 文案、通知 `last_error` 模板、RPC 网关裸 `Error`）＝无码可断，只断文案。
//
// 判据边界（只收服务端产出的文案）：测试自己 seed 的数据——fixture 标签、显式传入的 fallback 入参——
// 留在测试文件内做具名常量，**不进本件**。把它们写进快照会把「测试数据」伪装成「产品契约」。
//
// 不是某一处的完整面值；沿用是为了**不改变现有判据强度**，收紧到全串须另批逐处核。
// 标了「中段」的键＝同一家族的三条腿各有一句完整串（`箱子还未封箱…`／`箱子已搬离本店…`），
// 取的是共有的那一段；同样是为不改变判据强度，收紧须另裁。
// 标了「模板产出」的键＝面值由模板拼出（`${ch} 通道发送失败`），此处钉的是实测那一枚成品。

/** 服务端产出的错误文案面值（逐字）。改文案＝改这里，别在 spec 里再写一份。 */
export const COPY_TEXT = {
  // ── 搬家箱（BoxService）──
  box_not_found: '搬家箱不存在',
  box_name_empty: '箱子名称不能为空',
  box_pack_gate: '仅未封箱',
  box_remove_gate: '仅未封箱的箱子可移除',
  box_seal_gate: '仅未封箱的箱子可封箱',
  box_location_unpacked_gate: '已开箱的箱子不能再设置位置',
  // ── RPC 网关（ApiController 的 action 分发）──
  action_format_error: '格式错误',
  action_not_found: 'action 不存在',
  punch_only_today: '仅支持当日打卡',
  punch_all_checked: '必须全勾选',
  form_no_republish: '无需重复发布',
  form_disabled_no_edit: '已停用表单不可编辑', // 前段（全串＝已停用表单不可编辑，请先恢复草稿）
  form_disabled_no_publish: '已停用表单不可发布', // 前段（同上，发布腿）
  shopping_already_done: '已完成', // 尾段（全串＝清单项已完成；原判据只认这三字，收紧＝改判据强度须另裁）
  stock_reason_disabled: '已停用', // 尾段（全串＝该出库原因已停用；原判据只认三字）
  swap_reject_reason_required: '驳回原因', // 前段（全串＝驳回原因必填）
  wechat_openid_shape: '形态异常', // 尾段（全串＝微信登录失败: 凭据形态异常）
  // ── 审批与任务 ──
  approver_only: '仅审批人本人可操作',
  approver_or_owner_transfer_gate: '仅当前审批人本人或店铺老板',
  no_view_task: '无权查看该任务',
  task_only_creator: '仅创建人可删除任务',
  item_not_found: '物品不存在',
  stock_insufficient: '库存不足',
  lend_available_insufficient: '可用库存不足',
  note_required: '该原因必须填写备注',
  purpose_id_invalid: '用途 ID 无效',
  purpose_missing: '所选用途不存在',
  unit_empty: '单位不能为空',
  master_not_found_or_deleted: '不存在或已删除', // 尾段
  purpose_required: '请选择用途', // `ItemService` 三处建档/更新腿共用同一句（:340／:656／:3297）
  item_split_qty_over_on_hand: '小于该物品现有数量', // 尾段（全串＝拆分数量须小于该物品现有数量（当前 N），带动态量）
  item_version_conflict: '已被他人修改', // 尾段（全串＝该物品已被他人修改，请刷新后重试；店铺／角色／审批流程各持同尾段的不同前缀）
  version_missing: '缺少 version', // `ItemService:618/:1105` 与 `validators/{items,teams,roles}.ts` 的 version 规则表同值
  item_soft_deleted: '已删除', // 尾段（全串＝物品已删除；原判据只认三字，收紧＝改判据强度须另裁）
  batch_split_undo_gate: '拆批不可撤销', // 前段（全串＝拆批不可撤销，请在物品详情反向再拆一次）
  batch_split_undo_redirect: '反向再拆一次', // 尾段（同上一条全串＝一条服务端文案被两处判据分别引用，语义一字未变）
  // ── 调拨两步（TransferService）──
  transfer_must_cross_team: '调拨必须跨店',
  transfer_item_not_in_team: '物品不存在或不属于调出店',
  transfer_dup_item: '同一物品不能重复提交',
  transfer_pending_exists: '已有待处理调拨申请', // 尾段（全串＝该物品已有待处理调拨申请／物品「x」已有待处理调拨申请）
  transfer_not_found_or_done: '不存在或已处理', // 尾段（全串＝调拨单不存在或已处理）
  transfer_cancel_gate: '仅发起人或老板可撤销',
  transfer_lines_required: '请选择要调拨的物品', // `TransferService:115`
  transfer_qty_positive: '调拨数量须为大于 0 的数值', // `TransferService:128`
  transfer_member_not_active: '你不是该店的在职成员', // `TransferService:70`（`assertActiveMember`，多支服务共用）
  transfer_land_location_required: '请选择落地货位', // `TransferService:254`
  transfer_wrong_team: '调拨单不属于该店', // `TransferService:376`
  // 「货位不属于本店」（`TransferService:263`）与箱子域 `:619/:903` 同值＝复用上表 `box_location_not_in_team`，不另立键。

  // ── 成员与老板（TeamMembersController／owner-guard）──
  member_not_found: '成员不存在',
  member_rejoin_gate: '仅离职成员可恢复在职',
  owner_only_change_owner: '仅本店现任老板可变更老板身份',
  owner_no_self_revoke: '不能撤销自己的老板身份',
  // ── 店铺与租户范围 ──
  team_not_found: '店铺不存在',
  target_team_not_found: '目标店铺不存在',
  // 业绩考核阈值倒置（收尾 Q7：`team.updatePerfReview` 的 R20 拒写腿；
  team_perf_threshold_inverted: '奖励标准不得低于最低标准',
  leave_balance_insufficient: '余额不足',
  date_gate_past: '昨天及之前', // 尾段（全串＝昨天及之前的排班不可编辑；R-SCHD-20 老板 2026-10-15 改判放行今天）
  // ── 绑定码（UserController）──
  bind_code_invalid: '绑定码无效或已被使用',
  // ── 服务端掩码与通道（safe-error／notification）──
  server_internal_error: '服务内部错误',
  wechat_send_failed: 'wechat 通道发送失败', // 模板产出
  // ── AI prompt（无错误码可言，只断文案）──
  ai_prompt_no_fake_names: '禁止编造人名',
  // ── OD-12-C 批 4（『金额』＋『混合』两桶）──
  registry_missing_perms_meta: '缺 perms 元数据', // 尾段（全串＝`action <name> 缺 perms 元数据`，前缀带动态 action 名）
  punch_on_already_done: '今日已完成上班打卡',
  punch_off_already_done: '今日已完成下班打卡',
  form_mount_only_published: '仅已发布表单可被挂载',
  leave_already_today: '今日已请假',
  transfer_group_key_invalid: '调拨单号无效',
  dup_key_alert_title: '重复键巡检异常', // 告警标题＝app 侧 `formatDuplicateKeyAlert` 产出，不经 HTTP 错误契约⇒无码可断
  // ── OD-12-C 批 5-A（`label其他` 桶·箱子域）──
  // 这一族落 `label其他` 只因 `ERR_RE` 词表不认「不属于／请先／没有要／不支持／还需」这些形，本体全是
  // `BoxService`／`TransferService` 经 `err.badRequest` 抛出的拒绝语＝批 1 那一面，按批 1 体例收录。
  box_delete_in_transit: '搬运途中', // 尾段族（全串＝该箱正在跨店搬运途中（待开箱），无法删除）
  box_delete_pending_approval: '审核中的跨店搬运申请',
  box_unseal_need_location: '开箱请先选择放置货位',
  box_location_not_in_team: '货位不属于本店',
  box_pack_over_qty: '超过物品现有数量', // 尾段（全串带动态 `品名 装箱 N … 现有数量 M`）
  box_qty_three_decimals: '三位小数', // 尾段（装箱／拆箱／合批三条腿各有一句「××最多三位小数」）
  box_remove_items_required: '请选择要移除的物品',
  box_journal_undo_unsupported: '不支持撤销', // 尾段（全串＝该流水类型不支持撤销）
  box_not_sealed_yet: '还未封箱', // 中段（全串＝箱子还未封箱，无需重新开启）
  box_moved_away: '已搬离', // 中段（全串＝箱子已搬离本店（待开箱），不能重新开启）
  box_pending_revoke_request: '撤销申请', // 尾段（全串＝该箱有待审核的搬运申请，请先撤销申请）
  box_update_nothing_to_change: '没有要修改的内容',
  // ── OD-12-C 批 5-B（`label其他` 桶·通知域）──
  // 这一族是**站内通知正文／外发载荷**：由 listener 拼出、不经 HTTP 错误契约⇒无码可断，只断文案
  // （＝本件头行的「例外」条，与批 4 的 `dup_key_alert_title` 同族）。面值来源逐处标注，改文案＝改这里。
  stock_direct_verb_lend: '已直接借出', // `StockNotifyListener.DIRECT_VERB.lend`
  stock_direct_verb_transfer: '已直接调拨入', // `DIRECT_VERB.transfer_out`
  stock_direct_verb_box: '已把箱搬至', // `DIRECT_VERB.transfer_box_out`
  stock_pending_receive: '待接收', // 尾段（建单腿正文全串＝`…提报跨店借用：…（源店 → 目标店），待接收`）
  stock_kind_lend: '借用', // `KIND_WORD.lend`（外发载荷 `req_kind` 槽）
  stock_kind_box: '搬家', // `KIND_WORD.transfer_box_out`
  stock_qty_whole_box: '整箱', // 箱级无单件数量时的 `qty` 槽
  wechat_tpl_approval_progress: '审批进度通知', // canon `data.wx_employee_templates.yaml` 的模板 title
  wechat_tpl_schedule_remind: '排班提醒',
  wechat_tpl_doc_follow: '单据关注动态提醒', // 同上（2026-10-16 接入，mp 后台 2026-10-14 添加）
  // 前五枚＝`PunchService`／`schedule-template` 经 `err.badRequest` 抛出的拒绝语（同批 1 那一面）；
  // 不经 HTTP 错误契约⇒无码可断（＝本件头行的「例外」条，体例同批 5-B 通知域）。
  punch_no_need_check: '免打卡班次', // 中段（全串＝本班次为免打卡班次，无需打卡；`PunchService.ts:146`）
  punch_wifi_unconfigured: '未配置打卡 WiFi', // 中段（全串＝团队未配置打卡 WiFi，请联系老板添加；`:180`）
  punch_on_form_contents_missing: '上班打卡表单内容缺失', // 全串（`:402`）
  punch_ticket_required: '缺少位置核验凭据', // 全串（`:280`；`:113` 是同段带尾句的另一条腿，`validators/punch.ts:39-40` 规则表同值）
  handover_form_unconfigured: '本店未配置交接表单', // 前段（全串＝本店未配置交接表单，请联系老板；`:167`）
  punch_location_team_default: '团队', // 落库 `on_record.location` 槽默认值（`PunchService.ts:338`／`PunchListener.ts:378`）＝无码可断
  shift_cross_midnight: '跨午夜', // 中段（全串＝班次时段不支持跨午夜（22:00–02:00）：结束时间须晚于开始时间；`schedule-template.ts:48`，四枚判据共用一键）
  schedule_ratio_over: '半班占比超限', // 中段（全串＝违反排班规则「…」：半班占比超限（按自然月统计）；`schedule-shared.ts:146`）
  schedule_ratio_month_caliber: '自然月', // 同上一条全串里的口径段＝拒绝理由与 R3 报警共用（`schedule-shared.ts:146`）
  schedule_punch_exists: '当日已有打卡记录', // 前段（全串＝当日已有打卡记录，无法删除排班；`schedule-write.ts:192`）
  schedule_holiday_reason: '假期', // conflict `reason` 槽面值（`schedule-shared.ts:342`）＝原判据是「逐字相等」，此处保持同形
  // ── OD-12-C 批 I-3i（`label其他`＋『状态』两桶·不在岗读数，追平对端 `off_duty_parity` 后代迁）──
  // 两枚全是 `buildLeaveContext` 出参 `off_duty[].reason` 槽面值（`ask-context.ts:395` 的三元两腿），
  // 不经 HTTP 错误契约⇒无码可断（体例同上条 `schedule_holiday_reason` 与本件头行的「例外」条）。
  off_duty_reason_rest: '排休', // `reason === 'rest'` 那一腿（预置休＝与已批假同判，R-SCHD-23）
  off_duty_reason_leave: '请假', // 另一腿＝已批假单
  // ── OD-12-C 批 5-E（`label其他` 桶·AI 域）──
  // 四枚全是 **prompt／确定性直答成品串里的段名**，由 `buildAskPrompt`／`buildScheduleDirectAnswer`
  // 拼出来，不经 HTTP 错误契约⇒无码可断（＝本件头行的「例外」条，体例同批 5-B 通知域）。
  ai_prompt_duty_empty: '无人排班', // 硬规则句里的空值语义段（全句＝`ask-context.ts:936`）
  ai_prompt_team_data_block: '【店铺数据】', // 业务分支注入段头（`ask-context.ts:941`；闲聊分支那面判的是「不得出现」＝同一枚键两面用）
  ai_answer_duty_none: '无人值班', // 确定性直答尾段（`ask-context.ts:150` 单店／`:157` 全局聚合，两枚判据共用一键）
  // 前两枚＝`lib/batch-row.ts` 的 `upsertBatchRow` 入参卫生闸经 `err.badRequest` 抛出的拒绝语段（批 1 那一面）；
  // 后四枚＝`ItemService.zeroLabel`（`:187-195`）派生的**归零终态标签**，走的是成功响应（code 0）里的字段，
  // 不经 HTTP 错误契约⇒无码可断（＝本件头行的「例外」条，体例同批 5-B 通知域）。
  batch_upsert_name_required: 'name 必填', // 前段（全串＝`name 必填——缺物品名即把不同种东西并成一行（方案 §一之二 结论 1）`，`batch-row.ts:208`）
  batch_upsert_requires_trx: '事务内执行', // 尾段（全串＝`upsertBatchRow 必须在调用方事务内执行`，`:216`）
  zero_label_disposed: '已报废', // `zeroLabel` status=disposed 分支（`:190`）＝响应字段面值，无码可断
  zero_label_lost: '已遗失', // 同上 status=lost 分支（`:191`）
  zero_label_used_up: '已耗尽', // 同上 status=used_up 分支（`:192`）
  zero_label_deleted: '已删除', // 同上「软删且 quantity>0」兜底分支（`:194`）。与批 5-C 的 `item_soft_deleted`
                                 // 错误文案与终态标签各自改口时会互相绊倒。
  // 「数量最多三位小数」（`batch-row.ts:214`）与箱子域那三条腿同值＝复用上表 `box_qty_three_decimals`，
  // 不另立键（同批 5-C 对 `box_location_not_in_team` 的处理）。


  // ── OD-12-C 批 5-H（`label其他` 桶·审批域）──
  // 本域是**混合形**：三枚走成功响应／落库字段（字段行标签、审批节点名、自定义流名后缀），两枚走 HTTP 错误契约。
  // 「假类型中文」与「标题前缀」那两枚**不在这里**＝服务端取自 canon 枚举 `DESC.leave_type`／
  // `DESC.module_type`，正解是改断同一枚同源生成物（A 类），收进本件反而把「钉枚举」退化成「钉字符串」。
  expense_total_field_label: '报销总额', // `utils/expense-view.ts:37` 产的字段行 label＝响应字段面值，无码可断（本件头行「例外」条）
  approval_node_leave_manager: '店长审批', // `LeaveService.ts:1140` 的 n1 节点名，经 `ApprovalRemind.ts:350` 拼进通知 content＝落库字段面值，无码可断
  approval_flow_team_custom_suffix: '（店铺自定义）', // 尾段（全串＝`${global.name}（店铺自定义）`，`ApprovalFlowService.ts:377`／`:393`）＝前段是动态全局流名，无逐字整句可收；走成功响应的 name 字段，无码可断
  auth_unauthorized_plain: '未登录', // 前段（两条产出腿＝`require_user_middleware.ts:13` 的「未登录或登录已过期」与 canon 401 默认文案「未登录」）＝原判据只认这前四字，沿用不改强度
  task_assignee_not_team_member: '非本店成员', // 中段（三条腿同句＝`TaskService.ts:588`／`:1322`／`:1857` 的「存在非本店成员，无法指派」，另有 `schedule-shared.ts:302-308` 的裸 reason 槽）＝取共有的那一段，收紧到全串须另批逐处核（体例同 `zero_label_deleted` 那一段注）

  // ── OD-12-C 批 5-I（`label其他` 桶·任务域）──
  // 本域六枚＝五枚走 HTTP 错误契约（各配一枚 code 断言），一枚走**通知模板**（无码可断＝本件头行「例外」条）。
  // 「任务已关闭」这一族在 app 侧是**四条腿各一句**（无需完成／无需提交／无法处置／无法核验），原判据只认共有的
  // 前五字⇒收成前段键、三站点共用一枚（＝批 5-H 那一形「同值多站点只数一次」，见分拣表 §5.11 末条）。
  task_closed_prefix: '任务已关闭', // 前段（四条产出腿＝`TaskService.ts:1190` 无需完成／`:1528`＋`:1577`＋`:1660` 无需提交／`:1846` 无法处置／`:1911`＋`:1924` 无法核验）＝原判据只认这五字，逐腿收紧到全串须另批逐处核
  //   批 5-I 立键时盯的是 `mutateMembers` 的 **follower 分支**（站点＝`task_follower_authoritative.spec.ts` T1/T2）。
  //   409 判据（`base.includes(uid)`）无条件成立，assignee 分支仍逐字产出这两句。留 `follower` 名字＝下个删域批
  //   按名字判归属会误判「这两枚也该删」⇒改称 `task_member_*`，站点换靶到 `task_json_rmw_collision.spec.ts`。
  task_member_already_in: '已在任务中', // 尾段（全串＝`用户已在任务中`，`TaskService.ts` 的 `mutateMembers`，经 `addAssignee` 上达）
  task_member_not_in: '不在任务中', // 尾段（全串＝`用户不在任务中`，同上，经 `removeAssignee` 上达）。与上一枚**同函数两条腿**、值不同⇒分立两键（并成一枚交替形会丢掉「加／删」方向的区分）
  task_window_not_open: '未到可完成时间', // 前段（全串＝`未到可完成时间（${inst.available_at}）`，`:1171`）＝后段是动态时间戳，逐字整句收不进本表
  task_complete_need_form: '表单', // **单词段**（全串＝`该任务需填写表单完成核验，请通过表单提交完成`，`:1203`）＝原判据只认这二字，原样搬、收紧到全串＝改判据强度须另裁（体例同批 2 的 `shopping_already_done`）
  task_remind_pending_word: '待完成', // 模板产出（`tasks/task_remind.task.ts:113` 的 content 首词，全串＝`待完成，请及时处理（HH:mm）`）＝通知文案不经错误契约、无码可断。**不判 A 类**：canon `DESC.status.pending` 恰好也是「待完成」（`canon-enums.generated.ts:513`），但服务端那句是**硬编码**而非由 `DESC` 派生，改断 `DESC` 会把「钉通知文案」换成「钉枚举标签」＝语义漂移（同批 5-H 对 `expense_total_field_label` 的处置）

  // ⚠️ 号位撞车更正：本域批当时在本链登记为「批 5-J」，与对端同日入库的「批 5-J＝上传引用与缩略图域」撞号
  // 本域构成与批 5-I 同形＝**零枚 A 类**：这些中文在服务端全是调用点字面量（`StatsService.ts` 的 `missing()/cell()` 实参、
  //   `incremental-scheduler.ts` 的 `warn()` 模板），没有任何一处 `export`；不为凑 A 类去扩 app 侧导出面。
  // 缺因 hint 句几乎都带动态插值（`实测 ${x}/${y}`），逐字整句收不进本表⇒取判据实际认的那一段，段 kinds 见行尾注。
  // 「覆盖率 N/M」四枚＝同一句模板的四种**实测成品**（体例同 `task_remind_pending_word` 的「模板产出」），
  //   分母不是被测语义而是本组播种条数⇒保留成品、不改成 `/覆盖率 \d+\/\d+/`（那会把「5/5」放宽成「任意比值」＝改判据强度）。
  sched_lock_skipped_prefix: '未取得互斥锁', // 前段（全串＝`未取得互斥锁（并发实例正在同步），本轮整体跳过，未发出任何网关请求`，`xprj/incremental-scheduler.ts:424`）＝跳过轮的 `error_message`，不经 HTTP 错误契约（落台账行）、无码可断；同处已断 `error_code === 'lock_busy'`
  sched_watermark_rejected_mid: '水位非法已拒收', // 中段（全串＝`[scheduler] ${domain} 水位非法已拒收并沿用上一值：…`，`incremental-scheduler.ts:553`）＝warn 横幅，无码可断
  sched_session_expired_mid: '会话已失效', // 中段（三条产出腿＝`incremental-scheduler.ts:599` 横幅／`:611` 轮次 note／`xprj-sync.ts:2062` note）＝同值多站点只数一次；同处已断 `error_code === XPRJ_CODE_SESSION_EXPIRED`
  sched_session_reissue_mid: '换发 sessionId', // 中段（同上一枚的 `:611`／`:2062` 两条腿，全句＝`须人工换发 sessionId（写回 server/.env 的 XPRJ_SESSION_ID）…`）＝原判据是 `/换发 sessionId/`，原样搬
  stat_zero_denominator: '分母为 0', // 中段（全串＝`本区间没有净额>0 的有效单（分母为 0），禁把除零显示成 0`，`xprj/StatsService.ts:304`）＝两支 spec（首页与客户页）同判这一枚
  stat_no_sale_item_rows: '没有销售明细', // 前段（两条产出腿＝`StatsService.ts:565` 维度分布／`:1090` 占位表，全串同起「本区间没有销售明细（命中 0 行）⇒」并各带「禁把…」尾注）＝原判据只认这前六字（老板 2026-10-09 令「细行→明细」后面值随产出文案同步，判据强度不变）
  stat_no_sale_bill: '还没有销售单', // 中段（全串＝`镜像内还没有销售单（本区间无任何单据），按客户切分的指标暂时无值`，`:177`）
  stat_feature_disabled_word: '未启用', // 单词段（三条产出腿＝`:737`／`:812` 储值 hint＋`:733`／`:810` label「本店未启用储值」）＝原判据只认这三字；『状态』桶侧同用这一枚（本域无状态枚举可断＝储值是「厂商侧功能位」不是单据状态）
  stat_no_bill_table: '镜像没有对应单据表', // 中段（全串＝`${why}；镜像没有对应单据表（模型清单现查），禁显示成 0 冒充「本日没有」`，`:1212`）
  stat_coverage_word: '覆盖率', // 单词段（口径说明位，`:566`／`:571` 等多条腿都带「覆盖率」，原判据只认这三个字）
  stat_coverage_5_of_5: '覆盖率 5/5', // 模板产出（成品，分母＝本组播种的细行条数）
  stat_coverage_3_of_5: '覆盖率 3/5', // 模板产出（同上，未贴两行留分母那一例）
  stat_coverage_1_of_1: '覆盖率 1/1', // 模板产出（同上，单条全贴那一例）
  stat_coverage_0_of_1: '覆盖率 0/1', // 模板产出（全未贴那一例的成品比值）
  stat_coverage_zero_prefix: '覆盖率 0/', // 前段（负判据用＝断「没有分母」时**不许**写成 `覆盖率 0/N`）＝把「不许出现的字」收进单源仍是一次真迁（原判据的字面量本体就是这句模板的前缀）
  stat_items_unnamed_mid: '另有', // 前段（全串＝`${cover}；另有 ${n} 条明细的字典位查无名称（保留为空名行，禁按 id 编名）`，`:581`）＝原判据正／负两形都只认这两字
  stat_items_unnamed_full: '另有 1 条明细的字典位查无名称', // 模板产出（同上一句的实测成品，条数＝本组播种值）
  stat_boss_ruling_word: '裁定', // 单词段（全串＝`品牌维按老板 2026-10-04 裁定砍掉（方案 §10③）：…`，`:619`）＝原判据只认这二字，判的是「这是裁定砍掉而非漏采」
  stat_all_unlabeled_mid: '全部未贴', // 中段（全串＝`区间内 ${n} 条明细全部未贴${label}（覆盖率 0/${n}）⇒ …`，`:566`）
  stat_backfill_incomplete: '回填未完成', // 中段（两条产出腿＝`:182` 单头客户位／`:201` 主档列，各带 `0/${cov}` 实测分母）
  stat_customer_mirror_empty: '客户主档镜像为空', // 前段（全串＝`客户主档镜像为空，本位无值`，`:197`）
  stat_walk_in_word: '散客', // 单词段（全串＝`本区间没有带客户的销售单（散客单位实测 0，不进客户维；全库有客单 ${a}/${b}）`，`:188`）
  stat_caliber_refuted_word: '否证', // 单词段（全串＝`…该算式已被否证（官方式子还含「储值支付」一项…）`，`:1345`）＝原判据只认这二字
  stat_cell_label_stock: '库存', // 指标 label（调用点＝`StatsService.ts:1301` 的 `cell(…, '库存', …)`）＝spec 用它作**取数定位键**（按 label 找单元格），仍是被测出参面值
  stat_cell_label_debt: '欠款', // 指标 label（`StatsService.ts:1345` 的 `onlyMissing('sale_debt', '欠款', …)`）
  stat_col_label_metric: '指标', // 列头 label（`StatsService.ts:1167`／`:1173` 的 `SUMMARY_COLUMNS_*`）＝『金额』桶侧另计
  stat_col_label_money: '金额', // 列头 label（`StatsService.ts:1222`／`:1323` 的 `SUMMARY_COLUMNS_MONEY('金额')`）
  stat_col_label_sales_num: '销售数', // 列头 label（`:425` 指标位＋`:546` 维度列名两处同值＝只数一次）
  stat_col_label_sales_money: '销售额', // 列头 label（`:428`＋`:547` 两处同值）
  stat_col_label_name_tail: '名称', // 尾段（全串＝`${label}名称`，维度列名随维度拼前缀，`:545` 一形）＝前缀是动态维名，收不进逐字整句
  smart_tag_recommend: '推荐', // 智能标签占位族五枚（产出点＝`StatsService.ts:632` 的 `['推荐','爆款','旺款','平款','滞销款'].map(...)`，是笑铺侧算法产物在镜像里的**占位名册**）
  smart_tag_hot: '爆款',
  smart_tag_active: '旺款',
  smart_tag_flat: '平款',
  smart_tag_slow: '滞销款',
  cust_bucket_7_days: '7 天内', // 客户未消费分档名（`StatsRepository.ts:1145` 起的档位名册，`test: d<=7`）
  cust_bucket_unrecorded: '未记录', // 兜底档（`StatsRepository.ts:1164`，未回填／无值单独归此档，禁静默丢弃）
  cust_rank_level_2: '等级 2', // 回落档（段 650 名册缺这一档时产出，全串＝`等级 ${rank}`，`StatsRepository.ts::custRankDist`）＝rank 是被测输入，成品逐字钉
  cust_rank_level_5: '等级 5', // 同上，另一枚回落档的成品
  cust_rank_level_938102: '等级 938102', // 同腿同形（`StatsRepository.ts:1349` 的 `等级 ${c.rank}`）；rank＝`xprj_dict_names.spec.ts` 的段 613 隔离词条 `CODE_613_ONLY` ⇒ 段 650 名册查不到这一档、走回落
  cust_rank_level_938999: '等级 938999', // 同腿同形；rank＝该支四段都无的键 `CODE_MISSING` ⇒「键有值、名查不到」那一路的回落成品
  cust_rank_unset: '未设等级', // 兜底档（`custRankDist`，rank=0/NULL 归此档，禁当「等级 0」）

  // ── OD-12-C 批 5-J（`label其他` 桶·上传引用与缩略图域）──
  // 本域**只有一枚服务端产出串**；同域另一支 `upload_refs_gate.spec.ts` 的 15 枚是**测试自己喂进闸的字段名入参**
  // ＝C 类，按体例留本文件内具名常量、不进本件（进本件会把测试语料伪装成产品契约，体例同批 5-H 的 `店长`）。
  upload_illegal_path: '非法落盘路径', // 前段（全串＝`非法落盘路径: ${rel}`，`server/app/services/upload.ts:205`）＝该处抛的是**裸 `Error`** 而非 `ApiError`（无 `code` 可断）⇒落本件头行的「例外」条，体例同批 5-E 的 prompt 段与批 5-F 的 `zero_label_*`

  // ── OD-12-C 批 5-K（`label其他` 桶·绑号与限流域）──
  // 本域三支＝`user_bind_lock`（5 枚同值）／`user_bind_placeholder`（1 枚）／`user_bind_shadow_transfer`（1 枚交替形）。
  bind_attempt_rate_limited: '过于频繁', // 中段（全串＝`绑定尝试过于频繁，请 10 分钟后再试`，`server/app/controllers/UserController.ts:67` 的 `checkBindLock`）＝原判据只认这四字（`/过于频繁/`），原样搬、收紧到全串＝改判据强度须另裁。**同形不同句留痕**：`middleware/rate_limit_middleware.ts:101` 还有一句 `请求过于频繁，请稍后再试`＝通用限流中间件的**回 429** 那条，不是本域断言的对象（本域五站点同处都断 `code === 400`＝由码判据钉住是绑定码闸那句），故本枚只收闸那句、中间件那句**不进本件**
  real_wechat_already_bound: '已绑定真实微信', // 中段（全串＝`该用户已绑定真实微信，无需生成绑定码`，`UserController.ts:123`）＝原判据只认这七字，原样搬、收紧须另裁

  // 收窄为单枚，本次连单枚也无对象）。原 A 类 `AUTO_REASON_TEXT` 与 C 类 seed 分类名同批离场。

  // 本域一支 5 枚的去向＝B₁ 四枚（下面四枚＝`ItemService.ts:506 buildEditChangeSummary` 内联模板里的**字段名 label**
  // 摘要正文本体＝`${label} ${before} → ${after}` 逐键拼装、before／after 是**本 spec 自己传入的入参意图**
  // （数值／自 seed 的货位名）⇒整串收不进本件（收了＝把测试意图当成产品契约），只收服务端那一段固定 label。
  stock_edit_label_quantity: '数量', // 服务端产出＝`ItemService.ts:567` 模板 `数量 ${num(before.quantity)} → ${num(after.quantity)}` 的字段 label＝`buildEditChangeSummary` 未 export 任何 label 表⇒按 B₁ 收面值（体例同批 5-L 的 `扣本人`）
  stock_edit_label_location: '位置', // 同上 `:576`（`nameOf` 把 id 列解析成名，历史挂接值查不到时回落 `#${id}`）
  stock_edit_label_status: '状态', // 同上 `:598`＝本枚只收 label 段，其后的两个标签走 canon 同源 `DESC.item_status`（A 类），不收面值以免同源漂移时测试不再红
  stock_edit_placeholder_none: '无', // 服务端产出＝`:515`/`:525`/`:532` 三处共用的空值占位（`txt()`／`list()`／`nameOf()` 都回 `'无'`）＝摘要里「原本没填／没挂位置」的展示形

  // ── OD-12-C 批 5-N（`label其他` 桶·HTTP 入口 action 校验域）──
  // 本域两支 6 枚的去向＝B₁ 两枚（下面两枚＝`ApiController.handle` 入口闸的两条拒绝串，该函数**未 export**
  // 任何文案常量⇒按 B₁ 收面值）＋B₂ 两枚（见下面 `COPY_RE.loose_missing_action`／`bad_json_word_alternation`）。
  // 两枚都走 HTTP 错误契约（400／404）⇒按批 1 体例第 1 条同处各钉一枚 code（原为裸数字，具名化不缩窄判据）。
  action_missing_field: '缺少 action 字段', // 全串（服务端产出＝`ApiController.ts:35`，`code: 400`）＝三个站点（`bodyparser_compat` 的好 JSON 缺字段／`{}`／空 body 三条腿）断的是**逐字相等**，共用这一枚；那条腿的 `code` 判据同处具名化为 `ERROR_CODES.badRequest`
  action_unknown_prefix: '未知 action', // 前段（全串＝`未知 action 前缀: ${prefix}`，`ApiController.ts:54`，`code: 404`）＝后段是**请求自带的 action 前缀**（动态）⇒逐字整句收不进本件；原判据 `/未知 action/` 本就是包含形，改断派生 `COPY.action_unknown_prefix`＝同强度

  // 里那两处「警告文案 substring 判据」，属对端在册那条「35 行同一件债、由谁收等裁」之外的**增量**：
  // 代收它才能让 ⑩ 的并档基线停在 82 而不必为**这两枚 webp 行**抬到 84（体例＝棘轮不为登记而放宽）。
  // ⚠️ 该数在第二次并档（本链批⑱ M4）后为 **84**＝82＋对端批 6 在册的**那两枚飞书告警正文 D 类**（`perf_settlement.spec.ts:454`/`:479`，判据 ㉔ 明文钉 ≤2 且不许进单源），与本注说的 webp 两枚无关＝那两枚已在 82 之内收掉。
  // 本支两处抛／记的都是 logger 警告，不经 HTTP 错误契约＝**无 `code` 可断**⇒落本件头行的「例外」条。
  doc_image_webp_fallback_vendor: '回落厂商', // 中段（两条产出腿＝`xprj-doc-images.ts:354` fail-closed 那句＋`:387` 回读不过那句，全串各带前后缀且含动态位）＝原判据只认这四字，原样搬、收紧到全串＝改判据强度须另裁；同值多站点只数一次（两站点共用本枚）
  doc_image_webp_gate_uninjected: '未注入', // 中段（全串＝`[xprj-doc-images] WebP 政策已开但 SSIM comparator 未注入——fail-closed：…`，`xprj-doc-images.ts:354`）＝原判据只认这三字，原样搬。**刻意不收 `SSIM`**＝纯 ASCII 词、不属本表管的「中文面值」面，留在 spec 里不产生第二份中文真源
  // ── 业绩考核与均分标记的三个编辑位（方案  §7／批 6）──
  // 前三枚＝服务端 `err.badRequest` 抛出；后两枚＝Vine 校验文案（`validateSchema` 首个错误即 400 的 msg），
  // 两条腿都经 HTTP 错误契约⇒各钉一面 400 码。
  perf_enabled_not_bool: 'perf_review_enabled 须为布尔值', // `TeamsController.ts:227` settings 逐键白名单的判型腿
  perf_reward_below_min: '奖励标准不得低于最低标准', // `TeamsController.ts:240` R20 阈值倒置＝写入时拒
  xprj_staff_not_in_snapshot: '笑铺账号不在快照内，请先点「同步员工」', // `BindService.ts:233` 与 `SplitFlagsService.ts:34` 同一句（标记写腿刻意复用绑定腿的文案）
  member_perf_review_enabled_format: '是否参与业绩考核格式不正确', // `validators/team-members.ts:147`（member.update 的 perf_review_enabled.boolean）
  xprj_split_source_format: '均分账号标记格式不正确', // `validators/xprj.ts:213`（bind_save 的 is_split_source.boolean）
  //     `SalesService.internalBillSnapshot` 六枚 fail-fast 全串＋关联货品错配闸一枚＋正整数闸一枚）。
  xprj_goods_spu_ids_invalid: '关联货品筛选参数非法（须为正整数数组）', // 全串
  // ── 经营利润本地录入轨入口批（；方案 `docs/方案/-经营利润本地录入轨入口方案.md` §3.2）──
  // code 一侧七枚全部经 HTTP 错误契约 ⇒ 每枚同断 `ERROR_CODES.badRequest`（400）或 `notFound`（404），批 1 体例第 1 条触发。
  // ⚠️ 首枚**不是本批新造句**＝`BindService.ts:217` 的店铺腿早已抛这一句（当时零站点、未入单源），
  //   本批费用腿刻意复用同一句 ⇒ 一枚键承接两条产出腿（体例＝同值多站点只数一次）。
  xprj_shop_not_in_snapshot: '笑铺团队不在快照内，请先点「同步团队」', // 全串（产出腿＝`BindService.bindSaveData` 店铺分支＋`ExpenseService.saveExpenseData`，两支同句）
  xprj_expense_not_found: '费用行不存在', // 全串（产出腿＝`ExpenseService.saveExpenseData` 的带 id 分支＋`removeExpenseData`＝同一句两站点，只数一次；`err.notFound`⇒404）
  xprj_expense_amount_not_positive: '费用金额须大于 0', // 全串（产出腿＝`ExpenseService.assertAmount`）＝**语义**腿：`0`／`0.00` 过得了 Vine 的形（正则不收符号、位数不限非零），拦在本层，禁把判据挪回格式层冒充「金额非法」
  xprj_expense_amount_format: '费用金额非法（须为不超过 99999999.99 的数字，最多两位小数）', // 全串（产出腿＝`validators/xprj.ts` 的 `xprjExpenseSaveMessages['amount.regex']`，经 `validateSchema` 首错即 400）
  xprj_expense_type_enum: '费用类型非法（仅支持 rent / labor / utility / misc）', // 全串（产出腿＝同消息表 `expense_type.enum`）＝四枚值域点名在括号里，与 Service 的中文标签表 `EXPENSE_TYPE_LABELS` 是**两面**（入参面认英文键、出参面吐中文），禁互相顶掉
  xprj_expense_date_invalid: '费用发生日期非法（日历上不存在这一天）', // 全串（产出腿＝`ExpenseService.assertCalendarDay`）＝形在 Vine（`DATE_RE`）、历在本层，`2026-02-30` 这一支走此处；尾段不带被测入参＝含插值的面值进不了单源
  xprj_expense_range_inverted: '费用区间非法（起点晚于终点）', // 全串（产出腿＝`ExpenseService.listExpenseData`）＝与读路径那枚 `xprj_date_range_invalid_segment`（`营业日区间非法`，产出方＝`support/read.ts:281`）**同判据不同产出句**⇒各钉一枚，禁并键（并了以后改统计侧那句会绊倒录入侧）
  // 本域一支 3 枚的去向全在 B₁（两支站点共用同一枚中段面值＋一枚全串），A／B₂／C／D 类各 0 枚；
  // 三条判据同处的 code 判据是 `assert.notEqual(j.code, 0)`＝0 是**成功码**、`ERROR_CODES` 里根本没有这一档⇒
  // 批 1 体例第 1 条在本域不触发（体例不适用，不是漏做）。
  item_master_name_taken_segment: '已被占用', // 中段（全串＝`分类名称已被占用（可能与已删除分类同名）`，`ItemService.ts:3287`，`code: 400`）＝括号那半句会随「能不能复活软删档」的说法变，原判据 `/已被占用/` 刻意只认这中段⇒收中段、谓词逐字不变（`COPY` 派生的就是 `/已被占用/`）
  item_master_edit_no_fields: '没有要修改的字段', // 全串（`ItemService.ts:3335`，`code: 400`）＝与箱子域那枚 `box_update_nothing_to_change: '没有要修改的内容'`（`BoxService.ts:219`）是**两条不同产出串**，同义不同字＝各钉一枚，不许合并
  // 同域 `:248` 那枚 `/未知参数/` **不在这支的桶读数里**⇒本批不接、不为其造键（接一枚不在桶里的串＝读数不降而单源多一枚，等于把账做虚）。
  md5_chunk_positive_integer: '正整数', // 中段（两条产出腿＝`md5-vendor-backfill.ts:123` 全串 `--chunk 必须为正整数，收到=${…}`＋`:164` 全串 `--chunk 需为正整数：${a}`）＝两句措辞不同、共有面只有这三字⇒原判据 `/正整数/` 本就是包含形，原样搬、收紧到任一全串＝改判据强度须另裁；同值两腿共用一枚（只数一次）。该腿是 CLI 解析／`Error` 抛出，不经 HTTP 错误契约＝**无 `code` 可断**⇒落本件头行的「例外」条

  // ── OD-12-C 批 5-Q（`label其他` 桶·建档权限闸报错域）──
  // 本域 3 行／2 支的去向全在 B₁＝**只一枚**面值（同一句被两支持站点共用＝「同值多站点只数一次」），A／B₂／C／D 类各 0 枚；
  // 产出方＝同一个权限位（`item.master.manage`）的闸在 `ItemService.ts:329`／`:718` **两处抛逐字同一句**⇒一枚承接两腿；
  // 两支站点的 code 判据一侧本批**零处翻动**＝`tenant_read_scope:223` 是 `assert.notEqual(j.code, 0)`（0＝成功码、`ERROR_CODES` 无此档），
  // `item_master_defaults_s1:349` 那支走 `assert.rejects`＋谓词、同处**根本没有码判据**⇒批 1 体例第 1 条在本域不触发（体例不适用，不是漏做）。
  item_master_create_role_segment: '老板与区域主管', // 中段（全串＝`新建分类仅限老板与区域主管，请挂到已有分类或联系其新增`，`err.forbidden`⇒`code: 403`）＝后半句「请挂到已有分类或联系其新增」是引导语、会随入口话术变，原判据 `/老板与区域主管/` 刻意只认**点名找谁**那一中段⇒收中段、谓词逐字不变（`COPY` 派生的就是 `/老板与区域主管/`）。⚠️ 服务端这句把物品主档叫**「分类」**（在册命名口径＝呈报 ④，等裁），本枚只收中段⇒不受该措辞影响

  // 本域 2 行／2 支的去向全在 B₁＝**只一枚**面值（同一枚被两支各一处站点共用＝「同值多站点只数一次」），A／B₂／C／D 类各 0 枚；
  // 两支站点的 code 判据一侧本批**零处翻动**＝`item_master_tenant_guard:127` 是 `assert.notEqual(j.code, 0)`（0＝成功码、`ERROR_CODES` 无此档），
  // 另一支 `item_archive_eligibility:180` 断的是**成功出参里的字段**（`archive_blockers`）＝同处**没有码判据**⇒批 1 体例第 1 条在本域不触发（体例不适用，不是漏做）。
  item_archive_hidden_team_blocker: '另有团队仍有库存', // 全串（＝上面那枚 `parts.push` 追加的**整段**阻塞项，不可归档时与其它「店名 尚有 N 件」并成 `archive_blockers`／400 msg）＝两处原判据都是包含形（`assert.match(j.msg, /另有团队仍有库存/, …)` 与 `assert.match(detailHidden.data.master.archive_blockers, /另有团队仍有库存/)`），`COPY` 派生的正是 `reEscape(面值)`⇒**谓词逐字不变**（连旗标都没有）。刻意不钉整条 `archive_blockers`＝里面含**动态店名与件数**，且越租户面**必须不点名**（同支 `:176—:179` 那条「禁泄漏越租户店名」的 `assert.ok(!includes(...))` 才是本域主判据）⇒只钉这一枚不点名措辞

  // ── OD-12-C 批 5-T（`label其他` 桶·微信占位昵称域）──
  // 本域 2 行／2 支的去向全在 **B₁**（服务端产出串收进单源面值表），A／B₂（`COPY_RE` 形态类）／C／D 类各 0 枚；同一枚面值被两支各一处站点共用＝只数一次。
  // 两处原判据都是 `assert.equal(…, '微信用户')` 的**逐字相等**形⇒按本件头行体例引 `COPY_TEXT.<key>`（字符串本体）而不是派生的 `COPY`＝本链第一次整域两处都是逐字相等引用形。
  // 产出腿**两条**（分处两文件）＝`AuthController.ts:136` 的 `nickname: nickname || '微信用户'`（登录落库＋出参）与
  // `app/transformers/team-member.ts:70` 的 `user?.nickname || '微信用户'`（成员列表显示兜底，同处 else 分支产 `待加入`）；
  // ⇒一枚键承接两条腿，守卫 ㉚ 的绊线二把**两句原文各按逐字**钉（不是出现次数＝本域两腿各一，改措辞才该红）。
  // ⚠️ 本域特有的一面＝这枚面值在 **app 侧本身是多源字面量**，且不只是文案、还被当**判据**用：
  // `AuthController.ts` 现查共 6 处＝`:136`/`:142` 两条赋值腿＋`:149` 一处口径注释＋`:153`/`:265`/`:430` 三条
  // `nickname !== '微信用户'` 的 `profile_complete` 判定腿；另 `team-member.ts:70` 一条赋值腿、`admin-user-list.ts:43` 一条判定腿、
  // `commands/notification_backfill_orig_to.ts` 两处（`:31` 一枚 `const PLACEHOLDER`＋`:6` 一处说明注释）＝共 **4 个文件 10 处**（逐文件 `grep -c` 现查 6／1／1／2）。
  // 收成 app 侧导出常量（A 类正解）要动 `server/app/**`＋`server/commands/**`＝本批授权面外⇒**只呈报不代位**。
  // 两支站点的 code 判据一侧本批**零处翻动**＝`auth.spec.ts:90` 同处断的是 `body.code === 0` 的**成功出参字段**、
  // `transformers.spec.ts:280` 那支是**纯 transformer 单测**不经 HTTP 错误契约⇒批 1 体例第 1 条在本域不触发（体例不适用，不是漏做）。
  wechat_placeholder_nickname: '微信用户', // 全串（＝上面两条产出腿的 `||` 右侧兜底值，也是 `profile_complete` 判定的比较基准）＝两处原判据是 `assert.equal` 逐字相等⇒引 `COPY_TEXT` 本体后**面值一字未动、判据强度一字未动**（不收进 `COPY_RE`＝本域没有形态类／交替形判据）。这枚占位存在的**理由**是资料必填契约（新用户无昵称→落占位→`profile_complete=false`→前端必填；见 `AuthController.ts:149` 注释＋`auth.spec.ts:91` 同处那条 `profile_complete` 为 false 的断言）⇒守卫 ㉚ 绊线五据此把该联动判据钉住，删断言也能让本域面值离开比较位、但不许让它离开契约

  // ── OD-12-C 批 5-U（`label其他` 桶·出库原因解析失败兜底文案域）──
  // 本域 2 行／2 支的去向全在 **B₁**＝服务端那条拒绝语只有**一条**产出腿；A／B₂（`COPY_RE` 形态类）／C／D 类各 0 枚。
  // 两处原判据都是**包含形**＝一处正判据 `assert.match(j.msg, …)`（`team_scope_batch2.spec.ts:100`）＋一处**负判据**
  // ⇒按本件头行体例引**派生的 `COPY.<key>`**（`reEscape(面值)`＝谓词逐字不变、连旗标都没有），不引 `COPY_TEXT` 本体（那是给逐字相等位用的）。
  // 产出腿唯一一条＝`ItemService.ts:1266` 的 `if (!rule) throw err.badRequest('未知出库原因')`
  // （`resolveOutReason` 按 key 解析不到规则表行时的兜底；走 `err.badRequest`⇒`code: 400`）⇒守卫 ㉛ 的绊线二钉**这句原文逐字**、不按出现次数
  // ＝该文件现查 `未知出库原因` **2 处**＝`:1266` 那条腿＋`:897` 一处口径注释（按次数钉会让「改注释」这种无关动作判红）。
  // ⚠️ 本域特有的一面＝单源里**早已存在**一枚覆盖同一句的**交替形负判据**
  // `COPY_RE.unknown_out_reason_rejected`（批 5-P 迁入，站点＝`item_extra_rollback.spec.ts:126`
  // 的 `assert.ok(!COPY_RE.unknown_out_reason_rejected.test(thrownMsg), …)`＝断异常消息里不许出现「未知出库原因」或「未知原因」，
  // 出现＝`dispose` 没被解析、故障来自注入点之外）。两串**不同源**＝`未知出库原因` 产自 `ItemService.ts:1266`、
  // 并成本枚引那枚交替键＝给两条判据各加上「或 未知原因」＝**放宽**；反过来把交替键拆成两枚逐字键＝要改那条负判据的谓词＝**加强**；
  // 两向都改判据强度、须另裁（呈报）。守卫 ㉛ 的绊线二第二枚据此把那枚交替键的**原文逐字**钉住＝撤键／改词先红。
  out_reason_unresolvable: '未知出库原因', // 全串（＝`ItemService.ts:1266` 那句 `err.badRequest(…)` 的整段文案；两支都只断「包含这一段」，不钉前后缀）

  // 本域 2 行／2 支的去向全在 **B₁**＝两枚各承接**一条**服务端产出腿；A／B₂（`COPY_RE` 形态类）／C／D 类各 0 枚。
  // 两支的谓词**不同形**＝`expense_approver_guard.spec.ts:73` 是 RegExp 位（`assert.match(j.msg, /…/)`）⇒引派生的 `COPY.<key>`；
  // `member_leave.spec.ts:194` 是**字符串位**（`String(e1.message).includes(…)`）⇒引 `COPY_TEXT.<key>` 本体
  // ＝沿用本件既存在册先例（`ai_prompt_*` 那几枚同样是 `.includes(COPY_TEXT.…)` 位；同族先例
  // ⚠️ 把 `.includes` 翻成 `.test` 才是体例第一句的正常路径，但那要改谓词形＝本批不改（谓词逐字不变优先）。
  // 与 `TeamMembersController.ts:475` 的 `if (member.status === 'active') throw err.badRequest('成员已在职')`（`team.member.rejoin` 负例腿）。
  // ⇒守卫 ㉜ 的绊线二把**两句原文各按逐字**钉；`:475` 同函数下一腿 `仅离职成员可恢复在职（当前状态 ${…}）` 已是既存键 `member_rejoin_gate`（含动态后缀＝形态类，走 `COPY_RE` 那侧的只有它既有那一枚，本批不并键）。
  // ⚠️ 本域特有的一面＝**两支的 code 判据面不等**＝`member_leave.spec.ts:194` 那处 `assert.ok` 只断文案、**没断 `e1.code`**
  // （同用例的下一处 `:199` 却断了 `e2.code === ERROR_CODES.badRequest`）；`expense_approver_guard.spec.ts:72` 是 `assert.notEqual(j.code, 0)`（＝只断「非成功」，不点具体 400）。
  // 补齐＝**加强判据**（本链在册口径＝与批 5-U 呈报 ② 同形、只呈报不代位），本批两处 code 面一字未动。
  expense_approver_unresolvable: '无法解析报销审批人', // 前段（全串＝无法解析报销审批人（老板未配置），请先完善店铺老板信息；原判据只认这七字，收紧到全串＝改判据强度须另裁）
  member_already_active: '成员已在职', // 全串（＝`TeamMembersController.ts:475` 那句 `err.badRequest(…)` 的整段文案；站点是 `.includes` 字符串位⇒引本体、谓词与面值都一字未动）

  // ── OD-12-C 批 5-W（`label其他` 桶·借贷归还域）──
  // 本域 2 行／2 支的去向全在 **B₁**＝两枚各承接**一条**服务端产出腿，且两条腿同在 `LendingService.ts`（`:428` 与 `:443`）；
  // A／B₂（`COPY_RE` 形态类）／C／D 类各 0 枚。两支谓词**不同形**＝`domain_medium.spec.ts:436` 是**字符串位**
  // （`assert.match(String(e.message), /…/)`）⇒引派生的 `COPY.<key>`（`reEscape(面值)`＝谓词逐字不变、连旗标都没有）。
  // ⚠️ 本域第一面＝**这枚字段名是服务端硬编码的，不是测试喂进闸的入参**——与本件批 5-J 那枚枚注划走的 C 类正好相反：
  // `upload_refs_gate.spec.ts` 的 15 枚字段名是**测试自己传给 `assertUploadRefs` 的 label**（＝测试语料、不进本件），
  // 测试只传 `return_photo_urls`⇒「归还照片」是**产品侧口径**（闸把 label 拼进 `…未成功上传（…），请删除该…后重新上传`，出现两次），
  // 判据断的是「报错须带这个字段中文名」＝断服务端产出，符合本件「只收服务端产出的文案」的边界。
  lending_return_photo_field: '归还照片', // 字段中文名（产出腿＝`LendingService.ts:428` 实参；闸拼出的全句含动态 `（${shown}）` 插值⇒只收 label 这一枚，站点判据本就只断「带不带这个字段名」）
  lending_borrow_row_missing: '未找到借入库存行', // 前段（全串＝未找到借入库存行，无法归还（可能已被删除或已调拨），`LendingService.ts:443`）＝原判据只认这七字，收紧到全串＝把「禁降级猜行」换成「必须是这一句后半」＝改判据强度须另裁

  // ── OD-12-C 批 5-X（`label其他` 桶·跨支拼域首批＝§5.30 名册的「乙·待迁」前 8 行／8 支）──
  // 本批是裁「按你说的办」第二刀（**允许跨支拼域、每批 5—8 枚**）落地的**首批**＝把散在 8 支里的「有服务端产出腿」的面值
  // 一次收走（按旧口径「一域一支」得起 8 批）。⚠️ 批量口径照 §5.30 在库原文＝**本批取 8 行（上限档）、乙类余 2 行留批 5-Y**
  // 本域 8 行去向＝**5 枚新 `COPY_TEXT`＋2 枚新 `COPY_RE`＋1 枚复用既存键**（`batch_split_undo_gate`＝该站点的手抄面值
  // 早被批 5-C 覆盖，本批只把判据接过去＝零新键）⇒新增键 7 枚＝在「每批 5—8 枚」内。
  // **不是服务端产出**：该用例断的是 `ShiftPunchTransformer` 把**测试自己 mock 的入参**原样带出
  // 且同处配的是 `source: 'task_completed'`＝**两条不同的腿**、本支根本没经过它⇒该格属甲·判完结的 **C 类语料**，
  // （接了＝把测试语料冒充产品契约，桶里那个降是假降）⇒批 5-Y 的守卫据此钉「该支不许引本件」。
  // 引用形三面（守卫 ㉟ 绊线三＝一对方向绊线 ×8）＝逐字相等／`.includes`／`assert.equal` 字符串位 **3 处**引 `COPY_TEXT` 本体
  // （`wechat_auth_degrade:163` 的 `===`／`location_display_scope:262` 的 `.includes`／`inspect_image_url:233` 的 `assert.equal`）、
  // RegExp 位 **3 处**引派生 `COPY.<key>`（`reEscape(面值)`＝谓词逐字不变、连旗标都没有）、
  // 交替／宽泛前缀 **2 处**引 `COPY_RE`（本链首批真用该档）＝3＋3＋2＝本批 8 枚站点。
  // 八处站点的 code 判据面＝**三处**触发本件头行体例的「同处具名化」（`form_mount.spec.ts:101`／`location_display_scope.spec.ts:260`／
  // `form_submission_400_trace.spec.ts:207` 的裸 `400`→`ERROR_CODES.badRequest`＝零语义，体例同 ⑬／⑮／⑯／㉝）；
  // **四处**同处**根本没断 code**（`item_batch_merge:130`／`item_unit_single_source:270` 的 `assert.rejects` 只给正则、
  // `form_submission:147` 只断 `threw`、`wechat_auth_degrade:163` 的谓词只比 `message`）＝补齐属**加强判据**
  // ⇒与批 5-U 呈报 ②／批 5-V 呈报同形、**只呈报不代位**；另**一处**是成功出参（`form_submission_inspect_image_url:233`）
  // ＝不经 HTTP 错误契约⇒体例第 1 条不触发。
  mount_slot_immutable: '挂载点不可变更', // 前段（全串＝挂载点不可变更，请删除后新建，`FormMountService.ts:120`）＝原判据只认这六字，收成全串＝把「包含」换成「整句」＝改判据强度须另裁
  inspect_no_image_summary: '无图片', // 全串（＝`FormSubmissionService.ts:184` 无图字段直接返回的 `summary` 兜底值，同处 `score: 0, passed: true`）＝服务端**不经错误契约**产出（通过项没有 code 可断）⇒本件头行「例外」那一类
  item_unit_required: '单位必填', // 全串（`ItemService.ts:3305` 的 `if (!u) throw err.badRequest('单位必填')`＝改档案单位传空白／非串时的拒绝语；与既存键 `unit_empty`「单位不能为空」**不同句**＝那是建档侧的空值腿、本枚是编辑侧 trim 后的空值腿，不并键）
  location_delete_ref_gate: '登记为所在位置', // 中段（全串＝`LocationsController.ts:232` 的插值模板 `该货位仍有 ${parts} 登记为所在位置（…）…`，`${parts}`＝动态件数／只数）＝刻意不钉整句＝句里带动态量、且前后段各有分支；站点是 `.includes` 字符串位⇒引本体
  // ── 以下一枚＝OD-12-C 批 5-Y（`label其他` 桶·乙类收尾枚）迁入：服务端 action 标签表的逐字面值。
  //    产出腿＝`server/app/transformers/schedule-flow.ts:20` 的 `SCHEDULE_FLOW_PREFIX_LABEL['schedule.publish']`；
  //    ⚠️ 同一张表的下一枚 `清理草稿`（`:23`）在 `schedule_flow.spec.ts:455` 被断的是**同一个函数**，但它落在分拣器的『状态』桶
  //    ＝本链另一条已收口的域（批 2 体例），本批**不**顺手接单源（老板在册裁「裁定只改点名处」），该处观感差异见报告 §9.54 呈报。
  schedule_publish_action_label: '发布排班', // 全串（`schedule-flow.ts:20`＝`actionLabelOf('schedule.publish')` 的表值，无插值、无动态件）＝站点是 `assert.equal` 逐字相等位⇒引本体
  wechat_auth_unavailable: '微信登录服务不可用', // 全串（`wechat-auth.ts:105` 的 `throw err.server('微信登录服务不可用')`＝对外固定文案、真因只入日志）＝站点是 `e?.message === …` 逐字相等⇒引本体
  // ── 以下一枚＝OD-12-C 批 5-Z（`label其他` 桶·丁类现查后落地的那枚**真契约**）迁入：成员昵称的「待加入」兜底值。
  //    产出腿＝`server/app/transformers/team-member.ts:70` 的 `row.user_id ? user?.nickname || '微信用户' : row.nickname_hint || '待加入'`
  //    ＝与既存键 `wechat_placeholder_nickname`（`'微信用户'`，批 5-T 迁入）落在**同一行的两条兜底腿**上⇒各自一枚、不并键（并了＝两个语义共享一个键名，改名时分辨不出动的是哪条腿）。
  member_pending_nickname: '待加入', // 全串（同上的 `||` 右侧，无插值、无动态件）＝站点是 `assert.equal` 逐字相等位⇒引本体
  // ── 以下三枚＝OD-12-C 批 5-AA（`label其他` 桶·丙类刀一）迁入：三枚**服务端产出腿本来就存在的整句**。
  //    ⚠️ 本批与历批的差别＝逐字裁「按理推荐的做」＝**准许把片段形判据收紧成全串**（历批一律「本体一字未动」，
  //    本批三处的判据**变严**：服务端改这一句话，测试当场红）。三处原判据各只认 3—7 字的片段（`排序列表`／`单层`／`成员资格已失效`），
  //    而三条产出腿都只有这一句整形⇒留片段等于把「这句话还在」当成「这个语义还在」，键存全句、站点仍引片段＝单源与判据强度脱节，故取「站点改钉全句」这一种诚实迁法。
  purpose_reorder_list_missing: '缺少用途排序列表', // 全串＝`app/validators/purposes.ts:31`／`:32`／`:34` **三枚 key 同值**（`purpose_ids.required`／`.array`／`.array.minLength` 三条拒绝腿各挂同一个 msg）⇒三腿一枚键承；⚠️ 同表 `:35` 的 `purpose_ids.array.maxLength` 是**不同一句**（`用途数量过多`），不同语义不同键，禁并；站点是 `assert.match` **RegExp 位**⇒引派生 `COPY.<key>`。`teams.ts:47/48` 的 `缺少店铺排序列表` 是**不同域不同句**，也不并键。
  purpose_single_layer_parent_rejected: '用途为单层，不能设置上级用途', // 全串＝`PurposesController.ts:140`（create 腿）＋`:255`（update 腿）**两处 throw 同一句**⇒一枚键承两条腿（体例同批 5-S 的 `另有团队仍有库存`）；站点是 `assert.ok(String(bad.msg).includes(…))` **字符串位**⇒引 `COPY_TEXT` 本体，不引派生 `COPY`。守闸出处＝2026-09-28 老板裁「封死」＋方案 2026-09-25 §四 不变量 2（`parent_id` 恒 0）。
  membership_revoked_team_forbidden: '成员资格已失效，无权访问该店铺', // 全串＝`app/auth/team-access.ts:94` 的 `throw err.forbidden(…)` **唯一产出腿**（`rbac.ts:196` 那处命中只是注释，不构成第二腿）；站点是 `assert.match(String(e.message), /…/)` **RegExp 位**⇒引派生 `COPY.<key>`。⚠️ `TeamMembersController.ts:623` 的 `仅可撤销待加入的邀请` 与本枚无关（不同域不同句，不并键）。
  // ── 以下一枚＝OD-12-C 批 5-AB（`label其他` 桶·丙类收官＝刀二）迁入：出库原因默认规则表的**表值 label**。
  //    逐字裁「甲·本链先现查归类，按结果直接办」⇒先现查再办、不预先猜类。
  //    现查结论＝**B₁ 真契约**：产出腿＝`server/app/controllers/StockReasonRulesController.ts:29` 的
  //    `{ direction: 'out', key: 'useup', name: '已使用', … builtin: true }`，经同文件 `ensureDefaultReasons()`（`:51`，
  //    ⚠️ 与历批的差别＝这一枚**不是**错误文案，而是播种进库的默认规则 label＝体例同批 5-Y 的 `schedule_publish_action_label`
  //    （同为服务端表值），故仍进本件、不进 spec 手抄。
  stock_reason_builtin_useup_name: '已使用', // 全串（`:29` 表值，无插值、无动态件）＝站点是 `.some(r => r.name === '…')` 里的**字符串相等位**⇒引 `COPY_TEXT` 本体，不引派生 `COPY`（`assert.match` 拿到字符串会当场抛）。本链第一枚「谓词内相等位」的引用形：面值在箭头函数体内、不在 `assert.*` 的顶层实参位，但仍是**被比较侧**。
  //    与「日记统计①②」同批收单源＝新写 spec 按批 1 体例一开始就引单源，不留第二份手抄件）。
  //    四处原判据全是 `.includes(中文片段)` 的**包含形**⇒一律引派生 `COPY.<key>`（`assert.match` 语义等价、谓词强度一字未动）；
  //    其中三枚刻意只收**前段**＝全串含动态插值或引导语，收成任一全串＝改判据强度、须另裁（体例同 `form_disabled_no_edit`／`stat_zero_denominator`）。
  xprj_date_range_invalid_segment: '营业日区间非法', // 前段（全串＝`营业日区间非法（起点晚于终点，date_from 须不晚于 date_to）`，产出腿＝`app/services/xprj/support/read.ts:281` 的 `err.badRequest`，跨字段判据在 `parseFilters`）＝站点只认「点名这一判据」那一段，不收括号里的引导语
  xprj_keyword_too_long_segment: '关键词过长', // 前段（全串＝`关键词过长（最多 64 个字符）`＝模板产出，`KEYWORD_MAX` 见 `app/validators/xprj.ts:69`）＝数字位是被测上限值、由该支 `KEYWORD_MAX` 自己算，句里括注收进单源＝把「上限改了要红两处」写成两份真源
  xprj_back_lane_axes_same_set_segment: '营业日轴与制单轴同集', // 前段（全串＝`营业日轴与制单轴同集（各 5 单）`＝模板产出，产出腿＝`app/services/xprj/StatsService.ts:278`）＝件数位随探针入参变，括注不进单源；同处的**负判据**另有 `COPY_RE.xprj_back_lane_same_set_word`（那条只认「同集」二字＝刻意更宽的形，不收成本枚前段）
  xprj_back_lane_no_valid_bill: '可见作用域内无有效单', // 全串（＝`StatsService.ts:272` 三元的空值面分支，静态字面量、唯一产出腿）＝这句是「探针读不到单」的口径说明，随 hint 一起出网
  xprj_team_param_invalid_segment: '店铺参数非法', // 前段（全串四枚产出腿各一：`app/services/xprj/support/read.ts:305`＝team_ids 形带动态尾串「收到：${值}」、`:364`＝显式全量通道 `read_all_xprj_shops` 形带同一式动态尾串（2026-10-07 甲-2 通道新增，两代契约共用本件⇒两句逐字同形）、`:422`＝legacy 单值形 `店铺参数非法（传笑铺团队 id 或 "all"）`、`app/services/xprj/AbnormalService.ts:63`＝异常域同句复写）＝站点只认这一句头；括号里的引导语与动态尾串不进单源＝收进来的话同一判据在四处各存一份真源，改一句要红四处

  //    触发面＝对端两批（业绩卡批 `53b5c6cc6`／待办卡面批 `1c5a0f7d2`）新写进 spec 的中文面值共 13 格落进
  //    `label其他`（现查 93＞基线 83）与「状态」（现查 8＞基线 5）两桶、无人认领⇒按「棘轮不为登记而放宽」
  //    逐枚**真迁**＝基线一字不抬也不压、名册零增删（桶读数迁回 83／5）。逐枚产出腿见行注。
  //    ⚠️ 本段多枚只收**单词段／前段**＝服务端在同一句里拼动态件（配置天数／seed 金额／缺口件数／当日日期），
  //    单源只收不随入参变的那一段；站点把键与动态件**重新拼成逐字相等**判据＝判据强度一字不减
  //    （体例同批 5-I 的 `连坐` 单词段）。
  //    ⚠️ 全角括号与冒号**不是**汉字（判据的 `CJK` 只认 `[\u4e00-\u9fff]`）⇒「（日期）」的括注留在站点、键里不收，
  //    既不改判据也不留第二份真源。
  xprj_abnormal_card_negative_balance_title: '负余额客户', // 全串（唯一产出腿＝`app/services/xprj/AbnormalTaskService.ts:154` 的 `title: '负余额客户'`＝异常卡①标题，无插值、无动态位）＝站点是 `assert.deepEqual` 的数组元素位⇒引 `COPY_TEXT` 本体
  xprj_abnormal_card_ship_overdue_title_prefix: '以下销售订单已下定超过', // 前段（全串＝`以下销售订单已下定超过 ${days} 天`，唯一产出腿＝`AbnormalTaskService.ts:177`（卡②销售订单超时未发货腿，days＝`xprj.abnormal_ship_days`）。⚠️ 老板 2026-10-09 令「以下订单已下定」要写明单据类型⇒卡②／卡③各一枚键、禁再并一枚（并＝一枚键顶两句，另一句改字测试不红）；天数是 K2「标题天数取系统配置」那枚动态读数、禁进单源＝写死即把「改配置要同步」这条判据洗成常量比对）
  xprj_abnormal_card_pur_overdue_title_prefix: '以下进货订单已下定超过', // 前段（全串＝`以下进货订单已下定超过 ${days} 天`，唯一产出腿＝`AbnormalTaskService.ts:189`（卡③进货订单超时未到货腿，days＝`xprj.abnormal_pur_days`）＝与上一枚同句不同单据类型，2026-10-09 起拆两枚各承一条腿；动态天数位同上、不进单源）
  xprj_abnormal_card_balance_metric_prefix: '余额', // 单词段（全串＝`余额 ${dec(r.balance)}`，唯一产出腿＝`AbnormalTaskService.ts:163`＝卡①右位指标）＝其后的金额是该支自 seed 的 `balance`（C 类语料，进单源＝把测试数据冒充产品契约，改 seed 即红、红得没有信息量），句里只有「余额」二字是产品文案＝同二字不同产出方⇒不并既存键
  xprj_abnormal_card_days_text_prefix: '已下定', // 单词段（全串＝`已下定 ${N} 天`，产出腿＝`AbnormalTaskService.ts:97` 的 `daysText()`，由 `billItem:140` 与制单日以 ` · ` 拼成卡面副行）＝N＝`@app/common::daysUntil` 现算的动态读数、不进单源；站点把 seed 的 `DAY` 与本键重拼整句＝逐字强度不减
  xprj_abnormal_card_unshipped_qty_prefix: '未发', // 单词段（全串＝`未发 ${gap} 件`，产出腿两条＝`AbnormalTaskService.ts:175`（细行缺口回调）／`:178`（条目 metric 位）＝同句两站点共用一枚、只数一次）＝件数是镜像 seed 的 `rest_num`／`num - deliver_num`、动态位不进单源。⚠️ 卡③那枚 `欠 ${gap} 件`（`:187`／`:190`）**不进本枚**＝不同产出句，且站点原判据只认「欠 3 件」里的单字词、判据②取不到 ≥2 汉字段⇒从未落桶，本批不代位收口（收＝凭空给单源加一枚无人断的键）
  xprj_abnormal_task_name: '笑铺日记异常待追清单', // 全串（产出腿＝`server/database/migrations/243_seed_xprj_countersign_templates.ts:19` 播种的 `task_templates.name`；实例名由 `app/tasks/xprj_abnormal_task.task.ts:66` 拼成 `${tpl.name}（${day.slice(5)}）`＝K2「待办名带日期」）＝日期位由该支按东八今日现算、不进单源。⚠️ 不走 A 类（改断 migration 里的 `XPRJ_TEMPLATES`）＝该常量未 export，不为凑同源去扩迁移文件的导出面（体例同批 5-Q／㉑ 那两条「不为凑 A 类扩 app 面」）
  xprj_daily_insight_report_name: '每日营业洞察报告', // 全串（产出腿三条＝迁移 243 `:24` 的模板名（待办名由生成腿拼日期）、`app/services/hotitem/ReportTaskService.ts:166` 卡标题的**带日期形**与**不带日期形**＝同一句在两处三元各出一次）＝多站点同值只数一次一枚键（体例同批 5-I 的 `任务已关闭`）；`（MM-DD）`括注是报期动态位、不进单源
  xprj_perf_origin_label_same_team: '本店', // 全串（唯一产出腿＝`app/services/xprj/PerfService.ts:233` 的 `if (refId === rowTeamId) return '本店'`＝业绩来源贴名的本店分支；他店分支返回店名、均分分支拼 `均分自 ${…}`＝两句皆动态、不进单源）＝站点是 `assert.deepEqual` 的期望元素位⇒引 `COPY_TEXT` 本体
  // ── 以下两枚＝ 追平后代迁（OD-12-C 守卫 ⑦／⑨／⑩ 既存红收口）＝对端  两支新用例
  //    正解**真迁**（体例同批I-3i「不走分账登记、直接真迁」）＝『错误提示』2 枚。逐枚产出腿见行尾注。
  //    无服务端产出腿的落桶面值不进本件单源（该支自 seed 的入参／文档叙述／反事实拼接串），按 C 类正解
  //    提**本支具名常量**或改断裸数值。
  attachment_save_failed_prefix: '附件落盘失败', // 前段（全串＝`附件落盘失败: ${first?.message ?? 'unknown'} (${first?.type ?? ''})`，腿＝`app/services/upload.ts:96`）＝尾段是被测入参本体，钉进判据＝把测试语料当产品契约；站点原判据是 `assert.rejects(…, /附件落盘失败/u)` 的「包含」形⇒引派生 `COPY.<键>`（`reEscape` 后谓词逐字不变）。此枚是裸 `Error`（不经错误契约）⇒无码可断，只断文案（本件头行的例外那一档）
  config_key_not_registered_mid: '未在 canon 注册', // 中段（全串＝`配置 key 未在 canon 注册: ${key}`，腿＝`app/services/ConfigService.ts:153`）＝尾段键名是被测入参本体；站点原判据 `/未在 canon 注册/` 的「包含」形⇒引 `COPY.<键>`。同为裸 `Error`⇒无码可断
  //    产出腿两条＝`app/services/LeaveService.ts:227` 与 `:1097` 的 `throw err.badRequest('店内无审批人，无法提交')`
  //    （同一句在 requestLeave 的两条解析路径各出一次＝n1 候选为空那一支的拒签语，逐字同串⇒一枚键承两条腿，
  //    体例同批 5-R「同一条判据被多站点共用、一枚键承接」）；站点是 RegExp 位⇒引派生 `COPY.<key>`。
  leave_no_approver: '店内无审批人', // 前段（全串＝店内无审批人，无法提交）＝原判据只认这五字，收成前段＝**不改变现有判据强度**（收紧到全串须另裁，体例同 `expense_approver_unresolvable`）
} as const

const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 由 `COPY_TEXT` **派生**的「包含」判据：面值只写在上面那张表里，这里不复制第二份。 */
export const COPY = Object.fromEntries(
  Object.entries(COPY_TEXT).map(([k, v]) => [k, new RegExp(reEscape(v))]),
) as { [K in keyof typeof COPY_TEXT]: RegExp }

/** 真·形态类判据（动态后缀／多支交替）＝逐字面值表表达不了的那几枚。 */
export const COPY_RE = {
  /** `item.split` 的 quantity 非法值走多条校验腿，判据刻意是「任一拒绝理由」的交替形（迁移时一字未动）。 */
  item_quantity_rejected: /大于\s*0|无效|必填|须为数字/,
  /** AI 外呼失败串＝`AI 请求失败 HTTP <status>…`（ai-shared 模板），状态码本身是被测语义。 */
  ai_http_failed_400: /AI 请求失败 HTTP 400/,
  ai_http_failed_503: /AI 请求失败 HTTP 503/,
  // ── 以下四枚＝迁移前既存的**宽泛前缀判据**，迁移时一字未动（收紧＝改判据强度，须另裁）。
  //    留在这里是为了让「哪几处判据还松」一眼可数，而不是散在 33 支 spec 里。──
  /** `item.updateMaster` 软删档案：原判据只认「不存在」三个字。 */
  loose_not_found: /不存在/,
  /** 越权族：原判据只认「无权」。 */
  loose_no_perm: /无权/,
  /** 任务可见性：原判据只认「无权查看」。 */
  loose_no_view: /无权查看/,
  /** 绑定码：原判据只认「无效」。 */
  loose_invalid: /无效/,
  // ── 以下四枚＝OD-12-C 批 4（『金额』＋『混合』桶）迁入的形态类判据。
  loose_expense_amount_hint: /金额/, // 迁移前既存的**宽泛前缀判据**（报销缺 amount），原样搬、收紧须另裁
  expense_sum_lines_rejected: /金额不合法|报销明细/, // 交替形＝`sumLines` 两处拒绝理由，面值本体不唯一
  countersign_resubmit_rejected: /已完成该任务的会签|重复/, // 交替形＝会签重复提交的两条拒绝路径；补断单一 code 会改判据语义⇒不补
  wechat_shape_or_login_fail: /形态异常|微信登录失败/, // 交替形＝短串／占位形态族里上游改口与本地形态闸并存
  // ── 以下两枚＝OD-12-C 批 5-A（`label其他` 桶·箱子域）迁入的形态类判据。
  box_unpack_not_crossed_rejected: /未跨店|无需拆箱/, // 交替形＝`open`／`sealed` 两种箱态各一句拒绝串，原判据本就允许任一
  loose_box_already_unpacked: /已开箱/, // 迁移前既存的**宽泛前缀判据**（unseal 与再拆两处），原样搬、收紧须另裁
  undo_later_change_rejected: /后续变更|无法撤销/, // 交替形＝撤销闸的「非末笔」与「类型不支持」两条拒绝路径；补断单一 code 会改判据语义⇒不补
  // ── 以下四枚＝OD-12-C 批 5-E（`label其他` 桶·AI 域）迁入的形态类判据，三支判据本体一字未动。
  ai_chitchat_branch: /闲聊|店铺相关/, // 交替形＝原判据是 `includes('闲聊') || includes('店铺相关')`（`ask-context.ts:924`/`:925` 两支），两串皆动态措辞无逐字整句
  config_range_and_step: /取值 1000-120000.*500/, // `_constraintHint` 拼出的 min＋multiple_of 两段（`ConfigService.ts:70`/`:73`）＝数字来自 canon `ai.inspect_request_budget_ms`，字面量无法进 `COPY_TEXT`
  config_range_only: /取值 1000-120000/, // 同上只判范围段那一条腿
  config_step_only: /须为 500 的整数倍/, // 同上只判档位段那一条腿
  batch_double_count_rejected: /双计|候选/, // 交替形＝app 侧一条拒绝语（`batch-row.ts:335`「fromItemId 不得同时是候选行——…再传 quantity 即双计」）里两个词都可判，原判据本就允许任一；补断单一 code 会改判据语义⇒不补
  // ── 以下两枚＝OD-12-C 批 5-H（`label其他` 桶·审批域）迁入的形态类判据，判据本体一字未动。
  task_early_complete_needconfirm: /needConfirm|提前/, // 交替形＝`TaskService.ts:1174` 一句里两词都可判（那句含动态 `${...}` 前缀，逐字整句收不进 `COPY_TEXT`）
  expense_flow_single_node_rejected: /expense|单节点|不允许/, // 交替形＝两条拒绝路径各一句（`ApprovalFlowService.ts:109` 保存侧闸／`ExpenseService.ts:226` 执行侧 fail-closed），原判据本就允许任一
  // ── 以下一枚＝OD-12-C 批 5-I（`label其他` 桶·任务域）迁入的形态类判据，判据本体一字未动。
  loose_task_assignee_required: /负责人/, // 迁移前既存的**宽泛前缀判据**（原判据只认这三字，且与 `e?.code === 'E_FORBIDDEN'` 组成**或**形谓词）。app 侧带这二字的拒绝语有**三条**（`TaskService.ts:1093`「仅创建人或负责人可编辑任务」／`:1188` 与 `:1227`「仅任务负责人可操作」／`:1303`「仅创建人或负责人可操作」）⇒原判据刻意跨三条共用一段，收成任一全串＝把「任一条即可」换成「必须是这条」＝改判据强度，须另裁
  loose_bind_word: /绑定/, // 迁移前既存的**宽泛前缀判据**（原判据只认这二字）。产出腿＝`xprj/support/read.ts:150`「所选店铺均未绑定笑铺团队…」；收成全串＝把「点名未绑定」换成「必须是这一句」＝改判据强度，须另裁
  unknown_out_reason_rejected: /未知出库原因|未知原因/, // 交替形＝**负判据**（`item_extra_rollback.spec.ts:126` 断异常消息里**不许**出现这两串，出现＝dispose 未被解析、故障来自注入点之外）。两串都是 app 侧产出（`ItemService.ts:1266` 的 `err.badRequest('未知出库原因')` ＋回滚链的 `未知原因` 兜底形），原判据本就是交替形⇒原样搬
  // ── 以下一枚＝OD-12-C 批 5-K（`label其他` 桶·绑号与限流域）迁入的形态类判据，判据本体一字未动。
  bind_member_or_placeholder_rejected: /店铺成员|绑定占位/, // 交替形＝两条拒绝路径各一句（`UserController.ts:193`「该微信已注册过系统账号，无法绑定占位用户（请联系老板处理）」／`:218`「该微信已是店铺成员，无法再绑定占位账号，请联系店主处理」），原判据本就允许任一⇒收成任一全串＝把「任一条即可」换成「必须是这条」＝改判据强度，须另裁。同处的码判据只**具名化**（`400`→`ERROR_CODES.badRequest`＝两条腿同走 `err.badRequest`，不缩窄原判据）
  stock_edit_purpose_prefix: /用途 /, // 迁移前既存的**宽泛前缀判据**＝原判据只认「用途」＋其后那个空格（`ItemService.ts:575` 模板 `用途 ${nameOf(...)} → ${nameOf(...)}`），刻意**不钉新旧名**＝新旧用途名是本 spec 自 seed 的语料（`ensurePurpose(\`编辑腿用途-${seq}\`)`），钉住＝把测试意图当产品契约。此枚留 `COPY_RE` 而非 `COPY_TEXT`＝面值含**尾随空格**，进逐字面值表会被读成笔误
  // ── 以下两枚＝OD-12-C 批 5-N（`label其他` 桶·HTTP 入口 action 校验域）迁入的形态类判据，**正则原文逐字搬**、本体一字未动。
  loose_missing_action: /缺少 action/, // 迁移前既存的**宽泛前缀判据**（`http_smoke:74`）＝服务端那句全串是 `缺少 action 字段`（`ApiController.ts:35`，已由上表 `action_missing_field` 收录、`bodyparser_compat` 三站点断逐字相等），此处刻意只认前段：原判据是 `assert.match` 而非 `assert.equal`，收成 `COPY.action_missing_field`＝把「包含」换成「整句等于正则可匹配」＝改判据强度，须另裁
  bad_json_word_alternation: /JSON|解析/i, // 交替形＋`i` 旗标（`http_smoke:157`）＝服务端只有一条产出腿 `请求体 JSON 解析失败`（`exceptions/handler.ts:44`，官方 bodyparser 的坏 JSON 特判），句里 `JSON` 与 `解析` 任一词都可判⇒收成任一全串＝把「任一词即可」换成「必须是这词这个位置」＝改判据强度，须另裁。此枚不进 `COPY_TEXT`＝带 `i` 旗标的交替形不是逐字面值
  // ── 以下一枚＝业绩考核阈值闸的三条拒绝腿（方案  §7／批 6）。
  //    面值带**动态键名前缀**（`${key} 须为…`，key＝perf_review_min／perf_review_reward）⇒逐字表面值进不了 `COPY_TEXT`；
  //    这里只钉三条拒绝理由的尾段，键名由调用侧的入参决定、不是被测语义。
  perf_threshold_rejected: /须为不小于 0 的数字|超出可存范围|须为数字/,
  // ── 以下一枚＝OD-12-C 批 5-R（`label其他` 桶·AI 核验降级「转人工」口径域）迁入的形态类判据，**正则原文逐字搬**、本体一字未动（含尾锚 `$`）。
  ai_fallback_to_human_tail: /请人工核验$/, // 同一条正则原文被**三支四站点**共用（改前树行号 `ai_check_degrade_trace:208`／`ai_inspect_failure_trace:191`／`form_submission_inspect_image_url:269`＋`:319`；本批给后两支新接 `import` ⇒ 改后树现号 **:208／:192／:270／:320**）；产出腿＝`ai-shared.ts` 的 **5 条** msg（`:297` 超时模板／`:353` 未配置／`:365` 图片不可读／`:371` 结果不可解析／`:403` 外呼失败模板；该文件现查 `请人工核验` 共 **6** 处＝这 5 条 msg＋`:392` 一处留痕注释）＝前半句各不同、只有尾段「，请人工核验」相同⇒原判据刻意只认尾段＋`$`（语义＝「无论走哪条降级腿都必须落到转人工口径」），收成任一全串＝把「五条腿任一」换成「必须是这条」＝改判据强度，须另裁。此枚不进 `COPY_TEXT`＝带尾锚的正则不是逐字面值
  // ── 以下两枚＝OD-12-C 批 5-X（`label其他` 桶·跨支拼域首批）迁入的形态类判据，**正则原文逐字搬**、本体一字未动。
  //    两枚共用**同一条**产出腿＝`FormSubmissionService.ts:143` 的 ``throw err.badRequest(`slot=${slot} 未挂载任何表单`)``
  //    （句里带动态 `${slot}` 插值⇒逐字整句进不了 `COPY_TEXT`＝本件头行的形态类那一档）；两枚**判据强度不等**，
  //    故不并成一枚＝并成前者＝给 `:211` 那处加「必须是这个位置」＝加强、并成后者＝把 `:147` 的三支交替换成单串＝放宽，两向都改判据。
  mount_slot_unmounted_rejected: /未挂载|未挂载任何表单|slot=.*未挂载/, // 交替形＝**本链第一批真用 `COPY_RE` 交替形的站点**（`form_submission.spec.ts:147`：直接 `await import` 服务层的 `attach()` 并捕获抛回的 `Error`）＝三支任一同现即满足（裸「未挂载」／「未挂载任何表单」／带 `slot=` 前缀的整形），收成任一全串＝把「任一形即可」换成「必须是这句这个位置」＝改判据强度，须另裁
  loose_mount_unmounted: /未挂载/, // 迁移前既存的**宽泛前缀判据**（`form_submission_400_trace.spec.ts:211`＝断**留痕日志**里的 `obj.msg` 与端上同一句话术）＝原判据只认这三字。刻意不收成 `COPY.mount_slot_unmounted_rejected` 的那三支＝该处判据只断「留痕的那句话里出现同一措辞」，钉更全的形＝改判据强度，须另裁（体例同 `loose_missing_action`：同句的全串在别处已由单源承接，此处仍留宽泛档）
  loose_xprj_keyword_word: /关键词/, // 宽泛前缀形（站点＝`xprj_list_filters.spec.ts` 断「类型非法的报错须点名关键词」）＝产出腿有两条各一句（`app/validators/xprj.ts:68` 的 `关键词非法（须为文本）` 与 `:69` 的模板 `关键词过长（最多 ${KEYWORD_MAX} 个字符）`）⇒该处判据刻意只认共有的那二字，收成任一全串＝把「任一条腿即可」换成「必须是这句」＝改判据强度，须另裁（体例同 `loose_bind_word`：一条前缀跨多条拒绝腿）
  xprj_back_lane_same_set_word: /同集/, // **负判据**本体（站点＝`xprj_stats_first_purchase.spec.ts` 断「分歧句里不许再声称同集」）＝原样搬、旗标都没有。刻意不引 `COPY_TEXT.xprj_back_lane_axes_same_set_segment` 的那枚前段＝负判据认的字越少＝判得越严，换成 11 字前段等于放宽（体例同 `unknown_out_reason_rejected`：负判据留交替／片段形）
  xprj_back_lane_axis_split: /营业日轴 (\d+) 单 vs 制单轴 (\d+) 单/, // 形＋两枚捕获位（产出腿＝`app/services/xprj/StatsService.ts:279` 分歧面模板，句里两枚件数位＝该支探针自己造的 `2`／`5`）＝站点断的是「分歧句须把两枚行数都点名」这一**结构**；把 `2`/`5` 抄进判据＝把探针入参当产品文案（改 seed 即红，红得没有信息量），故站点从捕获位取数再与 seed 比＝比原 `includes('…2 单 vs …5 单')` 更严而非更松
  loose_xprj_mirror_absent: /不在本地镜像/, // 宽泛前缀形（站点＝`xprj_team_scope_fence.spec.ts` 详情腿组断「越权店单须落成这一既有 404 形态」）＝产出腿共 **9 条各一句**（`SalesRepository.ts:157`／`:170`、`PurchaseRepository.ts:209`／`:251`／`:286`、`MoveBillRepository.ts:180`、`MasterDataRepository.ts:97`／`:104`、`GoodsRepository.ts:158`），句式同为 `<域中文名>不在本地镜像（该域尚未灌库，或<id 中文名> id 有误）`＝只有域名片段与 id 片段在变⇒该处判据刻意只认共有的那六字，收成任一全串＝把「九条腿任一」换成「必须是这条这个域」＝改判据强度，须另裁（体例同 `loose_bind_word`／`loose_xprj_keyword_word`：一条前缀跨多条拒绝腿）
  //    禁与既存同字键（`loose_not_found`）合并＝合并＝判据互相代位，改一处文案会红另一处不相干的用例。
  xprj_raw_block_unpack_failed_word: /解压失败/, // 宽泛前缀形（站点＝`xprj_raw_blocks.spec.ts` ⑤「解块 fail-closed：五种坏形态全抛」的第一形＝不是 gzip）＝产出腿＝`app/services/xprj-raw-blocks.ts:83` 的 ``new Error(`raw 块解压失败${where ? `（${where}）` : ''}：${(e as Error).message}`)``＝where 与上游异常文案两支都动态⇒逐字整句进不了 `COPY_TEXT`；收成全串＝把「五形之一」换成「必须这句这个位置」＝改判据强度，须另裁。此枚与下枚同形＝裸 `Error`（不经错误契约）⇒**无码可断**，只断文案（本件头行的例外那一档）
  xprj_raw_block_width_min_prefix: /块宽必须 ≥ 1/, // 宽泛前缀形（站点＝同支 ⑦ 断「块宽 0 拒」）＝产出腿＝`app/services/xprj-raw-blocks.ts:121` 的 ``new Error(`块宽必须 ≥ 1，收到 ${width}`)``＝尾段 `，收到 0` 里的 `0` 是被测入参本体，钉进判据＝把测试语料当产品契约（改 seed 即红、红得没有信息量）⇒判据只认前段。此枚不进 `COPY_TEXT`＝面值含空格与全角比较号，进逐字表会被读成笔误（体例同 `stock_edit_purpose_prefix`）
} as const

export type CopyTextKey = keyof typeof COPY_TEXT
