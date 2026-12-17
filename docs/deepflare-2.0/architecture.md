# 2.0 骨架架构

## 2026-12-17 · 从灵感页到设计研究

灵感页浏览授权案例，或把设计问题带给选定项目。画布只接收标签页内的草稿，按账号、工作区和项目复核。设计师选中商品并确认填入后，仍需独立发送。已有文稿、图片审批与历史会话不随链接迁移。

普通 Worker 受理 DSH 的只读方法查询。服务端分别记录所有展示过的方法指纹和各稿实际采用的来源。文字方案保存、会话恢复和重新查看各自复核。外部请求在事务外执行，写入前重新校验任务归属和有效状态。普通列表隐藏方法正文，重开使用现有文案队列和一次性核验结果。详见[流程及复验](logs/2026-12-17-sol-omni-inspiration.md)。

## 2026-12-14 · Sol 同项目视图

`OwnedEditorClient` 保留原生画布、文档版本、草稿与选择。Sol 开关启用时，`SolStudioHeader` 切换工作画布、作品与审稿。作品索引只保存原对象归属，按页渲染，`SolProofDesk` 与下载共用原生导出范围。定位只更新视口。预演整图对照从已保存版本和服务端操作重算，核对变更清单后才显示拟稿，不向模型发送图像。批准仍由原服务端独立重验、保存和回读。见[Sol 工作画布、作品与审稿](logs/2026-12-14-sol-studio.md)。

## 2026-12-12 · Sol 执行路径

Studio 保留简报和对象两种任务。授权后由服务端登记 AsyncTask，BullMQ 的现有 Worker 领取。Rust 会话程序与 DSH 调用白名单工具，按需查询对象，模型可根据结构化失败修正。原生画布在审批事务中复查权限、版本、资料和最终影响，保存一次并读取实际结果。管理员按任务号核对过程。

视觉请求在发送前先核对文字、试点、范围与回执能力。SolVisualCheckpoint 只保留加密的短期恢复材料，关联原 AsyncTask。发送边界先落库再调用。即时查回和换进程查回都只读原服务，核验前后权限。新回执不改写审批、画布或任务成败。供应商用量、实际账单、审稿质量单独判定。

[当前阶段](logs/2026-12-12-sol-m9-delivery.md) · [后续工程](TODO.md) · [阶段决策](https://chatgpt.com/space/page_d0226e736a3c81918acfab992b6bfe45)

## 初期骨架的复用与新增

保留 Next.js BFF、TypeScript、Prisma/PostgreSQL、BullMQ、现有 Studio/文案/生成服务和 FastAPI。新增范围集中在 `apps/web/src/lib/deepflare-v2`、`packages/contracts/src/deepflare-v2.ts`、Python 镜像以及三张独立表。旧生成路径未改，Ommi 仓库未触碰。

```mermaid
flowchart LR
  UI[现有 Studio · 后续接入] --> API[2.0 受控 API]
  API --> S[身份与项目校验]
  S --> TX[事务：工作单 + 事件快照 + 待执行记录]
  TX --> DB[(PostgreSQL)]
  DB -. S2 待接入 .-> Runner[有界 Worker / 单步恢复]
  Runner -.-> Ommi[Ommi 外部接口]
  Runner -.-> Memory[设计记忆宫殿接口]
  Runner -.-> Existing[现有文案与 Studio 出图]
  Existing -.-> QA[自动检查与最终人审]
  QA -. 候选 / 确认后 .-> Memory
```

虚线是后续接入；本批没有真模型执行。

## 方向确认

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> AWAITING_DIRECTION: 先看方向，已准备方向说明后提交
  AWAITING_DIRECTION --> READY: 确认当前 planVersion
  AWAITING_DIRECTION --> REVISION_REQUESTED: 退回并记录原因
  REVISION_REQUESTED --> DRAFT: 准备新版方向 / 修改需求
  AWAITING_DIRECTION --> DRAFT: 更新方向，旧确认失效
  DRAFT --> READY: 直接制作，明确提交
  DRAFT --> CANCELLED: 取消
  AWAITING_DIRECTION --> CANCELLED: 取消
  REVISION_REQUESTED --> CANCELLED: 取消
```

`revision` 是每次操作的并发版本；`planVersion` 只在需求/方向内容变化时增加；`approvedPlanVersion` 绑定确认内容。退回修改后没有直达执行的边。方向说明只是数据合同，粗构图产物展示待 U-02。

READY 在本批是终端交接状态，没有运行中的 UI 或自动付费调用。R-01 需新增 EXECUTING / BLOCKED / AWAITING_REVIEW 等真正的执行状态，关联具体步骤、lease、deadline、付费请求回执与取消。不可仅把 READY 改名 RUNNING。

## 持久化与并发

- `DeepFlareWorkOrder`：品牌/项目、创建者、当前 revision 与 state。
- `DeepFlareWorkOrderEvent`：操作者、mutationId、请求哈希、命令、不可变状态快照。每个工作单 revision 唯一。
- `DeepFlareWorkOrderDispatch`：已确认 planVersion 的不可变快照；工作单+planVersion 唯一。只是 outbox，尚无消费者。

创建与操作使用 Serializable 事务，最多重试三次 P2002/P2034。同 mutationId 与相同 payload 返回原回执，换内容返回 409；新 mutationId 携带旧 revision 返回 409。变更状态、追加事件、插入派发记录全部成功才提交。Redis 不参与该事务，HTTP 不等待外部调用。

GET 可恢复服务端状态；同 mutationId 重试返回那次操作的快照，前端之后应 GET 最新状态。任务中的步骤图是有向依赖声明，不代表子员工已经完成任何步骤。

权限在同一事务中检查当前账号、品牌归属/成员、项目归属及归档状态。OWNER/EDITOR 可操作方向；REVIEWER/VIEWER 只读。最终稿审核的职责分离由 Q-01 对接现有稿件审核权限，不能沿用此处编辑权限直接批准终稿。

## AI 员工与记忆

| 岗位 | 等待什么 | 读取什么 |
|---|---|---|
| 灵感研究员 | 当前 brief 与明确选择 | 灵感记忆；Ommi 指定版本的借鉴点 |
| 文案策划 | 灵感步骤 | 文案记忆、项目反馈 |
| 视觉设计师 | 灵感步骤；整个计划已过方向门 | 视觉记忆、项目反馈 |
| 渠道适配 | 文案与主视觉 | 视觉记忆、项目反馈 |
| QA | 文案、主视觉及全部渠道适配 | 反馈记忆和现有确定性品牌规则 |

AI 项目负责人当前由一个固定的上新 recipe 承担分派；没有声称通用自然语言任务分解已实现。先固定一条可测流程，再增加可替换 planner。

记忆读取接口只返回当前品牌/项目的 CONFIRMED 条目。反馈写入接口只产生 CANDIDATE；需要来源稿件版本。后续实现还必须补访问重验、撤回、冲突处理、执行回执及删除语义。接口并不等于权限实现。

## 迁移与回退

迁移 `20261112090000_deepflare_v2_foundation` 只新增三张表及索引/外键，不重写旧数据，不修改 JobStatus。Project 删除会级联删除本项目工作单与快照。

本轮仅允许对一次性测试数据库执行迁移。分区运行前须核对 F-08 的独立资源；不对主分支或正式数据库执行迁移。开关关闭后接口 404；普通 Studio 不依赖此开关。未来有消费者时，关闭入口不等于停止队列，必须另行实现停止领取与在途任务清单。
