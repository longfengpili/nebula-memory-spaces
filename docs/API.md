# 星域 API 架构

星域通过本机 HTTP 服务统一提供记忆检索、画像读取、资料入库和来源回查。默认地址为 `http://127.0.0.1:8898`，业务路由统一使用 `/api`。

[完整 HTTP 契约索引](http-contract-index.md)按方法列出业务操作与运行时路径、作用范围、访问条件、存储和调用方。

![记忆星域 API 架构总览](api-architecture.png)

[交互式 API 图解](api-architecture.html)逐项说明 HTTP 接口与 MCP 工具。下载 HTML 后可在浏览器中离线按分组和关键词查找。

```mermaid
flowchart TB
    Web["星域网页 · 总览、设置和审核"] --> HTTP
    MCP["AI 助手 · MCP stdio"] --> Bridge["mcp-server.mjs"]
    Bridge --> HTTP
    Agent["data-agent · 分析流程"] --> Client["nebula_memory.py"]
    Client --> HTTP
    Script["导入脚本 · Python / PowerShell"] --> HTTP
    HTTP["星域本机 HTTP · /api"] --> Search["关键词检索与四路召回"]
    HTTP --> Profile["个人、空间、项目画像"]
    HTTP --> Write["记忆入库与候选审核"]
    HTTP --> Read["正文、原件、星图和检索历史"]
    Agent -. "首次绑定 · 本地 CLI" .-> Binding["空间、项目和业务目录绑定"]
    Binding --> HTTP
    Search --> Data["星域本机记忆数据"]
    Profile --> Data
    Write --> Data
    Read --> Data
```

## 搜索与画像读取

关键词使用 `GET /api/memories/search`。请求包含 `query` 和 `scope`，按范围附上对应的 ID。

| scope | 范围 | 需要的 ID |
| --- | --- | --- |
| `global` | 全部可见记忆 | 无 |
| `personal` | 个人知识 | 无 |
| `workspace` | 一个空间 | `workspace_id` |
| `project` | 一个项目，可跨其已绑定上下文 | `workspace_id`、`project_id` |
| `context` | 一个已绑定的业务目录上下文 | `workspace_id`、`project_id`、`context_id` |

在四路模式下，检索响应包含词法、时间、关系、画像的明细。命中的记忆可以带 `profile_kind` 标记。正式分析的画像背景通过独立接口获取，搜索的 `top_k` 只限制关键词命中数量。

SQLite 模式下可传 ISO 8601 时间参数 `updated_after`。它限制正式更新时间，候选仍按四路规则排序。全库、个人、空间和项目的更新时间浏览用 `GET /api/memories/updates`，按更新时间倒序返回 `hits`。参数为范围 ID、可选 `updated_after` 和 `limit`，默认 10 条。分类字段 `owner_level` 与 `entry_type` 分别表达归属和条目类型。上图是重构前的接口快照。

| 读取内容 | 接口与范围 |
| --- | --- |
| 个人画像 | `GET /api/personal/profile`。默认返回「用于正式分析」且有效的条目。传 `manage=true` 可查看可管理条目 |
| 空间画像 | `GET /api/workspaces/{workspace_id}/profile`。可选 `project_id`，按项目筛选适用条目 |
| 项目画像 | `GET /api/project-contexts/profile`。传入空间和项目 ID，可选上下文 ID |
| 网页项目画像总览 | `GET /api/memories/project-profile`。可按空间和项目查看 |
| 新增独立画像 | `POST /api/profiles`。传 `layer`、标题 `title`、正文 `text` 和启用状态 `enabled`。 |
| 编辑、启停独立画像 | `POST /api/profiles/{profile_id}`，带当前 `expected_revision`。修订用 `GET /api/profiles/{profile_id}/revisions` 查询。 |
| 适用画像 | `GET /api/profiles/applicable`。必传 `scope`，可用 `layer` 只读取一层。项目范围可只传空间和项目，也可附目录上下文。 |

正式分析加载全部适用且有效的画像。个人画像须开启「用于正式分析」。不同定义的同概念业务画像通过 `conflicts` 返回，并附双方来源，待当前任务确认采用方式。

## 写入、配置与审核

| 操作 | 接口 |
| --- | --- |
| 写入个人知识 | `POST /api/personal/memories`，可附一份 PDF 原件 |
| 写入个人画像 | `POST /api/personal/profile`，传 `scope=personal_profile` |
| 配置个人画像参与正式分析 | `POST /api/personal/profile/analysis` |
| 配置空间画像 | `POST /api/workspaces/{workspace_id}/profile`，从已发布的空间记忆选取 |
| 配置项目画像 | `POST /api/project-contexts/profile`，从已确认的项目记忆选取，可选目录范围 |
| 导入已确认的项目资料 | `POST /api/workspaces/{workspace_id}/projects/{project_id}/imports`，支持未绑定目录的项目 |
| 收录分析交付 | `POST /api/workspaces/{workspace_id}/projects/{project_id}/captures`，核对绑定、授权和交付证据 |
| 提交项目记忆候选 | `POST /api/workspaces/{workspace_id}/projects/{project_id}/memory-candidates` |
| 查询或提交空间记忆候选 | `GET /api/workspaces/{workspace_id}/memory-candidates`、`POST /api/workspaces/{workspace_id}/memory-candidates` |
| 网页审核空间记忆候选 | `POST /api/memory-reviews/{id}/decisions` |
| API 审核空间记忆候选 | `POST /api/workspaces/{workspace_id}/memory-candidates/{id}/reviews`、`POST /api/project-contexts/candidates/review` |
| 发布历史上审核通过的空间候选 | `POST /api/workspaces/{workspace_id}/memory-candidates/{id}/publish` |

空间候选提交通过结论即发布，提交不通过结论须填写原因，候选移出待处理队列并归入「审核未通过」。服务端记录审核途径、结论和时间。各接口的请求字段和资料归档约定见[项目记忆与 HTTP 使用指南](project-memory-spaces.md#http-接口)。

## 画像推荐与 AI 巡检

| 操作 | HTTP 接口 | 调用约定 |
| --- | --- | --- |
| 发起推荐 | `POST /api/profile-recommendations/queue` | 网页提交 `scope=personal/workspace/project`。空间和项目补齐相应 ID，项目无需绑定目录。 |
| 查看画像推荐 | `GET /api/memory-reviews?kind=profile` | 支持空间、项目和审核状态筛选。 |
| 审核画像推荐 | `POST /api/profile-recommendations/{id}/decision` | 网页按条目层级提交 `decision=PASS/FAIL`。通过后启用为对应层级画像。 |
| 查看巡检队列 | `GET /api/inspections/status` | 使用实例标识及巡检授权。 |
| 领取巡检任务 | `POST /api/inspections/claim` | `capabilities` 声明可处理的任务类型。 |
| 回传巡检结果 | `POST /api/inspections/finish` | 带 `id`、`lease` 及 `result`，或请求重试。画像建议用 `reason` 和原文 `quote`。 |

`GET /api/profiles/applicable` 的 `scope` 可选个人、空间或项目（`personal`、`workspace`、`project`）。空间需 `workspace_id`，可用 `project_id` 筛选适用规则。项目需 `workspace_id` 和 `project_id`。加 `context_id` 时核验绑定并加载该目录画像。HTTP、MCP 和 data-agent 使用同一入口。巡检的认证、任务类型和返回契约见[记忆巡检](relation-maintenance.md)。

## 来源、目录与运行入口

| 用途 | 入口 |
| --- | --- |
| 记忆目录及正文 | `GET /api/memories`、`GET /api/memories/source` |
| 记忆修订 | `GET /api/memories/revisions?id=...` 返回修订列表。附加列表中的 `entry`、`track`、`version` 读取该版全文和可比较的上一版。替代历史以当前可见条目为入口。 |
| 已绑定项目的记忆来源 | `GET /api/project-contexts/memory-source` |
| 下载原件 | `GET /api/sources/files`。常用参数为归档 `id` 和文件序号 `file` |
| 星图与记忆关系 | `GET /api/memories/diagram`、`GET /api/memories/relations` |
| 空间、项目和目录绑定 | `GET /api/workspaces`、`GET /api/workspaces/{workspace_id}/projects`、`GET /api/workspaces/{workspace_id}/project-bindings` |
| 检索历史及重跑 | `GET /api/search-history`、`POST /api/search-history/rerun` |
| 全局记忆行为 | `GET /api/settings/memory-behavior`、`POST /api/settings/memory-behavior` |
| 服务探测、运行状态、实时事件 | `GET /healthz`、`GET /state`、`GET /events` |

## 调用方的区别

- **网页**直接调用 HTTP。普通关键词检索默认按全局、空间或项目范围，设置页另有画像配置和目录管理。
- **MCP**通过 stdio 接入。`search_memories` 返回便于助手阅读的结果，`search_project_memories` 返回已绑定上下文的结构化结果。`get_profiles` 按个人、空间或项目范围读取适用画像，`submit_memory` 提交记忆，`stats` 返回目录统计。详见 [MCP 接入说明](MCP.md)。
- **data-agent**读写通过本机 HTTP。首次绑定由 data-agent 调用星域 CLI `scripts/project-memory.mjs register`。正式任务首次检索前自动加载三类画像并保存快照。普通业务检索使用绑定文件确定 `context` 范围。
- **导入脚本**直接指定归属空间和项目，或写入个人知识，可按任务需要使用资料导入接口。

完整路由以[路由定义](../lib/memory-http-routes.mjs)和[服务入口](../server.js)为准。
