# Sol 定向复核与改稿的本地验收

2026-12-02 · 独立开发分支

设计师确认初稿时，可以点名清单中的一张，填写允许修改和必须保留的内容，一次授权视觉复核和最多一次改图。两个选项都不勾选时，订单结束于初稿交付。原有的文字回读选项仍然只花文字额度。

## 同一张图怎样走完一轮

本机用三张已归档的测试初稿验收，选择第二张。第一、三张已在画布上时，系统等待第二张出现。第二张保存到画布后，同一会话核对指定版本。测试视觉服务收到了这张图的实际字节和用户填写的两项要求。模型另外建议用暖黄色，最终发往改图服务的请求使用用户批准的砖红色，并保留标题、商品、桌面和植物。

原生生图 Worker 和归档 Worker 实际处理了修改稿。数据库留下三个原版本和一个新版本，各原版的请求号、素材身份、版本和哈希逐项一致。修改稿的数据库哈希与对象存储替身中保存的图片字节匹配。重新读取订单可获得原版和新版的版本号。本机 HTTP 替身与数据库账本都记录到一次视觉、一次改图。重复领取与重复归档均返回既有结果。

## 其余关键结果

| 情形 | 实际结果 |
| --- | --- |
| 只选择文字回读 | 选中同批归档作品，报告其他任务的成败，未提交视觉复核或改图。 |
| 视觉结果说明目标已满足 | 原版直接交付，改图调用为零。 |
| 缺少保留内容的可靠视觉证据 | 明确请人核对，服务端拒绝单独调用确认接口启动改图。 |
| 视觉服务已接单，连接中断 | 保留已发送标记与额度。Worker 和订单再次运行后仍只有一次视觉请求。 |
| 修改稿回执未知 | 进入需要核对状态，保留原请求号、初稿和预算记录。 |
| 用户在视觉核验前撤回订单 | 视觉和改图调用均为零。 |
| 用户在编辑 Worker 领取后、模型提交前撤回 | 提交前的权限检查拒绝执行。 |
| 项目有旧的普通工作台合规任务 | Sol 归档和手工重试入口不再触发全站视觉模型。历史回执可查。 |

## 复验

使用迁移完成的本机专用 PostgreSQL 数据库 `sol_agent_test`。`DATABASE_URL` 与 `SOL_AGENT_TEST_DB` 指向同一环回地址。`SOL_DSH_EXECUTABLE` 指向从当前代码构建的会话程序，`SOL_DSH_NODE`、`SOL_DSH_SIDECAR`、`SOL_DSH_MODULE_ROOT` 分别指向 Node、当前工作树的 sidecar 和锁定版 DSH。测试程序自建临时试点账号和环回模型，复用已有公司账号配置并非运行条件。

```powershell
pnpm --filter @brandai/web exec vitest run --minWorkers=1 --maxWorkers=1 tests/sol-agent-stop-postgres.test.ts tests/studio-generation-compliance.test.ts tests/studio-generation-compliance-worker.test.ts tests/studio-generation-artifacts-worker.test.ts tests/sol-vision.test.ts
pnpm --filter @brandai/web typecheck
```

五个测试文件合计 87 项通过，其中 PostgreSQL 与原生 DSH 的 19 项均实际运行。视觉、改图的响应来自本机 HTTP 替身，对象存储使用本机字节存储替身，队列以直接调用生产 Worker 处理函数代替。实际模型能否只改墙面、保住指定内容，仍需用真实作品验收。
