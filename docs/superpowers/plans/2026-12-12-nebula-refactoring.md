# 星域重构计划

> 给执行者。先取得用户对试点的审核结论，再按写作计划与执行计划的流程推进。在独立工作树中使用小 PR，逐项记录验证命令、结果和 PR 链接。

**目标**　让维护者和 AI 能从业务场景找到代码入口及验证路径，把同一条业务规则集中到能独立测试的位置。

**第一批试点**　关系巡检的同项目新增匹配（`match_new`），范围从领取待办、复验快照到生成待审候选。人工确认只作为集成验收路径。

**现状依据**　只读诊断基于 `6871f52`。职责和操作流程见 [星域 AI 工作指南](../../ai-workflow.md)，传输入口见 [HTTP 契约索引](../../http-contract-index.md)。

**当前状态**　试点、开发地图、HTTP 编排与 Wiki 搜证已完成。最后一批记录入库与存储边界，并以全量回归作为收尾验收。

## 全局约束

- 使用 Node.js 24 或更高版本，维持项目零第三方运行时依赖。开发环境应通过 `node --version` 确认所用版本。
- 保持网页、MCP、data-agent 和团队入口各自已有的权限、请求字段、响应状态和错误行为。维护原有 SQLite 结构、快照规则、历史数据和审核语义。
- 使用临时 SQLite 数据库、可控时钟和模拟模型验证。发布和部署独立于本计划。
- 变更在独立工作树中提交，通过小 PR 进入 `main`。每个 PR 写清范围、验证结果、依赖和回退方式。

## 开发地图

| 问题 | 从哪里开始 | 现有验证 |
| --- | --- | --- |
| 网页、MCP 或团队请求从哪里进入 | [HTTP 路由](../../../lib/memory-http-routes.mjs) · [本机 HTTP](../../../lib/project-memory-http.mjs) · [统一 CLI 的 mcp 子命令](../../../bin/nebula.mjs) · [MCP stdio 握手和工具分派](../../../lib/mcp/stdio.mjs) · [团队网关](../../../lib/team/team-access-gateway.mjs) | [HTTP 契约索引测试](../../../tests/test-http-contract-index.mjs) · [MCP 本机回归](../../../tests/test-project-memory.mjs) |
| Web 怎样启动、切换模式与退出 | [统一 CLI 的 serve 子命令](../../../bin/nebula.mjs) · [服务启动](../../../lib/runtime/server.mjs) · [命令行与工作进程](../../../lib/runtime/server-cli.mjs) | [生命周期测试](../../../tests/test-server-lifecycle.mjs) · [模式回退测试](../../../tests/test-mode-recovery.mjs) |
| DSH 怎样载入插件、复用或启动星域 | [包清单](../../../package.json) · [插件宿主](../../../lib/plugin/host.mjs) · [浏览器入口](../../../lib/plugin/client.js) | [离线交付包检查](../../../tests/test-package.mjs) |
| 提交后为什么复用、冲突或收录 | [入库比对](../../../lib/delivery/capture-comparison.mjs) · [原生记忆工作流](../../../lib/projects/native-memory.mjs) · [团队交付](../../../lib/team/team-delivery.mjs) · [资料原件](../../../lib/storage/source-archive.mjs) | [入库比对测试](../../../tests/test-capture-comparison.mjs) |
| 入库后怎样核对收录回执、修订和原件 | [交付回执](../../../lib/delivery/capture-receipts.mjs) · [记忆修订](../../../lib/reviews/memory-revision-history.mjs) · [原件归档](../../../lib/storage/source-archive.mjs) | [本机交付测试](../../../tests/test-task-delivery.mjs) · [团队交付测试](../../../tests/test-team-delivery.mjs) · [旧库迁移与归档测试](../../../tests/test-upgrade-memory-sqlite.mjs) |
| 为什么会命中某条记忆或读取某个版本 | [项目范围与检索](../../../lib/project-memory.mjs) · [四路召回](../../../lib/recall/project-recall.mjs) · [画像存储](../../../lib/profiles/profile-storage.mjs) | [项目召回测试](../../../tests/test-project-recall.mjs) · [画像存储测试](../../../tests/test-profile-storage.mjs) |
| 巡检怎样排队、领取和回传 | [关系维护与编排](../../../lib/relations/relation-maintenance.mjs) · [队列事务](../../../lib/inspection/job-queue.mjs) · [内置模型执行](../../../lib/inspection/inspection-model.mjs) · [团队巡检适配](../../../lib/team/team-inspection.mjs) | [关系工作流测试](../../../tests/test-relation-workflow.mjs) · [团队巡检测试](../../../tests/test-team-inspection.mjs) · [模型测试](../../../tests/test-inspection-model.mjs) |
| 本机巡检 Agent 和经本机 HTTP 转发的 MCP 怎样操作队列 | [实例授权与路由](../../../lib/project-memory-http.mjs) · [本机队列操作](../../../lib/inspection/instance-inspection.mjs) | [本机实例巡检 HTTP 回归](../../../tests/test-relation-workflow.mjs) |
| 同项目新增匹配怎样核对快照与原文 | [关系巡检建议规则](../../../lib/relations/relation-ai-advice.mjs)中的 `adviceSnapshot`、`revalidateAdvicePair`、`readAdviceQuotes` 和 `buildAdviceCandidate` | [建议规则测试](../../../tests/test-relation-ai-advice.mjs) · [端到端工作流](../../../tests/test-relation-workflow.mjs) |
| 审核后什么会生效 | [审核资源与分派](../../../lib/reviews/review-resources.mjs) · [关系审核](../../../lib/relations/relation-maintenance.mjs#L1028) · [SQLite 事务](../../../lib/memory-database.mjs#L98) | [关系工作流测试](../../../tests/test-relation-workflow.mjs) · [成员审核测试](../../../tests/test-member-review.mjs) |
| Wiki 如何生成、找原文、再触发巡检 | [目录生成与发布](../../../lib/wiki/project-directory.mjs) · [网页搜证和历史保存](../../../lib/recall/overview-wiki-evidence.mjs) · [搜证与反馈](../../../lib/recall/wiki-evidence.mjs) · [Wiki 巡检](../../../lib/wiki/directory-inspection.mjs) · [反馈优先级](../../../lib/wiki/wiki-inspection-priority.mjs) | [搜证测试](../../../tests/test-pilot-recall.mjs) · [Wiki 巡检测试](../../../tests/test-directory-inspection.mjs) · [优先级测试](../../../tests/test-wiki-inspection-priority.mjs) |
| Wiki 搜证怎样从模型段号生成引文并复核答案 | [判答与引文复核](../../../lib/wiki/evidence-judgment.mjs) · [原文读取及版本复验](../../../lib/recall/wiki-evidence.mjs) | [搜证测试](../../../tests/test-pilot-recall.mjs) · [Wiki 回归测试](../../../tests/test-wiki-regression.mjs) |
| Wiki 新来源怎样归类，错合并怎样复核 | [主题匹配与归类](../../../lib/wiki/topics.mjs) · [主题审核](../../../lib/wiki/directory-topic-review.mjs) · [审核记录](../../../lib/wiki/topic-review-records.mjs) | [主题匹配测试](../../../tests/test-directory-topics.mjs) · [Wiki 巡检测试](../../../tests/test-directory-inspection.mjs) |

## 术语表

| 术语 | 在同项目关系巡检中的含义 |
| --- | --- |
| 待办 | 等待执行的任务，记录两端来源及领取状态。 |
| 租约 | 限时领取凭据。重新领取后，旧凭据不能回传。 |
| 来源快照 | 记录两端来源修订和已有关系，供领取与回传时复验。 |
| 候选 | 带证据的巡检建议。待审时不参与正式召回，处理后仍保留候选及其状态。 |
| 正式关系 | 已写入的记忆关联，按可见范围参与召回。巡检候选须通过审核后才能写入正式关系。 |
| 回执 | 一次任务回传的处理记录。重复提交可复用已记录的结果。 |

## 重构 PR 检查

提交 PR 前，先过 [推送前自检](../../../CONTRIBUTING.md#推送前先自检发现问题就停下)，再核对本次重构的证据。

- 标明只调整哪条流程，列出影响的调用入口、保持的契约和回退方式。
- 附上 Node.js 版本、实际运行的验收命令和结果。涉及权限、租约、版本、引用或发布时，覆盖相应的异常路径。
- 核对开发地图的链接及对应测试名，使维护者能从流程找到规则和回归入口。
- 由独立 Reviewer 按当前提交审核。合并前再核对审核对应的提交和远端检查。

## 重构顺序与进入条件

| 顺序 | 工作 | 源码依据与进入条件 |
| --- | --- | --- |
| 1 | 同项目新增匹配试点 | [领取](../../../lib/relations/relation-maintenance.mjs#L845)与[回传分派](../../../lib/relations/relation-maintenance.mjs#L896)处理关系、画像和升级，[队列](../../../lib/inspection/job-queue.mjs#L211)负责领取，[回传事务](../../../lib/inspection/job-queue.mjs#L231)处理租约和回执。试点只收拢关系任务的快照、原文和候选规则。 |
| 2 | 开发地图、术语表和 PR 检查 | [契约索引测试](../../../tests/test-http-contract-index.mjs) 已校验路由登记和索引同步。应用试点的查找路径与测试命令，验证开发地图能链接到负责规则的位置。核对 [API 文档中的历史检索说明](../../API.md#L58) 与 [历史 Wiki 搜证用例](../../../tests/test-pilot-recall.mjs#L348) 的表述。这个调整可以随证据明确的 PR 小步完成。 |
| 3 | 沿流程收拢 HTTP 编排 | [本机 HTTP](../../../lib/project-memory-http.mjs) 处理路由、身份、巡检、Wiki、审核和入库；[团队入口](../../../lib/team/team-inspection.mjs) 有自身的权限及租约包装。等试点验证业务规则的接缝后，择一条流程移出编排，并逐入口验证接口。 |
| 4 | 整理 Wiki 搜证与质量巡检 | [搜证](../../../lib/recall/wiki-evidence.mjs) 同时处理可见原文、历史条件、三篇预算、引文复核及反馈。先用专项测试锁住这些行为，再决定是否拆分选择证据、校验答案和登记反馈的内部职责。 |
| 5 | 评估入库与存储职责 | [本机入库比对](../../../lib/project-memory-http.mjs#L580) 与 [团队交付](../../../lib/team/team-delivery.mjs#L115) 的模型调用条件有差异。核对两种入口的授权、修订、回执和原件兼容，记录可以共享的职责。 |

试点验证后沿用表中顺序。第三至第五项的具体范围和验收见下方执行计划。

## 工程结构的分阶段调整

| 阶段 | 考虑的调整 | 进入条件与检查 |
| --- | --- | --- |
| 1 · 试点内收拢模块职责 | 把同项目关系巡检专属的快照复验、连续原文校验和候选生成集中到一个清楚的内部位置。队列继续负责租约、重试和回执，网页、MCP 和团队入口沿用各自的身份、权限与请求转换职责。 | 用户批准试点、PR A 固定既有行为后进入。用下方验收题检查规则、调用入口和测试能否沿开发地图定位。 |
| 2 · 按业务职责逐块整理 | 试点通过后，对巡检、检索、Wiki、入库分别观察是否仍有同类查找困难。有证据时再评估分目录。每次 PR 迁一块，同时核对导入路径、测试入口和开发地图。 | 先标出当前职责、调用者和目录迁移的收益。每块有独立验证及回退方法，再决定下一块。 |
| 3 · 单独评估顶层布局 | 如需调整 `lib/`、`web/`、`tests/` 等顶层布局，先做路径依赖盘点，再安排迁移顺序。 | 覆盖启动、构建与打包、插件接入和自动检查，列出受影响入口及各批次的回退方法，另行审核。 |

### 工程结构验收题

请一名未参与改动的维护者或 AI 仅凭开发地图作答。

> 改巡检引文规则该去哪、会影响哪些入口、要跑哪些测试？

合格答案应给出可核对的文件路径和负责规则的函数，列出实际受影响的调用入口，并附上覆盖规则和回传行为的具体测试命令。记录从地图出发的查找路径和遇到的歧义，作为是否继续调整目录的依据。

**试点 B 查找结果**　从开发地图中的「同项目新增匹配」直接进入 [`relation-ai-advice.mjs`](../../../lib/relations/relation-ai-advice.mjs)。连续引文核验在 `readAdviceQuotes`，先去除两端空白，再分别在对应原文中查找连续片段。`adviceSnapshot` 和 `revalidateAdvicePair` 负责快照，`buildAdviceCandidate` 保留两端修订、引文和去重标识。新增匹配的入口仍经 [`relation-maintenance.mjs`](../../../lib/relations/relation-maintenance.mjs) 的 `currentAiPair` 或 `draftAdvice` 调用这些规则。

关系任务在领取时复验可用范围与快照。绑定目录的 HTTP 回传、本机巡检 Agent、经实例 HTTP 转发的 MCP、内置模型和团队巡检，只有回传带建议的结果时才校验双端连续原文。直接提交关系建议也走同一引文校验。队列租约、重复回传和候选写入事务继续由 [`relation-ai-jobs.mjs`](../../../lib/inspection/job-queue.mjs) 与现有写入点负责。候选由人工确认后生效。本题核对的是关系建议的双端连续原文。[Wiki 段号](../../../lib/wiki/directory-inspection.mjs)和[画像推荐引文](../../../lib/profiles/profile-recommendations.mjs#L105)沿用各自的校验入口。改动共享引文规则时，还应复跑跨项目和已有关系复核。

```powershell
node --test tests/test-relation-ai-advice.mjs tests/test-relation-workflow.mjs tests/test-team-inspection.mjs tests/test-relation-inspection.mjs tests/test-relation-inspection-layers.mjs
node --test tests/test-inspection-model.mjs tests/test-inspection-model-http.mjs tests/test-http-contract-index.mjs
```

## 试点设计与审核重点

用同一个已确认的项目上下文，追踪一份 `match_new` 待办。现有本机与团队适配继续核对调用者、项目授权和租约；现有队列继续独占领取、重试、任务终态及回执事务。关系任务专属的工作是复验两端范围和修订、校验连续原文、生成关系候选。优先复用现有 `currentAiPair`、`draftAdvice` 和候选去重逻辑，按证据决定内部模块位置。

| 场景 | 合并前需要验证的结果 |
| --- | --- |
| 同一租约重复回传 | 返回同一候选或既有回执，两端证据、候选和后续审核记录各保留原有语义。 |
| 租约过期或被重新领取 | 旧租约回传失败，合法的新租约可以继续处理。 |
| 领取后原文、已有关系或可见范围变化 | 回传或审核重新核对，旧候选按现有规则失效。 |
| 规则先产生同类候选，随后 AI 回传 | 保留同一个候选及规则、AI 两种证据来源。 |
| 候选完成后由人工确认 | 回传阶段只生成待审项；通过现有审核路径才写正式关系和回执。 |
| 使用团队入口与本机入口验收 | 同一许可场景下候选结论一致。团队的成员范围、外部租约凭据和既有错误响应仍由其入口核对。 |

已有证据见 [增量去重与人工确认](../../../tests/test-relation-workflow.mjs#L284)、[重领与失效](../../../tests/test-relation-workflow.mjs#L333)、[实例及旧目录回执兼容](../../../tests/test-relation-workflow.mjs#L628) 和 [团队范围与租约测试](../../../tests/test-team-inspection.mjs)。对环境敏感的业务用例应继续使用隔离的临时数据。

## 执行计划

### PR A　固定试点接口行为

**主要验证位置**　[关系工作流测试](../../../tests/test-relation-workflow.mjs)、[团队巡检测试](../../../tests/test-team-inspection.mjs)。路由已有共用测试时优先扩充现有验证入口。

- [x] 从现有测试逐项映射上表六个行为，记下对应测试与已有覆盖。重点核对团队入口从领取到回传的正常路径及旧租约被拒绝的路径。
- [x] 给缺少证据的行为补特征测试，并在未重构的实现上通过新增用例。
- [x] 使用临时数据库和模拟模型运行定向验证，在 PR 记录测试证据。

### PR B　收拢同项目关系任务规则

**主要实现位置**　[关系维护](../../../lib/relations/relation-maintenance.mjs)。复用 [队列实现](../../../lib/inspection/job-queue.mjs) 和 [审核入口](../../../lib/reviews/review-resources.mjs) 提供的现有规则。仅在实现复杂度能集中时引入内部模块。

- [x] 从领取和回传的调用链定位任务专属逻辑。保留 `claimAi`、`claimAiInstance`、`finishAi`、`finishAiInstance` 的接口和现有调用者，明确内部逻辑如何复用共享校验。
- [x] 将同项目关系任务的快照和候选处理收拢到可定位的位置。保留队列回传事务及现有候选写入点，保持跨项目、画像、升级和既有关系复核的执行路径。
- [x] 用 PR A 的行为用例验证收拢前后结果。核对暂存差异仅落在试点需要的实现、测试和导航说明。
- [x] 完成上方「工程结构验收题」，把具体定位结果和遇到的歧义写回本计划。

### 第 3 项　本机实例巡检 HTTP 编排

先在现有实现上固定本机实例的 HTTP 领取与回传行为，再把已授权后的状态汇总、按任务类型领取和回传分派迁到 [本机队列操作](../../../lib/inspection/instance-inspection.mjs)。本机 HTTP 继续核对来源与实例授权、解析请求和映射响应，原队列继续管理租约和事务。团队、绑定目录和内置模型沿用各自入口。

回归覆盖授权签发和撤销、实例不匹配、任务类型无效、超时重领、旧租约拒绝、重复回传同一候选以及审核前无正式关系。用下方巡检、模型和路由契约命令复跑。回退本 PR 后可继续用同一临时 SQLite 验收。

### 第 4 项　Wiki 搜证与质量巡检

先固定模型复核期间及判答交接时来源变化的行为，再提取模型提示、段号解析和答案判定等同步规则。网页和 data-agent 继续复用 [搜证流程](../../../lib/recall/wiki-evidence.mjs)，由它按原时序调用模型并复验来源。证据选择、可见范围、历史过滤、三篇原文预算、反馈写入时点和巡检排序仍由原有流程控制。

复跑搜证、历史、Wiki 回归、质量巡检和反馈优先级测试。重点核对模型请求次序、引文对应原文、来源变化时清空旧引文，以及保留四路召回。回退本 PR 即可恢复原代码位置。

### 第 5 项　入库与存储评估

| 环节 | 本机 | 团队 |
| --- | --- | --- |
| 候选比对 | [本机 HTTP](../../../lib/project-memory-http.mjs) 核对绑定和收录授权，规则结果存疑且允许调用时才请求模型。写入前再次核对授权。 | [团队入口](../../../lib/team/team-operations.mjs) 检查成员范围与读写授权。团队项目交付按登记范围使用规则比对。 |
| 证据与归档 | [本机交付适配](../../../lib/delivery/data-agent-setup.mjs) 复核绑定目录里的交付资料。需要归档时，提交事务内复制依据。带回执版本的交付校验摘要。 | [团队交付](../../../lib/team/team-delivery.mjs) 校验随请求上传的字节、文件范围和 SHA-256。重试复核同一档案，并保留提交人的凭据来源。 |
| 收录与回执 | 带回执版本的交付共用 [收录回执](../../../lib/delivery/capture-receipts.mjs) 和 [原生记忆写入](../../../lib/projects/native-memory.mjs)。 | 使用同一写入和回执逻辑，读取时额外核对成员与上下文的授权。 |

两种项目交付已共享口径比对、正式写入、回执及原件存储。授权、模型使用条件及证据取得方式继续由各入口负责。验证分别覆盖本机等价复用与冲突、团队断线重试、正式记忆修订、旧 SQLite 数据迁移和归档原件的哈希。团队回归关闭并重开 SQLite 后，先查回执、冲突和当前修订，再核对原件字节及哈希，最后验证重试仍返回初次签发的结果。

本阶段交付评估和回归。现有实现已具备可定位的共用边界，收尾沿用现有 SQLite 表、归档目录及 `lib/`、`web/`、`tests/` 顶层布局。若以后出现跨入口重复规则或目录查找的实测问题，再依据当时的证据另行评估。

## 验证、回退与进度

只读诊断在 Node.js 24.22.3 上执行两组定向测试，结果为 **128 项通过**。包括关系流程、模型、团队巡检与审核、入库、四路召回和 Wiki。以下是后续试点的最小复跑入口，具体 PR 再列增补命令和结果。

```powershell
node --version
node --test tests/test-relation-workflow.mjs tests/test-team-inspection.mjs tests/test-relation-inspection.mjs tests/test-relation-inspection-layers.mjs
node --test tests/test-inspection-model.mjs tests/test-inspection-model-http.mjs tests/test-http-contract-index.mjs
node scripts/check-encoding.mjs --all --strict
git diff --check
```

模型测试使用本机临时监听端口。若宿主限制连接、硬链接或原件测试目录的重命名，先区分环境错误，再在宿主允许的临时环境复跑。资格与结果以实际测试记录为准。

试点保持 SQLite 结构和公开协议，已合并的实现变更可按对应 PR 回退。回退后复跑试点用例并核对同一任务的租约、候选和审核回执。PR B 合并后先评估定位步骤是否减少、已有测试是否能通过外部接口复用，再决定下一项的范围。

| 项目 | 状态 | 记录 |
| --- | --- | --- |
| 只读诊断 | 已完成 | 基线 `6871f52`，定向测试 128 项通过。 |
| Markdown 计划 | 已合并 | [PR #2](https://github.com/longfengpili/nebula-memory-spaces/pull/2)。 |
| PR A　特征测试 | 已合并 | [PR #3](https://github.com/longfengpili/nebula-memory-spaces/pull/3)，基线 `8abd05d`。 |
| PR B　实现收拢 | 已合并 | [PR #4](https://github.com/longfengpili/nebula-memory-spaces/pull/4)，主线 `6908da7`。Node.js 24.21.0，重构前 52 项、重构后 54 项定向测试通过。独立审核通过，实际合并树的巡检、契约和备份恢复回归共 66 项通过。 |
| 试点复盘 | 已完成 | 连续引文规则可从开发地图直接定位到独立模块，外部接口回归仍能沿用。下一步先验证 HTTP 编排接缝，再整理 Wiki 搜证，最后核对入库和存储。现有证据支持按职责收拢局部流程。 |
| 开发地图与 PR 检查 | 已合并 | [PR #5](https://github.com/longfengpili/nebula-memory-spaces/pull/5)，主线 `5136bc9`。68 项阶段回归通过，最终合并预览的 15 项定向用例通过。 |
| 本机巡检 HTTP 编排 | 已合并 | [PR #6](https://github.com/longfengpili/nebula-memory-spaces/pull/6)，主线 `0ff2d63`。62 项最终合并预览用例通过。 |
| Wiki 搜证判答与复核 | 已合并 | [PR #7](https://github.com/longfengpili/nebula-memory-spaces/pull/7)，主线 `69b48dd`。53 项最终合并预览用例通过，包含来源可见性变化的回归。 |
| 入库与存储收尾 | 已完成评估 | 结论见第 5 项。定向、全量及独立审核证据记录在收尾 PR。 |
