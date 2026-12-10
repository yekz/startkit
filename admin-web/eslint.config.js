// ESLint flat config（ESLint 9）：JS + TS + Vue 推荐规则集
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import pluginVue from 'eslint-plugin-vue';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'prototype/**', 'scripts/tmp/**'] },
  js.configs.recommended,
  // 类型安全批2 后续档（2026-11-07 老板拍板升级）：recommended → strictTypeChecked。
  // 代价实测 recommended 0 error / 2115 warning，strictTypeChecked 420 error / 2115 warning。
  // 规则豁免集中写在下方 rules 块，每条须带理由与偿还口径，不整档关掉。
  ...tseslint.configs.strictTypeChecked,
  ...pluginVue.configs['flat/recommended'],
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
      parserOptions: {
        parser: tseslint.parser,
        // P2-13/P2-21：`npm run lint` 此前必崩——
        // Error while loading rule '@typescript-eslint/no-unsafe-assignment':
        // You have used a rule which requires type information, but don't have
        // parserOptions set to generate type information。
        // 根因：只配了 parser + extraFileExtensions，缺 project/tsconfigRootDir，
        // 类型感知规则（no-unsafe-assignment）拿不到类型信息，第一个 .vue 文件即抛错中断全量。
        // 补上后 typed linting 生效；tsconfig include 已覆盖 src/**/*.{ts,d.ts,vue}，
        // 与 lint 目标范围（src --ext .ts,.vue）一致，不会出现 "not found in project"。
        project: ['./tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: ['.vue'],
        sourceType: 'module',
      },
    },
    rules: {
      // strictTypeChecked 把模板表达式收紧到仅允 string；本后台大量 `${number}` 插值（分页/统计/ID）属正当用法。
      // 规则本身保持 error，仅放开 number/boolean/nullish 三类标量（规则参数，非豁免），66 处随之收敛。
      '@typescript-eslint/restrict-template-expressions': ['error', {
        allowNumber: true,
        allowBoolean: true,
        allowNullish: true,
      }],
      // 页面组件按目录命名（index.vue），不强制多词组件名
      'vue/multi-word-component-names': 'off',
      // 模板表达式宽松（后台管理为内部工具，避免过度约束）
      'vue/no-v-html': 'off',
      // TS 空接口/对象（Record 替代场景少，容忍）
      '@typescript-eslint/no-empty-object-type': 'off',
      // 显式 any 硬拦（TS strict 渐进子项②，存量削尽后由 warn 翻 error）：
      // API 响应边界的 any 已全部换成后端生成契约类型（ActionContract／dtos），warn 档失去存在理由。
      // `.vue` 的 script 段只由本规则硬拦（tools/check_explicit_any.py 端表只扫 `.ts`，原因见其端表注）。
      '@typescript-eslint/no-explicit-any': 'error',
      // 禁止把 any/unknown 赋给确定类型（strictNullChecks 已在 tsconfig 层覆盖，这里兜底）。
      // 存量 30 处已真修清零，显式钉死 error 防回归。
      '@typescript-eslint/no-unsafe-assignment': 'error',
      // 未用变量：`_` 前缀表示「有意忽略」（解构排除 const { tooltip: _, ...rest } = props、
      // 预留参数 function previewImage(current, _urls)）。下划线是社区通行约定，
      // 不开忽略模式会让这类正当写法误报 error。
      // 注：catch 参数不在此忽略——只吞不用的 catch 一律改为 `catch {`（可选 catch 绑定）。
      '@typescript-eslint/no-unused-vars': ['error', {
        args: 'after-used',
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
      }],

      // ── strictTypeChecked 渐进类规则：存量 278 处已全部真修清零，逐条显式保持 error ──
      // 口径：14 条规则全部钉死 error，防止回归；本块位于 strictTypeChecked 展开之后，覆盖生效。
      // 修复单源见 docs/checklist/07-testing.md「类型债务清零」段。
      '@typescript-eslint/no-unnecessary-condition': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/require-await': 'error',
      '@typescript-eslint/no-unnecessary-type-conversion': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
      '@typescript-eslint/no-base-to-string': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/no-dynamic-delete': 'error',
      '@typescript-eslint/restrict-plus-operands': 'error',
      '@typescript-eslint/no-redundant-type-constituents': 'error',
      '@typescript-eslint/use-unknown-in-catch-callback-variable': 'error',
      '@typescript-eslint/unified-signatures': 'error',
    },
  },
  // shadcn-vue 上游原样复制件（src/components/ui/**，35 处）保留「可选透传 prop 无默认值」形态。
  // class/variant/size 这类 prop 的语义默认就是 undefined（Vue 对缺失 prop 即取 undefined），
  // 显式写 default: undefined 不改变运行时行为，却会让这些文件与上游模板脱钩、后续升级要手工合并。
  // 故只对 vendored 子树豁免此样式规则；自有组件（AppLoading/PageHeader/SectionTitle）已补真实默认值。
  {
    files: ['src/components/ui/**/*.vue'],
    rules: { 'vue/require-default-prop': 'off' },
  },
  // 根配置文件（eslint/vite/playwright）不在 tsconfig include 内，类型化 lint 会对它们抛
  // "ESLint was configured to lint ... but not found in project"（3 条 Parsing error 的根因）。
  // 这一档把它们从类型化面摘出来：关掉 project/projectService，并整族关掉「需要类型信息」的规则
  // （disableTypeChecked 只关类型感知规则，语法规则与 js/vue 推荐规则照常生效）。
  // 不把这三个文件塞进 tsconfig——它们是构建工具配置，不属于应用源码的类型面。
  {
    files: [
      'eslint.config.js',
      'vite.config.ts',
      'playwright.config.mjs',
      '*.config.js',
      '*.config.ts',
      '*.config.mjs',
    ],
    languageOptions: {
      parserOptions: {
        parser: tseslint.parser,
        project: false,
        projectService: false,
        tsconfigRootDir: import.meta.dirname,
        sourceType: 'module',
      },
    },
    rules: {
      ...tseslint.configs.disableTypeChecked.rules,
    },
  },
);
