# miniprogram · 微信小程序端

家庭 / 店员 / 店长日常操作端（拍照录入 / 智能问答 / 临期提醒 / 审核提交 / 借出 / 搬家）。

- **技术**：微信小程序原生（TypeScript），自研组件体系，零第三方 UI 依赖。
- **数据通道**：所有读写走单一 HTTP 入口 `POST {API_BASE}/api`，报文 `{ action, data }`（封装见 `utils/request.ts`）；action 的鉴权与权限点在服务端注册表 `server/app/api/registry.ts` 声明。端上禁止直连数据库。
- **环境派生**：`config.ts` 按 `envVersion` + `platform` 解析 `API_BASE`——**仅开发者工具**（`develop` 版且运行于 devtools）指向本地 `http://127.0.0.1:3340`，真机（含微信审核通道，其 `envVersion` 也是 `develop`）与体验版/正式版一律指向生产接口；无需手改代码切环境，启动时打一行 `[env]` 日志（envVersion / platform / 实际域名）供排障。
- **约定**：长列表图片懒加载（老设备性能）；页面跳转一律走 `utils/nav-behavior` 的 `this.navTo(url)`，禁裸 `wx.navigateTo`。

## 目录结构

- `pages/`：页面，一页面一目录（`wxml` / `wxss` / `ts` / `json`）
- `components/`：自研组件（组件内类名带 `<组件名>--` 前缀，宿主样式用外部类）
- `custom-tab-bar/`：自定义底部栏
- `utils/`：请求封装、behaviors、canon 生成物（`canon-*.generated.ts`，禁手改）等
- `styles/` / `theme.json`：设计令牌（版本号单源见仓库根 `canon.d/design.yaml`，此处不手写）

## 物品录入

录入页与连拍页均为**手填表单 + 拍照上传**（图片位在物品名之上），保存即入库；单次保存成功回该物品所属分类详情页。端上不接入 AI 智能填表（无文字描述录入 / 拍照识别通道）。位置/标签按店铺池匹配，未命中仅提示不自动创建。

## 验证与测试

依赖安装须 `npm install --install-links=true`（`@app/common` 为本地 `file:` 依赖），Node ≥24。

```bash
npm run typecheck   # tsc --noEmit
npm run lint        # eslint pages/utils/custom-tab-bar/components
```

桥接测试（渲染级，仓库根执行）：`bash scripts/run-miniprogram-tests.sh`。
