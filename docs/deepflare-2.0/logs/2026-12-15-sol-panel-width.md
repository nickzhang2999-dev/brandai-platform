# DF-11 / DF-12 · Sol 对话栏宽度 · 2026-12-15

在桌面画布拖动对话栏左边界，向左加宽、向右收窄。按 Esc 取消拖动。双击或聚焦后按 Enter 回到上次选择的预设。左右方向键每次调整 8 像素，按住 Shift 调整 32 像素，Home 和 End 跳到上下限。

宽度在 326 至 640 像素之间，最大值随画布和对话栏可用总宽度的一半收缩。缩小窗口不覆盖用户偏好。松手时按本浏览器账号保存，浏览器拒绝存储时仅当前页面有效。手机仍为上下布局。

## 本地验证

- Chromium 中运行真实 React 编辑器，使用回环接口与固定样例。1800 × 960 窗口下，右栏从 410 拖到 530 像素，画布可视区缩小 120 像素。原草稿与固定的标题引用保留，刷新后宽度保持，未写入画布或发起模型请求。390 × 844 下隐藏拖动条。整条样例含编辑、保存、重开与导出，共 13 项检查通过。
- 对话、个性化及偏好解析专项共 13 项通过。覆盖拖动取消、宽度限制、窗口缩放、账号隔离、键盘和预设恢复。复现时分别指定 TEST_CHROME 和 NOVART_CHROMIUM_EXECUTABLE 为本机 Chromium 可执行文件。

~~~sh
pnpm -F web exec vitest run tests/sol-personal-browser.test.ts tests/sol-desk-browser.test.ts tests/sol-personal.test.ts
node scripts/test-sol-design-journey.cjs
~~~

常规测试 UI 42 项、契约 444 项、Web 3278 项通过，Web 跳过 240 项。AI 服务 1016 项通过、2 项跳过。Web 类型检查和生产构建通过。专项单独统计。

待下次集中发布后在独立预览复验。未更新正式环境，未进行真人签收。
