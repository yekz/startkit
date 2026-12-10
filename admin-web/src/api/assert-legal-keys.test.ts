// @vitest-environment node
// 契约层丙档：按键白名单断言单测。
// 判据数据＝action-keys.generated.ts（生成物），本文件只验「断言逻辑」不重复验数据新鲜度
//（数据漂移由 tests/test_action_legal_keys_freshness.py 拦）。
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkActionKeys, assertLegalKeys } from './assert-legal-keys';
import { ACTION_KNOWN_EXCESS } from './action-keys.generated';

// client.ts 顶层 import axios；本文件只需一份不发真请求的 axios，故整枚 mock 掉（键名册断言走 node:fs 读源码）
vi.mock('axios', () => ({ default: { post: vi.fn(), isAxiosError: () => false, interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } } }));

describe('checkActionKeys', () => {
  it('合法键与 auth 围栏键 team_id 一律放行', () => {
    expect(checkActionKeys('task.list', { team_id: 'st_1', page: 1, page_size: 20 })).toEqual([]);
  });

  it('契约外键按升序点名', () => {
    expect(checkActionKeys('task.list', { zzz: 1, aaa: 2, page: 1 })).toEqual(['aaa', 'zzz']);
  });

  it('裸基底 action（白名单 null）跳过断言', () => {
    expect(checkActionKeys('admin.backupList', { anything: 1 })).toEqual([]);
  });

  it('未知 action 跳过（拼写由 ActionName 字面量类型拦）', () => {
    expect(checkActionKeys('no.such.action', { anything: 1 })).toEqual([]);
  });

  it('既有越键欠账放行（表非空抽样；空表自造样本，禁因清零而失去执法面）', async () => {
    //  批把 `--gate` 基线件收敛成空表（tests/caller_key_excess_baseline.json sites=[]），
    // 本用例原来靠「抽第一条欠账」自证，表一空就恒红——红在测试侧，不是断言逻辑坏。
    // 处置＝表非空时照旧抽样对账；表空时自造一枚名册件验同一条逻辑（欠账键放行、表外键仍点名）。
    const entry = Object.entries(ACTION_KNOWN_EXCESS)[0];
    if (entry) {
      const [action, keys] = entry;
      expect(checkActionKeys(action, Object.fromEntries(keys.map((k) => [k, 1])))).toEqual([]);
      return;
    }
    vi.resetModules();
    vi.doMock('./action-keys.generated', () => ({
      ACTION_LEGAL_KEYS: { 'probe.action': ['declared'] },
      ACTION_KNOWN_EXCESS: { 'probe.action': ['owed'] },
    }));
    const probe = await import('./assert-legal-keys');
    expect(probe.checkActionKeys('probe.action', { owed: 1, declared: 1 })).toEqual([]);
    expect(probe.checkActionKeys('probe.action', { nope: 1 })).toEqual(['nope']);
    vi.doUnmock('./action-keys.generated');
  });

  it('审批引擎操作腿含 comment/transfer 键面时开发期不拦（回归钉）', () => {
    // 审批腿恒发 comment——approval.approve／approval.reject 的 comment 与 approval.transfer 的
    // target_user_id 均须在契约 `in` 在册，否则开发期断言即抛（ApprovalView 发送面逐键对应）。
    expect(checkActionKeys('approval.approve', { team_id: 7, approval_id: 3, business_type: 'probe', comment: '' })).toEqual([]);
    expect(checkActionKeys('approval.reject', { team_id: 7, approval_id: 3, business_type: 'probe', comment: '不同意' })).toEqual([]);
    expect(checkActionKeys('approval.transfer', { team_id: 7, business_type: 'probe', business_id: 3, target_user_id: 5 })).toEqual([]);
  });

  it('在册名册键面开发期不拦（回归钉）', () => {
    // 读点在 handler、发送面在页面腿的在册 action：契约 `in` 声明的键一律放行。
    expect(checkActionKeys('auth.login', { code: 'c', nickname: '小明' })).toEqual([]);
    expect(checkActionKeys('approval.center', { team_id: 7, kind: '', scope: 'todo' })).toEqual([]);
    expect(checkActionKeys('approval.commentAdd', { team_id: 7, business_type: 'probe', business_id: 3, content: '收到' })).toEqual([]);
    expect(checkActionKeys('role.update', { role_id: 2, name: '店长', permissions: ['task.manage'], version: 1 })).toEqual([]);
    expect(checkActionKeys('task.list', { team_id: 7, status: 'submitted', page: 1, page_size: 50 })).toEqual([]);
    // 反向自证：契约 `in` 里没有的键仍须点名（禁把整面放宽成「一律放行」）
    expect(checkActionKeys('task.list', { team_id: 7, not_a_contract_key: 1 })).toEqual(['not_a_contract_key']);
  });

  it('缺省与空对象放行', () => {
    expect(checkActionKeys('task.list', undefined)).toEqual([]);
    expect(checkActionKeys('task.list', null)).toEqual([]);
    expect(checkActionKeys('task.list', {})).toEqual([]);
  });
});

describe('assertLegalKeys', () => {
  it('命中即抛错，文案点名 action 与键', () => {
    expect(() => { assertLegalKeys('task.list', { nope: 1 }); }).toThrow(/task\.list.*nope/);
  });

  it('合法键不抛', () => {
    expect(() => { assertLegalKeys('task.list', { team_id: 'st_1' }); }).not.toThrow();
  });
});

describe('client.post 开发期接线', () => {
  it('DEV 构建下 post 先过按键断言，合法键不拦、请求照发', async () => {
    // 接线自证走「包装断言函数」而不是造一枚契约外键：
    //   `tools/survey_contract_in_blast.js --gate` 数的是产品调用壳的越键位点，测试反例不得占产品账面；
    //   且片 2 剥掉 `in` 基底后，反例字面量会先变成 vue-tsc 硬错。抛错面由上方 assertLegalKeys 用例直测。
    const seen: Array<[string, unknown]> = [];
    vi.resetModules();
    vi.doMock('./assert-legal-keys', async () => {
      const actual = await vi.importActual<typeof import('./assert-legal-keys')>('./assert-legal-keys');
      return {
        ...actual,
        assertLegalKeys: (action: string, data?: Record<string, unknown> | null) => {
          seen.push([action, data]);
          actual.assertLegalKeys(action, data);
        },
      };
    });
    const axiosMod = await import('axios');
    const spyPost = vi.fn().mockResolvedValue({ data: { code: 0, msg: 'ok', data: { ping: 1 } } });
    (axiosMod.default as unknown as { post: typeof spyPost }).post = spyPost;
    const { post } = await import('./client');
    await expect(post('task.list', { page: 1 })).resolves.toEqual({ ping: 1 });
    expect(seen).toEqual([['task.list', { page: 1 }]]);
    expect(spyPost).toHaveBeenCalledTimes(1);
    vi.doUnmock('./assert-legal-keys');
  });

  it('生产剪枝落在调用点：断言模块自身不读环境变量', () => {
    // 白盒源码钉：DEV 判断一旦挪进 assert-legal-keys.ts，生产包就会继续跑白名单（多一层运行期开销、
    // 且「生产零风险」这条承诺失效）。故钉「模块本体不含 env 读取」＋「client.ts 的调用点带 DEV 闸」。
    // 路径取 vitest 的 cwd（＝admin-web 根）；jsdom 下 import.meta.url 是 http 形态，不能喂给 readFileSync。
    const dir = resolve(process.cwd(), 'src/api');
    const guardSrc = readFileSync(resolve(dir, 'assert-legal-keys.ts'), 'utf8');
    expect(guardSrc).not.toContain('import.meta.env');
    const clientSrc = readFileSync(resolve(dir, 'client.ts'), 'utf8');
    expect(clientSrc).toContain('if (import.meta.env.DEV) assertLegalKeys(action, data);');
  });
});
