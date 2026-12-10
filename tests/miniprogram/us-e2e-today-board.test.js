// 页面驱动 · 今日看板（workbench 时间轴 + 待我审批）（，方案 docs/方案/-首页今日时间轴看板方案.md）
// 共享设施（seedFull/ROLES/runOps）见 ./page-driven-helpers.js。
// 断言对象 = page.data（todayBoardItems），与 page-driven-workbench 同范式（loadPage+createPage，非渲染树）。
//
// 数据口径（与任务页/审批中心同源）：
//   - 今日任务 = task.list time_scope=today + completed=false + relation=mine（assignee 含当前角色）
//   - 待我审批（老板反馈） = approval.center scope='todo' & status='pending' & page=1 & page_size=3
//     → 时间轴单个「现在」节点（锚点=当前时刻，左列「现在」）；节点卡内列前 3 条（点卡片 → 审批详情页）
//       +「还有 X 条待审批」链接（X = counts.todo - 3，点链接 → 审批中心 tab）。
const { MEMBER_1, MEMBER_2, MEMBER_3, MEMBER_4, MEMBER_5, MEMBER_6, MEMBER_9, OTHER, OWNER, STAFF, TEAM_1, TEAM_1_NAME, TEAM_2, TEAM_2_NAME } = require('./fixtures/ids');
const assert = require('node:assert');
const { seedCanon } = require('./fixtures/canon-fixture');
const { compile, seedFull, ROLES, runOps } = require('./page-driven-helpers');

compile();

/** 今日 YYYY-MM-DD（与页面 loadPunchState 同源：本地时区）。 */
function todayStr() {
  const t = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate());
}

/** 重建 st_1/st_2（db.seed 覆盖语义）：与 page-driven-workbench 同款（打卡区块依赖 wifi_whitelist）。 */
async function seedTeamsWithWifi(db) {
  await seedCanon(db, 'teams', [
    { id: TEAM_1, name: TEAM_1_NAME, owner_id: OWNER, status: 'active', version: 1 },
    { id: TEAM_2, name: TEAM_2_NAME, owner_id: OTHER, status: 'active', version: 1 },
  ]);
}

// ============================================================
// ① 今日时间轴：任务（09:00 / 17:30 / 23:59）合并排序、时刻文本、三态
// ============================================================
{
  const spec = {
    rel: 'pages/workbench/workbench',
    label: '今日看板时间轴（任务合并排序/时刻/三态/跳转）',
    perm: 'team.view',
    async seed(db, w, role) {
      await seedTeamsWithWifi(db);
      const today = todayStr();
      // 今日任务：09:00 / 17:30 / 23:59（23:59 恒未逾期，_overdue 稳定 false，避免测试任意时刻运行翻转）。
      // assignee=当前角色 → relation=mine 命中
      await seedCanon(db, 'task_instances', [
        {
          id: 9103, team_id: TEAM_1, template_id: null, origin: 'manual',
          name: '轴-开店巡检', priority: 'P2', status: 'pending',
          assignee_id: w.seats[role], assignee_ids: JSON.stringify([w.seats[role]]), completed_by: '[]',
          mode: 2, due_at: `${today} 09:00:00`, available_at: `${today} 09:00:00`,
          reject_count: 0, notified: false, completed_at: null,
          task_list_id: null, parent_id: null, target: 'fixed', role_id: null, business_type: null, business_id: null,
          checkpoint_photos: null, client_token: null, photo_file_id: null, image_url: null,
          ai_result: null, verify_history: null, escalated_at: null, note: null, creator_id: w.seats[role],
        },
        {
          id: 9101, team_id: TEAM_1, template_id: null, origin: 'manual',
          name: '轴-晚市陈列', priority: 'P1', status: 'pending',
          assignee_id: w.seats[role], assignee_ids: JSON.stringify([w.seats[role]]), completed_by: '[]',
          mode: 2, due_at: `${today} 23:59:00`, available_at: `${today} 23:59:00`,
          reject_count: 0, notified: false, completed_at: null,
          task_list_id: null, parent_id: null, target: 'fixed', role_id: null, business_type: null, business_id: null,
          checkpoint_photos: null, client_token: null, photo_file_id: null, image_url: null,
          ai_result: null, verify_history: null, escalated_at: null, note: null, creator_id: w.seats[role],
        },
        {
          id: 9102, team_id: TEAM_1, template_id: null, origin: 'manual',
          name: '轴-早班补货', priority: 'P2', status: 'pending',
          assignee_id: w.seats[role], assignee_ids: JSON.stringify([w.seats[role]]), completed_by: '[]',
          mode: 2, due_at: `${today} 17:30:00`, available_at: `${today} 17:30:00`,
          reject_count: 0, notified: false, completed_at: null,
          task_list_id: null, parent_id: null, target: 'fixed', role_id: null, business_type: null, business_id: null,
          checkpoint_photos: null, client_token: null, photo_file_id: null, image_url: null,
          ai_result: null, verify_history: null, escalated_at: null, note: null, creator_id: w.seats[role],
        },
      ]);
    },
    boot(page, w) { page.onLoad({}); page.onShow(); },
    act(page, w, role) {
      const items = page.data.todayBoardItems || [];
      assert.ok(items.length >= 3, role + ' 看板应包含 ≥3 条（3任务），实际 ' + items.length + ':' + JSON.stringify(items.map((i) => ({ t: i._type, n: (i.name || i.customer_name), at: i._timeText }))));
      // 1) 合并排序从早到晚（_anchor 升序）：09:00(开店巡检) → 17:30(早班补货) → 23:59(晚市陈列)
      const types = items.map((i) => i._type);
      assert.ok(types.every((t) => t === 'task'), role + ' 本 spec 只造任务数据，应全为 task 条目，实际 ' + JSON.stringify(types));
      const times = items.map((i) => i._timeText);
      const anchors = items.map((i) => i._anchor);
      assert.deepStrictEqual(times, [...times].sort(), role + ' 时刻应升序（按锚点合并排序）');
      assert.ok(anchors.every((a) => typeof a === 'number' && a > 0), role + ' 每条应有数值锚点（合并排序基准）');
      // 2) 左列时刻文本：任务 due_at HH:mm
      const taskLast = items.find((i) => i._type === 'task' && i.name === '轴-晚市陈列');
      assert.ok(taskLast && taskLast._timeText === '23:59', role + ' 任务左列时刻应为 due_at HH:mm=23:59，实际 ' + (taskLast && taskLast._timeText));
      const taskFirst = items.find((i) => i._type === 'task' && i.name === '轴-开店巡检');
      assert.ok(taskFirst && taskFirst._timeText === '09:00', role + ' 任务左列时刻应为 due_at HH:mm=09:00，实际 ' + (taskFirst && taskFirst._timeText));
      // 3) 三态（稳定口径：仅断与「当前时刻」无关的字段）：
      //    - _completed 恒 false（seed 的 task pending + completed_at=null，进程内不变）；
      //    - 23:59 任务的 overdue 取决于测试运行时刻，不断言（避免时刻敏感）。
      assert.strictEqual(taskLast._completed, false, role + ' 未完成任务 _completed 应为 false');
    },
    ok(db, page, w, role) {
      // 5) 跳转：任务卡 → task-detail（带 team_id）
      // 注意 navTo 防重窗口 500ms（nav-behavior ）：两次连续点击会被守卫吞掉，
      // navTo 有 500ms 防重投递窗（nav-behavior），两次连续点击会被守卫吞掉：
      // 取测试侧 disarm（重置 `page._lastNavAt`，同 ai-domains / page-driven-approval 口径），不花墙钟等窗口自然过期。
      const task = page.data.todayBoardItems.find((i) => i._type === 'task');
      page.goTodayDetail({ currentTarget: { dataset: { type: task._type, id: task.id, team: task.team_id } } });
      assert.ok(global.__nav.navigateTo.some((u) => u.includes('/pages/task-detail/index?instance_id=' + task.id) && u.includes('team_id=' + task.team_id)), role + ' 任务卡应跳任务详情（带 team_id），实际 ' + JSON.stringify(global.__nav.navigateTo));
    },
  };
  runOps([spec]);
}
runOps.__todayBoardDone = true; // 标记：本文件全部 spec 已注册（保持 runOps 顶部 compile 语义）
