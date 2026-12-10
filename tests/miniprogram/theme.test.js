// R9 深浅跟随「手选值/生效值」契约回归（老板真机报障：选 默认，系统黑→白切回后小程序不回浅色）。
// 根因：onLaunch 曾写 applyTheme(getTheme())——系统深色期冷启把跟随映射的「生效值」(red-obsidian)
// 烤成存储「手选值」，深色主题在映射表豁免档档保持 → 永远回不去。本文件钉死 theme.ts 契约：
//   ① STORAGE_KEY 恒存手选值：一切读取/对账不得把生效值回写；
//   ② getPickedTheme()=手选（白名单回退不映射）、getTheme()=生效（含映射），两值语义不混用；
//   ③ syncNavBar 兼作档位对账：show 时系统档变化 → 生效主题重解析并通知监听（回前台自愈）；
//   ④ 全仓静态禁：applyTheme(getTheme()) 回写 / setTheme 上云传生效值。
// 运行：bash scripts/run-miniprogram-tests.sh tests/miniprogram/theme.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { compile, BUILD, stest } = require('./harness');

compile();

const MP_ROOT = path.resolve(__dirname, '../../miniprogram');

/** 以指定系统深浅档 + 存储初值加载 theme 模块（module 加载即读档，须 fresh require）。
 *  mock 常驻不还原：档位经 mod.__state.theme 改写（'dark'|'light'），模拟运行期系统深浅切换；
 *  本文件全部用例共用该 mock 面（每文件独立进程隔离，不外溢其它测试文件）。 */
function loadTheme({ dark, stored }) {
  global.__storage = stored === undefined ? {} : { sy_theme: stored };
  const state = { theme: dark ? 'dark' : 'light' };
  const navCalls = [];
  global.wx.getAppBaseInfo = () => ({ theme: state.theme });
  global.wx.setNavigationBarColor = (o) => navCalls.push(o);
  global.wx.setBackgroundColor = (o) => navCalls.push(o);
  global.wx.onThemeChange = () => {};
  const fp = path.join(BUILD, 'utils/theme.js');
  delete require.cache[require.resolve(fp)];
  const mod = require(fp);
  mod.__state = state;
  mod.__navCalls = navCalls;
  return mod;
}

stest('深色期冷启（模拟 onLaunch 的 syncNavBar 路径）：生效值=映射深色，但存储手选值纹丝不动', () => {
  const t = loadTheme({ dark: true, stored: 'signal-ink' });
  assert.strictEqual(t.getTheme(), 'red-obsidian', '系统深色 + 手选默认 → 生效 默认Dark');
  assert.strictEqual(t.getPickedTheme(), 'signal-ink', '手选值不得被生效值污染');
  t.syncNavBar(); // onLaunch 首帧路径（旧代码此路 = applyTheme(getTheme()) 回写，即本 bug 本体）
  assert.strictEqual(global.__storage.sy_theme, 'signal-ink', 'syncNavBar 任何情况下不落存储');
  assert.strictEqual(t.getTheme(), 'red-obsidian', '对账后仍按深色档解析');
});

stest('回归主案：手选默认，系统黑→白，冷启后 syncNavBar 对账须把生效值切回 signal-ink', () => {
  const t = loadTheme({ dark: true, stored: 'signal-ink' });
  t.syncNavBar();
  assert.strictEqual(t.getTheme(), 'red-obsidian');
  // 系统回浅色后 app 回前台：后续 show 的 syncNavBar 以浅色档重新对账
  const seen = [];
  t.onThemeChange((cls) => seen.push(cls));
  t.__state.theme = 'light';
  t.syncNavBar();
  assert.deepStrictEqual(seen, ['theme-signal-ink'], '档位变化须通知已注册页面重挂 themeClass');
  assert.strictEqual(t.getTheme(), 'signal-ink', '生效值回到手选——老板报障的正解');
});

stest('syncNavBar 档位未变不广播（防每次 onShow 全页面重 setData）', () => {
  const t = loadTheme({ dark: true, stored: 'signal-ink' });
  const seen = [];
  t.onThemeChange((cls) => seen.push(cls));
  t.syncNavBar();
  t.syncNavBar();
  assert.deepStrictEqual(seen, [], '同档重复对账须静默');
});

stest('手选深色/联名：任何档位保持不动（2026-09-15 老板裁定豁免）', () => {
  for (const [stored, expect] of [['black-red', 'black-red'], ['red-obsidian', 'red-obsidian'], ['hello-kitty', 'hello-kitty']]) {
    for (const dark of [true, false]) {
      const t = loadTheme({ dark, stored });
      assert.strictEqual(t.getTheme(), expect, `${stored} @ ${dark ? 'dark' : 'light'} 档不得被映射改写`);
    }
  }
});

stest('存量脏值（已删红主题等）：双读接口都白名单回退 DEFAULT_THEME，且回退值=浅色 signal-ink 非 THEMES[0]', () => {
  const t = loadTheme({ dark: false, stored: 'red-night' });
  assert.strictEqual(t.getPickedTheme(), 'signal-ink');
  assert.strictEqual(t.getTheme(), 'signal-ink');
  assert.strictEqual(t.DEFAULT_THEME, 'signal-ink', 'fallback 与 canon 默认主题同源');
});

stest('applyTheme 存手选、通知生效：深色期手选橄榄 → 存储 olive，页面收 theme-black-red', () => {
  const t = loadTheme({ dark: true, stored: 'signal-ink' });
  const seen = [];
  t.onThemeChange((cls) => seen.push(cls));
  t.applyTheme('olive');
  assert.strictEqual(global.__storage.sy_theme, 'olive', '存储恒存手选值');
  assert.deepStrictEqual(seen, ['theme-black-red'], '通知下发生效值（映射后）');
  assert.strictEqual(t.getTheme(), 'black-red');
});

stest('全仓静态禁：applyTheme(getTheme()) 回写 / auth.setTheme 传生效值', () => {
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'miniprogram_npm' || e.name === '.build') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.name.endsWith('.ts')) continue;
      fs.readFileSync(p, 'utf8').split('\n').forEach((ln, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(ln)) return; // 注释里的反例说明不是回写
        if (/applyTheme\(\s*[\w.]*getTheme\(\)/.test(ln) || /setTheme[^\n]*\{\s*theme:\s*[\w.]*getTheme\(\)/.test(ln)) {
          hits.push(`${path.relative(MP_ROOT, p)}:${i + 1}`);
        }
      });
    }
  };
  walk(MP_ROOT);
  assert.deepStrictEqual(hits, [],
    '生效值（含深浅跟随映射）禁回写存储/上云——一切持久化用 getPickedTheme()：\n' + hits.join('\n'));
});
