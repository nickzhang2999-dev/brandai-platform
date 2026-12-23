# Omni 新案例试接收与方法读取

2026 年 12 月 23 日 · DF-02 / DF-10 / DF-11 / DF-15 · 独立预览代码基线 `d2dec970`

用户需要在「统一灵感库」看到新审核的作品，仍能打开旧收藏。管理员先在「管理后台 → Omni 灵感中心」单独试接收新库，成员继续用原库。切换默认库之前，必须核对旧案例、收藏、引用和撤回。方法服务另行验证。

## 当前证据

- 预览基线使用 `df-2-sol-open-design-201`，原有固定归档 201 条。服务实查未挂载两份专用读取文件。正式环境维持原状。
- 本地使用隔离 PostgreSQL、实际接收 Worker、本机签名数据和固定服务响应。测过初始化、同版接收、暂停、撤回、默认库切换、回退、私库隔离和方法撤权。历史「已连接」只算检索，不补记详情成功。
- 交接基线为 3,730 张图和 256 个分片，图片 2,340,096,163 字节，分片 30,496,389 字节。按清单计算共 2,370,592,552 字节，已超过 2 GiB。合成清单能在请求第一个分片前拦下过小的额度。真实全量接收、数据库峰值、定时更新和下一个自然批次仍待验证。
- 未调用真实模型。浏览收藏、方法检索、读取详情、研究文字引用、原图分析和生成各自核权。作品质量、设计师判断与真人签收未验。

## 仅在独立预览执行

1. 记录 Web、普通 Worker、调度器、镜像版本与迁移 `20261222110000_omni_center`。核对分支、数据范围、隔离队列、接收站点、唯一试点工作区和公司所有者。保存脱敏的原库版本、可见数量、收藏与旧项目引用样本。保留旧归档的存储连接、固定摘要、受信公钥和 `INSPIRATION_SHARED_PUBLISHER_TRANSPORT=preview-archive`。
2. 保留 `INSPIRATION_SHARED_LIBRARY_ID=df-2-sol-open-design-201`。指定 `INSPIRATION_SHARED_SETUP_LIBRARY_ID=df-2-sol-omni-live`，`INSPIRATION_CONTENT_SYNC_MODE=manual`。确认 `INSPIRATION_ENABLED`、`INSPIRATION_SNAPSHOT_V3_ENABLED`、`INSPIRATION_DAILY_RECEIPTS_ENABLED` 均为 `true`。`INSPIRATION_SHARED_SETUP_OWNER_ID`、`SOL_PILOT_USER_ID`、`INSPIRATION_RECEIPT_OWNER_ID` 必须匹配，保留原日策略。管理员在有权的品牌下初始化同一公司的新共享库和接收身份。
3. 在服务端配置新库专用的 `INSPIRATION_LIVE_PUBLISHER_URL`，使用交接指定的 HTTPS 站点和路径 `/knowledge/v2/libraries/df-2-sol-omni-live`。`INSPIRATION_LIVE_TRUSTED_KEYS_JSON` 只填该库的 Ed25519 公钥，`INSPIRATION_LIVE_SPKI_SHA256` 从独立渠道确认公钥 SPKI DER 的小写摘要。不要覆盖旧库地址、信任集或通用令牌。禁用跳转和缓存，保持证书验证。
4. 案例读取使用 `INSPIRATION_LIVE_READ_TOKEN_FILE` 和 `INSPIRATION_LIVE_READ_TOKEN_SHA256`。方法读取使用 `SOL_OMNI_METHODS_READ_TOKEN_FILE` 和 `SOL_OMNI_METHODS_READ_TOKEN_SHA256`。两份文件路径与身份都要不同。Web 与普通 Worker 配置一致，仅 `DF_WORKER_ROLE=all` 的 `src/lib/workers/index.ts` 挂载只读文件。使用绝对路径、0400 权限，摘要为去掉末尾换行后的 SHA-256 小写十六进制。令牌不进入 Web、生成 Worker、日志、工单和模型。
5. 管理员明确选择新库测试。核对最新接收方、发布序号、公开验签信息与签名清单。接收时必须先通过 V2 累计撤回检查，再按 V3 指针固定同一版本，校验分片、记录、图片与来源。只接受指定七来源、指定接收方授权的内部灵感用途。中断后依同一版本恢复，不能拼接不同快照。新库不自动提供给模型。
6. 首次接收前核对 PostgreSQL 数据盘、临时空间、事务日志、备份与旧库占用。按最新清单核算 `INSPIRATION_SNAPSHOT_STAGING_BYTES`，交接批次可在实测余量充足后按 4 GiB（`4294967296`）预留。不要沿用旧库的初始化配置。在新库尚无活动版本时，将 `INSPIRATION_SNAPSHOT_BOOTSTRAP` 的 `ownerId`、`libraryId`、`releaseId`、`maxImages` 绑定本次已核实的所有者、新库、版本和图片数。成功后移除一次性配置并回读。初始化收据和日常新增分开核账。
7. 手动接收后核对活动版本、来源分布、图片数、撤回水位和收据。抽查各来源详情，核实未授权成员无法访问。重复接收同版，新增、修改、移除均应为零。使用隔离自有样本验证新增、修订、暂停和签名撤回，保留真实作品。任何错库、错误权限、坏签名、重复计数或撤回失效均停止切换。
8. 手动验证完成后才能把默认库与初始化库都设为新库。回读原库收藏、项目引用和新库权限，再将部署改为 `automatic` 并在接收设置开启自动接收，建议初始周期 30 分钟。观察一次无人触发的成功检查。新版本自然出现后再报告数量与延迟。切回手动或暂停时复核在途任务和撤回检查。

## 方法服务分开验收

在原有 DSH 和只读工具中使用 `SOL_OMNI_METHODS_ORIGIN` 与 `SOL_OMNI_METHODS_RECIPIENT`，绑定专用身份 `deepflare-sol-methods-preview`。先设 `SOL_OMNI_METHODS_PROBE_ENABLED=true`，保持 `SOL_OMNI_METHODS_ENABLED=false`。后台只校验检索、指定版本详情与授权结果，记录空结果、仅检索和已核对详情。接收成功不授予模型研究权限。

文字模型获得内部资料处理许可后，再按后台权限分级开放。用三色音箱海报转窄横幅、暗色手提包布光两题对比独立创作与深度研究。检查采用或舍弃的理由、版本和证据是否对应、依据失效能否降级。复验空检索、超时、撤权、跨项目、旧会话重开和导出。研究用原图、生成、付费调用与真人盲评单列。

## 回退

暂停新库，阻止在途任务激活。切回手动，把默认库和初始化库恢复为原归档。保留新库身份、受信配置、收据和撤回检查，避免旧图重新出现。方法服务独立关闭研究和测试开关，复验历史建议无法越权复用。不要删除原库、清空日计数或重放旧请求。
