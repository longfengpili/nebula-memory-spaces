# MCP 接入星云记忆

MCP 保留 stdio 接入。启动本机星云后，MCP 的 `search_memories` 和记忆总览共享检索与权限规则。指定工作空间、项目或已绑定的业务目录时，使用对应范围。

本机 stdio MCP 随启动星域的系统账号自动接入已认领实例。本人远程使用时，在支持 OAuth 的客户端填写实例 HTTPS 地址加 `/mcp`，在浏览器确认本人授权。远程团队成员可在支持 OAuth 的 MCP 客户端填写星域 HTTPS 地址加 `/mcp`，按提示完成成员授权。[远程 MCP 接入](远程MCP授权.md)

## 本机 stdio 连接

先运行星云 `node bin/nebula.mjs serve`，再在 MCP 客户端中配置本地源码入口。例如：

```json
{
  "mcpServers": {
    "nebula-memory": {
      "command": "node",
      "args": ["/path/to/nebula-memory-spaces/bin/nebula.mjs", "mcp"],
      "env": { "MEMORY_NEBULA_PORT": "8898" }
    }
  }
}
```

`MEMORY_NEBULA_PORT` 默认为 8898。星云使用自定义记忆根目录时，MCP 和星云都需要设置相同的 `NEBULA_SPACES_DIR`。如设置了 `NEBULA_WORKSPACE_ID`，则为项目操作提供默认工作空间。

团队模式可为每个 MCP 客户端签发独立凭证，使用服务端授予的范围查询和提交。[团队接入与授权](团队接入.md)

## 工具

| 工具 | 行为 |
|---|---|
| `search_memories` | 返回与 HTTP 完全一致的结构化检索结果，包括命中顺序、各路召回明细及可用性。`scope` 支持 `global/personal/workspace/project/context`。省略时按已给范围推断。支持 `top_k`、`mode`、`version`、`as_of`、`recent`、`updated_after`、`layered`、`include_personal`；目录范围可用绑定目录或项目与上下文 ID 定位。 |
| `get_wiki_index` | 按授权读取已发布主题。首屏可随 search_memories 的 include_wiki_index 返回。 |
| `get_wiki_topic` | 指定 topic_id，展开子主题和来源。翻页携带 wiki_revision 与 offset。 |
| `get_memory` | 使用来源所属范围和 memory_id 查看记忆正文。 |
| `get_memory_source` | 按来源所属范围和 memory_id 读取有权查看的原文。 |
| `verify_wiki_evidence` | 显式要求或获自主授权时按个人、空间或项目核验，source_ids 最多三个，可能产生模型费用。 |
| `submit_memory` | 要求提供 `scope` 与 `text`，按下表归档。 |
| `get_memory_stats` | 统计星云可见目录的条目和关系。 |
| `create_profile` | 本机模式创建个人文本画像。团队模式也可在已授权的空间和项目中创建文本画像。个人层传 `layer=personal`、`source_type=text`、`title`、`text`。可附 `tags` 和 `importance`。 |
| `get_applicable_profiles` | 统一读取个人、空间及项目适用画像。见下方范围与参数。 |
| `list_reviews` | 管理员查看审核队列，默认待处理。按 `kind`、`status`、空间或项目筛选，`offset` 从 0 开始，`limit` 默认 50、最多 100。 |
| `get_review` | 按列表中的 `review_id` 查看审核详情及审核记录。 |
| `get_review_source` | 按 `review_id` 查看来源、引文或关联端点。 |
| `get_inspection_queue` | 查看已授权星域实例的巡检队列。 |
| `claim_inspection_task` | 领取一项关系巡检或画像推荐，可用 `capabilities` 指定任务类型。 |
| `submit_inspection_result` | 按任务和租约回传结果、跳过或重试。 |

管理员本人通过本机 API 使用 `GET /api/reviews`，远程本人 API 连接使用 `GET /api/team/reviews`。在对应路径后追加 `/{review_id}` 或 `/{review_id}/source` 可查看详情和来源。与网页采用相同筛选时，队列包含 Wiki 主题调整和描述增强。`counts` 按网页类型统计分页前的条数，未出现的类型为零。巡检问题在 `issues` 中单列，计入关系巡检和 `queue_total`。`total` 仅用于 `items` 翻页。如有 `errors`，对应类型的数量未知。

以上三个 MCP 工具只读。普通成员和 data-agent 不能通过这些入口查看全局审核队列。审核决定由管理员在星域办理，巡检任务回传不会代替审核。

| `submit_memory.scope` | 补充字段 | 保存位置 |
|---|---|---|
| `personal` | `title` | 个人知识 |
| `workspace`（团队模式） | `workspace_id`、`title` | 空间记忆候选，进入审核 |
| `project` | `title`、`concept_key`、`applicability` 和已绑定的项目范围 | 项目待确认列表，确认后可召回 |

业务知识提交要有项目收录授权。空间记忆候选经独立审核和用户确认后发布。

### 查询画像

`get_applicable_profiles` 必须传 `scope`。返回 `scope`、所请求的画像层及 `conflicts`。

| `scope` | 必要参数 | 默认返回 |
|---|---|---|
| `personal` | 无绑定参数 | `personal` |
| `workspace` | `workspace_id`，可选 `project_id` 筛选空间画像的适用项目 | `personal`、`workspace` |
| `project` | `workspace_id` 和 `project_id`，可选 `context_id`。也可使用 `workspace_id` 和已绑定的 `work_directory` | `personal`、`workspace`、`project` |

可用 `layer` 仅返回范围内的一层。比如 `{"scope":"workspace","workspace_id":"studio-a","layer":"workspace"}` 只读取空间层。所有范围统一使用 `GET /api/profiles/applicable`，与 data-agent 的适用画像查询一致。画像读取无需关键词，返回适用背景、可核对来源和冲突。普通搜索按问题召回，画像身份只作标记。data-agent 的正式任务会从分析画像 HTTP 接口读取个人、空间和项目三个分组，单独保存快照。个人知识与业务知识的写入字段见上表。[画像、检索和接口说明](project-memory-spaces.md#三级画像检索和来源)

### 领取和回传巡检任务

使用已授权实例和现有巡检授权文件。默认可领取关系与画像任务。如只处理画像，传 `{"capabilities":["recommend_profile"]}`。领取结果包含 `task`、`scope` 和 `lease`。画像任务的 `scope.layer` 标明个人、空间或项目，回传 `{"id":"任务 ID","lease":"租约","result":{"reason":"推荐理由","quote":"连续原文"}}`。候选继续由星域网页审核。

## 切换旧库

升级时先盘点默认的 `ordinary/mcp`、`NEBULA_DATA_DIR` 指向的旧目录和其中的命名空间。空库可以直接停用并备份。有记录时，MCP 会提示先完成迁移。逐条核对归属和原文，再通过对应的星云入口迁移和验证。感兴趣的旧关系、已归档内容及原始历史需一并核对。独立目录迁移后保留原件备份，再撤去旧目录配置。旧库的 `namespace` 参数已停用。`forget`、`restore`、`compact` 已从 MCP 工具列表移除，记忆维护可在星域进行。

## 如何处理检索中的争议

先检查 `verification.level`。收到 `disputed` 时保留原文供排查，争议项不得作为确定结论。收到 `required` 时须有充分引文，权限不足则报告缺口。普通搜索不会自动调用模型。参考[核验分级和审核流程](wiki-verification-plan.md#使用与边界)。
