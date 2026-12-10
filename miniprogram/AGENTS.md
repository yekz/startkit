# miniprogram 域 · AI 指令

> 本文件不依赖宿主自动注入。按根 `AGENTS.md` 3.1 索引读取。

> 触发条件：改 `miniprogram/**`、写组件 wxss、写渲染级测试、跑小程序桥测试。
> 改本域文件前，先读本文件。
> 本仓没有小程序 build 脚本。构建走微信开发者工具。

## 一、恒真约束

1. 每个组件 wxss 必须显式声明 `:host display`。
2. 页面跳转一律用 `this.navTo(url)`。禁用裸 `wx.navigateTo`。
3. DOM 断言一律写 `[class*="xxx"]` 子串选择器。禁写死 `.xxx`。
4. 渲染级测试断言禁用态，须用子组件实例 `properties`。
5. 模板里只能引用已声明的变量。
6. 依赖缺失时先跑 `cd miniprogram && npm install --install-links=true`。
7. 手动重编测试产物须用 node v24，且 cwd 为仓库根。

### 编码前必读

改 `miniprogram/**` 代码前，先执行两步。这一步是命令，不是建议。

1. 读 `miniprogram/eslint.config.cjs` 与 `miniprogram/tsconfig.json`。
2. 读一份同域现有文件：`miniprogram/pages/login/login.ts`。

- 需要确认某文件实际生效的规则时，跑 `cd miniprogram && npx --no-install eslint --print-config pages/login/login.ts`。该命令在 2026-11-08 实测 rc=0。
- 规则从配置派生。本文件不手抄规则。依据是铁律 11.4。
- 把本次改动会命中的规则写进根 `AGENTS.md` 1.4 闸 3 的完成定义。
- 写完代码跑 `cd miniprogram && npm run lint` 与 `npm run typecheck`。

## 二、组件宿主节点

- 自定义组件的宿主节点默认 `display: inline`。
- 垂直 margin 对 inline 无效。页面给宿主的 `mt*/mb*` 外部类会静默失效。
- 因此每个组件 wxss 必须显式声明 `:host display`。守卫是 `tests/test_components.py`。
- 「宿主改 block 会让并排按钮竖排」这个判断是错的。
- flex 或 grid item 的 display 会被 blockify。判风险要实测。

## 三、模板与渲染

- 模板引用未声明的变量，值恒为 `undefined`。运行时不报错。守卫是 `tools/check_wxml_vars.py`。
- j-component 不把布尔属性落 DOM 属性。渲染级测试断言禁用态须读子组件实例 `properties`。
- 组件内类名带 `<组件名>--` 前缀。
- 页面自带类名同样带前缀，形式是 `page--xxx`。
- 因此 DOM 断言一律写 `[class*="xxx"]` 子串选择器。
- 写死 `.xxx` 会恒 0 命中，且不报错。2026-09-25 实测于 `page-driven-inventory-partition`。

## 四、`.build` 缓存

- `tests/miniprogram/.build/` 缓存脏时，43 页齐报「编译产物不存在（先运行 compile()）」。
- 根因：`manifest.json` 存在而 `.js` 产物缺失。旧 `_buildIsFresh()` 只比 manifest key，误判 fresh 并跳过 tsc。
- 2026-09-16 已修根因。`build-cache.js` 的 `manifestFresh()` 增加产物存在性校验。`manifest.files` 逐个 `existsSync`，fail-closed。
- 缺任一产物即判不新鲜，自动重编。harness 已导出 `isBuildFresh()` 供探针。
- 坑中坑：`tools/check_wxml_handlers.py` 的 `_prepare_test_db()` 在调 js 之前执行。
- 因此 python 侧设 `MP_REBUILD=1` 无效。编译前就因 DB 失败退出。
- 手动重编命令：

```bash
node -e "require('./tests/miniprogram/harness').compile()"
```

- 该命令须在仓库根执行，且用 node v24。
- tsc 的 `Cannot redeclare` 告警无害。`noEmitOnError:false` 仍会产出产物。

## 五、验证

| 场景 | 命令 |
|---|---|
| 类型检查 | `cd miniprogram && npm run typecheck` |
| lint | `cd miniprogram && npm run lint` |
| 漏装依赖的后果 | `tests/test_wxml_handlers.py` 复红 |
| 改页面后的 canon 重编 | `python tools/canon_orchestrator.py --all` |

## 六、指针

- 铁律全文：`docs/system/工程纪律手册.md`
- server 域事实：`server/AGENTS.md`
- 假红判定纪律：`server/AGENTS.md` 第六章
- 脚本与部署域事实：`scripts/AGENTS.md`
