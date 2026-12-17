# DeepFlare 2.0 开发与交接入口

## 2026-12-17 · 灵感与方法研究

从[本机记录](logs/2026-12-17-sol-omni-inspiration.md)查看如何浏览案例、将问题带到画布、验证逐稿来源与恢复权限。真实联调需要独立预览的专用读取身份及文字处理许可。以下历史记录保留对应版本和证据范围。

## 2026-12-14 · 开工先读

设计师用同一商品做出方稿、横稿、主图与可编辑详情页。中途允许人工修改、切回上一版和离开后重开。每份成品能追溯采用的品牌规则、实际操作、审批与费用，最终由设计师判定能否交付。

[总工程待办](https://chatgpt.com/space/page_6ea8e6ff08c88191849334dba5847d70)按 DF-01 至 DF-16 跟踪能力和完成条件。[阶段看板](https://chatgpt.com/space/page_f02185bbd75c8191a495252875e04dc0)记录当前阻碍及决策。[架构规划](https://chatgpt.com/space/page_d0226e736a3c81918acfab992b6bfe45)解释方案取舍。本分支按 [TODO](TODO.md) 执行，详情看[验证记录](verification.md)。旧条目保留其原日期和适用范围。

当前本地阶段见[Sol 工作画布、作品与审稿](logs/2026-12-14-sol-studio.md)与[文字方向续作](logs/2026-12-13-sol-direction-scope.md)。评审版 `98b52684` 的两条远端检查通过，独立复核发现改稿范围与审批问题。见[修正及本地验证](logs/2026-12-14-sol-close.md)。修正版远端检查、真实同单交付和真人签收分别待验。

## 初期背景

更新：2026-11-20。当前代号 **DF-2 Sol**，优先交付 Agent 编排与一句话创作。见[研发蓝图](blueprint.md)。此目录是 2.0 的工程入口；原始方案和视觉材料一并保存在 references，离开聊天记录也能接手。

首批交付：[草稿 PR #70](https://github.com/nickzhang2999-dev/brandai-platform/pull/70)。代码与 CI 证据见 [验证记录](verification.md)。

## 本次范围

总负责人：Jason。产品核心是设计记忆宫殿，AI 团队在有限监督下自动执行；当前先完成可交接的工程骨架。Ommi（本次指令中称 omni）位于另一个仓库，本分支不修改、不复制其实现，只预留消费接口。

- 当前集成分支为 `df-2-sol`，承接基线为 main 的 `c2a7196`。以下为 11 月 12 日首批交付记录。
- 首批开发分支：`claude/deepflare-2.0-foundation`，PR 目标仅为上述集成分支。
- 基线：从远端 main 的 `71a3132b6808` 开始（完整 SHA 以 [基线记录](logs/2026-11-12-foundation.md) 为准）。
- **未经总负责人明确要求，不进行 2.0 与主分支之间任何方向的合并、rebase、挑选提交或正式发布。** 本 PR 保持草稿，不启用自动合并。
- 已存在的 `claude/layer-quality` 是参考来源，未整体引入其未合并代码。

## 先读什么

| 入口 | 用途 |
|---|---|
| [TODO 与节奏](TODO.md) | 已完成、待接手、依赖、验收和责任角色 |
| [骨架架构](architecture.md) | 模块边界、状态机、持久化、复用与限制 |
| [接口合同](interfaces.md) | 工作单 API、Ommi / 记忆 / AI 员工接入协议 |
| [架构决策](decisions.md) | 为什么先复用现有栈、为什么不直接引入 LangGraph |
| [交接清单](handoff.md) | 同事从哪里继续、如何启动和提交 PR |
| [验证记录](verification.md) | 本地与 CI 的真实结果，明确未验收部分 |
| [首批日志](logs/2026-11-12-foundation.md) | 各步骤、证据、分支与 PR 追溯 |
| [材料索引](references/README.md) | 产品方案、开发计划、蓝图、Features、设计稿、用户 DOCX |
| [归档指纹](archive-manifest.json) | 原文与归档文件 SHA-256 |

## 已有能力与尚未接通

本批提供真实服务端工作单 CRUD 子集（创建、读取、操作），版本比较、创意方向确认、幂等重试、审计快照和事务内待执行记录。支持「先看方向」和「直接制作」两种工作单路径。默认关闭，只有明确允许的品牌可访问接口。

**这是骨架，不是可交付的完整 AI 团队。** `READY` 表示“已确认，等待执行器接入”；返回值固定 `executionAvailable: false`。尚无新产品 UI、粗构图渲染、真实角色执行器、最终稿审核、记忆提炼或 Ommi 网络接入。不能将合同测试、草图或待执行记录作为真出图验收证据。

## 文档维护

改状态/接口同步 architecture 与 interfaces；改范围或顺序同步 TODO 与 decisions；每个 PR 新建 logs 记录并更新 verification。仓库级 docs/worklog 只登记摘要并链接到本目录。旧方案与当前决定冲突时，以本页、决策记录和总负责人最新指令为准。
