# SQLite 存储与迁移

数据根使用 %USERPROFILE%\.nebula-memory-data，或由 NEBULA_SPACES_DIR 指定。新存储包含 nebula.sqlite3 和 sources/。记忆正文、画像范围、项目绑定、来源登记、审核、关联、设置和检索历史保存在 SQLite，Excel、PDF 和截图等归档原件保存在 sources/。备份时把同一时点的数据库和原件一起保存。

## 数据库表与字段

以下说明适用于 SQLite 结构 v2，可用 `PRAGMA user_version` 核对。结构 v2 将原 `configuration_records` 按用途拆分，并把 `workspace_registry` 并入 `workspaces`。标为「生成自」的列由 SQLite 从对应 JSON 字段生成。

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

每行保存一条记忆或画像。原 `id` 的值保存在 `entry_id`。空间记录继续沿用 `[空间 ID, 原始记忆 ID]` 序列化后的主键格式。查空间归属直接用 `workspace_id`，查原始记忆编号直接用 `record_id`。

| 字段 | 含义 |
| --- | --- |
| `entry_id` | 数据库主键，保留原值以兼容现有引用。 |
| `record_id` | 原始记忆编号。空间和项目条目按 `(workspace_id, record_id)` 唯一，个人条目按 `record_id` 唯一。 |
| `owner_level` | 归属层级。`personal` 为个人，`workspace` 为工作空间，`project` 为项目。 |
| `entry_type` | 条目类型。`profile` 为画像，`memory` 为记忆。 |
| `workspace_id` | 所属空间，外键引用 `workspaces.workspace_id`。个人条目为空。 |
| `project_id` | 所属项目。项目条目必填，个人和空间条目为空。 |
| `context_id` | 所属目录上下文。项目条目可限定到目录，项目级共用条目可以为空。 |
| `title` | 记忆或画像标题。 |
| `body` | 记忆或画像正文。 |
| `status` | 条目状态。常见值为 `published` 已发布、`pending` 待确认或审核、`superseded` 已被替代。 |
| `updated_at` | 正式内容最后更新时间，用于最近更新和时间筛选。浏览或检索不更新这个字段。 |
| `attributes` | 扩展属性的 JSON。业务记录常在 `record` 下保存适用范围、概念键、审核和来源等元数据。个人画像还可保存标签和重要性。 |

### `workspace_state`

每个空间至多一行，保存业务状态。

| 字段 | 含义 |
| --- | --- |
| `workspace_id` | 空间主键，同时是指向 `workspaces.workspace_id` 的外键。 |
| `value` | 空间业务元数据的 JSON，例如 `projects` 项目登记、`types` 项目类型、`policies` 收录授权和 `links` 项目关系。 |

### `context_annotations`

保存特定项目和目录下对单条记忆的标注。主键为 `(workspace_id, context_ref)`。

| 字段 | 含义 |
| --- | --- |
| `workspace_id` | 所属空间，外键引用 `workspaces.workspace_id`。 |
| `context_ref` | 由项目 ID、上下文 ID 和记忆路径的 SHA-256 组成，格式为 `<project_id>_<context_id>/<路径哈希>`。 |
| `value` | 标注 JSON，包含记忆路径和修订标记，可附别名、版本、项目画像标记、生效区间和确认依据。 |

### `profile_selections`

保存个人或空间对画像条目的选择。主键为 `(scope_key, entry_ref)`。

| 字段 | 含义 |
| --- | --- |
| `scope_key` | 选择范围。个人画像用 `personal`，空间画像用空间 ID。 |
| `entry_ref` | 画像条目在应用中的引用 ID。 |
| `value` | 选择登记的 JSON，包括启用状态、标题、原条目修订标记、确认依据和变更时间。字段随条目及登记方式而异。 |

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

入库事务中保存的 AI 增量事件。队列登记成功后清除相应事件，启动和定时器会补放未完成的事件。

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
