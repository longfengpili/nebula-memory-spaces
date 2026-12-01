# 星域 HTTP 契约索引

本页由 `node scripts/http-contract-index.mjs` 生成。运行 `node scripts/http-contract-index.mjs --check` 校验。

业务表按客户端操作列出，共用搜索路径的三个操作由 scope 区分。本机同源指仅接受回环连接和本机 Host，并核验浏览器来源。提供记忆根目录指纹时必须匹配。调用方列中的 HTTP 包括网页及直接 HTTP 客户端。存储列标明处理该请求的数据或服务，不表示每次请求都会写入。

## 业务接口

| 操作 | 方法 | 路径 | 范围 | 访问条件 | 存储或服务 | 调用方 |
| --- | --- | --- | --- | --- | --- | --- |
| `workspaces` | GET | `/api/workspaces` | 实例 | 本机同源 | 空间登记 | HTTP |
| `projects` | GET | `/api/workspaces/:workspace_id/project-bindings` | 空间 | 本机同源 | 空间、项目及绑定登记 | HTTP、data-agent |
| `settings-projects` | GET | `/api/workspaces/:workspace_id/projects` | 空间 | 本机同源 | 空间、项目及绑定登记 | HTTP、data-agent |
| `settings-workspace` | POST | `/api/workspaces` | 实例 | 本机同源 | 空间登记 | HTTP |
| `settings-workspace-rename` | POST | `/api/workspaces/:workspace_id/rename` | 空间 | 本机同源 | 空间、项目及绑定登记 | HTTP |
| `settings-project` | POST | `/api/workspaces/:workspace_id/projects` | 空间 | 本机同源 | 空间、项目及绑定登记 | HTTP |
| `settings-project-rename` | POST | `/api/workspaces/:workspace_id/projects/:project_id/rename` | 项目 | 本机同源 | 项目设置 | HTTP |
| `settings-auto-memory` | POST | `/api/workspaces/:workspace_id/projects/:project_id/automatic-memory` | 项目 | 本机同源 | 项目设置 | HTTP |
| `settings-recall` | GET | `/api/settings/recall` | 实例 | 本机同源 | 召回设置或行为设置 | HTTP |
| `settings-recall` | POST | `/api/settings/recall` | 实例 | 本机同源 | 召回设置或行为设置 | HTTP |
| `settings-backup` | GET | `/api/settings/memory-backup` | 实例 | 本机同源 | SQLite、备份目录及 Git 快照 | HTTP |
| `settings-backup` | POST | `/api/settings/memory-backup` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | SQLite、备份目录及 Git 快照 | HTTP |
| `backup-inspect` | POST | `/api/settings/memory-backup/inspect` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | SQLite、备份目录及 Git 快照 | HTTP |
| `backup-initialize` | POST | `/api/settings/memory-backup/initialize` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | SQLite、备份目录及 Git 快照 | HTTP |
| `backup-run` | POST | `/api/settings/memory-backup/run` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | SQLite、备份目录及 Git 快照 | HTTP |
| `backup-restore-status` | GET | `/api/settings/memory-backup/restore` | 实例 | 本机同源 | 恢复状态、暂存快照和目标数据库 | HTTP |
| `backup-restore-snapshots` | POST | `/api/settings/memory-backup/restore/snapshots` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 恢复状态、暂存快照和目标数据库 | HTTP |
| `backup-restore-download` | POST | `/api/settings/memory-backup/restore/download` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 恢复状态、暂存快照和目标数据库 | HTTP |
| `backup-restore-cancel` | POST | `/api/settings/memory-backup/restore/cancel` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 恢复状态、暂存快照和目标数据库 | HTTP |
| `backup-restore-apply` | POST | `/api/settings/memory-backup/restore/apply` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | 恢复状态、暂存快照和目标数据库 | HTTP |
| `settings-behavior` | GET | `/api/settings/memory-behavior` | 实例 | 本机同源 | 召回设置或行为设置 | HTTP |
| `settings-behavior` | POST | `/api/settings/memory-behavior` | 实例 | 本机同源 | 召回设置或行为设置 | HTTP |
| `settings-relation-maintenance` | GET | `/api/settings/relation-maintenance` | 实例或指定项目 | 本机同源 | SQLite 关系维护设置与任务队列 | HTTP |
| `settings-relation-maintenance` | POST | `/api/settings/relation-maintenance` | 实例或指定项目 | 本机同源 | SQLite 关系维护设置与任务队列 | HTTP |
| `settings-relation-ai` | GET | `/api/settings/relation-maintenance/ai` | 实例或指定项目 | 本机同源 | SQLite 关系维护设置与任务队列 | HTTP |
| `settings-relation-ai` | POST | `/api/settings/relation-maintenance/ai` | 实例或指定项目 | 本机同源 | SQLite 关系维护设置与任务队列 | HTTP |
| `settings-relation-inspector` | GET | `/api/settings/relation-maintenance/inspector` | 实例 | 本机同源 | SQLite 巡检凭据与任务队列 | HTTP |
| `settings-relation-inspector` | POST | `/api/settings/relation-maintenance/inspector` | 实例 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | SQLite 巡检凭据与任务队列 | HTTP |
| `relation-inspector-status` | GET | `/api/inspections/status` | 实例 | 本机同源 + 实例 ID、Bearer 巡检授权 | SQLite 巡检凭据与任务队列 | HTTP、MCP、data-agent |
| `relation-inspector-claim` | POST | `/api/inspections/claim` | 实例 | 本机同源 + 实例 ID、Bearer 巡检授权 | SQLite 巡检凭据与任务队列 | HTTP、MCP、data-agent |
| `relation-inspector-finish` | POST | `/api/inspections/finish` | 实例 | 本机同源 + 实例 ID、Bearer 巡检授权 | SQLite 巡检凭据与任务队列 | HTTP、MCP、data-agent |
| `relation-maintenance-queue` | GET | `/api/settings/relation-maintenance/queue` | 实例或指定项目 | 本机同源 | SQLite 关系维护设置与任务队列 | HTTP |
| `audit-relations` | POST | `/api/settings/relation-maintenance/audit` | 实例或指定项目 | 本机同源 | SQLite 关系维护设置与任务队列 | HTTP |
| `settings-directories` | GET | `/api/project-contexts/bindings` | 目录绑定 | 本机同源 | 绑定登记及 data-agent 项目记录 | HTTP |
| `settings-unbind` | POST | `/api/project-contexts/unbind` | 目录绑定 | 本机同源 | 绑定登记及 data-agent 项目记录 | HTTP |
| `global-recall` | GET | `/api/memories/search` | 全局或个人 | 本机同源 | 记忆目录、召回索引与检索历史 | HTTP、MCP |
| `overview-search` | GET | `/api/memories/search` | 空间或项目 | 本机同源 | 业务记忆、召回索引与检索历史 | HTTP、MCP |
| `search` | GET | `/api/memories/search` | 项目上下文 | 本机同源 | 业务记忆、召回索引与检索历史 | HTTP、MCP、data-agent |
| `ordinary-recall` | GET | `/api/memories/ordinary/search` | 普通记忆库 | 本机同源，仅兼容普通记忆库（SQLite 返回 404） | 普通引擎与检索历史 | HTTP |
| `profile` | GET | `/api/project-contexts/profile` | 项目或其目录上下文 | 本机同源 | 项目画像与适用范围 | HTTP、data-agent |
| `set-project-profile` | POST | `/api/project-contexts/profile` | 项目或其目录上下文 | 本机同源 | 项目画像与适用范围 | HTTP |
| `applicable-profile-scopes` | GET | `/api/project-contexts/applicable-profile-scopes` | 项目或其目录上下文 | 本机同源 | 项目画像与适用范围 | HTTP |
| `create-authored-profile` | POST | `/api/profiles` | 指定画像或层级 | 本机同源 | 画像正文、修订及适用范围 | HTTP |
| `update-authored-profile` | POST | `/api/profiles/:profile_id` | 指定画像或层级 | 本机同源 | 画像正文、修订及适用范围 | HTTP |
| `authored-profile-revisions` | GET | `/api/profiles/:profile_id/revisions` | 指定画像或层级 | 本机同源 | 画像正文、修订及适用范围 | HTTP |
| `applicable-profiles` | GET | `/api/profiles/applicable` | 指定画像或层级 | 本机同源 | 画像正文、修订及适用范围 | HTTP、MCP、data-agent |
| `workspace-profile` | GET | `/api/workspaces/:workspace_id/profile` | 空间 | 本机同源 | 空间画像与适用范围 | HTTP |
| `set-workspace-profile` | POST | `/api/workspaces/:workspace_id/profile` | 空间 | 本机同源 | 空间画像与适用范围 | HTTP |
| `personal-profile` | GET | `/api/personal/profile` | 个人 | 本机同源 | 个人画像、修订及选择记录 | HTTP |
| `save-personal-profile` | POST | `/api/personal/profile` | 个人 | 本机同源 | 个人画像引擎 | HTTP、MCP |
| `create-managed-personal-profile` | POST | `/api/personal/profile/entries` | 个人 | 本机同源 | 个人画像、修订及选择记录 | HTTP |
| `personal-profile-revisions` | GET | `/api/personal/profile/:profile_id/revisions` | 个人 | 本机同源 | 个人画像、修订及选择记录 | HTTP |
| `revise-personal-profile` | POST | `/api/personal/profile/:profile_id/revisions` | 个人 | 本机同源 | 个人画像、修订及选择记录 | HTTP |
| `set-personal-analysis-profile` | POST | `/api/personal/profile/analysis` | 个人 | 本机同源 | 个人画像、修订及选择记录 | HTTP |
| `overview-profile` | GET | `/api/memories/project-profile` | 项目或其目录上下文 | 本机同源 | 项目画像与适用范围 | HTTP |
| `source` | GET | `/api/project-contexts/memory-source` | 项目上下文 | 本机同源 | 项目记忆、来源与关联 | HTTP、data-agent |
| `graph` | GET | `/api/project-contexts/graph` | 项目上下文 | 本机同源 | 项目记忆、来源与关联 | HTTP |
| `policy` | GET | `/api/project-contexts/automatic-memory` | 项目上下文 | 本机同源 | 自动记忆策略及授权记录 | HTTP、data-agent |
| `authorize` | POST | `/api/project-contexts/automatic-memory/authorize` | 项目上下文 | 本机同源 | 自动记忆策略及授权记录 | HTTP、data-agent |
| `revoke` | POST | `/api/project-contexts/automatic-memory/revoke` | 项目上下文 | 本机同源 | 自动记忆策略及授权记录 | HTTP、data-agent |
| `candidates` | GET | `/api/project-contexts/candidates` | 项目上下文 | 本机同源 | 候选、审核及发布记录 | HTTP、data-agent |
| `history` | GET | `/api/project-contexts/memory-history` | 项目上下文 | 本机同源 | 候选、审核及发布记录 | HTTP、data-agent |
| `confirm` | POST | `/api/project-contexts/candidates/confirm` | 项目上下文 | 本机同源 | 候选、审核及发布记录 | HTTP、data-agent |
| `resolve-conflict` | POST | `/api/project-contexts/candidates/resolve-conflict` | 项目上下文 | 本机同源 | 候选、审核及发布记录 | HTTP |
| `relation-pair` | GET | `/api/project-contexts/relations/pair` | 项目上下文 | 本机同源 + 原生空间目录绑定 | SQLite 关系维护与 AI 任务 | HTTP、data-agent |
| `relation-advice` | POST | `/api/project-contexts/relations/advice` | 项目上下文 | 本机同源 + 原生空间目录绑定 | SQLite 关系维护与 AI 任务 | HTTP、data-agent |
| `relation-ai-status` | GET | `/api/project-contexts/relations/ai/status` | 项目上下文 | 本机同源 + 原生空间目录绑定 | SQLite 关系维护与 AI 任务 | HTTP、data-agent |
| `relation-ai-claim` | POST | `/api/project-contexts/relations/ai/claim` | 项目上下文 | 本机同源 + 原生空间目录绑定 | SQLite 关系维护与 AI 任务 | HTTP、data-agent |
| `relation-ai-finish` | POST | `/api/project-contexts/relations/ai/finish` | 项目上下文 | 本机同源 + 原生空间目录绑定 | SQLite 关系维护与 AI 任务 | HTTP、data-agent |
| `propose` | POST | `/api/project-contexts/candidates/propose` | 项目上下文 | 本机同源 | 候选、审核及发布记录 | HTTP、data-agent |
| `review` | POST | `/api/project-contexts/candidates/review` | 项目上下文 | 本机同源 | 候选、审核及发布记录 | HTTP、data-agent |
| `promote` | POST | `/api/project-contexts/candidates/publish` | 项目上下文 | 本机同源 | 候选、审核及发布记录 | HTTP、data-agent |
| `project-type` | POST | `/api/project-contexts/project-type` | 项目上下文 | 本机同源 | 项目记忆、来源与关联 | HTTP、data-agent |
| `link` | POST | `/api/project-contexts/project-links` | 项目上下文 | 本机同源 | 项目记忆、来源与关联 | HTTP、data-agent |
| `capture` | POST | `/api/workspaces/:workspace_id/projects/:project_id/captures` | 项目上下文 | 本机同源 + 绑定核验与 data-agent 交付证据 | data-agent 交付证据、归档及候选 | HTTP、data-agent |
| `import-project-knowledge` | POST | `/api/workspaces/:workspace_id/projects/:project_id/imports` | 项目 | 本机同源 | 业务记忆和原件归档 | HTTP |
| `save-personal-memory` | POST | `/api/personal/memories` | 个人 | 本机同源 | 个人知识及原件归档 | HTTP、MCP |
| `submit-project-note` | POST | `/api/workspaces/:workspace_id/projects/:project_id/memory-candidates` | 项目上下文 | 本机同源 | 候选、审核及发布记录 | HTTP、MCP |
| `enqueue-profile-recommendations` | POST | `/api/profile-recommendations/queue` | 指定候选 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | SQLite 画像推荐队列 | HTTP |
| `review-profile-recommendation` | POST | `/api/profile-recommendations/:id/decision` | 指定候选 | 本机网页同源（须带 Origin 与 Sec-Fetch-Site） | SQLite 画像推荐队列 | HTTP |
| `memory-review-queue` | GET | `/api/memory-reviews` | 可见审核记录 | 本机同源 | 审核队列、来源及审核决定 | HTTP |
| `memory-review-source` | GET | `/api/memory-reviews/source` | 可见审核记录 | 本机同源 | 审核队列、来源及审核决定 | HTTP |
| `memory-review-decision` | POST | `/api/memory-reviews/:id/decisions` | 可见审核记录 | 本机同源 | 审核队列、来源及审核决定 | HTTP |
| `workspace-candidates` | GET | `/api/workspaces/:workspace_id/memory-candidates` | 空间 | 本机同源 | 空间候选、来源、审核及发布记录 | HTTP |
| `import-workspace-candidate` | POST | `/api/workspaces/:workspace_id/memory-candidates` | 空间 | 本机同源 | 空间候选、来源、审核及发布记录 | HTTP |
| `workspace-candidate-source` | GET | `/api/workspaces/:workspace_id/memory-candidates/:id/source` | 空间 | 本机同源 | 空间候选、来源、审核及发布记录 | HTTP |
| `review-workspace-candidate` | POST | `/api/workspaces/:workspace_id/memory-candidates/:id/reviews` | 空间 | 本机同源 | 空间候选、来源、审核及发布记录 | HTTP |
| `publish-workspace-candidate` | POST | `/api/workspaces/:workspace_id/memory-candidates/:id/publish` | 空间 | 本机同源 | 空间候选、来源、审核及发布记录 | HTTP |
| `archive-file` | GET | `/api/sources/files` | 可见归档 | 本机同源 + 归档可见性 | 归档元数据和原件文件 | HTTP |
| `catalog` | GET | `/api/memories` | 可见记忆 | 本机同源 | 记忆目录、正文、修订及星图 | HTTP、MCP |
| `memory-updates` | GET | `/api/memories/updates` | 可见记忆 | 本机同源 | 记忆目录、正文、修订及星图 | HTTP |
| `catalog-source` | GET | `/api/memories/source` | 可见记忆 | 本机同源 | 记忆目录、正文、修订及星图 | HTTP、MCP |
| `memory-revisions` | GET | `/api/memories/revisions` | 可见记忆 | 本机同源 | 记忆目录、正文、修订及星图 | HTTP |
| `memory-relations` | GET | `/api/memories/relations` | 可见记忆对 | 本机同源 | 记忆关系和关系说明 | HTTP |
| `confirm-relation` | POST | `/api/memories/relations/confirm` | 可见记忆对 | 本机同源 | 记忆关系和关系说明 | HTTP |
| `relation-candidates` | GET | `/api/memories/relations/maintenance/candidates` | 维护候选 | 本机同源 | SQLite 关系维护队列 | HTTP、关系维护 CLI |
| `relation-candidate` | GET | `/api/memories/relations/maintenance/candidate` | 维护候选 | 本机同源 | SQLite 关系维护队列 | HTTP、关系维护 CLI |
| `review-relation-candidate` | POST | `/api/memories/relations/maintenance/review` | 维护候选 | 本机同源 | SQLite 关系维护队列 | HTTP、关系维护 CLI |
| `relation-reason` | POST | `/api/memories/relations/reason` | 可见记忆对 | 本机同源 | 记忆关系和关系说明 | HTTP |
| `diagram` | GET | `/api/memories/diagram` | 可见记忆 | 本机同源 | 记忆目录、正文、修订及星图 | HTTP |
| `diagram-personal-source` | GET | `/api/personal/memory-source` | 个人 | 本机同源 | 个人记忆来源 | HTTP |
| `search-history` | GET | `/api/search-history` | 实例 | 本机同源 | 检索历史、快照及重跑目标库 | HTTP |
| `search-history-entry` | GET | `/api/search-history/entry` | 实例 | 本机同源 | 检索历史、快照及重跑目标库 | HTTP |
| `search-history-remove` | POST | `/api/search-history/remove` | 实例 | 本机同源 | 检索历史、快照及重跑目标库 | HTTP |
| `search-history-clear` | POST | `/api/search-history/clear` | 实例 | 本机同源 + confirm=true | 检索历史、快照及重跑目标库 | HTTP |
| `search-history-rerun` | POST | `/api/search-history/rerun` | 实例 | 本机同源 | 检索历史、快照及重跑目标库 | HTTP |
| `recent-hit-queries` | GET | `/api/search-history/recent-hits` | 实例 | 本机同源 | 检索历史、快照及重跑目标库 | HTTP |
| `recall-queries` | GET | `/api/search-history/suggestions` | 实例 | 本机同源 | 检索历史、快照及重跑目标库 | HTTP |
| `homepage-summary` | GET | `/api/home/summary` | 实例 | 本机同源 | 空间目录与首页汇总 | HTTP |
| `homepage-recall` | GET | `/api/home/latest-search` | 实例 | 本机同源 | 检索历史、快照及重跑目标库 | HTTP |

## 服务直接处理的路径

个人画像 POST 先经过业务路由的本机来源检查，再交给引擎处理。服务级 OPTIONS 预检单独处理。

| 路径 | 方法 | 范围 | 访问条件 | 存储或服务 | 调用方 |
| --- | --- | --- | --- | --- | --- |
| `/` | GET | 页面资源 | 服务监听范围 | 面板 HTML 与图标文件 | HTTP |
| `/index.html` | GET | 页面资源 | 服务监听范围 | 面板 HTML 与图标文件 | HTTP |
| `/icon.svg` | GET | 页面资源 | 服务监听范围 | 面板 HTML 与图标文件 | HTTP |
| `/healthz` | GET | 实例 | 服务监听范围 | 进程与引擎状态 | HTTP、DSH 插件 |
| `/version` | GET | 实例 | 服务监听范围 | 进程与引擎状态 | HTTP |
| `/state` | GET | 实例 | 服务监听范围 | 进程与引擎状态 | HTTP |
| `/engine-status` | GET | 实例 | 服务监听范围 | 进程与引擎状态 | HTTP |
| `/events` | GET | 实例 | 服务监听范围 | 进程与引擎状态 | HTTP |
| `/api/engine/recall` | GET | 实例 | 服务监听范围 | 本地引擎、可选 Hindsight 与检索历史 | HTTP |
| `/queries` | GET | 实例 | 服务监听范围 | 进程内近期查询与内置建议 | HTTP |
| `/worker-settings` | GET | 实例 | 服务监听范围 | worker-window.json 与本机调度 | HTTP |
| `/worker-settings` | POST | 实例 | 服务监听范围 | worker-window.json 与本机调度 | HTTP |
| `/worker-status` | GET | 实例 | 服务监听范围 | 本机调度与 Hindsight 任务状态 | HTTP |
| `/quota-status` | GET | 实例 | 服务监听范围 | cost-guard.state.json | HTTP |
| `/api/personal/profile` | POST | 个人 | 本机同源、个人画像范围 | 个人画像引擎 | HTTP、MCP |
| `/compact` | POST | 本地引擎 | 服务监听范围 | 引擎记忆库 | HTTP |
| `/hindsight-probe` | GET | 实例 | 服务监听范围 | Hindsight 探测（凭据仅用于本次请求） | HTTP |
| `/hindsight-probe` | POST | 实例 | 服务监听范围，核验已提供的 Origin | Hindsight 探测（凭据仅用于本次请求） | HTTP |
| `/connection-settings` | GET | 实例 | 服务监听范围 | 连接配置与凭据存储 | HTTP |
| `/connection-settings` | POST | 实例 | 服务监听范围，核验已提供的 Origin | 连接配置与凭据存储 | HTTP |
| `/observe` | POST | 本地引擎 | 普通引擎模式 | 引擎记忆库 | HTTP |
| `/consolidate` | POST | 本地引擎 | 普通引擎模式 | 引擎记忆库 | HTTP |
