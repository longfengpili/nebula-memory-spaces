# 星域完整目录与文件清单

基准为主分支 `5c9eb03`，计入本次新增的两份架构文档。
共 **44 个目录、369 个文件**，目录数从仓库根目录以下开始统计。
每个文件名后用 `#` 标注用途。清单范围是 Git 跟踪的文件及其父目录。本机记忆数据、凭据、缓存和安装产物由各实例在运行时生成。

目录职责与运行链路见[工程架构](ARCHITECTURE.md)。更新清单时，在相应检出版本用 `git -c core.quotepath=false ls-files` 核对路径。

```text
nebula-memory-spaces/
├── .githooks/
│   └── pre-commit  # 在提交前检查文件 BOM 和行尾
├── .github/
│   └── workflows/
│       ├── encoding-check.yml  # 在 CI 检查 BOM、行尾及拦截器自身
│       ├── hindsight-compat.yml  # 用模拟响应回归测试 Hindsight 契约检查器
│       ├── macos-team-credentials.yml  # 在 macOS runner 验收钥匙串凭据接入
│       └── publish-mcp.yml  # 通过 GitHub Actions 向 MCP Registry 发布登记
├── assets/
│   ├── icon-180.png  # 180 像素应用图标
│   ├── icon-96-transparent.png  # 96 像素透明背景应用图标
│   ├── icon-96.png  # 96 像素应用图标
│   └── icon.png  # 应用主图标
├── bin/
│   └── nebula.mjs  # 统一分派 serve、mcp 和 project 命令
├── docs/
│   ├── superpowers/
│   │   ├── plans/
│   │   │   ├── 2026-11-29-layered-memory-profiles.md  # 三级画像建设的实施批次与验收计划
│   │   │   ├── 2026-12-04-single-team-access.md  # 单机、本人连接与团队授权的实施记录
│   │   │   ├── 2026-12-12-nebula-lib-migration.md  # 业务目录、工程入口迁移及回归记录
│   │   │   └── 2026-12-12-nebula-refactoring.md  # 整体重构顺序、试点和结构验收
│   │   └── specs/
│   │       └── 2026-11-29-layered-memory-profiles-design.md  # 三级记忆与画像的设计规格
│   ├── ai-workflow.md  # 说明入库比对、召回、AI Wiki 和巡检流程
│   ├── api-architecture.html  # 可离线筛选的 HTTP 与 MCP 接口图解
│   ├── api-architecture.png  # 接口文档中的静态 API 架构图
│   ├── API.md  # 按业务分组解释 API、MCP 和 data-agent 接入
│   ├── architecture-overview.png  # 旧版系统架构总览图片
│   ├── architecture-source.html  # 可离线阅读的当前工程架构与运行链路图解
│   ├── ARCHITECTURE.md  # 当前工程入口、模块、存储与后台任务说明
│   ├── cover-douyin.png  # 抖音展示用封面
│   ├── data-link.png  # 旧版面板数据链路示意图
│   ├── demo.gif  # 产品界面操作演示动图
│   ├── FILE-TREE.md  # 逐项列出仓库目录、文件与用途
│   ├── hindsight-cost.png  # Hindsight 用量和成本展示图
│   ├── http-contract-index.md  # 列出 HTTP 路由的权限、范围、调用方与存储
│   ├── MCP-发布清单.md  # MCP 交付和注册表发布检查清单
│   ├── MCP.md  # 本机 MCP 安装、配置和工具使用说明
│   ├── memory-architecture.svg  # 个人、空间和项目的三级记忆架构图
│   ├── project-memory-spaces.md  # 说明项目接入、画像、记忆、归档和升级
│   ├── promo.png  # 项目推广展示图
│   ├── relation-maintenance.md  # 说明记忆关系的维护、巡检与候选审核
│   ├── scale-benchmark.png  # 规模压测结果配图
│   ├── screenshot.jpg  # 星域工作台界面截图
│   ├── sqlite-memory.md  # 说明正式 SQLite 的位置、表结构、字段与迁移
│   ├── tutorial-install.mp4  # 安装教程视频
│   ├── tutorial-thumb.png  # 安装教程视频缩略图
│   ├── 优化报告-2026-11-21.md  # 记录该批插件优化及验证数据
│   ├── 发布链路与更新指南.md  # 说明交付渠道、发版流程和客户端更新
│   ├── 变更说明-2026-11-23.md  # 记录召回评测和查询扩展改动
│   ├── 召回效果实测报告.md  # 汇总召回准确率、同义改写、新鲜度和容量评测
│   ├── 后续方向待办.md  # 登记后续功能和架构演进事项
│   ├── 团队接入.md  # 说明部署认领、模式切换、连接签发与撤销
│   ├── 工程经验记录.md  # 记录构建、测试、迁移与性能验证经验
│   ├── 已有实例升级.md  # 说明生产实例迁移演练、核验和切换
│   ├── 快速上手.md  # 介绍安装、启动和常见使用路径
│   ├── 性能实测报告.md  # 记录本地引擎的延迟与资源实测
│   ├── 规模上限实测报告.md  # 记录不同记忆规模下的容量与性能上限
│   ├── 资源清单.md  # 列出文档图表、宣传和教程资源及用途
│   └── 远程MCP授权.md  # 说明按 URL 接入远程 MCP 和 OAuth 授权
├── evals/
│   ├── bench-4groups.json  # 保存四组召回配置的对照评测结果
│   ├── bench-4groups.mjs  # 用固定问题比较四组召回配置
│   ├── bench-query-expansion-overhead.mjs  # 测量查询扩展的额外耗时
│   ├── bench-results.json  # 保存基础延迟、吞吐和资源压测结果
│   ├── bench-scale-results.json  # 保存不同规模下的性能压测结果
│   ├── bench-scale.mjs  # 运行递增数据规模的性能压测
│   ├── bench.mjs  # 用固定查询测量读写、召回延迟与资源占用
│   ├── benchmark-memory-sqlite.mjs  # 测量真实正文大小下的 SQLite 检索性能
│   ├── cross-50-results.json  # 保存五十题同义改写的扩展开关对照
│   ├── cross-paraphrase-50.mjs  # 运行五十条同义改写题并统计命中
│   ├── cross-paraphrase-hindsight.json  # 保存 Hindsight 的同义改写测试结果
│   ├── cross-paraphrase-local.json  # 保存本地引擎的同义改写测试结果
│   ├── cross-paraphrase-local.mjs  # 运行本地引擎的同义改写评测
│   ├── eval-longmemeval.mjs  # 运行 LongMemEval 基准与写入后可召回测试
│   ├── eval-results.json  # 保存长期记忆基准和写入新鲜度评测结果
│   ├── expansion-overhead-results.json  # 保存查询扩展开销的逐轮数据和汇总
│   ├── freshness-hindsight.json  # 保存 Hindsight 从写入到可召回的延迟结果
│   ├── gen-fast.mjs  # 快速构造性能压测用的合成节点和长文
│   ├── gen-synthetic.mjs  # 生成可复现的合成记忆和查询素材
│   ├── longtext-results.json  # 保存不同正文长度和高连接节点的压力数据
│   ├── test-longtext.mjs  # 测量不同正文长度下的引擎表现
│   ├── verify-optimization.mjs  # 回归检查错字纠正、同义词扩展与画像反哺
│   ├── wiki-inspection-priority-results.json  # 保存 Wiki 优先级的副本对照、等待和误报结果
│   ├── wiki-regression.md  # 说明 Wiki 回归题、证据核验与验收标准
│   └── wiki-regression.mjs  # 执行 Wiki 回归评估并统计首篇命中和引文
├── lib/
│   ├── backup/
│   │   ├── backup-git.mjs  # 校验私有远端，创建备份提交并处理推送
│   │   ├── backup-knowledge.mjs  # 将知识和画像导出为 Markdown，并生成关系与原件清单
│   │   ├── backup-root.mjs  # 校验清单并将快照覆盖至备份仓库根目录
│   │   ├── backup-snapshot.mjs  # 生成 SQLite 一致性快照并计算文件清单和哈希
│   │   ├── memory-backup.mjs  # 管理备份配置、定时调度和手动执行
│   │   ├── memory-restore.mjs  # 编排恢复准备、校验和切换流程
│   │   ├── restore-archive.mjs  # 整理与解包恢复快照，检查数据库和归档内容
│   │   ├── restore-github.mjs  # 从 GitHub 私库定位版本并取得恢复快照
│   │   ├── restore-journal.mjs  # 记录恢复阶段、锁与结果，支持失败回退
│   │   └── restore-worker.mjs  # 在恢复进程中切换正式数据并协调服务重启
│   ├── delivery/
│   │   ├── capture-comparison.mjs  # 核验候选与现行口径，按设置触发 AI 比对
│   │   ├── capture-receipts.mjs  # 保存并读取交付和逐候选收录回执
│   │   ├── data-agent-setup.mjs  # 处理 data-agent 本机登记和安装路径接入
│   │   └── task-delivery.mjs  # 读取已绑定任务的交付摘要、证据和收录状态
│   ├── engines/
│   │   ├── hindsight-settings.mjs  # 读取与保存 Hindsight 连接和运行配置
│   │   ├── memory-behavior-reader.mjs  # 向引擎提供当前自动强化和自动遗忘设置
│   │   └── trace-writer.mjs  # 异步写入引擎召回跟踪记录
│   ├── inspection/
│   │   ├── inspection-model-provider.mjs  # 封装模型地址、凭据、允许范围和请求
│   │   ├── inspection-model.mjs  # 管理巡检模型配置、领取执行、预算和回执
│   │   ├── inspection-schedule.mjs  # 按变更时间和来源游标补充巡检任务
│   │   ├── instance-inspection.mjs  # 把实例可访问的个人、空间和项目记忆加入巡检
│   │   ├── job-queue.mjs  # 维护巡检去重、领取、租约、超时和回传状态
│   │   ├── key-vault.mjs  # 调用本机系统能力加密和解密模型密钥
│   │   └── promotion-recommendations.mjs  # 生成并审核项目升空间、空间升个人的建议
│   ├── mcp/
│   │   └── stdio.mjs  # 运行本机 MCP stdio 握手和工具调用
│   ├── owner/
│   │   ├── owner-api-login.mjs  # 处理浏览器本人授权并向 API 客户端交付接入
│   │   ├── owner-client.mjs  # 发现本机星域本人实例并发送本人请求
│   │   ├── owner-connections.mjs  # 维护本地与远程本人连接记录
│   │   ├── owner-dispatch.mjs  # 将本人客户端请求分派到对应业务操作
│   │   ├── owner-listener.mjs  # 启动仅允许当前系统用户接入的本机监听
│   │   ├── owner-pipe.cs  # 提供 Windows 本人接入用的受限命名管道
│   │   └── owner-principal.mjs  # 构造本人主体供身份识别和权限校验
│   ├── plugin/
│   │   ├── client.js  # 提供 DeepSeek Harness 的浏览器客户端与面板入口
│   │   └── host.mjs  # 向 DeepSeek Harness 注册星域宿主与服务入口
│   ├── presentation/
│   │   ├── homepage-summary.mjs  # 汇总首页的绑定、交付、记忆使用与近期召回
│   │   ├── legacy-stats.mjs  # 读取旧版统计数据供首页兼容展示
│   │   └── ordinary-diagram.mjs  # 将目录中的记忆与有效关系转换为星图数据
│   ├── profiles/
│   │   ├── managed-profiles.mjs  # 管理文本画像、来源选用、启停和版本记录
│   │   ├── profile-recommendations.mjs  # 保存与审核 AI 画像推荐
│   │   ├── profile-selections.mjs  # 管理从记忆选用的画像及其来源快照
│   │   └── profile-storage.mjs  # 保存正式画像，并提供检索所需的标记读取
│   ├── projects/
│   │   ├── memory-management.mjs  # 管理个人、空间和项目范围内的记忆配置
│   │   ├── memory-scopes.mjs  # 解析业务范围、归属分类和可见共用资料
│   │   ├── native-memory.mjs  # 实现原生记忆候选、收录与范围升级
│   │   ├── project-binding.mjs  # 验证设备、业务目录和项目上下文的绑定
│   │   ├── project-cli.mjs  # 解析项目命令并调用项目记忆服务
│   │   ├── project-files.mjs  # 封装业务路径校验与 JSON 文件读写
│   │   └── project-scope.mjs  # 解析项目及其可用目录上下文
│   ├── recall/
│   │   ├── global-recall.mjs  # 协调全局和跨空间搜索
│   │   ├── memory-text-index.mjs  # 维护记忆全文索引与词法候选查询
│   │   ├── overview-wiki-evidence.mjs  # 编排记忆总览自动搜证并保留原召回结果
│   │   ├── project-lexical.mjs  # 构建项目词法索引、评分与缓存
│   │   ├── project-recall.mjs  # 融合项目四路召回，处理版本、时点和跨层引用
│   │   ├── recall-graph-revision.mjs  # 记录关系相关的数据修订，驱动图缓存失效
│   │   ├── recall-neighbours.mjs  # 读取可见图邻居并缓存扩散所需节点
│   │   ├── recall-settings.mjs  # 保存四路召回配置并生成运行说明
│   │   ├── retrieval-query.mjs  # 解析问句、生成弱命中补查词并记录查询概要
│   │   ├── search-history.mjs  # 保存和读取检索快照及四路命中依据
│   │   └── wiki-evidence.mjs  # 按适用范围核对 Wiki 辅助检索证据
│   ├── relations/
│   │   ├── memory-relations.mjs  # 维护正式关系、原件关联和关系依据
│   │   ├── relation-ai-advice.mjs  # 复验关系快照与连续原文，生成 AI 关系候选
│   │   ├── relation-events.mjs  # 分发归档变化事件供关系维护处理
│   │   ├── relation-inspection.mjs  # 检查缺失、越域和损坏的关联并提出候选
│   │   ├── relation-maintenance-store.mjs  # 建立巡检存储、组装数据集并迁移旧关系库
│   │   └── relation-maintenance.mjs  # 调度增量和周期关系检查，维护问题与候选
│   ├── reviews/
│   │   ├── manual-memory-revisions.mjs  # 生成、提交和审核手动修订
│   │   ├── memory-revision-history.mjs  # 在可见范围内读取记忆的历史版本
│   │   ├── memory-revisions.mjs  # 保存正式记忆版本、初版快照和修订记录
│   │   └── review-resources.mjs  # 统一审核队列、详情、原件和决定接口
│   ├── runtime/
│   │   ├── index.mjs  # 暴露程序化启动与服务运行时入口
│   │   ├── mode-http.mjs  # 提供部署认领、模式切换和候选确认的网页接口
│   │   ├── mode-runtime.mjs  # 持久化使用模式并管理试运行、确认和回退
│   │   ├── mode-supervisor.mjs  # 监督服务子进程并执行模式切换与恢复重启
│   │   ├── runtime-http-routes.mjs  # 声明运行状态、引擎和设置相关的 HTTP 路由
│   │   ├── server-cli.mjs  # 解析服务参数，分派启动、恢复与维护命令
│   │   ├── server-lifecycle.mjs  # 核验端口、复用健康实例并管理启停
│   │   ├── server-resources.mjs  # 启动前准备数据根、正式 SQLite 和引擎资源
│   │   ├── server-response.mjs  # 封装 JSON 响应与跨域响应头
│   │   └── server.mjs  # 运行 HTTP 服务，注册业务路由和后台任务
│   ├── storage/
│   │   ├── memory-records.mjs  # 读写正式记忆、变更与旧个人画像修订
│   │   └── source-archive.mjs  # 登记、版本化并校验归档原件
│   ├── team/
│   │   ├── team-access-envelope.mjs  # 封装和打开团队接入文件的激活信息
│   │   ├── team-access-gateway.mjs  # 核验团队请求的会话、来源和凭据
│   │   ├── team-access.mjs  # 签发、撤销成员连接并计算查询和上传权限
│   │   ├── team-admin-history.mjs  # 读取管理员可见的记忆修订与审核决定
│   │   ├── team-catalog.mjs  # 按成员授权范围查询目录和记忆条目
│   │   ├── team-delivery.mjs  # 按团队授权处理任务证据和交付回执
│   │   ├── team-inspection.mjs  # 提供团队巡检队列状态、领取和回传
│   │   ├── team-mcp-tools.mjs  # 声明团队与本机 MCP 工具及参数
│   │   ├── team-mcp.mjs  # 将 MCP 工具映射到团队业务操作
│   │   ├── team-member-review.mjs  # 校验管理员身份以执行团队审核
│   │   ├── team-oauth-http.mjs  # 提供远程连接的 OAuth HTTP 入口
│   │   ├── team-oauth.mjs  # 管理 OAuth 客户端、授权码、会话和令牌
│   │   ├── team-operations.mjs  # 按授权分派团队查询、写入和画像操作
│   │   ├── team-personal-review.mjs  # 处理提交到共用个人层的候选与审核
│   │   ├── team-provenance.mjs  # 记录团队提交、操作来源及审核轨迹
│   │   ├── team-remote-mcp.mjs  # 处理远程 MCP 的 Streamable HTTP 请求
│   │   └── team-search-history.mjs  # 按接入身份保存并回读受权限约束的检索历史
│   ├── wiki/
│   │   ├── directory-history.mjs  # 记录 Wiki 发布变化和历次运行
│   │   ├── directory-inspection.mjs  # 执行 Wiki 巡检、更新待办与处理复核建议
│   │   ├── directory-reconciliation.mjs  # 校验 Wiki 整理草稿并发布可追溯的差异
│   │   ├── directory-topic-review.mjs  # 检查主题错分或漏合并并应用审核结果
│   │   ├── directory-wiki-recall.mjs  # 从主题和子主题中筛选检索用来源
│   │   ├── directory-wiki.mjs  # 编译已发布的 Wiki 主题树并提供读取
│   │   ├── evidence-judgment.mjs  # 校验模型的 Wiki 判答、引文和复核结果
│   │   ├── project-directory.mjs  # 维护 Wiki 来源登记、范围快照和发布状态
│   │   ├── topic-review-records.mjs  # 保存与处理 Wiki 主题审核记录
│   │   ├── topics.mjs  # 筛选候选主题并归类新来源
│   │   └── wiki-inspection-priority.mjs  # 整理检索反馈并计算 Wiki 巡检优先级
│   ├── engine.mjs  # 整合本地与可选 Hindsight 后端，提供引擎接口
│   ├── memory-database.mjs  # 负责正式 SQLite 连接、事务和写入后的跟踪
│   ├── memory-http-routes.mjs  # 维护业务 HTTP 路由表、参数和客户端映射
│   ├── memory-schema.mjs  # 定义 SQLite 结构版本并初始化和迁移
│   ├── node-sqlite.mjs  # 加载内置 SQLite，提供 Node.js 版本检查和升级提示
│   ├── project-memory-http.mjs  # 将业务 HTTP 请求分派到检索、画像、入库和审核
│   ├── project-memory.mjs  # 组装项目、画像、归档、召回和交付服务
│   ├── server-config.mjs  # 加载服务运行参数、版本和可选引擎配置
│   ├── storage-paths.mjs  # 定位正式数据根和旧库路径，提示迁移状态
│   ├── team-client.mjs  # 为脚本解析团队连接并请求授权接口
│   └── team-windows-vault.ps1  # 通过 Windows 系统凭据库读取和保存团队连接密钥
├── memory/
│   ├── dynamics.cjs  # 计算记忆强度、激活和遗忘等动力学状态
│   ├── extract.cjs  # 从对话抽取可保留事实并过滤低质量内容
│   ├── fragments.cjs  # 把引擎召回节点编排为上下文片段
│   ├── index.mjs  # 向 ESM 暴露本地 CommonJS 记忆引擎
│   ├── profile-recall.cjs  # 识别个人背景相关问句并召回画像节点
│   ├── recall.cjs  # 执行本地四路召回与图扩散
│   ├── store.cjs  # 管理本地兼容引擎的 JSONL 节点、边和行为记录
│   ├── synonyms.cjs  # 索引同义词并扩展查询
│   ├── tokenize.cjs  # 切分查询文本并过滤停用词
│   └── typo-fix.cjs  # 按词典纠正问句中的错别字
├── scripts/
│   ├── lib/
│   │   ├── import-legacy-records.mjs  # 转换并导入旧版记忆、画像和关系记录
│   │   └── read-legacy-nebula.mjs  # 只读解析旧库快照并核对源文件
│   ├── team-docker-test/
│   │   ├── admin.mjs  # 用管理员接口为 Docker 验收配置成员和授权
│   │   ├── client-a.py  # 通过测试 data-agent 执行团队登记与交付
│   │   ├── client-b.mjs  # 验收另一个团队客户端的 MCP 或 HTTP 接入
│   │   ├── clients.ps1  # 编排 Windows 侧团队 Docker 客户端验收
│   │   ├── cold-copy.mjs  # 停机复制团队数据并校验数据库与原件
│   │   ├── compose.yaml  # 定义远端星域和多客户端的验收容器
│   │   ├── launch.mjs  # 建立隔离验收用的星域空间和测试项目
│   │   ├── prepare.ps1  # 准备团队 Docker 验收目录和输入
│   │   ├── recover.ps1  # 从测试副本恢复实例并执行核对
│   │   └── remote-mcp.mjs  # 验收远程 MCP 授权、工具使用和撤销
│   ├── check-commit-prefix.mjs  # 检查发版范围内的提交类型格式
│   ├── check-encoding.mjs  # 检查仓库文件的 BOM 和行尾
│   ├── check-hindsight-compat.mjs  # 核对 Hindsight 的端点及响应字段
│   ├── check-readme-version.mjs  # 核对 README 中的 DSH 插件版本标识
│   ├── http-contract-index.mjs  # 生成并校验 HTTP 契约索引
│   ├── knowledge_memory_search.py  # 旧项目检索包装脚本，仍引用迁移前的入口
│   ├── make_cover.py  # 生成项目展示封面
│   ├── migrate-memory-sqlite.mjs  # 将早期记忆存储迁入 SQLite
│   ├── migrate-personal-profile.mjs  # 迁移旧个人画像并核对迁移清单
│   ├── migrate-relation-maintenance.mjs  # 将旧关系维护库迁入正式 SQLite
│   ├── mirror-edges.mjs  # 将支持的 Hindsight 关联镜像到本地引擎
│   ├── mirror-hindsight.mjs  # 把 Hindsight 记忆增量同步到本地兼容引擎
│   ├── relation-maintenance.mjs  # 提供关系巡检和维护的命令行操作
│   ├── self-test.mjs  # 用模拟服务验证 Hindsight 契约检查的退出状态
│   ├── source-archive.mjs  # 提供原件归档相关的命令行操作
│   ├── team-connect.mjs  # 导入已签发的团队接入文件
│   ├── test-team-data-agent.mjs  # 验证真实 data-agent 工作树与团队接入的协作
│   └── upgrade-memory-sqlite.mjs  # 在副本上升级正式库结构并核验原件
├── shared/
│   └── constants.cjs  # 保存跨模块共用的常量定义
├── tests/
│   ├── test-support/
│   │   └── isolated-data-agent.mjs  # 准备隔离的 data-agent 测试环境
│   ├── package-browser-smoke.mjs  # 用浏览器验收 npm 交付包的登录、检索与正文
│   ├── release-changelog.mjs  # 验证发版变更摘要只包含目标范围内的提交
│   ├── test-capture-comparison.mjs  # 验证等价复用、口径冲突和无有效引文时的处理
│   ├── test-directory-inspection.mjs  # 验证 Wiki 巡检、来源变更失效和自动发布
│   ├── test-directory-topics.mjs  # 验证增量主题归类、归并和目录可见性
│   ├── test-directory-wiki.mjs  # 验证按范围编排 Wiki、来源完整性与取证兜底
│   ├── test-homepage-summary.mjs  # 验证首页绑定、任务与近期检索汇总
│   ├── test-http-contract-index.mjs  # 核对 HTTP 契约索引与真实路由表
│   ├── test-inspection-background.mjs  # 验证未绑定项目的后台巡检、升级与画像候选
│   ├── test-inspection-model-http.mjs  # 验证内置模型配置和执行使用统一 HTTP 资源
│   ├── test-inspection-model.mjs  # 验证模型配置、凭据保密、每日预算和执行结果
│   ├── test-inspection-promotions.mjs  # 验证两级升级、范围授权和现有原件复用
│   ├── test-inspection-schedule.mjs  # 验证来源增量游标和历史补查
│   ├── test-inspection-settings-ui.mjs  # 验证巡检开关、模型设置和升级审核页面
│   ├── test-member-review.mjs  # 验证审核权限只授予管理员
│   ├── test-memory-backup.mjs  # 验证完整快照、Git 备份和推送失败重试
│   ├── test-memory-behavior.mjs  # 验证本地强化、遗忘设置和旧 MCP 数据限制
│   ├── test-memory-database.mjs  # 验证正式数据库的正文、事务和候选写入
│   ├── test-memory-galaxy.mjs  # 验证星图布局、层级分类与有效关系
│   ├── test-memory-markdown.mjs  # 验证正文 Markdown、公式和字段名的渲染
│   ├── test-memory-relations.mjs  # 验证正式关系、候选确认与原件关联
│   ├── test-memory-restore.mjs  # 验证快照恢复、原件校验与失败回退
│   ├── test-memory-revisions.mjs  # 验证三级记忆初版、变更、替代和事务回滚
│   ├── test-mode-http.mjs  # 验证部署认领、模式试运行及请求来源保护
│   ├── test-mode-recovery.mjs  # 验证候选库启动失败后恢复已确认模式
│   ├── test-mode-runtime.mjs  # 验证模式状态、部署码、试运行确认和重启回退
│   ├── test-native-memory.mjs  # 验证原生项目记忆、交付授权与升级
│   ├── test-owner-browser-login.mjs  # 验证本人浏览器登录、凭据保存和撤销
│   ├── test-owner-listener.mjs  # 验证本人本机连接、交付证据与回执
│   ├── test-owner-remote.mjs  # 验证远程本人连接、跨设备上下文与模式切换
│   ├── test-package.mjs  # 验证 npm 交付内容、统一命令入口和参数处理
│   ├── test-pilot-recall.mjs  # 验证 Wiki 辅助检索、补查、引文与历史一致
│   ├── test-profile-recommendations.mjs  # 验证三级画像建议、去重、审核和过期检查
│   ├── test-profile-storage.mjs  # 验证统一画像存储、检索标记和旧版迁移
│   ├── test-project-directory.mjs  # 验证 Wiki 目录草稿、段号引文与过期快照
│   ├── test-project-lexical.mjs  # 验证词法命中、别名、噪声过滤与缓存范围
│   ├── test-project-memory.mjs  # 验证业务范围隔离、画像、版本和绑定
│   ├── test-project-recall.mjs  # 验证项目召回、跨空间过滤和关系缓存更新
│   ├── test-read-legacy-nebula.mjs  # 验证只读旧库、原件哈希和历史快照兼容
│   ├── test-recall-tuning.mjs  # 验证 BM25F、词法缓存和弱命中补查
│   ├── test-relation-ai-advice.mjs  # 验证关系快照、连续原文和稳定候选标识
│   ├── test-relation-automation.mjs  # 验证手动检查、自动开关与重启补跑
│   ├── test-relation-inspection-layers.mjs  # 验证个人及空间关系巡检和范围隔离
│   ├── test-relation-inspection.mjs  # 验证关系异常分类、权限隐藏和原件校验
│   ├── test-relation-maintenance-migration.mjs  # 验证旧关系维护库合并、任务和回执保留
│   ├── test-relation-workflow.mjs  # 验证关系候选、审核落库、去重和回滚
│   ├── test-runtime-http.mjs  # 验证运行状态、设置、SSE 和引擎接口
│   ├── test-search-history.mjs  # 验证可回读的分路命中、图路径和历史保留策略
│   ├── test-server-lifecycle.mjs  # 验证启动、健康实例复用、停机和原端口重启
│   ├── test-source-archive-sqlite.mjs  # 验证 SQLite 原件登记、校验、回滚和迁移
│   ├── test-source-archive.mjs  # 验证按原字节归档、版本冲突与重复提交
│   ├── test-sqlite-runtime.mjs  # 验证正式库读写、全文检索、画像和启动检查
│   ├── test-storage-paths.mjs  # 验证默认路径、显式覆盖与旧库迁移提示
│   ├── test-task-delivery.mjs  # 验证任务证据读取、归档版本和逐候选回执
│   ├── test-team-access.mjs  # 验证团队凭据生命周期、网关校验与旧凭据迁移
│   ├── test-team-client.mjs  # 验证系统凭据读取、异常配置拒绝与本机后备
│   ├── test-team-connect.mjs  # 验证团队接入文件导入、身份核验和并发替换
│   ├── test-team-delivery.mjs  # 验证异机交付、固定证据和断线重试幂等
│   ├── test-team-identity.mjs  # 验证成员身份返回范围和撤销即时生效
│   ├── test-team-inspection.mjs  # 验证团队巡检的授权范围和公开租约隔离
│   ├── test-team-mcp.mjs  # 验证 MCP 通过配置的团队连接做检索和画像读取
│   ├── test-team-member-interfaces.mjs  # 验证团队 MCP 与 HTTP 结果一致及撤权处理
│   ├── test-team-oauth.mjs  # 验证 OAuth 的 PKCE、资源范围和令牌交换
│   ├── test-team-operations.mjs  # 验证团队查询过滤和写入复用对来源的保留
│   ├── test-team-remote-mcp.mjs  # 验证远程 MCP HTTP 协商和逐范围授权
│   ├── test-team-search-history.mjs  # 验证团队检索历史逐连接隔离与缩权处理
│   ├── test-upgrade-memory-sqlite.mjs  # 验证旧库升级时保留原主键、来源与引用
│   ├── test-wiki-inspection-priority.mjs  # 验证补查和缺证据反馈的优先级及去重
│   └── test-wiki-regression.mjs  # 验证 Wiki 回归评估的命中、引文、权限和调用预算
├── web/
│   ├── home/
│   │   ├── board.js  # 绘制首页的背景、状态提示和信息卡
│   │   ├── galaxy.js  # 绘制首页动力学星图并控制镜头焦点
│   │   ├── home.css  # 定义首页面板、召回卡、弹窗和响应式样式
│   │   ├── main.js  # 初始化首页、逐帧绘制和整页交互
│   │   ├── pipeline.js  # 绘制首页检索流程、四路标签和召回区域布局
│   │   ├── recall.js  # 处理首页召回详情、轮播、画像和节点联动
│   │   ├── records.js  # 展示业务接入、交付、召回历史和知识使用
│   │   ├── render.mjs  # 在服务端把首页模板与脚本、样式组装成页面
│   │   └── runtime.js  # 管理首页运行状态、画布缩放和响应式排版
│   ├── overview/
│   │   ├── memory-overview.html  # 呈现记忆总览、搜索、星图和最新更新
│   │   └── project-memory.html  # 为项目记忆提供可嵌入的详情与范围交互
│   ├── profiles/
│   │   ├── profile-management.html  # 定义画像管理页的列表、详情与新建区
│   │   └── profile-management.js  # 处理画像筛选、文本创建、来源选用与修订
│   ├── reviews/
│   │   ├── memory-reviews.html  # 定义记忆审核页面的筛选、队列与详情
│   │   └── memory-reviews.js  # 读取审核任务，渲染证据并提交决定
│   ├── settings/
│   │   ├── memory-settings.html  # 提供接入、模型、巡检、Wiki 和备份设置
│   │   └── wiki-relationship-tree.js  # 绘制 Wiki 主题关系树，支持展开、缩放和拖拽
│   ├── shared/
│   │   ├── applicable-profiles.js  # 渲染个人、空间、项目适用画像
│   │   ├── engine-status.css  # 定义共享引擎状态栏和信号指示样式
│   │   ├── engine-status.html  # 提供引擎状态栏与诊断面板的共用结构
│   │   ├── engine-status.js  # 从实时状态更新引擎指示和诊断显示
│   │   ├── memory-comparison.js  # 计算并绘制记忆或候选的正文差异
│   │   ├── memory-detail.css  # 定义记忆详情、修订和原件区样式
│   │   ├── memory-detail.html  # 提供记忆详情弹窗的共用结构
│   │   ├── memory-detail.js  # 加载正文、归档原件、关联和修订详情
│   │   ├── memory-galaxy.js  # 布局并绘制为记忆总览服务的三维星图
│   │   ├── memory-markdown.js  # 安全渲染记忆 Markdown、公式和原件链接
│   │   ├── memory-revision-view.js  # 呈现当前版、上一版及增删差异
│   │   ├── recall-details.js  # 展示检索范围、命中结果和四路依据
│   │   ├── search-history.js  # 加载与展示检索历史和对应快照详情
│   │   └── site-navigation.mjs  # 为多页注入统一导航及页面入口
│   ├── vendor/
│   │   └── katex/
│   │       ├── katex.min.js  # 离线渲染数学公式的 KaTeX 第三方脚本
│   │       └── LICENSE  # KaTeX 第三方许可文本
│   ├── owner-connections.html  # 查看本人连接状态并管理已授权连接
│   ├── team-access.html  # 管理成员、授权范围、接入签发和撤销
│   ├── team-login.html  # 提供星域管理员登录表单
│   ├── team-mode.html  # 提供部署认领和单人、团队使用模式切换
│   └── team-oauth.html  # 提供远程 OAuth 登录后的授权确认页
├── .env.example  # 展示可选环境变量的配置示例
├── .gitignore  # 定义 Git 忽略的本机数据、产物和临时文件
├── .release-it.json  # 配置发版步骤、检查和版本更新
├── AGENTS.md  # 说明仓库协作、编码与验收约定
├── CHANGELOG.md  # 记录已发布版本的变更
├── config.example.json  # 提供服务和可选引擎的配置样例
├── CONTRIBUTING.md  # 说明工程目录、贡献约定、测试与发布
├── cordis.patch.yml  # 提供 DeepSeek Harness 宿主的插件配置补丁
├── icon.svg  # 仓库根目录的矢量图标
├── install.cmd  # 提供 Windows 安装脚本的批处理入口
├── install.ps1  # 安装星域与可选宿主集成，支持演练
├── LICENSE  # 项目 MIT 许可文本
├── NOTICE.md  # 记录上游来源、继承内容和项目声明
├── package-lock.json  # 锁定 npm 交付包的版本和依赖元数据
├── package.json  # 声明统一命令、打包范围、运行版本与测试脚本
├── panel.html  # 首页面板的 HTML 模板
├── README.legacy.md  # 保留早期安装、引擎和使用说明
├── README.md  # 项目入口，链接使用、架构、接入和备份说明
├── screenshots.json  # 维护发布渠道用的界面截图元数据
├── SECURITY.md  # 说明安全问题报告和维护政策
├── server.json  # MCP Registry 使用的发布描述
├── uninstall.cmd  # 提供 Windows 卸载脚本的批处理入口
└── uninstall.ps1  # 卸载星域及相应的宿主集成
```
