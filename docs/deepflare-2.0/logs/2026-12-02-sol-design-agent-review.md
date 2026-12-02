# DeepFlare Sol 候选版复建与验收

研发从独立预览 `efbfd1c7affdecd52572404132cbc0210fd6b286` 开始。设计师在完整画布选定商品后，可以先讨论创意、研究案例、准备成组作品，再选择是否按明确范围检查和修改其中一张。作品与任务按归档版本继续读取。

## 能力与验收口径

| 场景 | 验收依据 |
| --- | --- |
| 模糊需求 | 只问影响交付的缺项。三个方向需要在构图、叙事或商业表达上有实质区别。指定修改其中一个时，其他方向和原版本保持可读。 |
| 品牌新品 | 保留商品和正式品牌约束。选用设计偏好时说明依据，出图确认后在画布核对成品。 |
| 跨行业研究 | 从允许分析的案例读到具体图和观察，再解释其设计手法如何迁移。对比时两案的图、版本与出处均可打开。 |
| 指名历史活动 | 沿用用户给出的实际名称、年份或关键词。同名和替代案例显示待确认，库中无结果时说明证据缺口。 |
| 成组交付 | 逐单记录用户确认的用途、请求号、归档版本和图片哈希。重开项目后逐一核对。 |
| 选稿审阅 | 选定归档版本后检查证据是否属于该图。视觉回执缺失或关联失败时提示核对。 |
| 定向修订 | 一次授权包含具体作品、允许修改的内容和必须保留的内容。新版本独立归档。最终核对原稿、其他作品和保留项。 |
| 设计记忆 | 个人偏好仅本人可用，项目经验在对应项目内使用。新会话检索已确认版本，修订和撤回后失效。 |
| 切后台与恢复 | 保存后离开、重开画布和中断 Worker 时，要能核对原请求及已归档版本。保留尚待确认的工作，不自动重提。 |
| 权限与费用 | 一个试点账号与一个独立账本。该轮上限为 Flash 文字 32 次、初稿 2 张、改图 1 次、视觉检查 1 次。记录实际已发请求、明确回执及仍待对账的预留额度。 |

本机协议替身适合检验权限、失败回执和版本绑定。真实 Flash 要评价创意、资料使用和续聊。真实图像产品要查看原稿、修改稿与明确保留项。一次受限试点的图片数量只覆盖有限场景。

本地进程中断用例在第二次文字请求已发出、尚无响应时终止会话 Worker。数据库仍保存两次发送和一次明确响应。输出修复只允许一次额外推理，原任务停止时发送数为零。复建命令为 `pnpm -F web exec tsx tests/sol-execution-evidence.integration.ts`，使用已迁移的专用环回库 `sol_evidence_test` 与上述 DSH 运行路径。

## 独立预览发布

1. 用正式构建检查候选提交。验证 `pnpm test`、`pnpm test:ai`、`pnpm -F web typecheck`、`pnpm -F web build`、`bash cds-release.sh check` 和 `node --test scripts/test-project-release.mjs`。原生会话程序运行 `cargo test --locked` 和仓库已有协议自检。
2. 通过 `df-2-sol` 触发 CI、Branch Image 与数据库检查。三项完成后，从 CDS 发布相同 SHA 的不可变镜像。跨运行角色核实 Web、AI、文案 Worker 和生成 Worker，再以试点账号登录并打开真实项目。
3. 在批准的试点账号配置中绑定获准模型。开启这一轮的账本前核对账号、工作区、模型用途与精确运行版本。任务结束后关回绑定，验证历史画布仍能打开，记录旧账本与本轮账本各自的状态。

## Omni 同语料对照

使用 `pnpm -F web exec tsx scripts/sol-retrieval-benchmark.ts <本地实验配置>` 获取试点库的授权样本量和语料指纹。按同一批约 200～500 个案例，以同一套相关性标注对照关键词、向量、图文混合和重排。向量与重排使用已获准的同批服务回执。记录每组有效分母、Hit@5、Recall@5、MRR@5、耗时和有回执的费用。数据量、图像特征或服务回执不足时，保留缺口。 [逐图研究及对照说明](./2026-12-02-sol-omni-design-research.md)

## 上游复用与版本

| 组件 | 本轮用途 | 许可证依据 |
| --- | --- | --- |
| DeepSeek Harness SDK `0.2.1-rc.2` | 复用 Agent Loop、原生 Skill 加载、工具注册与结果事件、会话记录。版本由 `apps/sol-session/runtime/package-lock.json` 固定。 | MIT。[锁定源码的许可证](https://github.com/deepseek-ai/deepseek-harness/blob/687f282e8625c6b8d11ff58211a90524be2e4317/LICENSE) |
| Sharp `0.33.5` | 使用现有依赖读取授权图像的尺寸、色板和明暗分布。 | Apache-2.0。[固定版本的许可证](https://github.com/lovell/sharp/blob/v0.33.5/LICENSE) |
| PostgreSQL 16 | 沿用业务数据、任务账本与已获准检索缓存。同批对照以现有存储开展。 | PostgreSQL License。[官方许可证](https://www.postgresql.org/about/licence/) |
| serde_json | 沿用 Rust 与 DSH 之间的 JSON 处理，版本见 `apps/sol-session/Cargo.lock`。 | MIT 或 Apache-2.0。[上游许可证](https://github.com/serde-rs/json#license) |

技能按需查阅、成品版本和改稿范围的设计沿用既有调研结论。对应的实现和发布依赖以 DeepFlare 本次差异、锁文件和上表为准。 [架构蓝图与调研索引](../blueprint.md)

## 研发记录

- [创意表达与文字方向的定向修改](./2026-12-02-sol-creative-autonomy.md)
- [授权案例的逐图研究与对照](./2026-12-02-sol-omni-design-research.md)
- [已确认设计经验的版本与撤回](./2026-12-02-sol-confirmed-design-memory.md)
- [一张作品的一次检查与定向改稿](./2026-12-02-sol-bounded-revision.md)
