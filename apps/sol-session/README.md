# Sol 设计助手运行说明

在 DeepFlare 完整画布中选中已保存的商品图，从「Sol 设计助手」提交需求。Sol 可以提出文字方向、查阅有权限的资料和记忆，或准备作品方案。从方案确认初稿时，可为其中一张明确授权一次视觉检查与定向改稿。已归档原稿、改稿和任务状态在重新打开项目后仍可查阅。

## 组件与权限

Rust 会话程序连接固定版本的 DSH SDK。DSH 提供 Agent Loop、技能目录、工具调用和会话恢复。DeepFlare 校验账号、品牌、项目、画布节点和作品版本，同时管理启用开关、调用额度与确认记录。

Sol 可以按需要调用已加载技能中的只读工具。已查询的案例与设计经验带有当前版本。资料撤回或变更后，服务端会阻止使用过期会话继续调用或执行。DSH 会话目录可能包含本轮读取的设计内容，按项目资料同样的访问范围保管。

一次模型调用可以并行查询多个画布对象。连续两轮只重复已成功的查询且没有新结果时，下一次模型调用仅用于回答或提问。读取新一页、新对象或取得变化的结果会中断计数。调用其他工具或结果不确定时清空历史比较记录。比较只用本轮进程内的摘要，不改变读取权限和总额度。

## Omni 只读方法（默认关闭）

适用于 `df-2-sol` 内部文字研究。先按下节绑定独立预览的唯一工作区、试点账号、DSH 和队列。确认接收库的内容可由本轮文字模型处理，再启用读取。原有 8 个技能继续使用，方法查询由 `design-research` 负责。点名作品仍走案例检索。

1. 在 Web 和普通 Worker 使用相同的 `SOL_OMNI_METHODS_ORIGIN` 和 `SOL_OMNI_METHODS_RECIPIENT`。前者是双方核准的 HTTPS 来源，不带路径、查询串或结尾斜线，必须匹配协议文件中的来源摘要。后者是包含 `kind`、`origin`、`library_id` 的完整接收库 JSON，按交接清单配置。这里的 `origin` 指接收方预览站。
2. 只给普通 Worker 挂载只读凭据文件，用 `SOL_OMNI_METHODS_READ_TOKEN_FILE` 指向绝对路径。使用实际文件，权限 0400，仅服务身份可读。核对交接指纹，`SOL_OMNI_METHODS_READ_TOKEN_SHA256` 填令牌去掉末尾换行后的完整小写 SHA-256。不要挂到 Web、生成专用 Worker 或模型环境。保持 TLS 校验，代理日志隐藏查询、头和正文。
3. 在 Web 和普通 Worker 设置 `SOL_OMNI_METHODS_ENABLED=true`，按预览发布流程重载。先用受控样本核对版本、访问范围和撤权，再安排文字测试。Web 的能力标志仅代表本地绑定，实际读到详情、采用和设计质量分别记录。
4. 停用时将两端开关改为 `false` 并重载，移除专用挂载，验证旧建议隐藏、续作被拒、新对话可用。按项目权限和保留期管理数据库与会话目录。详见[同一任务复验步骤](../../docs/deepflare-2.0/logs/2026-12-17-sol-omni-inspiration.md)。

## 独立预览的持续试用

同一个试点账号可以连续开启新任务，按文字、初稿、改稿和视觉检查分别记账。每项能力有自己的模型配置。画布的「累计不限」表示 Sol 应用对该账号的累计调用没有配额限制。每个任务仍按用户确认的稿件执行，已发送而缺回执的请求保留占用，供管理员对账。

1. 在 CDS 的 `df-2-sol` 独立预览服务中关联原试点用户和唯一工作区。Web、普通 Worker 和生图 Worker 须使用相同的持续试用模式、身份和计费标识。设置 `SOL_PILOT_TRIAL_MODE=continuous`，为这次持续试用选一个以 `sol-continuous-` 开头的稳定 `SOL_PILOT_BINDING_ID`。跨日和服务重启沿用该标识。
2. 通过服务端密钥管理提供获准的操作绑定。每份绑定含 `bindingId`、`workspaceId`、`userId`、`baseUrl`、`model`、`apiKey`。前三项与试点一致。启用创意和首图分别使用 `SOL_PILOT_TEXT_BINDING`（`deepseek-v4.1-flash`）和 `SOL_PILOT_GENERATE_BINDING`（`gpt-image-2.6-sunburst`）。按需单独配置 `SOL_PILOT_EDIT_BINDING` 和 `SOL_PILOT_VISION_BINDING`。旧短窗复用授权须先退出。凭据只在服务端配置界面提供。
   - 常驻预览可通过 Web 和普通 Worker 的 `SOL_PILOT_VISION_BINDING` 引用工作台保存的视觉设置。生图 Worker 不配置此引用。旧格式 `{"source":"studio-vlm","bindingId":"…","workspaceId":"…","userId":"…"}` 只允许原型号 `gemini-3-flash-preview`。授权变更时可在引用中增加 `allowedModels`，写入 1～8 个经批准的 Gemini 3 Flash 系列完整型号。列表替换旧许可范围，不能重复，不隐含旧型号。工作台保存的型号必须精确命中，系统不会自动选择或切换。
   - 只支持 VVEAI 固定地址和 OpenAI 兼容接口。普通 Worker 在每次视觉预留前只带工作台视觉凭据读取同一网关的模型目录，禁止跳转。查询不带图片和提示词。目录不可用、没有精确匹配或配置变化时停止。管理页仅列授权范围。切换型号先同步授权再更新工作台，用新任务核对看图权限和结算。
   - 轮换密钥只需更新工作台。已预留但还未发送的画布检查会复核配置和画布版本。单次看图授权、用量记录与原短窗签名保持独立。移除引用并重载可单独关闭 Agent 视觉。
3. 滚动更新相关服务后，用原试点账号进完整画布查看 Sol 的用量。文字可用并已配置存储时，已开通的初稿能力才能派发；改稿和视觉检查分别显示各自的状态。从另一账号核对隔离，再以新简报提交已确认的稿件。历史限额批次继续按其原记录对账。
4. 暂停新派发时使用现有的调度暂停设置，并同步更新相关服务。恢复试用沿用同一计费标识。撤销某项模型的绑定后，核对该操作已停用，已经归档的作品可从原任务找回。

## 同一短时窗口的多任务评测

每个评测任务使用一个独立 Studio 项目。服务端从已认领的简报或生成请求读取项目 ID，任务内多轮对话、预检、出图、改图和视觉检查共用该项目的四项分额。确认未用的文字预留同时退回项目与窗口。缺回执的调用继续占用两边的额度。

在建立**新窗口**前，从现有授权决定各项目的 `text`、`generate`、`edit`、`vision` 非负整数。按以下方法生成一个绑定 ID，Web、普通 Worker 和生成 Worker 使用同一份服务端配置。每种操作的分额总和须在窗口该项授权之内。六项评测填六个不同的项目 ID；计算示例的输入变量 `entries` 为这些分配对象，`yyyymmdd` 为窗口日期。

```js
import { createHash } from "node:crypto";

const plan = entries.map(({projectId, text, generate, edit, vision, reviewText}) =>
  ({projectId, text, generate, edit, vision, ...(reviewText !== undefined && {reviewText})})).sort((a,b) =>
  a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0);
const config = JSON.stringify(plan); // SOL_PILOT_PROJECT_ALLOWANCES
const digest = createHash("sha256").update(config).digest("hex").slice(0,32);
const bindingId = `sol-product-${yyyymmdd}-media-alloc-${digest}`;
```

可在项目分额中附加 `reviewText`（1 或 2，包含在 `text` 内，且不得大于它）。普通规划和生图预检合计最多占用 `text - reviewText`。同一用户和项目授权下，交付后复核须对应已归档的当前会话作品或经核验的已保存拆分图层。核验通过的复核可以用项目文字余额，此时不开放案例与经验检索。仅余一次时还须能沿用已有技能；需要重新加载技能的复核至少留两次。省略该字段沿用原分额及哈希。

用该绑定 ID 按现有媒体窗口流程配置模型、授权和到期时间。每个项目的画布会展示对应项目的余量。总账沿用绑定 ID，项目账本以同一 ID 加冒号和项目 ID 区分。旧窗口使用原来的总账。管理页文字请求的“本轮最后一次，仅输出”标识该次请求保留给答复，最终交付仍须通过技能与产物校验。

## 本机验证

1. 按工作区说明启动独立测试 Web、数据库、队列与 Worker，使用测试品牌和测试用户。公司模型配置由独立预览管理。
2. 在本目录执行 `cargo build --locked` 和 `cargo test --locked`。使用 Node 24 及 `runtime/package-lock.json` 中的固定 DSH SDK。可使用包含对应依赖的本机 SDK 目录运行协议回归。
3. 设置下列运行路径，执行 `python tools/sol-brief-eval/session-protocol.py`。该脚本在环回地址启动协议替身，验证工具可见范围、额度、会话恢复和拒绝未知会话。

| 运行配置 | 用途 |
| --- | --- |
| `SOL_DSH_EXECUTABLE` | 已编译 Rust 会话程序的绝对路径 |
| `SOL_DSH_NODE`、`SOL_DSH_SIDECAR` | Node 和本目录 `sidecar.mjs` 的绝对路径 |
| `SOL_DSH_MODULE_ROOT` | 固定 DSH SDK 安装目录 |
| `SOL_DSH_HOME` | 服务账号可写的专用会话目录 |

数据库和浏览器验证使用专用回环测试环境。可在 Web 包下运行 Sol 相关 PostgreSQL 用例。测试替身用于校验调用次数、版本、权限和恢复；商业设计质量以独立预览的真实交付为准。

## 独立预览

`df-2-sol` 使用 Web Dockerfile 的 `sol-pilot` 构建目标，内含 Linux Rust 程序、Node 24 和固定版本 DSH。发布使用当前提交对应的不可变镜像，核实 Web、AI、文案 Worker 和生成 Worker 的实际运行版本。

模型按已获准的试点账号和工作区启用。文字、视觉、生图、改图分别使用与当轮账本相符的绑定。模型不可用时保留已有任务和作品，使用当前绑定前校验用途与额度。完成独立验收后移除临时绑定并核对历史仍可读取。调用回执不明确时保留账本记录，由管理员对账。

需要改稿后自动复查时，限额预览可使用短时窗协议 `df-sol-pilot-media-window-v3`。在原有文字和初稿上限后签注改图及视觉检查上限。四项最高分别为 32、2、4、8，实际填获准的剩余额度，已用完的项目填 0。旧短时窗维持各自的限额规则。
