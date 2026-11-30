# MCP 接入星云记忆

MCP 保留 stdio 接入。启动本机星云后，MCP 的 `search_memories` 和记忆总览共享检索与权限规则。指定工作空间、项目或已绑定的业务目录时，使用对应范围。

## 连接

先运行星云 `node server.js`，再在 MCP 客户端中配置本地源码入口。例如：

```json
{
  "mcpServers": {
    "nebula-memory": {
      "command": "node",
      "args": ["/path/to/nebula-memory-spaces/mcp-server.mjs"],
      "env": { "MEMORY_NEBULA_PORT": "8898" }
    }
  }
}
```

`MEMORY_NEBULA_PORT` 默认为 8898。星云使用自定义记忆根目录时，MCP 和星云都需要设置相同的 `NEBULA_SPACES_DIR`。如设置了 `NEBULA_WORKSPACE_ID`，则为项目操作提供默认工作空间。

## 工具

| 工具 | 行为 |
|---|---|
| `search_memories` | 默认搜索当前可见记忆。传入 `workspace_id` 可限定工作空间，另传 `project_id` 可限定项目。有目录绑定时也可传 `work_directory`，或同时传 `project_id`、`context_id`。 |
| `submit_memory` | 要求提供 `scope` 与 `text`，按下表归档。 |
| `stats` | 统计星云可见目录的条目和关系。 |
| `search_project_memories` | 按已绑定上下文返回结构化项目检索结果，四路模式下包含四路召回明细，命中条目可能附 `profile_kind`。 |
| `get_project_applicable_profiles` | 按绑定上下文查看适用的个人、空间和项目画像、来源与冲突。与 data-agent 共用星域画像接口。 |
| `get_project_profile` | 读取已绑定上下文中全部适用且有效的项目画像，每条含适用规则与来源修订。传 `workspace_id` 和 `work_directory`，或同时传 `workspace_id`、`project_id` 和 `context_id`。 |
| `get_workspace_profile` | 按 `workspace_id` 读取空间画像。可传 `project_id`，查看适用于该项目的画像和适用规则。 |

| `submit_memory.scope` | 补充字段 | 保存位置 |
|---|---|---|
| `personal_profile` | 可选 `tags`、`importance` | 个人画像 |
| `personal_knowledge` | `title` | 个人知识 |
| `business_knowledge` | `title`、`concept_key`、`applicability` 和已绑定的项目范围 | 项目待确认列表，确认后可召回 |

业务知识提交要有项目收录授权。空间记忆候选经独立审核和用户确认后发布。

画像读取无需关键词，返回适用背景、可核对来源和冲突。普通搜索按问题召回，画像身份只作标记。data-agent 的正式任务会从分析画像 HTTP 接口读取个人、空间和项目三个分组，单独保存快照。个人画像、个人知识与业务知识的写入字段见上表。[画像、检索和接口说明](project-memory-spaces.md#三级画像检索和来源)

## 切换旧库

升级时先盘点默认的 `ordinary/mcp`、`NEBULA_DATA_DIR` 指向的旧目录和其中的命名空间。空库可以直接停用并备份。有记录时，MCP 会提示先完成迁移。逐条核对归属和原文，再通过对应的星云入口迁移和验证。感兴趣的旧关系、已归档内容及原始历史需一并核对。独立目录迁移后保留原件备份，再撤去旧目录配置。旧库的 `namespace`、`forget`、`restore`、`compact` 停用。
