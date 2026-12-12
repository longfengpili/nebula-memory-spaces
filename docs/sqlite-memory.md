# SQLite 存储与迁移

## 存储位置与职责

数据根默认为 `%USERPROFILE%\.nebula-memory-data`，也可用 `NEBULA_SPACES_DIR` 指定。

| 文件或目录 | 位置 | 保存内容 |
| --- | --- | --- |
| `nebula.sqlite3` | 数据根下 | 记忆正文、画像、项目绑定、检索、来源登记、正式关系、巡检队列、候选及审核记录 |
| `sources/` | 数据根下 | Excel、PDF、截图等归档原件 |

合库后备份同一时点的 `nebula.sqlite3` 与 `sources/`。恢复到新数据根时，巡检队列和审核历史随数据库文件一起恢复。客户端连接新路径的实例时重新核对巡检授权。

## 数据库表与字段

以下表适用于 SQLite 结构 v3，可用 `PRAGMA user_version` 核对。v3 将正式画像统一存入 `profiles`，并把原生项目记忆的检索标记移入对应的记忆记录。标为「生成自」的列由 SQLite 从对应 JSON 字段生成。

### 内置模型巡检

| 表或位置 | 内容 |
| --- | --- |
| `app_settings` 的 `inspection-model` 项 | 模型地址和名称、授权发送范围、任务类型、首次启用时间和每日预算，只含凭据标识 |
| `inspection_model_control`、`inspection_model_runs` | 实例执行锁、暂停与退避状态、运行时间、任务标识、模型和处理结果 |
| `inspection_source_cursors` | 各任务增量扫描的更新时间、条目标识及周期起点 |
| `relation_ai_jobs` | 三类巡检共享的任务、去重依据和领取租约 |
| `relation_ai_archive_changes` | 已登记为个人知识的归档变动，供关系巡检消费 |
| `promotion_recommendations` | 记忆升级的来源修订、拟发布正文、证据、目标层级、审核结论与发布记录 |

模型凭据存放在当前机器的记忆库目录之外，不进入 SQLite 或 Git 备份。

### `workspaces`

每行登记一个工作空间。

| 字段 | 含义 |
| --- | --- |
| `workspace_id` | 空间主键。沿用旧 `workspace_registry.id`。 |
| `name` | 空间显示名称。仅登记 ID 的记录可以为空。 |
| `data_agent_root` | 关联的 data-agent 平台根目录。可以为空。 |
| `storage` | 业务记忆存储模式。`native` 表示原生空间，空值沿用兼容模式。 |
| `last_search_at` | 该空间最近一次检索的时间。 |
| `attributes` | 其他空间配置的 JSON，例如 `schema_version`。仅登记 ID 时可以为空。 |

### `project_bindings`

每行绑定一个空间内的项目上下文和本地业务目录。主键为 `(workspace_id, project_id, context_id)`。

| 字段 | 含义 |
| --- | --- |
| `workspace_id` | 所属空间，外键引用 `workspaces.workspace_id`。 |
| `project_id` | 绑定的项目 ID。 |
| `context_id` | 绑定的目录上下文 ID。 |
| `work_directory` | 业务工作目录的绝对路径。生成自 `value.work_directory`。 |
| `binding_owner` | 绑定的登记来源，例如 `data-agent`。生成自 `value.owner`，旧记录可以为空。 |
| `value` | 完整绑定 JSON，包含项目和上下文 ID、工作目录、登记来源，以及记录中存在的设备 ID、设备名称和平台根目录。 |

### `memory_entries`

每行保存一条记忆。原 `id` 的值保存在 `entry_id`。空间记录继续沿用 `[空间 ID, 原始记忆 ID]` 序列化后的主键格式。查空间归属直接用 `workspace_id`，查原始记忆编号直接用 `record_id`。

| 字段 | 含义 |
| --- | --- |
| `entry_id` | 数据库主键，保留原值以兼容现有引用。 |
| `record_id` | 原始记忆编号。空间和项目条目按 `(workspace_id, record_id)` 唯一，个人条目按 `record_id` 唯一。 |
| `owner_level` | 归属层级。`personal` 为个人，`workspace` 为工作空间，`project` 为项目。 |
| `entry_type` | 正式记忆使用 `memory`。 |
| `workspace_id` | 所属空间，外键引用 `workspaces.workspace_id`。个人条目为空。 |
| `project_id` | 所属项目。项目条目必填，个人和空间条目为空。 |
| `context_id` | 所属目录上下文。项目条目可限定到目录，项目级共用条目可以为空。 |
| `title` | 记忆标题。 |
| `body` | 记忆正文。 |
| `status` | 条目状态。常见值为 `published` 已发布、`pending` 待确认或审核、`superseded` 已被替代。 |
| `updated_at` | 正式内容最后更新时间，用于最近更新和时间筛选。浏览或检索不更新这个字段。 |
| `attributes` | 扩展属性的 JSON。业务记录在 `record` 下保存适用范围、概念键、审核和来源等元数据。原生项目记忆的别名、适用版本、生效区间及适用的源修订保存在 `retrieval_annotations`，以原目录上下文键区分，保留原有检索范围。 |

### `workspace_state`

每个空间至多一行，保存业务状态。

| 字段 | 含义 |
| --- | --- |
| `workspace_id` | 空间主键，同时是指向 `workspaces.workspace_id` 的外键。 |
| `value` | 空间业务元数据的 JSON，例如 `projects` 项目登记、`types` 项目类型、`policies` 收录授权和 `links` 项目关系。 |

### `profiles`

保存个人、空间、项目已登记的文本画像和从记忆选用的画像，包含启用、停用及取消选用后保留的状态。

| 字段 | 含义 |
| --- | --- |
| `profile_key` | SQLite 行主键。 |
| `origin` | `text` 为文本画像，`memory` 为记忆引用。 |
| `owner_level` / `workspace_id` / `project_id` / `context_id` | 画像所属层级及适用范围。 |
| `entry_id` / `record_id` | 文本画像沿用原有编号，现有引用保持有效。 |
| `title` / `body` / `status` / `updated_at` / `attributes` | 文本画像的标题、正文、状态、更新时间、适用条件和修订标记。 |
| `selection_ref` / `selection` | 选用引用和状态，包含源修订、选用快照、确认依据和变更时间等。源记忆正文仍由记忆表维护。 |

`personal_profile_revisions` 保存三层文本画像的历史版本，外键指向 `profiles.entry_id`。`profile_recommendations` 保存 AI 巡审建议和处理状态，候选确认后写入正式画像。`search_profile_snapshots` 保存历史检索当时加载的画像快照。

v2 打开时通过单个事务迁移并检查外键。旧 `profile_selections` 表的记录迁入 `profiles`，迁移后移除旧表。`context_annotations` 仅保留无原生记忆行可接收标记的历史记录，例如旧文件方式接入的来源，画像选用状态仍迁入 `profiles`。切回只支持 v2 的应用时使用升级前的备份。HTTP、MCP 及 data-agent 的画像和检索参数沿用现有契约。

### `memory_relations`

每行保存一条记忆关系。端点可以引用记忆或归档来源，由应用解析。

| 字段 | 含义 |
| --- | --- |
| `position` | 关系行的整数主键，保存关系列表中的顺序。 |
| `from_id` | 起点引用，生成自 `value.from`。 |
| `to_id` | 终点引用，生成自 `value.to`。 |
| `relation_type` | 关系类型，生成自 `value.type`。可取 `reference` 引用、`source` 来源、`same` 相同、`related` 相关、`update` 更新、`difference` 差异。 |
| `value` | 完整关系 JSON，含起点、终点和类型，可附确认时间、关系说明或自动关联标记。 |

### `relation_ai_changes`

入库事务中保存的 AI 增量事件，每条已发布项目记忆保留最近一次尚待处理的变更。星域在启动和定时处理中补放积压，有符合条件的条目对时写入同库的 `relation_ai_jobs`。

| 字段 | 含义 |
| --- | --- |
| `entry_id` | 发生变动的项目记忆条目 ID。关联 `memory_entries.entry_id`。 |
| `event_id` | 该次入库事务的事件编号，同一事务的多条记忆共用编号。 |
| `committed_at` | 事件登记的 Unix 毫秒，用于排序和判断全局 AI 开关的适用时间。 |

### `search_history`

保存检索的最近状态和命中摘要。重复检索可以沿用同一条历史记录，详情存于 `value`。

| 字段 | 含义 |
| --- | --- |
| `id` | 检索历史主键。新记录通常为 `query-` 加哈希，升级保留已有 ID。 |
| `at` | 检索时间，生成自 `value.at`。 |
| `scope_kind` | 检索范围类型，生成自 `value.scope.kind`。例如 `personal`、`workspace`、`project`、`directory` 和 `all`。 |
| `workspace_id` | 检索的空间 ID，生成自 `value.scope.workspace_id`。范围未指定空间时可以为空。 |
| `project_id` | 检索的项目 ID，生成自 `value.scope.project_id`。 |
| `context_id` | 检索的目录上下文 ID，生成自 `value.scope.context_id`。 |
| `status` | 生成自 `value.status`。`hit` 有命中，`miss` 无命中，`partial` 表示部分来源不可用。 |
| `value` | 检索记录 JSON，包括检索词、来源客户端、操作、范围、选项、命中摘要及各路召回，可包含画像快照引用和上次有效命中。 |

### `search_profile_snapshots`

保存检索当时使用的画像快照。历史记录通过 `value.profile_snapshots[].key` 引用，对上次命中保留的引用也可随 `last_hit` 保存。

| 字段 | 含义 |
| --- | --- |
| `snapshot_key` | 快照主键，由画像快照 JSON 计算 SHA-256，用于去重。 |
| `value` | 实际保存的画像快照 JSON。 |

### `source_archives`

每行登记一个来源资料版本。主键为 `(id, version)`。

| 字段 | 含义 |
| --- | --- |
| `id` | 归档来源 ID。一个来源可以有多个版本。 |
| `version` | 归档版本，例如 `v001`。 |
| `title` | 该版本的资料标题。 |
| `saved_at` | 该版本首次登记时间。 |
| `updated_at` | 该版本最近更新时间，例如更新聊天摘要时改变。 |
| `scope_json` | 归档归属范围的 JSON，可以包含 `workspace_id`、`project_id` 和 `context_id`。无业务范围时可以为空。 |
| `provenance_json` | 来源登记 JSON，可能包含来源类别、原始出处和引用，例如 `kind`、`origin`、`references`。可以为空。 |
| `body` | 归档中可直接读取的正文，可以为空。 |
| `body_format` | 正文的格式标识，可以为空。 |
| `chat_summary` | 聊天归档另存的摘要，可以为空。 |

### `source_files`

每行登记一个归档原件。主键为 `(archive_id, version, file_index)`，其中 `(archive_id, version)` 联合外键引用 `source_archives(id, version)`。文件本体位于 `sources/<archive_id>/<version>/<file_index>`。

| 字段 | 含义 |
| --- | --- |
| `archive_id` | 所属归档的来源 ID。 |
| `version` | 所属归档版本。 |
| `file_index` | 归档内从 0 开始的文件序号，也是磁盘上的原件文件名。 |
| `name` | 原件在应用中显示或下载时使用的名称。 |
| `size` | 原件大小，单位为字节。 |
| `sha256` | 原件内容的 SHA-256，用于校验文件完整性。 |

### `app_settings`

保存应用设置。主键为 `(kind, key)`。

| 字段 | 含义 |
| --- | --- |
| `kind` | 设置类别。`settings` 保存应用行为设置，`recall-settings` 保存召回设置。 |
| `key` | 类别内的设置键，例如 `memory-behavior` 或 `current`。 |
| `value` | 设置内容的 JSON。 |

### `migration_metadata`

保存迁移过程和完成记录。数据库结构版本通过 `PRAGMA user_version` 查看。

| 字段 | 含义 |
| --- | --- |
| `key` | 迁移记录主键，例如 `pending`、`completed`、`sqlite-upgrade`。 |
| `value` | 迁移状态或完成信息的 JSON，例如是否待完成、迁移版本和记录时间。 |

### `memory_terms`

FTS5 全文检索虚拟表。索引通过 `rowid` 关联到 `memory_entries.rowid`。这是无正文存储的索引，查询原始内容时读 `memory_entries`。

| 字段 | 含义 |
| --- | --- |
| `rowid` | 隐式行号，对应记忆条目的 SQLite 行号。 |
| `title` | 标题分词的索引字段。 |
| `aliases` | 概念键和适用范围分词的索引字段。 |
| `body` | 正文分词的索引字段。 |
| `memory_terms` | FTS5 提供的隐藏列，用于全文匹配和索引维护命令。 |
| `rank` | FTS5 提供的隐藏排序列，用于返回匹配相关性分数。 |

### `memory_terms_config`

SQLite 自动维护的 FTS5 配置表。

| 字段 | 含义 |
| --- | --- |
| `k` | 配置键，例如索引格式版本的键。 |
| `v` | 配置值。 |

### `memory_terms_data`

SQLite 自动维护的 FTS5 索引数据表。

| 字段 | 含义 |
| --- | --- |
| `id` | 索引内部记录标识。 |
| `block` | 二进制索引块，可保存索引段数据、结构记录或统计信息。 |

### `memory_terms_docsize`

SQLite 自动维护的 FTS5 字段长度表。

| 字段 | 含义 |
| --- | --- |
| `id` | 对应全文检索虚拟表 `memory_terms.rowid`。 |
| `sz` | 各索引字段的分词数量，以二进制形式保存。 |
| `origin` | 该行首次写入全文索引时的内部计数，用于定位相关索引段。 |

### `memory_terms_idx`

SQLite 自动维护的 FTS5 索引段定位表。

| 字段 | 含义 |
| --- | --- |
| `segid` | 索引段编号。 |
| `term` | 用于定位索引页的词项键。 |
| `pgno` | 索引段中的页定位值。 |

FTS5 虚拟表和内部表由 SQLite 全文检索模块维护。字段的内部格式见 [SQLite FTS5 数据结构](https://www.sqlite.org/fts5.html#fts5_data_structures)。

## 关系维护表与字段

以下表也保存在 `nebula.sqlite3`。表中的 `dataset` 保留为兼容字段，合库后固定为 `main`。旧版 `relations.sqlite3` 用数据根路径指纹区分不同实例，迁移时只导入来源实例对应的记录。时间字段按实际类型保存，文中注明 Unix 毫秒或 ISO 8601 文本。

### `relation_ai_jobs`

AI 巡检任务队列。主键为 `(dataset, id)`。data-agent HTTP 和 MCP 入口共用任务、领取凭证和处理结果。

| 字段 | 含义 |
| --- | --- |
| `dataset` | 维护记录的实例标识，合库后固定为 `main`。 |
| `id` | 任务编号，由条目、修订、范围及关系状态等计算，用于同类任务去重。 |
| `workspace_id` | 比较所在的工作空间 ID。跨项目任务的两端位于同一空间。 |
| `project_id` | 任务登记的归属项目 ID。跨项目任务的另一方在 `payload.cross`。 |
| `context_id` | 归属项目的目录上下文。空字符串表示按项目级共用条目检查。 |
| `payload` | 任务 JSON，包含 `task`、`from`、`to` 和 `snapshot`。跨项目时另存对方的 `project_id` 和 `context_id`，有规则线索时带 `rule_type`。正文在领取时读取。 |
| `status` | `pending` 待领取或等待重试，`leased` 已领取，`done` 已提交建议或跳过，`stale` 快照或访问范围失效，`failed` 达到尝试上限。 |
| `attempt` | 累计领取次数。每次领取增加 1，最多尝试 3 次。 |
| `available_at` | 最早可领取时间，Unix 毫秒。失败重试时顺延。 |
| `lease` | 本次领取凭证，回传结果时核验，用于去重和识别过期提交。 |
| `lease_until` | 领取到期时间，Unix 毫秒。默认有效 5 分钟，回传完成或请求重试时清空。 |
| `candidate_id` | 已登记的候选编号，对应同一 `dataset` 下的 `candidates.id`。跳过或失效时为空。 |

`payload.task` 有三种取值，分别为 `match_new`（新增或修订记忆匹配）、`discover_existing`（发现存量关联）和 `review_existing`（复核已有关系）。`payload.from` 和 `payload.to` 使用应用层关系引用，与 `memory_relations.from_id` 和 `to_id` 的标识规则一致。例如原生记忆引用 `business:["studio","native/K1"]` 的空间 ID 为 `studio`，原始记忆编号为 `K1`。如需在主库定位，使用 `memory_entries.workspace_id` 和 `record_id`。

### `relation_ai_automation`

每个数据根一行，控制 AI 任务排队。普通规则巡检由 `automation` 控制。

| 字段 | 含义 |
| --- | --- |
| `dataset` | 维护记录的实例标识，固定为 `main`，为表的主键。 |
| `enabled` | 全局 AI 巡检开关，`1` 开启，`0` 关闭。 |
| `max_pairs` | 每组每次最多新登记的条目对数，可设 1 至 5，默认 3。 |
| `enabled_at` | 本轮启用的起点，Unix 毫秒。启用时按此核对增量事件的适用时间，切换开关时更新。 |
| `next_scan_at` | 下次存量任务排队时间，Unix 毫秒。关闭时界面显示停用。 |

### `relation_inspector_authorization`

每个数据根至多一行，用于校验 HTTP 或 MCP 发来的巡检实例凭证。

| 字段 | 含义 |
| --- | --- |
| `dataset` | 授权所属的实例标识，固定为 `main`，为表的主键。 |
| `token_hash` | 巡检凭证的 SHA-256 摘要。签发新凭证时覆盖，撤销时删除这一行。 |

客户端默认使用本机用户目录中的 `.nebula-memory/inspection-auth.json` 保存授权，可读取历史 `.data-agent/nebula-inspector.json`。文件含原始凭证，应保存在本机。

### `candidates`

规则或 AI 生成的待审核候选及回执。主键为 `(dataset, id)`。

| 字段 | 含义 |
| --- | --- |
| `dataset` | 维护记录的实例标识，合库后固定为 `main`。 |
| `id` | 候选编号。同一条目对发生修订、已有关系变化或建议类型变化时可形成新候选。 |
| `workspace_id` | 所属工作空间 ID。 |
| `project_id` | 候选登记的归属项目 ID。 |
| `payload` | 候选 JSON，保存两端引用、关系类型、两端修订、原有关系和依据。AI 候选另存任务种类、动作、判断理由及原文摘录，跨项目候选记录对方范围。 |
| `status` | `pending` 待确认，`deferred` 暂缓，`confirmed` 已确认，`rejected` 已驳回，`stale` 已失效。列表也会按最新证据即时判定待审候选是否失效。 |
| `decisions` | 审核回执 JSON 数组，包含决定、状态、审核标识、时间及可选依据。 |
| `first_seen` | 首次登记时间，ISO 8601 文本。 |
| `last_seen` | 最近一次登记或再次识别时间，ISO 8601 文本。 |

### `issues`

普通规则巡检发现的问题，如断链、重复关系和原件校验异常。主键为 `(dataset, id)`。

| 字段 | 含义 |
| --- | --- |
| `dataset` | 维护记录的实例标识，合库后固定为 `main`。 |
| `id` | 问题编号。同类问题重复出现时复用编号。 |
| `workspace_id` | 所属空间 ID，可以为空。 |
| `project_id` | 所属项目 ID，可以为空。 |
| `payload` | 问题 JSON，包括类型、相关条目与判断依据。 |
| `status` | `open` 待处理，`resolved` 已在相应范围的巡检中复核解决。 |
| `first_seen` | 首次发现时间，ISO 8601 文本。 |
| `last_seen` | 最近一次发现时间，ISO 8601 文本。 |

### `scans`

普通手动或每周规则巡检的报告。主键为 `(dataset, id)`。

| 字段 | 含义 |
| --- | --- |
| `dataset` | 维护记录的实例标识，合库后固定为 `main`。 |
| `id` | 巡检报告编号。 |
| `report` | 报告 JSON，保存巡检时间、触发方式、空间或项目范围、检查数量、问题与候选统计，以及问题详情和候选编号。 |

### `automation`

每个数据根一行，保存普通规则巡检计划。

| 字段 | 含义 |
| --- | --- |
| `dataset` | 维护记录的实例标识，固定为 `main`，为表的主键。 |
| `enabled` | 普通自动维护开关，`1` 开启，`0` 关闭。 |
| `next_scan_at` | 下次普通自动巡检时间，ISO 8601 文本。关闭时为空。 |

### `automatic_failures`

记录当前到期的普通自动巡检失败。补跑成功后清除相应记录。

| 字段 | 含义 |
| --- | --- |
| `dataset` | 维护记录的实例标识，固定为 `main`，为表的主键。 |
| `due_at` | 本次未完成巡检的原计划时间，ISO 8601 文本。 |
| `failed_at` | 最近一次失败时间，ISO 8601 文本。 |

## AI 巡检的写入流程

1. 项目记忆入库或修订时，主库把 `relation_ai_changes` 与正文放在同一事务里提交。
2. 星域根据入库事件或每周计划，将需要比较的条目对登记到 `relation_ai_jobs`。入库事件处理后从 `relation_ai_changes` 移出。
3. Codex 通过 data-agent 或 MCP 领取任务。星域核对正文修订和访问范围，模型回传有效建议后，登记 `candidates`，同时把当前任务标为完成。证据不足时可以结束任务并保留完成状态，候选编号为空。
4. 人工确认时，星域重新检查证据与原有关系。对正式关系的新增、替换或撤销与审核回执在同一事务提交。关系数据写入 `memory_relations`，回执保存在 `candidates.decisions`。

[巡检操作与接口](relation-maintenance.md#后台-ai-巡检)

## 将旧关系维护库合入主库

1. 停止星域及写入该实例的客户端。保留同一时点的旧主库、`relations.sqlite3` 和 `sources/`。
2. 在尚未由新版打开的主库副本上运行合库。使用旧实例的数据根定位旧维护库中的记录。

   ~~~powershell
   node scripts/migrate-relation-maintenance.mjs --data-root "<主库副本目录>" --legacy-maintenance-file "<旧维护库副本文件>" --legacy-data-root "<旧实例的数据根>"
   ~~~

3. 核对输出的任务、候选、问题、巡检报告、计划和授权记录数。任务编号、状态、租约和审核回执沿用旧值。重复运行返回原迁移回执。
4. 在备用端口打开合库后的副本，核对队列和待审核记录。正式切换时按停写后的最新副本重做合库。回退时使用旧版服务和同一时点配对的旧主库及维护库。

## 从旧库迁移

1. 停止读写旧库的应用和 MCP 写入者，准备一份完整副本。旧库路径用于计算旧画像引用。从副本迁移时通过 --legacy-root 指向迁移前的绝对数据根。
2. 确认迁移目标为尚未创建的目录，然后运行以下命令。

   ~~~powershell
   node scripts/migrate-memory-sqlite.mjs --source <旧库副本> --destination <新目标> --legacy-root <原数据根>
   ~~~

3. 检查迁移记录数、SQLite 完整性和原件 SHA-256。用备用端口启动服务，确认检索、星图、画像、原件和 data-agent 目录绑定后再切换。失败时重新选择空目标运行。
4. 停止旧服务后，将通过验证的新目录配置为正式数据根。保留完整的旧库副本以便回退。

正式运行由星域统一写入。项目自动记忆和审核流程沿用原有授权边界。记忆总览的时间筛选和右侧最近更新列表按正式更新时间读取。原件或正文等正式内容变化才记为更新，浏览和检索只记录使用情况。

## 已有 SQLite 库升级至结构版本 2

1. 先保留同一时点的 `nebula.sqlite3` 与 `sources/`。演练使用副本。正式快照需先停写星域及共用该目录的 MCP。
2. 用以下命令迁入一个尚不存在的同机目录。程序以只读模式打开源库，在目标同级暂存，验证后才发布目标目录。

   ~~~powershell
   node scripts/upgrade-memory-sqlite.mjs --source <旧SQLite快照> --destination <新目标>
   ~~~

3. 对照输出的分类记录数、记忆条数、归档数和原件 SHA-256。在备用端口用目标目录核对检索、画像、历史重跑、关系、下载及目录绑定。本机设备标识继续沿用原来的位置。若设置了 `NEBULA_DEVICE_FILE`，切换时维持该标识。
4. 正式切换前保留旧运行代码和旧数据根。新版服务遇到旧结构会提示先升级。新库允许业务写入后，回退前先保全切换以来的写入。

空间主键为 `workspaces.workspace_id`。记忆的旧主键值保存在 `memory_entries.entry_id`，`record_id` 单独存原始记忆编号。全文索引从已迁移的记忆正文重建。

### 交付回执

`capture_receipts` 以工作空间、项目、目录上下文、任务类型和任务编号为联合主键。每行保存规范化请求的 SHA-256 和首次签发的 JSON 回执。候选、回执及原件登记在同一写事务中提交。旧版 SQLite 实例打开时增建空表，已有任务仍保留原记录。自动备份跟踪该表的变化。
