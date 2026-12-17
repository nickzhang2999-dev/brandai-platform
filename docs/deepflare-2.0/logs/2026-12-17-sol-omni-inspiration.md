# 灵感画廊与 Sol 文字研究

2026-12-17 · DF-02 / DF-10 / DF-11 / DF-15 · 本机开发基线 `06233d8c`。未发布。未向外部模型或 Omni 发送请求，未重放旧单。

## 设计师可以怎样用

- 有作品时，先看图，再按类型、行业、媒介或任务缩小范围。打开详情可翻图、看原始出处与分析依据、收藏或选图追问。库动态和问答按需展开。
- 有问题时，点「找设计方法」，从系列感、边光、留白中选一个起点，或自己写。没有案例时也能准备问题。没有对应的项目时先去工作台创建。
- 选项目并打开画布。选中已保存的商品图后，确认填入设计方案。检查文字后另行发送。检索未开放时可只填入自己的问题。已有输入、账号切换、来源撤回或中途改选都会拦住不合适的填入。
- 带入案例时先按库、案例编号、版本及分析授权核对，随后带入标题和问题，由原有精确检索和消歧流程确定依据。没有复制原图，也没有把原案例当作已批准的参考。发起检索前后如源库变更，需再次确认实际选择的案例。
- 阅读方法建议时，区分本轮读过的材料与实际采用的方法。每稿可见证据状态、版本、怎么用、怎么验。没有采用时不贴成功标记。方法文字不会获得出图或改图批准。

## 工程路径

1. `apps/web/src/app/inspiration` 和 `sol-inspiration-handoff.ts` 使用标签页内草稿。链接里的灵感参数只有随机编号，正文按用户、工作区和项目校验，30 分钟后不再接受。填入或忽略时清理。重开不自动发送。
2. `apps/sol-session` 保留 8 项技能与原 DSH 会话循环。授权建议轮须先加载设计研究技能才能查询方法。精确找图、品牌事实和项目文案保留原流程。普通 Worker 仅发送获准词表中的设计词和服务返回的当前版本标识。
3. `sol-method-proposal.ts`、`sol-method-research.ts` 与 `sol-session-knowledge.ts` 将模型临时引用解析为服务端记录。模型自填编号、未读详情、跨轮引用和重复采用被拒。研究方案只保留文字，不创建图片请求。所有展示过的方法在保存与恢复前复核，用户撤回、版本不符或无法验证时拒绝继续使用。
4. `sol-omni-verification.ts` 通过 PostgreSQL 任务和现有文案 Worker 处理重开。Web 只读本地状态和一次性票据，不等待外部请求。正文不进入列表、浏览器草稿或长期记忆。失焦、收起或展示满一分钟清除正文。已打开页面无法即时感知外部撤权，重新打开和继续操作均重新校验。
5. [接口与限额](../interfaces.md) · [启用、停用及凭据隔离](../../../apps/sol-session/README.md) · [预览对接说明](https://chatgpt.com/space/page_a5d365257d50819199911c5689b6eec9)

## 反例与回读

| 操作 | 初次观察 | 修正后 |
| --- | --- | --- |
| 同一音箱双稿，要求只改第二个方向、保留第一稿。固定模型尝试把两稿一起换掉。 | “保留第一稿”曾导致指定方向丢失，第一稿及其关联也被替换。 | 识别保留条款与编号稿，数据库回读第一稿及原方法不变，第二稿变成“彩色轮廓”，采用说明随稿更新。 |
| 连续追问案例，延迟第二次提交回执，立即输入下一条问题。 | 旧的对话刷新键遗漏身份和库版本，第二条回答不出现，回执还会清除下一条输入。 | 读取与刷新使用同一个键。新问题正常出现，正在输入的下一条文字保留。 |
| 上游撤回后重开或继续，尝试沿用旧票据和原模型上下文。 | 隔离样本让方法详情返回 404。 | 隐藏建议，复用和过期票据均被拒，继续请求失败前未增加模型发送。两轮合计 8 次本机固定响应，图片任务 0。 |

## 本机核验

| 层次 | 证据和边界 |
| --- | --- |
| 灵感页与交接 | Chromium 画廊及对话 32、目录筛选 28、分页 5、接收 32、管理 7、实际画布与 Sol 面板 13，合计 117 项通过。使用真实组件与隔离接口。失焦和恢复用窗口事件触发监听器。另有画布、对话、个性化与审稿 49 项浏览器检查通过。 |
| 方法联验 | 传输 38、授权与归属 3、Rust/DSH 10、数据库核验队列 7、音箱双稿全程 1，合计 59 项通过。真实 PostgreSQL 18，调用实际队列生产与消费函数。Redis 连接、模型流和 Omni HTTPS 使用隔离替身。边光为合成方案，未判断作品观感。 |
| 会话协议 | Rust 8 项、Clippy、Node 3 项、Windows 和 Linux 环回协议验证通过。旧二进制在新增工具处失败。 |
| 常规验证 | UI 48、契约 444、Web 3520 通过，Web 260 跳过。AI 1056 通过、2 跳过。类型检查、生产构建、发布合同、9 项发布测试、6 项工作流规则测试通过。构建保留图片优化等警告。专项与常规结果有交集，不相加计总数。 |

复验在仓库根目录运行。先按运行说明准备 Rust、Node 24、DSH 的路径，专用库须为本机回环地址上的 `sol_agent_test`，设置相同的 `SOL_AGENT_TEST_DB`、`DATABASE_URL` 并执行迁移。数据库变量只用于专项。常规验证使用干净环境。浏览器使用 `NOVART_CHROMIUM_EXECUTABLE`，画布专项使用 `TEST_CHROME`。

```sh
pnpm test
pnpm test:ai
pnpm -F web typecheck
pnpm -F web build
bash cds-release.sh check
node --test scripts/test-project-release.mjs
python -B scripts/test-novart-ci-branches.py

node scripts/test-inspiration-library-browser.cjs
node scripts/test-inspiration-catalog-browser.cjs
node scripts/test-inspiration-paging-browser.cjs
node scripts/test-inspiration-receive-browser.cjs
node scripts/test-inspiration-admin-browser.cjs
node scripts/test-sol-inspiration-browser.cjs
pnpm -F web exec vitest run --no-file-parallelism tests/sol-object-panel-browser.test.ts tests/sol-design-canvas-browser.test.ts tests/sol-desk-browser.test.ts tests/sol-personal-browser.test.ts tests/sol-proof-inspection.test.ts

python tools/sol-brief-eval/session-protocol.py
pnpm -F web exec vitest run --no-file-parallelism tests/sol-omni-verification-postgres.test.ts tests/sol-omni-brief-postgres.test.ts tests/sol-omni-dsh.integration.test.ts tests/sol-omni-methods.test.ts tests/sol-method-research.test.ts
```

## 仍需双方联调

- 核准独立预览的专用只读身份、接收库及当前文字模型的数据使用范围。令牌经密钥渠道直接挂到普通 Worker。没有读取权限时维持关闭。
- 在同一候选上验证远端 CI、镜像及实际 Worker 消费。核对两条受控方法的来源、版本、适用条件、无匹配、跨项目和撤权。已提供的两条设计假设没有应用成功证据。
- 记录真实模型是否自主选择方法、如何影响每稿、为何放弃及重开后能否继续。实际作品、人工批准、真人签收另行验收。出现越权、撤回后仍可复用或意外生成立即停用。
