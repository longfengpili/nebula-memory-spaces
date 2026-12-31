# 星域 HTTP 契约索引

本页由 `node scripts/http-contract-index.mjs` 生成。运行 `node scripts/http-contract-index.mjs --check` 校验，使用 `--json` 输出机器可读的接口清单。

业务表按客户端操作列出，共用搜索路径的三个操作由 scope 区分。已认领实例的网页请求须先通过管理员会话校验。本机同源是业务处理器的附加来源检查。本机工具经系统账号专用通道访问允许的业务操作，远程工具使用已授权的业务接口。提供记忆根目录指纹时必须匹配。调用方列中的 HTTP 包括网页及直接 HTTP 客户端。存储列标明处理该请求的数据或服务，不表示每次请求都会写入。

## 业务接口

| 操作 | 方法 | 路径 | 范围 | 访问条件 | 存储或服务 | 调用方 |
| --- | --- | --- | --- | --- | --- | --- |
| `workspaces` | GET | `/api/workspaces` | 实例 | 本机同源 | 空间登记 | HTTP |
| `bindings` | GET | `/api/workspaces/:workspace_id/bindings` | 空间 | 本机同源 | 空间、项目及绑定登记 | HTTP、data-agent |
| `settings-projects` | GET | `/api/workspaces/:workspace_id/projects` | 空间 | 本机同源 | 空间、项目及绑定登记 | HTTP、data-agent |
| `settings-workspace` | POST | `/api/workspaces` | 实例 | 本机同源 | 空间登记 | HTTP |
| `update-workspace` | PATCH | `/api/workspaces/:workspace_id` | 空间 | 本机同源 | 空间、项目及绑定登记 | HTTP |
| `settings-project` | POST | `/api/workspaces/:workspace_id/projects` | 空间 | 本机同源 | 空间、项目及绑定登记 | HTTP |
| `update-project` | PATCH | `/api/workspaces/:workspace_id/projects/:project_id` | 项目 | 本机同源 | 项目设置 | HTTP、data-agent |
| `settings-auto-memory` | GET | `/api/workspaces/:workspace_id/projects/:project_id/settings/automatic-memory` | 项目 | 本机同源 | 项目设置 | HTTP |
| `settings-auto-memory` | PATCH | `/api/workspaces/:workspace_id/projects/:project_id/settings/automatic-memory` | 项目 | 本机同源 | 项目设置 | HTTP |
| `settings-recall` | GET | `/api/settings/recall` | 实例 | 本机同源 | 召回设置或行为设置 | HTTP |
| `settings-recall` | PATCH | `/api/settings/recall` | 实例 | 本机同源 | 召回设置或行为设置 | HTTP |
| `settings-backup` | GET | `/api/settings/backup` | 实例 | 本机同源 | SQLite、备份目录及 Git 快照 | HTTP |
| `settings-backup` | PATCH | `/api/settings/backup` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | SQLite、备份目录及 Git 快照 | HTTP |
| `backup-inspect` | POST | `/api/backups/directories/inspect` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | SQLite、备份目录及 Git 快照 | HTTP |
| `backup-initialize` | POST | `/api/backups/directories/initialize` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | SQLite、备份目录及 Git 快照 | HTTP |
| `backup-run` | POST | `/api/backups/runs` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | SQLite、备份目录及 Git 快照 | HTTP |
| `backup-restore-status` | GET | `/api/restores/status` | 实例 | 本机同源 | 恢复状态、暂存快照和目标数据库 | HTTP |
| `backup-restore-snapshots` | POST | `/api/restores/snapshots` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 恢复状态、暂存快照和目标数据库 | HTTP |
| `backup-restore-download` | POST | `/api/restores/downloads` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 恢复状态、暂存快照和目标数据库 | HTTP |
| `backup-restore-cancel` | DELETE | `/api/restores/:id` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 恢复状态、暂存快照和目标数据库 | HTTP |
| `backup-restore-apply` | POST | `/api/restores/:id/apply` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 恢复状态、暂存快照和目标数据库 | HTTP |
| `settings-smart-review` | GET | `/api/settings/smart-review` | 实例 | 本机同源 | 召回设置或行为设置 | HTTP |
| `settings-smart-review` | PATCH | `/api/settings/smart-review` | 实例 | 本机同源 | 召回设置或行为设置 | HTTP |
| `settings-behavior` | GET | `/api/settings/memory-behavior` | 实例 | 本机同源 | 召回设置或行为设置 | HTTP |
| `settings-behavior` | PATCH | `/api/settings/memory-behavior` | 实例 | 本机同源 | 召回设置或行为设置 | HTTP |
| `settings-relation-maintenance` | GET | `/api/settings/inspections` | 实例或指定项目 | 本机同源 | SQLite 关系维护设置与任务队列 | HTTP |
| `settings-relation-maintenance` | PATCH | `/api/settings/inspections` | 实例或指定项目 | 本机同源 | SQLite 关系维护设置与任务队列 | HTTP |
| `settings-relation-ai` | GET | `/api/settings/inspections/ai` | 实例或指定项目 | 本机同源 | SQLite 关系维护设置与任务队列 | HTTP |
| `settings-relation-ai` | PATCH | `/api/settings/inspections/ai` | 实例或指定项目 | 本机同源 | SQLite 关系维护设置与任务队列 | HTTP |
| `inspection-model-settings` | GET | `/api/settings/inspections/model` | 实例 | 本机同源 | 本机模型凭据、模型设置和巡检运行记录 | HTTP |
| `inspection-model-settings` | PATCH | `/api/settings/inspections/model` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 本机模型凭据、模型设置和巡检运行记录 | HTTP |
| `directory-settings` | GET | `/api/settings/ai-directories` | 实例或指定范围 | 本机同源 | SQLite AI Wiki 设置与发布版本 | HTTP |
| `directory-settings` | PATCH | `/api/settings/ai-directories` | 实例或指定范围 | 本机同源 | SQLite AI Wiki 设置与发布版本 | HTTP |
| `directory-inspection` | GET | `/api/settings/ai-directories/inspections` | 实例或指定范围 | 本机同源 | SQLite AI Wiki 设置与发布版本 | HTTP |
| `directory-inspection` | POST | `/api/settings/ai-directories/inspections` | 实例或指定范围 | 本机同源 | SQLite AI Wiki 设置与发布版本 | HTTP |
| `directory-content` | GET | `/api/settings/ai-directories/content` | 实例或指定范围 | 本机同源 | SQLite AI Wiki 设置与发布版本 | HTTP |
| `directory-content` | POST | `/api/settings/ai-directories/content` | 实例或指定范围 | 本机同源 | SQLite AI Wiki 设置与发布版本 | HTTP |
| `wiki-index` | GET | `/api/wiki/index` | 授权范围 | 本机同源 | 读取 Wiki 目录 | HTTP |
| `wiki-topic` | GET | `/api/wiki/topics/:topic_id` | 授权范围 | 本机同源 | 展开 Wiki 主题 | HTTP |
| `manual-proof` | POST | `/api/verification-requirements/:requirement_id/decisions` | 核验 | 同源管理员网页 | 管理员核对原文并签发回执 | HTTP |
| `manual-targets` | GET | `/api/verification-requirements/:requirement_id/sources` | 核验 | 同源管理员网页 | 枚举要求中可核对的来源 | HTTP |
| `verification-receipt` | GET | `/api/verification-receipts/:receipt_id` | 核验 | 本人连接或同源网页 | 读取当前身份与范围的核验结果 | HTTP、MCP |
| `report-input` | POST | `/api/memory-input-reports` | 核验 | 本人连接或同源网页 | 检查任务与证据版本 | HTTP、MCP、data-agent |
| `validate-adoption` | POST | `/api/memory-adoptions/validate` | 核验 | 本人连接或同源网页 | 检查任务与证据版本 | HTTP、MCP、data-agent |
| `wiki-verify` | POST | `/api/wiki/verify` | 项目 | 本机同源 | 主动核对 Wiki 来源 | HTTP、MCP、data-agent |
| `directory-library` | GET | `/api/settings/ai-directories/library` | 全局或指定范围 | 本机同源 | AI Wiki 概览与发布历史 | HTTP |
| `project-directory-draft` | POST | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/directory-drafts` | 项目上下文 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 已发布项目记忆及内置模型运行记录 | HTTP |
| `inspection-model-probe` | POST | `/api/inspections/model/probes` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 本机模型凭据、模型设置和巡检运行记录 | HTTP |
| `inspection-model-runs` | GET | `/api/inspections/model/runs` | 实例 | 本机同源 | 本机模型凭据、模型设置和巡检运行记录 | HTTP |
| `create-inspection-model-run` | POST | `/api/inspections/model/runs` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 本机模型凭据、模型设置和巡检运行记录 | HTTP |
| `inspection-authorization` | GET | `/api/inspections/authorization` | 实例 | 本机同源 | SQLite 巡检凭据与任务队列 | HTTP |
| `issue-inspection-authorization` | POST | `/api/inspections/authorization` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | SQLite 巡检凭据与任务队列 | HTTP |
| `revoke-inspection-authorization` | DELETE | `/api/inspections/authorization` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | SQLite 巡检凭据与任务队列 | HTTP |
| `relation-inspector-status` | GET | `/api/inspections/queue` | 实例 | 本机同源 + 实例 ID、Bearer 巡检授权 | SQLite 巡检凭据与任务队列 | HTTP、MCP、data-agent |
| `relation-inspector-claim` | POST | `/api/inspections/claims` | 实例 | 本机同源 + 实例 ID、Bearer 巡检授权 | SQLite 巡检凭据与任务队列 | HTTP、MCP、data-agent |
| `relation-inspector-finish` | POST | `/api/inspections/tasks/:id/results` | 实例 | 本机同源 + 实例 ID、Bearer 巡检授权 | SQLite 巡检凭据与任务队列 | HTTP、MCP、data-agent |
| `inspection-findings` | GET | `/api/inspections/findings` | 实例或指定项目 | 本机同源 | SQLite 关系维护设置与任务队列 | HTTP |
| `create-inspection-run` | POST | `/api/inspections/runs` | 实例或指定项目 | 本机同源；画像推荐须网页同源凭据 | SQLite 关系维护设置与任务队列 | HTTP |
| `settings-unbind` | DELETE | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id` | 目录绑定 | 本机同源 | 星域绑定撤销记录 | HTTP |
| `global-recall` | GET | `/api/memories/search` | 全局或个人 | 本机同源 | 记忆目录、召回索引与检索历史 | HTTP、MCP |
| `overview-search` | GET | `/api/memories/search` | 空间或项目 | 本机同源 | 业务记忆、召回索引与检索历史 | HTTP、MCP |
| `search` | GET | `/api/memories/search` | 项目上下文 | 本机同源 | 业务记忆、召回索引与检索历史 | HTTP、MCP、data-agent |
| `list-profiles` | GET | `/api/profiles` | 个人、空间或项目 | 本机同源 | 画像条目、来源、历史修订与适用范围 | HTTP |
| `create-profile` | POST | `/api/profiles` | 个人、空间或项目 | 本机同源 | 画像条目、来源、历史修订与适用范围 | HTTP、MCP |
| `applicable-profiles` | GET | `/api/profiles/applicable` | 个人、空间或项目 | 本机同源 | 画像条目、来源、历史修订与适用范围 | HTTP、MCP、data-agent |
| `update-profile` | PATCH | `/api/profiles/:profile_id` | 个人、空间或项目 | 本机同源 | 画像条目、来源、历史修订与适用范围 | HTTP |
| `profile-revisions` | GET | `/api/profiles/:profile_id/revisions` | 个人、空间或项目 | 本机同源 | 画像条目、来源、历史修订与适用范围 | HTTP |
| `convert-profile` | POST | `/api/profiles/:profile_id/memory-conversions` | 个人、空间或项目 | 星域网页同源（须带 Origin 与 Sec-Fetch-Site），团队仅管理员 | SQLite 画像转换回执、审核候选与正式记忆 | HTTP |
| `applicable-profile-scopes` | GET | `/api/profiles/scopes` | 项目或其目录上下文 | 本机同源 | 画像适用范围与总览 | HTTP |
| `overview-profile` | GET | `/api/profiles/overview` | 项目或其目录上下文 | 本机同源 | 画像适用范围与总览 | HTTP |
| `graph` | GET | `/api/graph` | 可见记忆 | 本机同源 | 记忆目录、正文、修订及星图 | HTTP |
| `policy` | GET | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/capture-authorization` | 项目上下文 | 本机同源 | 自动记忆策略及授权记录 | HTTP、data-agent |
| `authorize` | PUT | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/capture-authorization` | 项目上下文 | 本机同源 | 自动记忆策略及授权记录 | HTTP、data-agent |
| `revoke` | DELETE | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/capture-authorization` | 项目上下文 | 本机同源 | 自动记忆策略及授权记录 | HTTP、data-agent |
| `candidates` | GET | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/candidates` | 项目上下文 | 本机同源 | 候选、审核及发布记录 | HTTP、data-agent |
| `history` | GET | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/memory-history` | 项目上下文 | 本机同源 | 候选、审核及发布记录 | HTTP、data-agent |
| `relation-pair` | GET | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/relations/pair` | 项目上下文 | 本机同源 + 原生空间目录绑定 | SQLite 关系维护与 AI 任务 | HTTP、data-agent |
| `relation-advice` | POST | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/relations/advice` | 项目上下文 | 本机同源 + 原生空间目录绑定 | SQLite 关系维护与 AI 任务 | HTTP、data-agent |
| `relation-ai-status` | GET | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/inspections/queue` | 项目上下文 | 本机同源 + 原生空间目录绑定 | SQLite 关系维护与 AI 任务 | HTTP、data-agent |
| `relation-ai-claim` | POST | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/inspections/claims` | 项目上下文 | 本机同源 + 原生空间目录绑定 | SQLite 关系维护与 AI 任务 | HTTP、data-agent |
| `relation-ai-finish` | POST | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/inspections/tasks/:id/results` | 项目上下文 | 本机同源 + 原生空间目录绑定 | SQLite 关系维护与 AI 任务 | HTTP、data-agent |
| `propose` | POST | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/proposals` | 项目上下文 | 本机同源 | 候选、审核及发布记录 | HTTP、data-agent |
| `review` | POST | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/candidates/:id/reviews` | 项目上下文 | 本机同源 | 候选、审核及发布记录 | HTTP、data-agent |
| `promote` | POST | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/candidates/:id/publications` | 项目上下文 | 本机同源 | 候选、审核及发布记录 | HTTP、data-agent |
| `link` | POST | `/api/workspaces/:workspace_id/projects/:project_id/links` | 项目上下文 | 本机同源 | 项目记忆、来源与关联 | HTTP、data-agent |
| `capture-receipt` | GET | `/api/workspaces/:workspace_id/projects/:project_id/bindings/:context_id/captures/:kind/:task_id` | 项目上下文 | 本机同源 + 目录绑定核验 | SQLite 交付回执、审核与记忆版本 | HTTP、data-agent |
| `capture` | POST | `/api/workspaces/:workspace_id/projects/:project_id/captures` | 项目上下文 | 本机本人连接 + 目录绑定与版本化原件核验 | data-agent 交付证据、归档及候选 | HTTP、data-agent |
| `import-project-knowledge` | POST | `/api/workspaces/:workspace_id/projects/:project_id/imports` | 项目 | 本机同源 | 业务记忆和原件归档 | HTTP |
| `compare-memory-candidate` | POST | `/api/memories/comparisons` | 个人或项目上下文 | 本机同源；项目须核验绑定与收录授权 | 已收录口径与入库比对结果 | HTTP、data-agent |
| `save-personal-memory` | POST | `/api/memories` | 个人 | 本机同源 | 个人知识及原件归档 | HTTP、MCP |
| `submit-project-note` | POST | `/api/workspaces/:workspace_id/projects/:project_id/memory-candidates` | 项目上下文 | 本机同源 | 候选、审核及发布记录 | HTTP、MCP |
| `reviews` | GET | `/api/reviews` | 可见审核记录 | 管理员或本人 API、MCP 连接只读，成员不可访问 | 审核队列、来源及审核决定 | HTTP、MCP、关系维护 CLI |
| `review-detail` | GET | `/api/reviews/:review_id` | 可见审核记录 | 管理员或本人 API、MCP 连接只读，成员不可访问 | 审核队列、来源及审核决定 | HTTP、MCP、关系维护 CLI |
| `review-source` | GET | `/api/reviews/:review_id/source` | 可见审核记录 | 管理员或本人 API、MCP 连接只读，成员不可访问 | 审核队列、来源及审核决定 | HTTP、MCP |
| `review-decision` | POST | `/api/reviews/:review_id/decisions` | 可见审核记录 | 按审核类型核对网页来源、项目绑定或关系范围 | 审核队列、来源及审核决定 | HTTP、data-agent、关系维护 CLI |
| `workspace-candidates` | GET | `/api/workspaces/:workspace_id/memory-candidates` | 空间 | 本机同源 | 空间候选、来源、审核及发布记录 | HTTP |
| `import-workspace-candidate` | POST | `/api/workspaces/:workspace_id/memory-candidates` | 空间 | 本机同源 | 空间候选、来源、审核及发布记录 | HTTP |
| `workspace-candidate-source` | GET | `/api/workspaces/:workspace_id/memory-candidates/:id/source` | 空间 | 本机同源 | 空间候选、来源、审核及发布记录 | HTTP |
| `review-workspace-candidate` | POST | `/api/workspaces/:workspace_id/memory-candidates/:id/reviews` | 空间 | 本机同源 | 空间候选、来源、审核及发布记录 | HTTP |
| `publish-workspace-candidate` | POST | `/api/workspaces/:workspace_id/memory-candidates/:id/publish` | 空间 | 本机同源 | 空间候选、来源、审核及发布记录 | HTTP |
| `archive-file` | GET | `/api/sources/:archive_id/files/:file` | 可见归档 | 本机同源 + 归档可见性 | 归档元数据和原件文件 | HTTP |
| `legacy-archive-file` | GET | `/api/sources/files` | 可见归档 | 仅历史归档链接；仍校验可见性 | 归档元数据和原件文件 | HTTP |
| `catalog` | GET | `/api/memories` | 可见记忆 | 本机同源 | 记忆目录、正文、修订及星图 | HTTP、MCP |
| `memory-updates` | GET | `/api/memories/updates` | 可见记忆 | 本机同源 | 记忆目录、正文、修订及星图 | HTTP |
| `catalog-source` | GET | `/api/memories/:id` | 可见记忆 | 本机同源 | 记忆目录、正文、修订及星图 | HTTP、MCP、data-agent |
| `memory-merge` | GET | `/api/memories/:id/merge-candidates` | 可见记忆 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 记忆目录、正文、修订及星图 | HTTP |
| `memory-merge` | POST | `/api/memories/:id/merge-candidates` | 可见记忆 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 记忆目录、正文、修订及星图 | HTTP |
| `memory-description` | PATCH | `/api/memories/:id/description` | 可见记忆 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 记忆目录、正文、修订及星图 | HTTP |
| `memory-ranking` | PATCH | `/api/memories/:id/ranking` | 可见记忆 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 记忆目录、正文、修订及星图 | HTTP |
| `memory-sources` | GET | `/api/memories/:id/sources` | 可见记忆 | 本机同源 | 记忆目录、正文、修订及星图 | HTTP |
| `memory-revisions` | GET | `/api/memories/:id/revisions` | 可见记忆 | 本机同源 | 记忆目录、正文、修订及星图 | HTTP |
| `publish-memory-revision` | POST | `/api/memories/:id/revisions` | 可见记忆 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 记忆目录、正文、修订及星图 | HTTP |
| `memory-revision` | GET | `/api/memories/:id/revisions/:revision_id` | 可见记忆 | 本机同源 | 记忆目录、正文、修订及星图 | HTTP |
| `memory-relations` | GET | `/api/memories/:id/relations` | 可见记忆对 | 本机同源 | 记忆关系和关系说明 | HTTP |
| `confirm-relation` | POST | `/api/relations` | 可见记忆对 | 本机同源 | 记忆关系和关系说明 | HTTP |
| `relation-reason` | POST | `/api/relations/:relation_id/annotations` | 可见记忆对 | 本机同源 | 记忆关系和关系说明 | HTTP |
| `search-history` | GET | `/api/search-history` | 实例 | 本机同源 | 检索历史、快照及重跑目标库 | HTTP |
| `search-history-entry` | GET | `/api/search-history/:id` | 实例 | 本机同源 | 检索历史、快照及重跑目标库 | HTTP |
| `search-history-evidence` | POST | `/api/search-history/:id/evidence` | 项目 | 本机网页同源和本次检索凭据 | 检索历史与 AI Wiki 证据 | HTTP |
| `search-history-remove` | DELETE | `/api/search-history/:id` | 实例 | 本机同源 | 检索历史、快照及重跑目标库 | HTTP |
| `search-history-clear` | DELETE | `/api/search-history` | 实例 | 本机同源 + confirm=true | 检索历史、快照及重跑目标库 | HTTP |
| `search-history-gap` | POST | `/api/search-history/:id/gap` | 实例 | 管理员网页同源，仅历史中已登记的缺口 | 标记已定位的知识缺口，不执行模型调用 | HTTP |
| `search-history-rerun` | POST | `/api/search-history/:id/reruns` | 实例 | 本机同源 | 检索历史、快照及重跑目标库 | HTTP |
| `recent-hit-queries` | GET | `/api/search-history/recent-hits` | 实例 | 本机同源 | 检索历史、快照及重跑目标库 | HTTP |
| `recall-queries` | GET | `/api/search-history/suggestions` | 实例 | 本机同源 | 检索历史、快照及重跑目标库 | HTTP |
| `homepage-delivery` | GET | `/api/home/delivery` | 已绑定任务 | 本机同源 + 目录绑定核验 | 交付物、引用记忆、候选与回执 | HTTP |
| `homepage-summary` | GET | `/api/home/summary` | 实例 | 本机同源 | 空间目录与首页汇总 | HTTP |
| `homepage-recall` | GET | `/api/home/latest-search` | 实例 | 本机同源 | 检索历史、快照及重跑目标库 | HTTP |

## 服务直接处理的路径

服务级 OPTIONS 预检单独处理。

| 路径 | 方法 | 范围 | 访问条件 | 存储或服务 | 调用方 |
| --- | --- | --- | --- | --- | --- |
| `/` | GET | 页面资源 | 服务监听范围 | 面板 HTML 与图标文件 | HTTP |
| `/index.html` | GET | 页面资源 | 服务监听范围 | 面板 HTML 与图标文件 | HTTP |
| `/icon.svg` | GET | 页面资源 | 服务监听范围 | 面板 HTML 与图标文件 | HTTP |
| `/healthz` | GET | 实例 | 服务监听范围 | 进程与引擎状态 | HTTP、DSH 插件 |
| `/api/runtime/version` | GET | 实例 | 服务监听范围 | 进程与引擎状态 | HTTP |
| `/api/runtime/state` | GET | 实例 | 服务监听范围 | 进程与引擎状态 | HTTP |
| `/api/runtime/engine` | GET | 实例 | 服务监听范围 | 进程与引擎状态 | HTTP |
| `/api/runtime/events` | GET | 实例 | 服务监听范围 | 进程与引擎状态 | HTTP |
| `/api/engine/recall` | GET | 实例 | 服务监听范围 | 本地引擎、可选 Hindsight 与检索历史 | HTTP |
| `/api/runtime/queries` | GET | 实例 | 服务监听范围 | 进程内近期查询与内置建议 | HTTP |
| `/api/settings/worker` | GET | 实例 | 服务监听范围 | worker-window.json 与本机调度 | HTTP |
| `/api/settings/worker` | PATCH | 实例 | 服务监听范围，核验已提供的 Origin | worker-window.json 与本机调度 | HTTP |
| `/api/runtime/worker` | GET | 实例 | 服务监听范围 | 本机调度与 Hindsight 任务状态 | HTTP |
| `/api/runtime/quota` | GET | 实例 | 服务监听范围 | cost-guard.state.json | HTTP |
| `/api/engine/compactions` | POST | 本地引擎 | 服务监听范围 | 引擎记忆库 | HTTP |
| `/api/integrations/hindsight/probes` | POST | 实例 | 服务监听范围，核验已提供的 Origin | Hindsight 探测（凭据仅用于本次请求） | HTTP |
| `/api/settings/connections` | GET | 实例 | 服务监听范围 | 连接配置与凭据存储 | HTTP |
| `/api/settings/connections` | PATCH | 实例 | 服务监听范围，核验已提供的 Origin | 连接配置与凭据存储 | HTTP |
| `/api/engine/observations` | POST | 本地引擎 | 普通引擎模式 | 引擎记忆库 | HTTP |
| `/api/engine/consolidations` | POST | 本地引擎 | 普通引擎模式 | 引擎记忆库 | HTTP |
