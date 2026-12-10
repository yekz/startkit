// ESLint flat config（ESLint 10 + typescript-eslint 8）：server 端（Node/AdonisJS，全 TS）。
//
// 规则集选择（2026-11-10 落 P2①）：不用 admin-web 的 strictTypeChecked。
// 实测该档在 server 上会因 AdonisJS 装饰器/动态属性、Lucid 模型链式查询与大量
// `any` 边界（DB 行、HTTP body）报出成百上千条 error，逐条消化的改动面远超
// 「装 eslint 并转绿」的范围。本档取 community 默认推荐集（js.recommended +
// tseslint recommended，非类型感知），先把「能真跑 eslint 且 0 error」落地；
// 类型感知档留作后续独立批（需配 projectService 并逐条偿还 any 边界）。
import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    // 生成物与运行期产物不参与 lint：schema.ts 由迁移命令生成，build/ 是 tsc 产物。
    ignores: ['node_modules/**', 'build/**', 'tmp/**', 'database/schema.ts', 'tests/**'],
  },
  {
    // 全端 Node 运行时：bin/server.js、scripts/*.mjs、config 均在 Node 域运行。
    languageOptions: { globals: { ...globals.node } },
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: { sourceType: 'module' },
    },
    rules: {
      // 未用变量：下划线前缀＝有意忽略（与 admin-web 同口径）。
      // server 存量里 catch 参数只吞不用是常态，catch 不在此规则报错面。
      '@typescript-eslint/no-unused-vars': ['error', {
        args: 'after-used',
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrors: 'none',
      }],
      // 显式 any：DB 行、HTTP body、第三方 SDK 边界仍是 any 主导（生产面 tsc 已 strict），
      // 本批不新增阻断；翻 error 需先做边界类型化，单列后续批。
      '@typescript-eslint/no-explicit-any': 'off',
      // 空接口/空对象类型：AdonisJS 事件载荷与 Lucid 钩子签名常见，容忍。
      '@typescript-eslint/no-empty-object-type': 'off',
      // 仅类型导入：存量有值/类型混用（装饰器元数据需要运行时值），不强制。
      '@typescript-eslint/consistent-type-imports': 'off',
    },
  },
  {
    // JS 侧（.mjs/.cjs/普通 .js）与 TS 同一套未用变量口径：`_` 前缀＝有意忽略。
    // （tseslint 推荐集对非 TS 文件也套用该规则，默认不带 ignorePattern。）
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrors: 'none',
      }],
    },
  },
  {
    // CommonJS 产物（*.cjs 与 canon 生成物的 .generated.js）：require/module 是运行期事实，
    // 生成物又是「禁手改」的自动产物，故整体放宽 no-require-imports，保留其余推荐规则。
    files: ['**/*.cjs', '**/*.generated.js'],
    languageOptions: {
      globals: { ...globals.node },
      sourceType: 'commonjs',
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // 脚本类文件（建表/生成器）常用 console 输出进度。
    files: ['scripts/**/*.mjs', 'scripts/**/*.js'],
    languageOptions: { globals: { ...globals.node } },
    rules: { 'no-console': 'off' },
  },
)
