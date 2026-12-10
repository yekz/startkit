// 小程序 TS 代码规范（铁律 3.4：禁裸 wx.navigateTo，一律走 nav-behavior 的 this.navTo）
// 运行：npm run lint（或 npx eslint "pages/**/*.ts" ...）
// ESLint 10 起仅支持 flat config（原 .eslintrc.cjs 于依赖全量升级时迁移）。
const tsParser = require('@typescript-eslint/parser');
const tsPlugin = require('@typescript-eslint/eslint-plugin');

module.exports = [
  {
    ignores: ['node_modules/', 'miniprogram_npm/', '**/*.generated.js'],
  },
  {
    files: ['**/*.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 2020,
        sourceType: 'module',
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
    },
    rules: {
      // 铁律 3.4：禁止裸 wx.navigateTo（「路由两次」= 单次点击被重复投递跳两页）。
      // 豁免仅限 utils/nav-behavior.ts 守卫本体与 utils/request.ts redirectToLogin（已有 redirecting 锁），
      // 均需 eslint-disable 注释说明。
      'no-restricted-syntax': ['error', {
        selector: "CallExpression[callee.object.name='wx'][callee.property.name='navigateTo']",
        message: '禁止裸 wx.navigateTo：统一走 utils/nav-behavior 的 this.navTo(url)（铁律 3.4，防「路由两次」）。',
      }],
      // 显式 any 硬拦（TS strict 渐进 P5，对齐 admin-web eslint.config.js 同规则口径）：
      // 存量面已由待办子项②削尽（含 `(this as any)._x` 私有字段族转文件局部交叠型）
      // 由 warn 翻 error＝新增一枚 any 当场阻断 `npm run lint`。
      // 新文件的硬拦另有 tools/check_explicit_any.py 挂 pre-commit（该闸只扫 `.ts`，与本规则同覆盖面）。
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
];
