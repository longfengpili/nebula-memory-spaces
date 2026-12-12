# 星域业务目录与工程入口迁移实施方案

> 执行时沿用独立工作树、小 PR 和侧栏独立 Reviewer。每个 PR 完成对应的验证和复审后，再按当前授权进入合并及下一批。使用 [前一期重构计划](2026-12-12-nebula-refactoring.md) 的开发地图和审核约定。

代码合并记录与联合验收见[执行记录](#执行记录)。

当前使用 `node bin/nebula.mjs serve`、`node bin/nebula.mjs mcp` 和 `node bin/nebula.mjs project`。程序化导入使用 `./runtime`、`./team` 和 `./projects`。本页 B、C 两阶段保留迁移时的路径和测试记录。 [当前启动方式](../../../README.md#快速开始)

**目标**　让维护者能按业务定位实现、调用入口和回归测试，并把 Web、MCP 和插件启动各自归到可独立测试的模块。

**实施顺序**　先完成阶段 B 的业务目录迁移，再做阶段 C 的工程入口调整。B 的每个迁移 PR 同步更新已有入口的导入路径。涉及合并、拆分或抽象的内容调整按前置回归、独立 PR、独立复审的顺序实施。C 分别抽出 Web 服务、MCP stdio 和 DSH 宿主的启动实现，再统一验证安装后的使用方式。

**技术基线**　盘点基于远端 `main` 的 `0f88b705c2ec5b820c393218f749368b75f173d5`，共 111 个 `lib/` 文件。执行使用 Node.js 24 或更高版本，维持零第三方运行时依赖。开始每个 PR 前核对最新主线相对本方案的增量。

**范围**　B 覆盖 `lib/` 的 111 个现有文件，93 个归入业务目录，18 个作为入口或基础模块暂留根目录。C 再将其中 7 个启动模块移入 `lib/runtime/`，新增 Web、MCP、DSH 的内部启动模块。C 验收时仍使用当时的 `server.js`、`mcp-server.mjs`、`index.js` 和 `client.js`。这些旧入口已由后续统一启动入口替代。工程发布和正式数据迁移有各自的验收和授权。

## 共同约束

- Web、HTTP、MCP 和 data-agent 继续沿用公开入口、授权、请求与响应、错误状态和调用语义。包导出 `./team-client`、`./project-memory`、`./server`、`./client` 和包主入口沿用现有路径。启动参数、环境变量和默认端口、插件声明与发布标识按现行契约核验。
- 同一数据副本和对应的模型响应应得到相同的召回、范围、顺序、版本和引文。保留 SQLite 表、索引、触发器、业务 ID、回执、快照及归档路径。
- 保持队列事务、租约、审核、模型调用与复验时序。保留现有 Windows 编码、PowerShell BOM 和行尾约定。
- 每组用一个可独立验证的 PR。路径改动可以与清晰的内部改名同批，内容调整使用独立提交和 PR。保留公共接口符号；本方案列出的新文件名只改变内部导入路径。
- 评测使用隔离的临时库、合成资料和模拟模型。涉及备份和恢复时使用同一时点的 SQLite 与原件副本、临时 Git 仓库及隔离端口。

## 阶段 B 的目标目录与完整文件归属

下表文件名省略 `.mjs`，带扩展名的文件以实际扩展名为准。默认目标为 `lib/<目录>/<原文件名>`，改名例外见下一节。每行对应一个目录迁移 PR。

| 波次 | 目标目录 | 现有文件 | 数量 |
| --- | --- | --- | ---: |
| 1 | `wiki/` | `directory-history`、`directory-inspection`、`directory-reconciliation`、`directory-topic-review`、`directory-topics`、`directory-wiki-recall`、`directory-wiki`、`project-directory`、`wiki-evidence-judgment`、`wiki-inspection-priority` | 10 |
| 2 | `recall/` | `global-recall`、`memory-text-index`、`pilot-recall`、`project-lexical`、`project-recall`、`recall-graph-revision`、`recall-neighbours`、`recall-settings`、`retrieval-query`、`search-history` | 10 |
| 2 | `presentation/` | `homepage-summary`、`legacy-stats`、`ordinary-diagram` | 3 |
| 3 | `profiles/` | `managed-profiles`、`profile-recommendations`、`profile-selections`、`profile-storage` | 4 |
| 3 | `reviews/` | `manual-memory-revisions`、`memory-revision-history`、`memory-revisions`、`review-resources` | 4 |
| 4 | `projects/` | `memory-management`、`memory-scopes`、`native-memory`、`project-binding`、`project-files`、`project-scope` | 6 |
| 4 | `delivery/` | `capture-comparison`、`capture-receipts`、`data-agent-setup`、`task-delivery` | 4 |
| 5 | `relations/` | `memory-relations`、`relation-ai-advice`、`relation-events`、`relation-inspection`、`relation-maintenance-store`、`relation-maintenance` | 6 |
| 5 | `inspection/` | `inspection-model-provider`、`inspection-model`、`inspection-schedule`、`instance-inspection`、`key-vault`、`promotion-recommendations`、`relation-ai-jobs` | 7 |
| 6 | `backup/` | `backup-git`、`backup-knowledge`、`backup-root`、`backup-snapshot`、`memory-backup`、`memory-restore`、`restore-archive`、`restore-github`、`restore-journal`、`restore-worker` | 10 |
| 6 | `storage/` | `memory-records`、`source-archive` | 2 |
| 7 | `team/` | `team-access-envelope`、`team-access-gateway`、`team-access`、`team-admin-history`、`team-catalog`、`team-delivery`、`team-inspection`、`team-mcp-tools`、`team-mcp`、`team-member-review`、`team-oauth-http`、`team-oauth`、`team-operations`、`team-personal-review`、`team-provenance`、`team-remote-mcp`、`team-search-history` | 17 |
| 7 | `owner/` | `owner-api-login`、`owner-client`、`owner-connections`、`owner-dispatch`、`owner-listener`、`owner-pipe.cs`、`owner-principal` | 7 |
| 8 | `engines/` | `hindsight-settings`、`memory-behavior-reader`、`trace-writer` | 3 |
| 各批 | `lib/` 根目录 | `server-config`、`server-lifecycle`、`server-resources`、`server-response`、`mode-http`、`mode-runtime`、`mode-supervisor`、`project-memory-http`、`memory-http-routes`、`runtime-http-routes`、`engine`、`project-memory`、`memory-database`、`memory-schema`、`storage-paths`、`node-sqlite`、`team-client`、`team-windows-vault.ps1` | 18 |

阶段 B 的根目录承载包入口、启动和模式切换、HTTP 注册、存储入口和共享基础设施。`team-client.mjs` 与 Windows 凭据脚本保持同目录。`server-config.mjs` 仍供安装脚本识别。`project-memory-http.mjs` 保持资源解析和路由入口的身份，后续可按业务提取处理逻辑。启动模块在 C 才按下方清单移动。

## 四项同步改名

| 旧路径 | 新路径 | 改名依据 |
| --- | --- | --- |
| `lib/wiki-evidence-judgment.mjs` | `lib/wiki/evidence-judgment.mjs` | 目录已说明 Wiki，文件描述同步判答和引文校验 |
| `lib/directory-topics.mjs` | `lib/wiki/topics.mjs` | 以主题匹配与归类定位；审核记录的归属在独立内容 PR 中处理 |
| `lib/pilot-recall.mjs` | `lib/recall/wiki-evidence.mjs` | 网页和 data-agent 共用 Wiki 搜证已进入正式流程 |
| `lib/relation-ai-jobs.mjs` | `lib/inspection/job-queue.mjs` | 同一队列服务关系巡检、画像推荐和记忆升级 |

改名与对应目录迁移用同一个提交。继续使用现有导出符号，包括 `recallWikiEvidence`、`wikiEvidenceEligible`、`RelationAiJobs` 和 `inspectionTaskTypes`，减少路径变更与调用语义变更相互干扰。

## 阶段 B 的迁移步骤

### 波次 0　盘点与基线

- [ ] 从最新 `origin/main` 建立独立工作树，记录完整提交、Node 版本、平台和环境。核对本方案的文件映射，新增文件按职责分配后写进对应 PR。
- [ ] 用 `rg` 搜每个待移动文件的文件名和旧路径。登记静态导入、动态导入、`new URL(..., import.meta.url)`、子进程、包导出、安装脚本、工作流、测试断言及文档链接。模块的导入和资源路径都从目标目录重新解析。
- [ ] 执行基线命令，记录失败和跳过原因。离线包验收通过解压后的副本启动，数据根指向临时目录。使用本机浏览器验收时，可设置 `NEBULA_TEST_PLAYWRIGHT` 及 `NEBULA_TEST_BROWSER`。

```powershell
node --version
node --test --test-concurrency=2 "tests/test-*.mjs"
npm run check:encoding:all
npm run check:package-browser
```

首次执行基线为 `0f88b70`，Node.js 24.21.0 全量回归 326 项通过、0 项失败、1 项可选的所有者浏览器登录测试跳过。使用 Playwright 隔离 Chromium 验证解压后的离线包，登录、搜索和打开正文通过。后续以每批最新主线为实际基准。

### 每个迁移 PR 的共同步骤

- [ ] 在移动前跑对应的定向命令，保存输出。新回归只补现有测试缺失、且本批改动可能影响的行为。
- [ ] 按文件归属移动单组文件，应用约定改名。同步更新真实调用方、测试、脚本、包或安装清单与开发地图。对照迁移前后的文件内容和路径差异，核对业务代码保持等价。
- [ ] 复跑定向测试、严格编码检查和 `git diff --check`。检查目标文件存在、旧路径没有残留运行引用、文档锚点能打开。涉及浏览器、子进程或打包资源时运行下方附加验收。
- [ ] 在提交正文写清移动范围、改名及验证结果。创建独立 PR，把基准、待审 SHA、验收命令、测试结果和回退方式交给侧栏 Reviewer。复审后确认远端检查和合并预览对应相同 SHA。
- [ ] 按当前授权合并。核对主线改动与已验证的合并预览一致，再进入下一批。

### 波次 1　Wiki 试点

- [ ] 移动 `wiki/` 表中的 10 个文件并应用两项 Wiki 改名。核对 `server.js`、`lib/project-memory-http.mjs`、`lib/pilot-recall.mjs` 和 Wiki 测试的引用。
- [ ] 用现有回归验证来源可见性、历史版本、生效期、三篇原文预算、复验时点、发布历史、巡检和错合并审核。
- [ ] 请独立 Reviewer 用三道题从开发地图找实现和测试：新增记忆怎样归类、主题错合并怎样复核、模型引文怎样回到原文。和迁移前记录比较查找步骤、遇到的歧义和涉及的调用入口。确认收益后进入其他目录。

[Wiki 试点 PR #9](https://github.com/longfengpili/nebula-memory-spaces/pull/9) 的定位复核显示，归类和错合并各由两次文件定位缩短到一次，段号解析仍可一次定位。收益集中在开发地图新增的直达链接。自动复核继续从 Wiki 巡检入口追踪，网页打开原文还需经过搜证与 HTTP 的读取入口。

```powershell
node --test tests/test-project-directory.mjs tests/test-directory-topics.mjs tests/test-directory-wiki.mjs tests/test-directory-inspection.mjs tests/test-pilot-recall.mjs tests/test-wiki-inspection-priority.mjs tests/test-wiki-regression.mjs tests/test-http-contract-index.mjs
```

### 波次 2　召回与展示数据

- [ ] 先移动 `recall/` 并同步改名 `wiki-evidence.mjs`，再单独迁移 `presentation/`。核对首页、记忆总览、团队查询、归档搜索及 `evals/` 入口。
- [ ] 使用同一问题、数据、范围和召回设置对照命中 ID、顺序、四路依据、补查与历史记录。核对首页最近命中和召回详情。

```powershell
node --test tests/test-project-lexical.mjs tests/test-project-recall.mjs tests/test-recall-tuning.mjs tests/test-pilot-recall.mjs tests/test-search-history.mjs tests/test-team-search-history.mjs tests/test-homepage-summary.mjs
```

### 波次 3　画像和审核

- [ ] 先移动 `profiles/`，再移动 `reviews/`。核对 SQLite 注册、审核分派、图谱自动关联和资料原件读取对修订记录的引用。
- [ ] 验证三层画像、来源选用和修订。核对待处理、已确认、拒绝等状态，按旧记录核验审核人、审核途径与生效结果。

```powershell
node --test tests/test-profile-storage.mjs tests/test-profile-recommendations.mjs tests/test-memory-revisions.mjs tests/test-member-review.mjs tests/test-team-member-interfaces.mjs tests/test-sqlite-runtime.mjs tests/test-http-contract-index.mjs
```

### 波次 4　项目和交付

- [ ] 先移动 `projects/`，再移动 `delivery/`。沿用 `project-memory.mjs` 的包子路径，并核对注册脚本、本机 HTTP、团队入口、备份和首页任务摘要的引用。
- [ ] 对照项目绑定与撤权、规则比对和模型比对、手动冲突审核、回执重试与历史收录版本。重开 SQLite 后先核验冲突回执、正式修订和原件，最后重放交付请求。

```powershell
node --test tests/test-project-memory.mjs tests/test-native-memory.mjs tests/test-task-delivery.mjs tests/test-team-delivery.mjs tests/test-capture-comparison.mjs tests/test-http-contract-index.mjs
```

### 波次 5　关系和巡检

- [ ] 先移动 `relations/`，再移动 `inspection/`。队列改名时同步更新内部导入、团队巡检入口和 SQLite 初始化；关联状态和队列持久化沿用现有字段。
- [ ] 核对规则巡检、人工审核、本机与团队的领取和回传、三类巡检任务与权限。验证旧租约拒绝、重复回传同一结果、引文复验、模型凭据和调用额度。

```powershell
node --test tests/test-memory-relations.mjs tests/test-relation-ai-advice.mjs tests/test-relation-inspection.mjs tests/test-relation-inspection-layers.mjs tests/test-relation-workflow.mjs tests/test-relation-automation.mjs tests/test-relation-maintenance-migration.mjs tests/test-team-inspection.mjs tests/test-inspection-model.mjs tests/test-inspection-model-http.mjs tests/test-inspection-schedule.mjs tests/test-inspection-promotions.mjs
```

### 波次 6　备份恢复和归档存储

- [ ] 先移动 `backup/`，再移动 `storage/`。将 `memory-backup.mjs` 的工程根和 `restore-worker.mjs` 的服务入口相对路径按新位置更新。`memory-restore.mjs` 和 worker 同目录移动。
- [ ] 在副本中对照相同的 SQLite 记录、ID、归档清单及哈希。从解压后的包实际运行恢复子进程，并验证默认的同级备份目录、恢复取消和失败回退。
- [ ] 用临时 Git 仓库验证旧 `knowledge.jsonl` 提交历史、新按条目导出的 Markdown、快照和推送失败重试。主线 `0f88b70` 的备份变更纳入本批验收。

```powershell
node --test --test-concurrency=2 tests/test-memory-backup.mjs tests/test-memory-restore.mjs tests/test-storage-paths.mjs tests/test-source-archive.mjs tests/test-source-archive-sqlite.mjs tests/test-upgrade-memory-sqlite.mjs tests/test-server-lifecycle.mjs tests/test-package.mjs
npm run check:package-browser
```

### 波次 7　团队和本人连接

- [ ] 先移动 `team/`，再移动 `owner/`。调整团队和 OAuth 页面资源路径，更新离线包的文件断言。保持 `owner-pipe.cs` 与监听器同目录，沿用团队客户端及 Windows 凭据脚本的安装位置。
- [ ] 从隔离服务和离线包验证团队登录、成员权限、只读与写入、管理员审核、撤权和本机/远程 MCP。Windows 检查真实 IPC 和凭据保存，macOS 使用 [现有凭据工作流](../../../.github/workflows/macos-team-credentials.yml)。
- [ ] 运行所有者浏览器登录专项测试。Windows 测试使用隔离 data-agent 验收环境，按用例设置 `NEBULA_ACCEPT_PLAYWRIGHT` 和 `NEBULA_ACCEPT_DATA_AGENT`。缺少专项验收条件时报告具体未验证项。

```powershell
node --test --test-concurrency=2 tests/test-team-access.mjs tests/test-team-client.mjs tests/test-team-connect.mjs tests/test-team-identity.mjs tests/test-team-operations.mjs tests/test-team-oauth.mjs tests/test-team-mcp.mjs tests/test-team-remote-mcp.mjs tests/test-team-member-interfaces.mjs tests/test-owner-listener.mjs tests/test-owner-remote.mjs tests/test-owner-browser-login.mjs tests/test-member-review.mjs tests/test-package.mjs
npm run check:package-browser
```

### 波次 8　引擎辅助与 B 阶段验收

- [ ] 移动 `engines/`，核对引擎入口、首页引擎状态和 Hindsight 设置的导入。用现有测试或模拟服务验证本地引擎与可选 Hindsight 分支。
- [ ] 逐行复核 B 的文件归属、包导出、脚本、测试及文档，记录 18 个暂留模块及其调用方。以这个主线提交作为 C 的基线。
- [ ] 用同一条业务流程分别从本机网页、MCP 和 data-agent 定位到代码和测试。复跑全量与离线包验收，记录通过、失败和跳过，核对主线与验证提交。

```powershell
node --test --test-concurrency=2 "tests/test-*.mjs"
npm run check:encoding:all
npm run check:package-browser
git diff --check
```

## 文件内容的独立调整

目录 PR 的验证结果用于判断下面的候选是否值得进入下一条 PR。以现行行为为基线，优先沿调用方已经使用的入口验证。文件大小和公共前缀只用来发现可检查的地方。

| 候选 | 具体做法 | 进入条件和验收 |
| --- | --- | --- |
| **Wiki 主题记录收拢，优先评估** | 在 `wiki/topic-review-records.mjs` 收拢现有 `topicReviewRecords`、`decideTopicReview`、`saveTopicReviews` 及记录键和去重依赖。生成、巡检和审核从该内部模块读取和写入，`topics.mjs` 专注主题匹配与归类。记录模块直接依赖现有配置读写接口，由调用方提供目录键 | `directory-topic-review` 已依赖 `project-directory`，记录模块应保持独立以避免生成流程再依赖审核编排。验证历史记录键、建议 ID、驳回去重、错合并和漏合并处理均与基准一致 |
| **Wiki HTTP 搜证编排拆分** | 把 `project-memory-http.mjs` 中的 `overviewWikiEvidence` 及其同令牌请求合并逻辑移到 `lib/recall/overview-wiki-evidence.mjs`。以现有 `overviewWikiEvidence(service, graphConfig, {id,token})` 为内部入口。路由仍依次核对来源、解析请求，再调用该入口映射 HTTP 结果 | 先固定复用已有检索、旧令牌失效、并发同令牌、来源变化、证据先写入历史后登记反馈的行为。沿用原有模型调用和复验时序，继续运行 `test-pilot-recall.mjs` 和 `test-search-history.mjs` |
| **关系任务计划拆分** | 若关系排队规则仍分散，从 `relations/relation-maintenance.mjs` 提取同项目与跨项目的任务计划，以及仅由两者使用的配对判断，集中到 `lib/relations/job-planning.mjs`。现有领取、回传、租约、队列事务和审核方法作为验证入口 | 先核对新增、存量、跨项目、已有关系复核的任务键、范围、顺序、数量限制及去重。验证一次改动可以在同一处完成，再进入实现 |
| **召回图修订模块合并候选** | `recall-graph-revision.mjs` 当前由邻居缓存调用。仅在同一模块由同一批变更维护更清楚时，考虑将修订读写和触发器登记内聚为 `recall-neighbours.mjs` 的私有实现 | 验证相同触发器、事务、缓存失效及读写行为，尤其是检索历史和配置变更对缓存失效的影响。若独立 SQL 模块更易定位和测试，记录沿用现状的依据 |
| **共享抽象** | 沿用入库的 `compareCapture`、`captureDelivery` 和 Wiki 的同步引文校验。发现两处实现了同一条规则时，核对输入、权限、错误与事务后，再从现有接口提取共用实现 | 本机与团队继续各自处理模型许可、授权、证据来源和来源核验。每项提取至少有一条正常流程与一条失败流程证据。共用层只承载相同的业务规则 |

优先级为 Wiki 主题记录、Wiki HTTP 搜证，再按证据决定关系任务计划和召回图修订。每项在独立 PR 中说明要解决的具体问题、迁移前后的调用路径及行为证据。提取后若只是多一次跳转，或改变了异步、权限和回执的可观察语义，先修订设计。

## 阶段 C 的工程入口调整（历史方案）

阶段 B 通过全量、离线包验收和独立审核后，从其最新主线开始 C。下面三个入口分别做独立 PR。沿用共同的验证和复审步骤，先固定根入口的行为，再移动或提取实现。

| 现有入口 | C 的实现位置 | 继续提供的接口 |
| --- | --- | --- |
| 仓库根目录 `server.js` | `lib/runtime/server.mjs` 承接服务实现与程序化启动，`lib/runtime/server-cli.mjs` 处理命令行分派 | `node server.js`、现有运维参数、包导出 `./server`，以及 `VERSION`、`loadConfig`、`MemoryNebulaServer`、`start` |
| 仓库根目录 `mcp-server.mjs` | `lib/mcp/stdio.mjs` 承接本机 stdio 握手、实例解析和工具分派 | 现有 MCP 客户端配置、协议响应、工具列表和错误 |
| 仓库根目录 `index.js` | `lib/plugin/host.mjs` 承接 DSH 宿主探测、启动和卸载 | 包主入口继续提供 `name`、`apply(ctx)`；`client.js` 与 `panel.html` 继续承接客户端注入和首页模板 |
| 安装、恢复、模式监管和发布 | 原有安装、恢复与监管流程调用根入口。打包验证新增的内部模块及运行资源 | 安装前检查、`/healthz`、模式切换与回退、备份恢复、包导出、DSH 资源和 MCP 发布标识 |

### C 的第 1 批　Web 服务与命令行

- [ ] 在 B 完成后的代码上先核对两种启动方式。程序化导入 `server.js` 得到原导出，尚未调用 `start` 时不监听端口、不启动监管进程。命令行保持单人、团队、初始化、恢复和子进程模式的分派。
- [ ] 将 `server-lifecycle.mjs`、`server-resources.mjs`、`server-response.mjs`、`mode-http.mjs`、`mode-runtime.mjs`、`mode-supervisor.mjs`、`runtime-http-routes.mjs` 从 `lib/` 移入 `lib/runtime/`，同步更新 HTTP 契约索引生成脚本和测试引用。
- [ ] 将现有 `MemoryNebulaServer` 和 `start(overrides, modeController)` 放入 `lib/runtime/server.mjs`。根入口负责保留直接执行判定，再按该判定初始化同一份运行时模块。保持导入时预加载本机 HTTP、直接执行时按原有时点加载的行为，并保留单实例复用、端口占用报错、锁释放和恢复权限判定。
- [ ] 将 CLI 参数分派及工作进程的信号、IPC 处理放进 `lib/runtime/server-cli.mjs`。继续识别 `--rotate-setup-code`、`--reset-admin-from-file`、`--restore-backup` 和内部 `--mode-worker`。根 `server.js` 仍是监管进程、恢复子进程和安装器启动的文件。核对移动后的 `mode-supervisor.mjs` 指向仓库根 `server.js`，`mode-http.mjs` 指向根目录下的 `web/team-mode.html`，服务图标和页面资源从正确位置读取。
- [ ] 在临时根和隔离端口上复跑生命周期、模式、恢复和安装包用例。若现有用例缺少「仅导入不启动」或参数分派证据，在同一 PR 增补子进程特征测试。检查旧 Node 的升级提示及退出行为；使用具备旧版本的验收环境，记录所用 Node 版本。

```powershell
node --test --test-concurrency=2 tests/test-server-lifecycle.mjs tests/test-mode-http.mjs tests/test-mode-runtime.mjs tests/test-mode-recovery.mjs tests/test-runtime-http.mjs tests/test-http-contract-index.mjs tests/test-memory-restore.mjs tests/test-package.mjs
```

### C 的第 2 批　本机 MCP stdio

- [ ] 记录根 `mcp-server.mjs` 的初始化响应、工具列表、无 ID 通知、错误和连接选择。验收分别走本人本机、显式团队连接及实例不可用的场景。
- [ ] 将连接初始化、工具分派和 stdio 协议实现收拢到 `lib/mcp/stdio.mjs`，由根入口调用其内部启动函数。保持团队连接解析的时点、每次工具调用的实例上下文、旧命令的错误和原有退出行为。协议消息保持通过 stdout 输出，运行诊断走 stderr。
- [ ] 继续用根路径启动子进程，从既有测试核对检索、提交、授权范围、撤权及巡检工具。对解压后的包运行同一条 stdio 启动命令，检查工具列表和一次可读的检索响应。远程 MCP 继续按照已有团队入口验证。

```powershell
node --test --test-concurrency=2 tests/test-project-memory.mjs tests/test-memory-behavior.mjs tests/test-owner-listener.mjs tests/test-team-client.mjs tests/test-team-member-interfaces.mjs tests/test-team-mcp.mjs tests/test-team-remote-mcp.mjs tests/test-http-contract-index.mjs tests/test-package.mjs
```

### C 的第 3 批　DSH 宿主与安装打包

- [ ] 把 `index.js` 的宿主探测、拉起及卸载实现移入 `lib/plugin/host.mjs`，根入口转出 `name` 和 `apply(ctx)`。宿主继续以工程或包根作为子进程工作目录，启动根 `server.js`。保留健康实例复用、启动间隔和卸载清理。现有 `client.js`、`panel.html` 与 `cordis.patch.yml` 沿用现行加载方式。
- [ ] 在安装包测试中明确核对新增的 `lib/runtime/`、`lib/mcp/` 和 `lib/plugin/` 入口，以及随包加载的页面、图标和凭据脚本。同步核对 `package.json` 的导出与文件范围、`install.ps1` 的识别路径、`server.json` 的发布标识，以及发布工作流使用的输入。沿用现有发布触发方式。
- [ ] 用独立的测试 DSH 配置验证插件加载和卸载，检查客户端能打开面板、宿主能识别已有健康实例、必要时能启动根目录的 Web 服务。安装验收使用隔离的安装和数据路径。安装脚本有改动时额外运行 `install.ps1 -DryRun` 并检查 BOM。

```powershell
node --test tests/test-package.mjs tests/test-server-lifecycle.mjs tests/test-owner-listener.mjs tests/test-team-remote-mcp.mjs
npm run check:package-browser
```

### B 和 C 的联合验收

- [ ] 从同一个解压包中完成 Web 启动、访问 `/healthz` 和打开记忆、MCP stdio 初始化并检索、DSH 宿主加载、模式切换和恢复子进程验证。沿用正式接口的路径和导出来验收。真实 DSH 若不可用，分别报告已做的离线包检查与待验的宿主场景。
- [ ] 全量回归、严格编码、Git 差异和包文件检查通过后，请 Reviewer 同时核对运行时代码位置、公共入口的行为和合并预览 SHA。测试跳过需要记录原因和验证范围。
- [ ] 最终盘点 111 个基线文件。100 个原文件归入业务或运行目录，11 个原文件仍在 `lib/` 根目录。四个计划新增的内部入口为 `lib/runtime/server.mjs`、`lib/runtime/server-cli.mjs`、`lib/mcp/stdio.mjs`、`lib/plugin/host.mjs`，内容调整产生的文件另计。

```powershell
node --test --test-concurrency=2 "tests/test-*.mjs"
npm run check:encoding:all
npm run check:package-browser
git diff --check
```

## 回退与收尾

- 每个迁移、内容和工程入口 PR 都能独立验证。出现回归时先定位当前行为及实际差异。需要回退时按授权回退相应的主线合并提交，并复跑该组入口。若后续 PR 已依赖其新路径，按依赖逆序回退受影响的 PR。阶段 C 的回退以 B 的已验证主线作为基线。
- 主线验收记录列出 PR 链接、基准与最终 SHA、简单变更说明、测试命令、结果及独立审核结论。记录未执行的专项平台验收和后续发布状态。
- 最终收尾确认全部旧文件和新文件的归属，记录实际发生的合并和拆分。以阶段 C 的联合验收确认工程入口和离线安装包，再用开发地图复测定位题，保存最终的差异及回归证据。

## 执行记录

业务迁移从 `0f88b70` 开始，最后一批代码合入 `cb8eaf0`。每个 PR 从上一批合入后的远端主线出发，由独立 Reviewer 核对最终开发 SHA，再验证 GitHub 合并预览和主线合并树。下表记录所有代码 PR 的审核与回归结果，测试命令详见各 PR。

| PR | 调整 | 基准 | 审核提交 | 合并提交 | 合并预览回归 |
| --- | --- | --- | --- | --- | --- |
| [#9](https://github.com/longfengpili/nebula-memory-spaces/pull/9) | 迁移 Wiki 目录、主题和巡检 | `0f88b70` | `0668bbe` | `d7f875a` | 90 通过，浏览器验收通过 |
| [#10](https://github.com/longfengpili/nebula-memory-spaces/pull/10) | 迁移四路召回、检索历史和 Wiki 搜证 | `d7f875a` | `11d08bf` | `b2bb0dc` | 73 通过 |
| [#11](https://github.com/longfengpili/nebula-memory-spaces/pull/11) | 迁移星图与面板展示数据 | `b2bb0dc` | `3733840` | `d03f559` | 46 通过 |
| [#12](https://github.com/longfengpili/nebula-memory-spaces/pull/12) | 迁移个人、空间和项目画像 | `d03f559` | `d5e15a6` | `d57e61d` | 19 通过 |
| [#13](https://github.com/longfengpili/nebula-memory-spaces/pull/13) | 迁移审核及记忆修订 | `d57e61d` | `4b06b59` | `37e2b4c` | 19 通过 |
| [#14](https://github.com/longfengpili/nebula-memory-spaces/pull/14) | 迁移项目和记忆读写 | `37e2b4c` | `f810720` | `d3edb12` | 18 通过 |
| [#15](https://github.com/longfengpili/nebula-memory-spaces/pull/15) | 迁移入库比对与交付回执 | `d3edb12` | `6517de3` | `f2cb012` | 15 通过 |
| [#16](https://github.com/longfengpili/nebula-memory-spaces/pull/16) | 迁移记忆关系和候选规则 | `f2cb012` | `e83b412` | `54e950d` | 49 通过 |
| [#17](https://github.com/longfengpili/nebula-memory-spaces/pull/17) | 迁移巡检队列、模型和升级 | `54e950d` | `24b4ecf` | `9a64e22` | 49 通过 |
| [#18](https://github.com/longfengpili/nebula-memory-spaces/pull/18) | 迁移备份与恢复 Worker | `9a64e22` | `b2f8110` | `0b62a22` | 28 通过 |
| [#19](https://github.com/longfengpili/nebula-memory-spaces/pull/19) | 迁移资料原件、旧库迁移和存储工具 | `0b62a22` | `d2046a1` | `e93a97f` | 38 通过 |
| [#20](https://github.com/longfengpili/nebula-memory-spaces/pull/20) | 迁移团队服务端与权限适配 | `e93a97f` | `eee43ed` | `e62bd7a` | 24 通过 |
| [#21](https://github.com/longfengpili/nebula-memory-spaces/pull/21) | 迁移本人连接及本机凭据 | `e62bd7a` | `0561e4d` | `5f1ebdc` | 14 通过，1 跳过 |
| [#22](https://github.com/longfengpili/nebula-memory-spaces/pull/22) | 迁移本地与 Hindsight 引擎 | `5f1ebdc` | `6c9b30c` | `c02cbca` | 326 通过，1 跳过 |
| [#23](https://github.com/longfengpili/nebula-memory-spaces/pull/23) | 抽出 Wiki 主题审核记录 | `c02cbca` | `0dab0c6` | `a9bc9ec` | 49 通过 |
| [#24](https://github.com/longfengpili/nebula-memory-spaces/pull/24) | 抽出 Web 运行时与 CLI | `a9bc9ec` | `a2bb26f` | `77f0641` | 32 通过 |
| [#25](https://github.com/longfengpili/nebula-memory-spaces/pull/25) | 抽出本机 MCP stdio | `77f0641` | `fb2a8d7` | `02c640b` | 20 通过 |
| [#26](https://github.com/longfengpili/nebula-memory-spaces/pull/26) | 抽出 DSH 插件宿主 | `02c640b` | `c353df1` | `3cb0ff1` | 327 通过，1 跳过 |
| [#27](https://github.com/longfengpili/nebula-memory-spaces/pull/27) | 修复 Windows 旧检索历史写锁 | `3cb0ff1` | `6bd2ae7` | `8be3e90` | 38 通过 |
| [#28](https://github.com/longfengpili/nebula-memory-spaces/pull/28) | 修复离线安装就绪探针 | `8be3e90` | `b652ae6` | `2d950b9` | 12 通过 |
| [#29](https://github.com/longfengpili/nebula-memory-spaces/pull/29) | 抽出网页 Wiki 搜证编排 | `2d950b9` | `ea06adb` | `cb8eaf0` | 328 通过，1 跳过 |

### 联合验收

- 基线 `lib/` 有 111 个文件，100 个归入业务或运行目录，11 个留在 `lib/` 根目录。新增 Web 运行时、Web CLI、MCP stdio、DSH 宿主四个模块，另新增 Wiki 主题审核记录和网页 Wiki 搜证编排两个模块。最终 `lib/` 共 117 个文件。
- 在 Node.js 24.21.0 上，全量回归 328 通过，1 跳过，0 失败。跳过的是由环境变量控制的 Windows 本人浏览器验收项，已在 #21 的独立运行中完成，15 项全过。#21 的 macOS Keychain 也由独立 GitHub macOS runner 实测通过。
- 同一 npm 包完成 Chromium 登录、搜索、查看正文和健康检查，同时通过 MCP stdio 握手、工具列表和 SQLite 检索、实际单人切换团队模式并确认、失败回退、恢复进程与原件 SHA-256 校验，以及 PowerShell 5.1 的安装演练、实际安装和配置登记。
- 本机缺少 DeepSeek Harness 客户端。模拟宿主调用实际包入口，已验证复用运行中的实例、拉起根服务、页面可达和卸载后服务仍可用。真实客户端内加载插件和打开面板待验证。
- 开发地图已复走新增来源归类、错合并复核和段号回到原文三题。前两题相对试点前均由两次文件定位缩短到一次，段号解析保持一次定位。打开网页原文还需沿读取入口追踪。

### 内容调整的选择

- Wiki 主题归类与主题审核记录分别维护。网页搜证编排归入召回模块，HTTP 入口保留来源核验、参数解析和响应映射。同令牌合并、旧令牌拒绝、证据存入历史再登记反馈都有回归覆盖。
- 同项目和跨项目的任务计划已在关系维护模块相邻集中。计划、结果校验及直接引用核验共用范围和引用规则，拆开会增加跨文件共享接口。图修订模块单独登记 SQLite 触发器，邻居模块负责缓存约束和读取，两者继续独立。
- 本机与团队继续调用现有 `compareCapture` 和 `captureDelivery`，共享规则由现有入口承载。验收发现的 Windows 文件锁竞争和安装就绪探针问题分别通过独立 PR 修复。

以上验收使用隔离数据和本机临时端口。8898 正式服务和正式数据未在本次切换。
