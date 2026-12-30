# DeepFlare Studio 加载性能复核

2026-12-28 · 基线 `c2a719658bfc3cf9493978a8928f65b3240ea766` · 待复核，未上线

本次只改 DeepFlare 正式版 Studio 的加载和读取流程。SOL、服务器配置、数据库结构、供应商、提交生成、计费及发布流程均保持原样。未触发付费任务。由 DeepFlare 维护方复核后决定发布时间。

## 两份本地生产构建的对照

相同的 Next.js 生产构建参数、浏览器和临时 PostgreSQL、Redis 实例。使用本地账号的一个空白项目。Chromium 模拟 120 ms 延迟、上下行各 2 MiB/s。两版本在不同本地端口运行，每轮交换先后，共五轮，表中取中位数。登录页单独测。已登录的工作台使用新浏览器上下文，首次打开后正常刷新，再点击同一个项目。

| 观察点 | 原版 | 本分支 | 等待减少 |
|---|---:|---:|---:|
| 打开登录页到登录按钮可用 | 678 ms | 583 ms | 14.0% |
| 工作台首次显示内容（FCP） | 1,760 ms | 412 ms | 76.6% |
| 首次进入到项目列表响应完成 | 2,375 ms | 658 ms | 72.3% |
| 首次进入到最近项目按钮可用 | 2,386 ms | 666 ms | 72.1% |
| 正常刷新到项目列表响应完成 | 2,360 ms | 293 ms | 87.6% |
| 正常刷新到最近项目按钮可用 | 2,361 ms | 294 ms | 87.5% |
| 点击项目到编辑器发出画布就绪信号 | 926 ms | 792 ms | 14.5% |

用 Performance API 读取首次内容绘制和 `/studio/project-library` 的 responseEnd。通过 MutationObserver 记录第一个已启用的项目按钮，以及点击后同源 iframe 中 `data-nv-studio-canvas-ready=true` 且画布存在的时间。按钮时间不包含封面下载。画布就绪不等于原图下载完成。

- 首次公共文件联网数 23 → 11，CSS 16 → 4。首次传输量约 408 KB → 404 KB，主要收益来自减少串行等待。普通刷新时公共文件联网数 23 → 0。HTML、状态和项目仍重新取数。
- 编辑器首次脚本量按 Next.js 构建报告为 285 → 267 kB。小文档进入时客户端额外 GET 1 → 0。服务端始终鉴权和读取。大于 64 KiB 的画布沿用原请求，避免把大文档写进首屏响应。
- 五轮按钮计时原始值（ms）为首次 2372 / 2380 / 2402 / 2386 / 2389 → 666 / 670 / 659 / 668 / 665，刷新 2361 / 2359 / 2364 / 2369 / 2349 → 294 / 295 / 279 / 289 / 295。画布为 930 / 928 / 925 / 922 / 926 → 792 / 787 / 789 / 792 / 792。
- 同账号访问第二个本地账号的项目，API 返回 404，页面显示权限错误，未挂载画布。编辑器 HTML 响应含 private、no-store。

## 分项验证

| 场景 | 原版 | 本分支 | 边界 |
|---|---:|---:|---|
| 80 个有画布的项目，首页封面数据请求 | 80 | 4 | 2 个项目仍为 2 次。项目库保留所有条目，滚动到可视区域附近再读取 |
| 3 张合成图，全部显示 | 3,156 ms | 171 ms | 首屏已备好预览，当前尺寸无需原图 |
| 同一批图片首次请求的响应体合计 | 9,244,254 B | 96,042 B | 特定 PNG 和 WebP 样本，不能外推所有作品 |
| 50 条任务，结果投影相关的数据库方法调用 | 200 | 4 | 原路径每条 4 次，批量路径由测试计数。不含鉴权、任务列表和过期清理，不代表 SQL 耗时 |

图片专项使用真实 React 画布、本地 HTTP、同一张 1536 × 1024 合成纹理的三个独立素材地址及现有 768 像素预览函数。每个响应独立模拟 120 ms 延迟及 1 MiB/s，取三轮中位数。选中、裁切或所需像素超过预览尺寸时使用原图。8 张可见图片同时最多载入 4 张，视口外第 9 张与后台画布未发起新请求。单张预览返回 202 时仅回退一次，3,274 ms 后显示原图，对照直接取原图 3,150 ms。预览缺失会增加一次等待。保存、导出、生成输入均保留原始地址。

## 复核重点

1. 只有公共清单文件通过校验且 URL 版本与内容完全匹配时才能长期缓存。合并原有样式导入顺序，提前下载脚本，认证和脚本执行顺序不变。换版本后要配套启动新构建和静态清单，避免旧进程在运行中读到另一版文件。
2. 当前账号、工作区和项目一致时，编辑器首次复用服务端文档，保留只读标记和保存版本。导出编码、分层和部分工具按需加载。慢导航或脚本仍在加载时可多等一个 22 秒周期，明确失败沿用原提示。
3. 生成任务的轮询间隔仍为 3.5 秒。单个活跃任务优先读取其回执，每五次以及恢复前台、任务结束等场景核对全列表。多任务批量读取，按请求分组，同批限定用户、工作区和项目。避免重新提交作业。
4. 登录浅色、深色及手机截图、实际工作台 1440 和 390 像素截图两版逐像素一致。旧登录测试在基线上也会寻找已取消的注册入口，现按现有登录流程验证。模拟返回顺序变化时发现收藏星标曾保留过期禁用状态，现同步到真实可用状态。

## 本地复测

两套检出分别安装锁定依赖、生成 Prisma 客户端、执行 `python3 scripts/export-novart-studio.py` 和 `pnpm -F web build`。完整应用计时需在本地隔离数据库准备测试账号和一个空白项目，按上表计时点复测。以下分项脚本不需要账号或供应商，均从本分支执行。可用 `NOVART_CHROMIUM_EXECUTABLE` 指定本机 Chromium。

```sh
node scripts/benchmark-studio-load.cjs "$BASE_CHECKOUT"
node scripts/benchmark-studio-load.cjs
node scripts/benchmark-studio-canvas.cjs "$BASE_CHECKOUT"
node scripts/benchmark-studio-canvas.cjs
python3 scripts/test-novart-studio-export.py
node scripts/test-novart-product-worker.cjs
node scripts/test-novart-login-layout-browser.cjs
node scripts/test-novart-studio-layout-browser.cjs
node scripts/test-novart-home-thumbnail-browser.cjs
node scripts/test-novart-owned-canvas-browser.cjs
NOVART_OWNED_EXPORT_ONLY=1 node scripts/test-novart-owned-canvas-browser.cjs
NOVART_OWNED_LAYERS_ONLY=1 node scripts/test-novart-owned-canvas-browser.cjs
NOVART_OWNED_FOREGROUND_ONLY=1 node scripts/test-novart-owned-canvas-browser.cjs
NOVART_OWNED_FOREGROUND_ONLY=1 NOVART_OWNED_SINGLE_ACTIVE=1 node scripts/test-novart-owned-canvas-browser.cjs
```

登录、工作台、封面、画布、导出、分层和单任务及多任务恢复共 93 项浏览器检查通过。包括拖拽、保存重开、原图下载、PNG/SVG 导出像素、切后台恢复且无重复提交。常规测试 3,144 项通过，默认跳过的 95 项在临时 PostgreSQL 实例分组运行通过。Web 类型检查、生产构建、发布合同检查通过。lint 无错误，保留 11 条警告。Mac 本机的 AI 测试有 1 项受子进程内存上限设置影响。使用与 CI 对齐的 Linux Python 3.12 环境和原始依赖复测，912 项全部通过，2 条警告。

上线前请用获准的真实大项目复核代理与网关是否保留缓存头，检查权限撤回、慢网和预览缺失、切换品牌和多画布、编辑冲突、生成历史与原始导出。这里没有测生产网络、真实大图抢占、实单模型耗时或实际账单。以上结果不可直接换算成正式站秒数。
