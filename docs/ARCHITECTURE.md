# 星域工程架构

基准为主分支 `5c9eb03`。本文串联入口、业务模块、数据和后台任务。 [浏览器图解](architecture-source.html) · [完整目录与文件清单](FILE-TREE.md)

## 从入口到存储

```mermaid
flowchart LR
    WEB["网页 · 首页、总览、设置、画像、审核"] --> HTTP["HTTP 服务"]
    STDIO["本机 MCP · nebula mcp"] --> HTTP
    REMOTE["远程 MCP · /mcp"] --> AUTH["远程连接与授权"]
    AGENT["data-agent / API 调用方"] --> HTTP
    AGENT -->|本机目录登记| CLI["nebula project"]
    AUTH --> HTTP
    CLI --> PROJECT["项目与绑定"]
    HTTP -->|限定可见范围与权限| RECALL["四路召回与适用画像"]
    HTTP -->|按来源、权限与项目设置| WRITE["入库比对、收录与审核"]
    HTTP --> SOURCE["记忆详情与原件下载"]
    PROJECT --> DB[("正式 SQLite")]
    RECALL --> DB
    RECALL -->|启用 AI Wiki 时按需搜证| WIKI["Wiki 主题与来源"]
    WIKI --> DB
    WRITE --> DB
    SOURCE --> DB
    SOURCE --> FILES["sources/ 原件"]
    WRITE --> FILES
    DB -->|变更与计划任务| INSPECT["规则巡检 / AI 待办 / Wiki 巡检"]
    INSPECT -->|建议进入审核| WRITE
    DB --> BACKUP["一致性快照与知识导出"]
    FILES --> BACKUP
```

`bin/nebula.mjs` 根据命令加载对应模块。`serve` 进入 `lib/runtime/server-cli.mjs`，由模式监督进程启动 `lib/runtime/server.mjs`。`mcp` 进入 `lib/mcp/stdio.mjs`。`project` 进入 `lib/projects/project-cli.mjs`，通过 `lib/project-memory.mjs` 执行本机项目操作。网页默认从 `http://127.0.0.1:8898` 访问。远程 MCP 使用 `/mcp` 并走 OAuth，团队业务请求按各自授权访问。DSH 插件由 `lib/plugin/` 接入宿主，可复用本机星域服务。 [API 架构](API.md) · [远程 MCP 授权](远程MCP授权.md) · [工程交付入口](../CONTRIBUTING.md#交付入口)

## 目录职责

| 位置 | 职责 |
| --- | --- |
| `bin/`、`lib/runtime/` | 统一命令入口、HTTP 服务、进程监督、模式切换和运行时路由 |
| `panel.html`、`web/`、`lib/presentation/` | 首页模板、各页面及共用组件、首页摘要与星图数据 |
| `lib/mcp/`、`lib/plugin/`、`lib/owner/`、`lib/team/` | 本机 MCP、DSH 插件、本人连接、远程 MCP 和团队授权 |
| `lib/projects/`、`lib/delivery/` | 空间与项目、目录绑定、原生记忆、交付证据与收录回执 |
| `lib/recall/`、`lib/profiles/`、`lib/wiki/` | 按范围检索、四路依据与历史、适用画像、Wiki 主题与证据核对 |
| `lib/relations/`、`lib/inspection/`、`lib/reviews/` | 记忆关系、规则与 AI 巡检、租约、升级建议、审核和修订 |
| `lib/storage/`、`lib/backup/` | 记忆记录、归档原件、备份导出、快照校验和恢复 |
| `lib/engines/`、`memory/` | 本地记忆引擎、Hindsight 设置及运行痕迹 |
| `lib/` 根目录 | 项目记忆服务、业务 HTTP 路由、SQLite 访问与表结构、数据路径等共用入口 |
| `.githooks/`、`.github/`、`scripts/` | 本机提交检查、GitHub 工作流、工具与验收脚本 |
| `tests/`、`evals/` | 回归测试、接入契约、浏览器验收、召回评测和基准 |
| `docs/`、`assets/`、`shared/` | 使用与工程说明、仓库图文资源、共享模块 |

## 核心链路

- **检索。** 从 `lib/project-memory-http.mjs` 进入业务 HTTP，按全局、个人、空间、项目或绑定目录范围筛选。词法、时间、关系扩散和画像组成四路召回。data-agent 开始正式分析时还会单独加载适用画像。启用 AI Wiki 时，可从主题和子主题定位来源，再复核版本、权限和引文。 [召回与 Wiki 搜证规则](ai-workflow.md#2-四路召回与-wiki-辅助检索)
- **入库。** 先对候选按概念标识精确查找，再按业务词补查相似口径。符合项目自动收录、交付证据和授权条件的候选可发布。冲突进入审核，由有权审核的人决定并存、替代或驳回。交付回执、记忆修订和原件可以分别追溯。 [收录与判断规则](ai-workflow.md#1-提交比对与收录)
- **巡检。** 规则筛选与 AI 执行各有开关。关系复核、画像推荐和记忆升级使用巡检待办。内置执行器和已授权的外部 Agent 按支持的任务类型领取。需要确认的建议进入审核。Wiki 巡检从受影响范围领取待办，回到来源核验主题归类和引用。 [巡检流程与规则](ai-workflow.md#五巡检具体查什么)
- **存储与恢复。** 默认数据根为 `~/.nebula-memory-data`，可通过 `NEBULA_SPACES_DIR` 设置。`nebula.sqlite3` 保存正文、画像、项目绑定、关系、检索历史和审核数据，`sources/` 保存归档原件。知识分支导出用于查看变更，备份分支保存可恢复快照。 [SQLite 与迁移](sqlite-memory.md) · [备份与恢复](../README.md#git-备份与恢复)
