// tests/fixtures/write-verbs.js —— 写操作动词清单（A7 动词归类闸的写侧权威表，T7 从 index.js 迁出）
// 语义：活树每个 action 的末段动词必须 ∈ 本表 ∪ 非写动词表（tests/test_architecture.py A7_NONWRITE_VERBS）。
//       写 = 改业务态或产生外部副作用（发消息 / 调外部接口 / 签发会话行）。
// 定位：本表是**归类登记 + 审计证据**，不参与运行时拦截（A18③ 裁定）。
// 登记纪律：逐条读 handler/service 实现取证，禁按动词命名猜测；每条注释写明落在哪个 action、写在哪。
//          活树已无对应 action 的死动词由 test_a7_verb_buckets_disjoint_and_live 判红，须随手删除。
// L-02：login/logout 为纯会话切换、不改业务态，归非写表。
// 抽取口径：本表由单引号字面量正则抽取 ⇒ 注释里禁写带引号的动词名（会被当成登记项）。
//
//   A7 反向哨判「死项」故同批摘除；存活 46 枚见下。
module.exports = [
  // ---- 通用写动作 ----
  'create', 'update', 'delete', 'del', 'upsert', 'submit', 'approve', 'reject',
  'complete', 'restart', 'cancel', 'withdraw', 'resubmit', 'remind', 'grant',
  'disable', 'add', 'remove',

  // box.unseal（N9 解封）→ BoxService.unsealBox：status sealed→open + 清 sealed_at/sealed_by
  // box.setLocation（箱位置）→ BoxService.setBoxLocation：直写 boxes.location_id + 审计
  'publish', 'transfer', 'rollback', 'ask',
  'importData',
  // 写动作补齐（审计实扫 routes 全集后补标）
  'revoke', 'handle', 'save', 'manualVerify',
  // 邀请接受（invitation.accept → InvitationService.acceptInvitation）：
  //   事务内写 members 行（新建或复用离职行改 active）＋ invitations 行置 accepted，
  //   属真写业务态。actee 是持码人本人，故走 guards.yaml 豁免台账（无成员权限点可挂）。
  'accept',
  // team.updatePerfReview（收尾 Q7／P2 L25 裁乙）→ TeamsController.updatePerfReview：
  //   直写 teams.settings_perf_review_{enabled,min,reward} 三列 + version 自增 + 审计；
  //   写业务态（业绩考核口径），归写侧。末段动词与 update 同源但命名更具体，须显式登记。
  'updatePerfReview',
  'conversationDelete', 'seedPresetTemplates', 'setTheme',

  //  档案编辑 item.updateMaster（写 item_masters 默认列/分类等档案字段，写动作归类）
  'commentAdd',
  //  前端错误上报（client.error.report 写 error_log，写动作归类）
  'report',
  //  用户偏好持久化（user.prefs.set 写 user_prefs，写动作归类；get 走 A7 非写表）
  'set',
  //  dev 快捷登录（admin.devQuickLogin）：dev-only 本地登录入口，签发会话 token（写动作归类）
  'devQuickLogin',

  // ----  A18③：数据源接活树并集后逐条取证的写动词（每条注 handler 落点）----
  // task.batchClose → TaskService.batchCloseInstances：批量改任务 status
  'batchClose',
  // admin.configDelete → ConfigService 配置行 .delete()
  'configDelete',
  // admin.configUpdate → ConfigService.configSet：配置中心唯一写入口（canon.d/config.yaml 校验）
  'configUpdate',
  // approval_flow.create_custom → ApprovalFlowService.createCustomFlow：INSERT INTO approval_flows
  'create_custom',
  // auth.inviteLogin → AuthController.inviteLogin：AdminSessions.create 签发后台会话行（与 devQuickLogin 同口径）
  'inviteLogin',
  // notification.read → lib/notification 标记已读：query.update({ read_at })
  'read',
  // approval_flow.reset_to_global → ApprovalFlowService.resetFlowToGlobal：乐观锁 update 置失效
  'reset_to_global',
  // form_schema.revertDraft → FormSchemaService 回滚草稿：schema.save()
  'revertDraft',
  // notify_channel.testSend → notify.sendToOne：真实向微信下发消息（外部副作用，非只读试算）
  'testSend',
  // notify_channel.toggle → NotifyChannelsController.toggle：row.save() 改渠道启用态
  'toggle',

  // box.update（箱编辑：箱名＋箱子图片，前身是只改名的 box.rename）→
  //   BoxService.updateBox：逐键直写 boxes.name / boxes.photo_url（两列都是既有列）＋

  // ---- SaaS 阶段 2 第 2 片：登录三入口分流 / 平台域（2026-11-07 逐条取证）----
  // platform.impersonate.start → startPlatformImpersonation：落 impersonation_sessions
  //   留痕行 + 签发 source=impersonation 的 admin_sessions（签发会话行，与 devQuickLogin 同口径）。
  'start',
  // admin.selectTenant → AdminController.selectTenant → resolveSelectKey：消费一次性扫码
  //   凭证（写 admin_login_qrs.consumed_at）＋签发租户会话＋审计。
  'selectTenant',
  // admin.switchTenant → AdminController.switchTenant → switchTenantSession：物理删旧
  //   会话行（旧 token 立即失效）＋重签新会话。
  'switchTenant',
  // auth.cLogin → AuthController.cLogin → loginCEndUser：创建/更新 users 行（含 last_login_at）
  //   ＋签发 C 端独立 token（c_ 前缀 HMAC，不落 admin_sessions）。
  'cLogin',

  //   八枚域内写动词连同其 action 一并消失，整段撤除（注释里刻意不写这些动词的字面量）。
];
