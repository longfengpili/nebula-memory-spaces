# 星域 API 架构

星域通过本机 HTTP 服务统一提供记忆检索、画像读取、资料入库和来源回查。默认地址为 `http://127.0.0.1:8898`，业务路由统一使用 `/api`。

[完整 HTTP 契约索引](http-contract-index.md)按方法列出业务操作与运行时路径、作用范围、访问条件、存储和调用方。

![记忆星域 API 架构总览](api-architecture.png)

[交互式 API 图解](api-architecture.html)逐项说明 HTTP 接口与 MCP 工具。下载 HTML 后可在浏览器中离线按分组和关键词查找。

```mermaid
flowchart TB
    Web["星域网页 · 总览、设置和审核"] --> HTTP
    MCP["AI 助手 · MCP stdio"] --> Bridge["nebula mcp"]
    Bridge --> HTTP
    Agent["data-agent · 分析流程"] --> Client["python -m data_agent memory"]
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

共享实例的成员入口、认证方式与权限见[团队接入与授权](团队接入.md)。已认领实例的网页管理接口需要管理员会话。本机本人脚本可从星域工程调用业务接口，例如：

```js
import { teamApiRequest } from './lib/team-client.mjs'

const identity = await teamApiRequest('identity')
console.log(identity)
```

远程本人和团队成员应使用各自的客户端连接访问 `/api/team/` 业务接口。

## 搜索与画像读取

关键词使用 `GET /api/memories/search`。请求包含 `query` 和 `scope`，按范围附上对应的 ID。

入库比对也使用该接口，传 `purpose=capture-check`、`scope=context` 和绑定的空间、项目、目录 ID。结果限于该项目可见的现行记忆及适用的空间口径。传 `concept_key` 做精确查询，每页最多 30 条，传回 `next_cursor` 时用 `cursor` 续查；传 `query` 和 `top_k` 则按相关性取结果。两种参数择一。响应含 `scope`、`purpose` 和 `hits`，每条有稳定 ID、正文、适用范围、层级、版本及比对指纹。查询不写普通检索历史。

| scope | 范围 | 需要的 ID |
| --- | --- | --- |
| `global` | 全部可见记忆 | 无 |
| `personal` | 个人知识 | 无 |
| `workspace` | 一个空间 | `workspace_id` |
| `project` | 一个项目，可跨其已绑定上下文 | `workspace_id`、`project_id` |
| `context` | 一个已绑定的业务目录上下文 | `workspace_id`、`project_id`、`context_id` |

在四路模式下，检索响应包含词法、时间、关系、画像的明细。命中的记忆可以带 `profile_kind` 标记。正式分析的画像背景通过独立接口获取，搜索的 `top_k` 只限制关键词命中数量。

记忆总览先展示四路结果。已启用 AI Wiki 的项目搜索可返回 `evidence_request`，同源页面使用其中的 `id` 和 `token` 调用 `POST /api/search-history/{id}/evidence`，获得与本机 data-agent 共用流程生成的 `evidence`。该流程最多读取三篇原文，结果附在原检索历史中。历史 Wiki 核对始终校验访问范围。指定版本时核对版本，指定业务时点时核对生效期，两项均指定时同时核对。符合条件的已替代条目也可进入核对。最近收录或按更新时间筛选的搜索只走四路召回。全库搜索可从已启用 Wiki 的项目命中进入项目核对。

项目已启用 Wiki 时，记忆总览可在四路检索后点击「核对原文」，包含零命中的检索。网页自动核对由 Wiki 设置控制。data-agent 经本机所有者连接访问目录范围时，可使用 `evidence_mode=verify` 明确请求核对（旧 `evidence_pilot=1` 同样有效），用 `evidence_mode=off` 明确关闭。核对沿用范围、版本和模型授权，最多回读三篇原文。

同源管理网页可通过 `GET /api/memories/{id}/merge-candidates` 查询同范围等价记忆，向同一路径 `POST` 提交 `source_id` 进入审核。审核通过前原有条目均可检索。确认将旧条目标记为保留条目的前身，并保留旧修订、归档和证据引用。启用画像、已有关系或正式来源仍依赖旧条目时，需要先调整引用。

可选 `response_mode=compact` 将检索响应限制在 12 KiB 以内，保留命中标识和与来源版本绑定的完整引文。预算不足时标记 `truncated`，缺少完整引证时证据状态为 `incomplete`。默认全量响应适用于需要四路明细及检索历史的调用。

原生空间、项目和目录检索支持同时传 `as_of=2026-06-02` 和 `known_at=2026-07-02T04:00:00Z`。业务生效日筛适用区间，截至已知时间选当时已登记的修订。补录口径只能从记录时间开始可见。历史命中附原修订标识，记忆总览和 Wiki 证据从该修订打开。历史上缺少明确时间的来源会被计入 `known_time_unverified`。历史关系只扩散指定时点有效且两端当前可读的边。当前画像和手动权重用于现行检索。MCP 的 `search_memories` 接受同名参数。

个人范围支持 `known_at`。原件按归档日期可见，知识正文按对应发布版本可见，后补摘要按其修订时间可见。成员回读旧原件仍须具有当前来源授权。

本地数据副本可用 `node scripts/backfill-recall-history.mjs --copy-directory "<副本目录>"` 预检。加 `--apply` 后才登记可核验的记录时间。记忆须有对应的正式发布版本、回执和能校验指纹的审批原件。现存关系只能按已记录的确认时间补登。

SQLite 模式下可传 ISO 8601 时间参数 `updated_after`。它限制正式更新时间，候选仍按四路规则排序。全库、个人、空间和项目的更新时间浏览用 `GET /api/memories/updates`，按更新时间倒序返回 `hits`。参数为范围 ID、可选 `updated_after` 和 `limit`，默认 10 条。分类字段 `owner_level` 与 `entry_type` 分别表达归属和条目类型。

Wiki 单范围巡检接口 `GET /api/settings/ai-directories/inspections` 的 `topic_reviews` 返回新增归类、移位、合并、拆分和关联建议与引文依据。管理员通过同源 `POST` 向同一接口传 `review_id` 与 `decision`（`accept` 或 `reject`），多个归类选项时可传 `target_topic`。采纳前重新核对来源版本和当前主题。相同证据的驳回建议沿用原处理记录。

| 读取内容 | 接口与范围 |
| --- | --- |
| 管理画像 | `GET /api/profiles?scope=personal/workspace/project`。空间层传 `workspace_id`，项目层另传 `project_id`，可选 `context_id`。`items` 是已启用条目，`entries` 包含可管理的画像与来源，条目的 `layer` 表示归属层级。 |
| 创建文本画像 | `POST /api/profiles`。传 `layer`、`source_type=text`、`title`、`text`，可传 `enabled`，默认停用。 |
| 选用来源记忆 | `POST /api/profiles`。传 `layer`、`source_type=memory`、适用范围、`source_id`、来源的 `source.revision` 作为 `expected_revision` 及 `confirmation_ref`。 |
| 更新与修订 | `PATCH /api/profiles/{profile_id}`。传当前条目的 `revision` 作为 `expected_revision`。可编辑文本画像或启停选用，版本冲突返回 409。`GET /api/profiles/{profile_id}/revisions` 按从新到旧返回修订。 |
| 查看可用范围及项目汇总 | `GET /api/profiles/scopes`、`GET /api/profiles/overview`。 |
| 适用画像 | `GET /api/profiles/applicable`。必传 `scope`，可用 `layer` 只读取一层。项目范围可只传空间和项目，也可附目录上下文。 |

画像列表、适用画像和修订列表附带可读的 `revision_number`，当前修订可附 `revision_at`。引用画像的自身编号记录选用状态，来源编号在 `source.revision_number`，选用时确认的来源编号在历史快照中。`revision` 和 `expected_revision` 继续用原指纹处理并发编辑。旧记录缺少可核验的版号时省略对应字段。

正式分析加载全部适用且有效的画像。个人画像须开启「用于正式分析」。不同定义的同概念业务画像通过 `conflicts` 返回，并附双方来源，待当前任务确认采用方式。

## 写入、配置与审核

| 操作 | 接口 |
| --- | --- |
| 比对入库候选 | `POST /api/memories/comparisons`，支持个人或已授权的项目上下文 |
| 写入个人知识 | `POST /api/memories`，必传 `scope=personal`，可附一份 PDF 原件 |
| 导入已确认的项目资料 | `POST /api/workspaces/{workspace_id}/projects/{project_id}/imports`，支持未绑定目录的项目 |
| 收录分析交付 | `POST /api/workspaces/{workspace_id}/projects/{project_id}/captures`，核对绑定、授权和交付证据 |
| 提交项目记忆候选 | `POST /api/workspaces/{workspace_id}/projects/{project_id}/memory-candidates` |
| 查询或提交空间记忆候选 | `GET /api/workspaces/{workspace_id}/memory-candidates`、`POST /api/workspaces/{workspace_id}/memory-candidates` |
| 查询审核队列 | `GET /api/reviews`，支持类型、状态、空间、项目和目录筛选。可用 `offset`、`limit` 分页并读取 `total`。Wiki 主题调整（`kind=wiki`）和描述增强（`kind=description`）由同源管理员网页读取 |
| 读取审核详情或来源 | `GET /api/reviews/{review_id}`、`GET /api/reviews/{review_id}/source` |
| 提交审核决定 | `POST /api/reviews/{review_id}/decisions`，使用队列返回的带类型编号和 `allowed_actions` 中的决定 |
| API 审核空间记忆候选 | `POST /api/workspaces/{workspace_id}/memory-candidates/{id}/reviews`、`POST /api/workspaces/{workspace_id}/projects/{project_id}/bindings/{context_id}/candidates/{id}/reviews` |
| 发布历史上审核通过的空间候选 | `POST /api/workspaces/{workspace_id}/memory-candidates/{id}/publish` |

入库比对返回 `comparison`（写入回执）或同结构的顶层结果（单独比对）。`status` 为 `reuse`、`new`、`conflict` 或 `confirmation_pending`，`mode` 为 `rules` 或 `ai`。结果包含依据、命中条目和修订标识，AI 建议还带两段正文引文。匹配从项目和适用空间查找同一 `concept_key` 的全部条目，再按字段、计算规则和同义词补查。个人查询只读个人知识。

比对请求通用字段为 `scope`、`definition` 和可选的 `use_ai`。个人须提供 `title`。项目须提供 `workspace_id`、`project_id`、`context_id`、`concept_key` 和 `applicability`。项目可传 `terms`，键为 `fields`、`rules`、`aliases`。此接口不写入记忆。已绑定的 data-agent 可以从原精确比对响应的 `ai_capture` 字段发现该开关。

MCP 的 `submit_memory` 和 HTTP 写入共用同一套比对。等价口径返回已有记忆。`POST /api/memories` 可在用户确认按新条目保存后重提同一候选，将回执的 `comparison.fingerprint` 填入 `confirm_comparison`。匹配版本变化后需重新确认。项目候选继续走记忆审核。AI 入库比对默认关闭，沿用模型发送范围及共享每日预算，失败时回退本地规则。

星域模型通过以下本机网页接口配置。保存和执行均校验网页同源。设置响应的 `model_configured` 表示已保存可用于启用功能的配置，`has_key` 表示本机密钥是否存在。模型连接另通过探测接口检查。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/settings/inspections/model`、`PATCH /api/settings/inspections/model` | 查看或修改模型地址、凭据、发送范围、任务开关、入库比对开关（`capture_comparison`）、存量策略和预算 |
| `POST /api/inspections/model/probes` | 用固定文本检查已保存的连接 |
| `GET /api/inspections/model/runs` | 最近执行结果、分类待领取数、额度和暂停原因 |
| `POST /api/inspections/model/runs` | 传 `{}` 执行下一项；传 `retry_job_id` 重新排队一项已失败的内置任务 |

模型设置追加 `?features=true` 可查看 `features` 中每项的 `enabled`、`effective`、`reason`。可传 `layer=personal` 或 `workspace_id` 与可选的 `project_id` 查询授权状态。修改 `policy` 时只传要调整的字段。全局字段为 `pause_all`、`background`、`reserve` 和按功能键分配的 `limits`。描述使用 `enhance`、`enhance_limit`、`enhance_memory`、`enhance_profiles`、`enhance_archives`、`enhance_backlog` 和 `enhance_feedback`。运行记录使用 `source=description` 筛选，`usage` 分开累计手动提取和后台增强。

同源管理页通过 `GET /api/settings/recall?description_view=summary|list|detail|enhancements` 读取描述进度、列表、单条历史或审核队列。详情用 `descriptor_id` 指定列表返回的标识。通过 `PATCH /api/settings/recall` 传 `description_edit` 或 `description_decision`。编辑需要 `id`、`revision`、`fingerprint`、`payload` 和可选的 `lock`、`unlock` 字段名数组。审核需要服务端返回的 `revision` 和布尔值 `approve`。已分流条目的 `review.applied` 列出已生效的自动建议，`review.review.suggestions` 只含待审核部分。未分流的旧条目没有 `applied`，按原整组审核。分流产生新修订后请刷新并使用最新 `revision`。来源修订或权限变化可能使旧建议失效。用户身份取自管理员会话。外部客户端不新增审核权限。

记忆升级使用审核类型 `promotion`。项目升空间、空间升个人分别对应 `promote_workspace`、`promote_personal`。网页审核通过前均为候选；个人发布还需要 `portable: true`。未绑定目录的原生项目也可参与。参见[记忆巡检说明](relation-maintenance.md)。

空间候选提交通过结论即发布，提交不通过结论须填写原因，候选移出待处理队列并归入「审核未通过」。服务端记录审核途径、结论和时间。各接口的请求字段和资料归档约定见[项目记忆与 HTTP 使用指南](project-memory-spaces.md#http-接口)。

审核详情返回 `permissions` 与 `allowed_actions`。画像和空间候选的网页决定为 `PASS/FAIL`。项目候选使用 `confirm/reject`，提交确认依据。冲突候选支持 `coexist/reject`，允许替代时还支持 `replace`；并存和替代均须提交本次看到的冲突编号。关系候选使用 `confirm/reject/defer`，并提交审核人。来源响应按类型返回画像正文摘录、关系端点或归档文件。关系维护 CLI 按空间、项目和 `kind=relation&status=all` 读取历史。

## 画像推荐与 AI 巡检

| 操作 | HTTP 接口 | 调用约定 |
| --- | --- | --- |
| 发起推荐 | `POST /api/inspections/runs` | 网页提交 `task_type=recommend_profile` 和 `scope=personal/workspace/project`。空间和项目补齐相应 ID，项目无需绑定目录。 |
| 查看画像推荐 | `GET /api/reviews?kind=profile` | 支持空间、项目和审核状态筛选。 |
| 审核画像推荐 | `POST /api/reviews/{review_id}/decisions` | 网页按条目层级提交 `decision=PASS/FAIL`。通过后启用为对应层级画像。 |
| 手动巡检关系 | `POST /api/inspections/runs` | 提交 `task_type=relation_audit`，范围参数沿用关系维护设置。 |
| 巡检配置 | `GET/PATCH /api/settings/inspections`、`GET/PATCH /api/settings/inspections/ai` | 修改自动巡检或 AI 开关、AI 任务配对上限。 |
| 巡检发现 | `GET /api/inspections/findings` | 按 `kind=issues/candidates` 查询运维清单，可过滤空间及项目。 |
| 实例巡检授权 | `GET/POST/DELETE /api/inspections/authorization` | GET 查看状态，同源网页通过 POST 签发或轮换、DELETE 撤回。 |
| 查看巡检队列 | `GET /api/inspections/queue` | 使用实例标识及巡检授权。 |
| 领取巡检任务 | `POST /api/inspections/claims` | `capabilities` 声明可处理的任务类型。 |
| 回传巡检结果 | `POST /api/inspections/tasks/{id}/results` | 带 `id`、`lease` 及 `result`，或请求重试。画像建议用 `reason` 和原文 `quote`。 |

`GET /api/profiles/applicable` 的 `scope` 可选个人、空间或项目（`personal`、`workspace`、`project`）。空间需 `workspace_id`，可用 `project_id` 筛选适用规则。项目需 `workspace_id` 和 `project_id`。加 `context_id` 时核验绑定并加载该目录画像。HTTP、MCP 和 data-agent 使用同一入口。巡检的认证、任务类型和返回契约见[记忆巡检](relation-maintenance.md)。

## 来源、目录与运行入口

| 用途 | 入口 |
| --- | --- |
| 记忆目录及正文 | `GET /api/memories`、`GET /api/memories/{id}`。目录上下文读取需同时提供 `scope=context`、空间、项目和上下文编号 |
| 来源与证据 | `GET /api/memories/{id}/sources`。与正文共用范围校验，跨目录证据返回授权状态 |
| 记忆修订 | `GET /api/memories/{id}/revisions` 列出修订及各自的 `revision_id`。通过 `GET /api/memories/{id}/revisions/{revision_id}` 读取指定版本及上一版。修订编号同时标识条目、修订轨道和版本，保留替代链 |
| 下载原件 | `GET /api/sources/{archive_id}/files/{file}`，文件序号从 0 开始。待审文件须带所属候选或审核记录和空间编号。旧链接 `GET /api/sources/files` 保留读取能力 |
| 星图 | `GET /api/graph` 返回全局星图，使用 `scope=context` 和绑定信息读取目录关系图 |
| 记忆关系 | `GET /api/memories/{id}/relations` 返回已关联记忆和建议。`POST /api/relations` 确认关系，`POST /api/relations/{relation_id}/annotations` 保存说明 |
| 空间、项目和目录绑定 | `GET /api/workspaces`、`GET /api/workspaces/{workspace_id}/projects`、`GET /api/workspaces/{workspace_id}/bindings` |
| 修改空间或项目 | `PATCH /api/workspaces/{workspace_id}`、`PATCH /api/workspaces/{workspace_id}/projects/{project_id}`。可用 `settings.automatic_memory` 布尔值与名称一起原子保存。改项目类型须提供有效目录上下文；项目关联写入项目下的 `POST links`。 |
| 项目自动收录 | 项目下 `GET/PATCH settings/automatic-memory`，用布尔值 `enabled` 控制项目总开关。 |
| 目录采集授权 | 项目的 `bindings/{context_id}/capture-authorization` 支持 GET 查看、PUT 授权、DELETE 撤回。返回 `project_enabled`、`binding_enabled`（无覆盖时为 null）、`mode` 及有效状态 `enabled`。 |
| 解绑目录 | `DELETE /api/workspaces/{workspace_id}/projects/{project_id}/bindings/{context_id}`。建立绑定继续使用 data-agent 本地登记命令。 |
| 检索历史及重跑 | `GET /api/search-history` 列出记录，`GET /api/search-history/{id}` 读取快照。使用 `POST /api/search-history/{id}/reruns` 重跑，`DELETE /api/search-history/{id}` 删除单条。清空使用 `DELETE /api/search-history`，正文必传 `{"confirm":true}` |
| 四路召回配置 | `GET/PATCH /api/settings/recall`，可仅提交要变更的召回开关或图扩散跳数。 |
| 全局记忆行为 | `GET /api/settings/memory-behavior`、`PATCH /api/settings/memory-behavior` |
| 服务探测与运行状态 | `GET /healthz`。`/api/runtime/` 下的 `version`、`state`、`engine`、`events`（SSE）、`worker`、`quota` 和 `queries` 均使用 GET。 |
| 后台任务与连接 | `GET/PATCH /api/settings/worker`、`GET/PATCH /api/settings/connections`。连接设置仅读取密钥配置状态与掩码。 |
| 探测 Hindsight | `POST /api/integrations/hindsight/probes`。可选请求体传临时地址和密钥，本次检测结束后舍弃。 |
| 底层引擎 | `GET /api/engine/recall` 召回，`POST /api/engine/compactions` 整理日志。普通库支持 `POST /api/engine/observations` 和 `POST /api/engine/consolidations`。 |

记忆详情和新版检索历史附带 `revision_number`、`revision_id` 及可用的 `revision_at`。详情有待审修订时另返回 `pending_revision_number`，正式版号继续指向已发布正文。检索历史保留当次记忆修订与实际加载的画像编号，读取时继续核对来源可见性。业务适用版本和原件版本各自沿用原编号。

## 备份与恢复

| 操作 | 方法与路径 | 请求说明 |
| --- | --- | --- |
| 查看或修改备份设置 | `GET /api/settings/backup`、`PATCH /api/settings/backup` | PATCH 只提交需要修改的字段。GET 同时返回运行状态与最近快照 |
| 检查或初始化备份目录 | `POST /api/backups/directories/inspect`、`POST /api/backups/directories/initialize` | 指定 `directory`。在空目录中初始化 Git 仓库 |
| 执行备份或推送 | `POST /api/backups/runs` | 手动操作 `action` 可选 `backup`、`backup-push`、`push` |
| 查询远端快照 | `POST /api/restores/snapshots` | 从已保存的私库和分支读取提交清单，登记本次可下载的提交 |
| 下载与校验 | `POST /api/restores/downloads`、`GET /api/restores/status` | 提交所选 `commit`，轮询状态，等到 `ready` 后可应用 |
| 取消或应用 | `DELETE /api/restores/{id}`、`POST /api/restores/{id}/apply` | 取消时通过路径定位恢复任务。应用须确认 `clients_closed=true`，覆盖已有数据还须确认 `replace_existing=true` |

备份设置选择新的独立 Git 工作目录及 `backup/daily` 分支时，自动备份在北京时间每天 12:00 生成 SQLite 和原件快照。启动时若尚未完成最近一期备份，补存当时的状态。开启自动推送后，远端使用 `backup/daily` 保存恢复点，使用 `knowledge` 保存可读的 `knowledge.jsonl`。知识、画像、已登记关系或原件元数据变化时才更新知识分支。两分支的推送状态分别登记，恢复选择 `backup/daily`。既有备份目标按原配置运行。


设置页发起的写请求必须来自同源网页。带正文时使用 JSON，取消恢复支持空正文。服务切换记忆库期间，仅接受 `GET /healthz` 和 `GET /api/restores/status`。其他请求返回 503。恢复状态包含阶段、任务编号和失败原因，重启完成后可读取最终回执。

## 已接入客户端的切换

星域服务、MCP 进程和 data-agent 客户端应使用配套的接口版本。更换服务后重启长期运行的 MCP 进程，刷新已打开的网页。数据文件沿用现有结构。

| 原调用 | 现行调用及调用方需要调整的内容 |
| --- | --- |
| MCP `get_profiles`、通过 `submit_memory` 写画像 | 使用 `get_applicable_profiles` 读取适用背景，使用 `create_profile` 写个人文本画像。知识提交的 `scope` 使用 `personal` 或 `project`。 |
| MCP `search_project_memories`、`stats` | 使用 `search_memories` 并指定范围。结果为结构化对象，可读取命中与四路明细。目录统计使用 `get_memory_stats`。 |
| 按层级分别获取或维护画像 | 用 `GET /api/profiles?scope=...` 加载管理列表。正式分析使用 `GET /api/profiles/applicable`。更新画像使用 PATCH 并携带当前修订号。 |
| 分别向画像、冲突或关系候选提交决定 | 从 `GET /api/reviews` 取 `review_id` 和 `allowed_actions`，对该审核资源提交决定。旧表中的条目 ID 无法直接作为审核编号使用。 |
| 在巡检路径尾部调用 `status`、`claim`、`finish` | 实例巡检分别使用 `/api/inspections/queue`、`/api/inspections/claims`、`/api/inspections/tasks/{id}/results`。保留实例授权和任务租约。 |
| 通过查询参数传记忆或历史记录 ID | 使用 `/api/memories/{id}`、`/api/search-history/{id}`。将完整 ID 编码为单个路径段。新原件链接包含归档编号和文件序号，已保存的历史下载链接仍校验来源可见性。 |
| 目录授权与项目开关混用 | 项目自动收录配置使用项目的 `settings/automatic-memory`，目录交付授权使用绑定的 `capture-authorization`。检查响应的项目开关、目录覆盖和最终有效值。 |
| 把运行、备份、恢复动作发给设置接口 | 配置放在 `/api/settings`，运行状态放在 `/api/runtime`，备份与恢复分别使用 `/api/backups` 和 `/api/restores`。探活继续使用 `GET /healthz`。 |

## 调用方的区别

- **网页**直接调用 HTTP。普通关键词检索默认按全局、空间或项目范围，设置页另有画像配置和目录管理。
- **MCP**通过 stdio 接入。`search_memories` 返回所选范围的结构化命中、召回明细和查询诊断。`get_applicable_profiles` 按个人、空间或项目范围读取适用画像，`create_profile` 创建画像，`submit_memory` 提交知识记忆，`get_memory_stats` 返回目录统计。详见 [MCP 接入说明](MCP.md)。
- **data-agent**读写通过本机 HTTP。首次绑定由 data-agent 调用星域 CLI `node bin/nebula.mjs project register`。正式任务首次检索前自动加载三类画像并保存快照。普通业务检索使用绑定文件确定 `context` 范围。
- **导入脚本**直接指定归属空间和项目，或写入个人知识，可按任务需要使用资料导入接口。

完整路由以[路由定义](../lib/memory-http-routes.mjs)和[服务实现](../lib/runtime/server.mjs)为准。

### 分析交付回执

SQLite 实例的目录收录授权查询返回 `result.receipt_version = 1`。客户端在原捕获 POST 的作用域、`kind`、`task_id` 和 `items` 之外提交以下字段。

| 字段 | 内容 |
|---|---|
| `receipt_version` | 固定为整数 1 |
| `task_summary` | data-agent 核验的任务摘要，含类型、编号、请求、审核状态、审核引用、交付物和证据指纹。已记录交付时间时附时间。`memory_usage` 的 null 表示旧使用索引未知，空数组表示确认未采用，采用记录含记忆 ID、版本及采用程度。策略声明 `accepted_usage_evidence` 时，客户端可附带正式交付的使用记录原件。只有独立验收同时确认原件指纹，星域才会为其中标作「采用」且授权可见的每条记忆计数一次。 |
| `decisions` | 每个原候选一行，含原标识 `candidate`、`action` 和 `reason`。提交新候选时附最终 `concept_key`。引用旧记忆时附 `target_id`、`target_revision` 和 `target_concept_key` |

服务按当前绑定的 data-agent 调用 `verify-delivery`，核对上述字段与提交项，再核验所选旧记忆在本项目的可见范围及版本。无候选、全部跳过、全部复用均可提交。相同工作空间、项目、目录、任务类型和任务编号的重试返回原回执。内容变化时返回错误。撤销授权后拒绝提交和重试。

成功响应沿用 `{scope,result}`。结果包含协议版本、`receipt_id`、UTC 签发时间 `issued_at`、类型、任务编号、摘要、原有计数和 `outcomes`。每行分配固定的 `outcome_id`，保留原决定和依据，并附提交时的状态。已发布、复用和其他已收录项分别为 `published`、`reused`、`captured`，附可查询的 `memory_id`。待冲突审核为 `conflict_pending`，附与 `pending_conflicts[].id` 对应的 `review_candidate_id`。跳过为 `skipped`。旧客户端继续使用原汇总响应。

查询单张回执使用 `GET /api/workspaces/{workspace_id}/projects/{project_id}/bindings/{context_id}/captures/{kind}/{task_id}`。可用查询参数 `receipt_id` 核对本地保存的编号。查询须通过当前目录绑定核验。关闭项目或目录的自动收录开关后，仍可查询此绑定已签发的回执。解绑或绑定失效后拒绝读取。没有权威回执时返回 404；编号不匹配时拒绝查询。

响应继续使用 `{scope,result}`。原有 `status`、`issued_at` 和决定依据按签发时保留。`outcomes` 另附 `current_status`、`current_at`，正式记忆可见时附 `current_memory_id` 和整数 `current_version`。冲突已处理时附 `review_decision`、`review_reason` 和 `reviewed_at`。原状态为待审核的项目可转为已发布或已驳回，已发布项目可变为已替代。替代后，当前记忆编号与版本指向同目录、同口径且可见的现行条目。旧编号与签发时版本保留在原回执。失去目标可见性时显示 `unavailable`。最新结果与审核记录、正式修订从同一 SQLite 快照读取。

## 混合 Wiki 导航

本机前缀为 /api，团队为 /api/team。普通检索继续返回四路命中。可附 include_wiki_index=true 和 wiki_revision。目录不可用时保留原命中，不能用当前目录解释历史结果。

| 方法与相对路径 | 用法 |
|---|---|
| GET wiki/index | 传 workspace_id、project_id，按需传 context_id、layered=true、include_personal=true。返回 topics、revision、next_offset。首屏版本未变可返回 unchanged。 |
| GET wiki/topics/{topic_id} | 沿用范围及 wiki_revision，按 next_offset 翻页。子主题来源 id 用于核验，memory_id 用于读取正文。版本失效后从首页重取。 |
| POST wiki/verify | JSON 指定 workspace_id、project_id、query，可附 source_ids 数组，最多 3 项。仅明确核验时调用。团队 API 和 MCP 的项目授权同时需要 verify_wiki、read_memory、read_source。data-agent 仍检查原有目录绑定。 |

阅读可附 navigation_ref。团队仅向同一授权最新一次检索的 history_id 追加导航，层级、空间、项目和上下文须与检索一致。检索时如带 task_id，阅读时须传入相同的 task_id。旧编号和缺少任务校验信息的旧版记录仍可按权限回看，读取成功也不会向其追加导航。只将实际阅读记为导航，采用另按验收回执。auto 的零命中和弱命中只做影子判定，不发模型请求。显式核验仍受范围、模型设置及预算限制。详见 [七批计划及验收](wiki-navigation-plan.md)。

## 检索核验与口径冲突

检索结果可带 `verification`。读取 `level`、`next_action`、`reason` 和 `adoption_allowed`。当等级为 `disputed` 时，`governance.blocked` 列出受影响的可见条目，`governance.reviews` 可包含对应的审核编号。核验状态不授予模型调用权限。具体见[口径治理与核验分级](wiki-verification-plan.md#使用与边界)。

### 客户端模型输入声明

本机本人连接或同源网页检索时设置 track_usage=true，使用响应 navigation_ref。团队检索使用返回的 history_id 作为 navigation_ref。POST /api/memory-input-reports 或团队 POST /api/team/memory-input-reports，MCP 对应 report_memory_input。

```json
{"navigation_ref":"本次检索凭据","call_id":"call_01","positions":[1,3]}
```

目录级 `POST /api/wiki/verify` 也返回独立的 `navigation_ref`，团队核验使用本次 `history_id`。必填 `positions` 对应本次返回的 `hits`，可选 `citation_positions` 对应 `evidence.citations`，两组均从 1 开始。仅输入第一条 Wiki 引用时传 `"positions":[], "citation_positions":[1]`。两组均为空表示明确未用，未回报表示未知。相同调用可原样重试，每次检索最多 50 个调用。历史只保存调用编号、时间、来源和指向本次快照的序号。只在能确认模型输入时声明，不传原文或提示词。客户端声明不替代独立验收回执。
