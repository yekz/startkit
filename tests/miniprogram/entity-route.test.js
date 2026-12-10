// 批G-1 实体路由收口（utils/entity-route.ts = 唯一路由表）
//
// 背景：AI 回答里可点实体的 type → 路由表此前 qa 页与工作台浮窗**各写一份**，
// 两份漂移即「同一个实体在全屏问答能点开、在工作台浮窗点不动」。
// ③ 跨店 `teamId::id` 拆店；④ 空/未知输入不抛不跳；
// ⑤ 路由字面量只允许出现在 utils/entity-route（防再次各写一份）。
// 运行：node --test tests/miniprogram/entity-route.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { compile, BUILD, stest } = require('./harness');

compile();

function loadCompiled(rel) {
  const fp = path.join(BUILD, rel);
  delete require.cache[require.resolve(fp)];
  return require(fp);
}

stest('entity-route：在册实体类型路由到正确页面', () => {
  const { entityUrl } = loadCompiled('utils/entity-route.js');
  const cases = [
    ['task', '2', '/pages/task-detail/index?instance_id=2&team_id=7'],
  ];
  for (const [type, id, url] of cases) {
    assert.strictEqual(entityUrl(type, id, '7'), url,
      `${type} 路由不符（两页共用同一张表，任一类缺失即「一处能点一处点不动」）`);
  }
});

stest('entity-route：跨店聚合 id（teamId::id）以 id 自带店前缀为准', () => {
  const { entityUrl } = loadCompiled('utils/entity-route.js');
  assert.strictEqual(entityUrl('task', '9::8204', ''), '/pages/task-detail/index?instance_id=8204&team_id=9',
    '全店模式下 currentTeam 为空串，须回落到 id 自带的店前缀');
  assert.strictEqual(entityUrl('task', '9::8204', '3'), '/pages/task-detail/index?instance_id=8204&team_id=9',
    'id 自带店前缀优先于当前上下文店');
});

stest('entity-route：空店模式透传 team_id=（不做选店回退）', () => {
  const { entityUrl } = loadCompiled('utils/entity-route.js');
  assert.strictEqual(entityUrl('task', '8204', ''), '/pages/task-detail/index?instance_id=8204&team_id=',
    '空店必须原样透传空 team_id，由详情页聚合兜底（回退选店会掩盖问题）');
});

stest('entity-route：未知 type / 空 id 返回空串（调用方据此不跳，不抛）', () => {
  const { entityUrl } = loadCompiled('utils/entity-route.js');
  assert.strictEqual(entityUrl('unknown_type', '1', '7'), ''); // fixture-allow: unknown_type  # 负例：非实体类型字面量，非 fixture id
  assert.strictEqual(entityUrl('task', '', '7'), '');
  assert.strictEqual(entityUrl('task', null, '7'), '');
  assert.strictEqual(entityUrl('task', undefined, '7'), '');
  assert.strictEqual(entityUrl('task', '9::', '7'), '', '拆店后空 id 也不得拼出坏链');
});

stest('实体路由字面量只允许出现在 utils/entity-route（防页面再各写一份）', () => {
  const offenders = [];
  for (const rel of ['pages/qa/qa.js', 'pages/workbench/workbench.js']) {
    const src = fs.readFileSync(path.join(BUILD, rel), 'utf8');
    if (/\/pages\/item\/detail\?item_id=/.test(src)) offenders.push(rel);
  }
  assert.deepStrictEqual(offenders, [],
    '页面内出现实体路由字面量 → 路由表被复制成两份（历史漂移的根因）：\n' + offenders.join('\n'));
});
