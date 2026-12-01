
# 星域关系链维护

关系维护使用 SQLite v2。在「设置 → 记忆维护」可查看上次巡检时间、下次自动巡检时间、问题数和待确认候选数。

- **自动维护**默认关闭。开启后，入库、修订、替代及原件变更提交时进行增量检查。开启满 7 天后首次自动只读巡检，此后按最近一次自动巡检重新计算间隔。停机错过时，下次启动补跑一次。关闭会取消后续自动巡检与增量检查。
- **立即巡检**在开关关闭时也可使用。手动巡检默认使用全局范围，也可在本页选择空间或项目。手动巡检不调整下次自动巡检时间。
- 点击「未解决问题」或「待确认候选」的数量，会携带当前的空间和项目跳到「记忆审核 → 关系巡检」的对应筛选。巡检事项与记忆候选共用审核队列，全局范围包含无空间归属的问题。
- 从左侧审核队列选择条目，右侧显示详情。问题详情提供异常证据、可访问的记忆和发现时间。修复后可在详情复查当前范围，异常消失后记为已解决。
- 候选详情提供两条记忆的正文、版本与适用范围。正文以 Markdown 对照显示，新增标绿，删除标红，行内改动单独高亮。可确认、驳回或暂缓，处理依据选填。若确认时会替换已有关系，须明确勾选替换。

自动设置、巡检结果、候选和审核记录保存在数据根的同级目录 `.nebula-relation-maintenance/relations.sqlite3`，按数据根区分。需要自定义位置时，使用绝对路径环境变量 `NEBULA_RELATION_MAINTENANCE_DIR`。维护记录可能含项目 ID 和引用证据，应放在私有位置，并随数据根一起备份。正式关系保存于 `nebula.sqlite3` 的 `memory_relations`。

## 命令行只读巡检

```powershell
node scripts/relation-maintenance.mjs audit --data-root "<SQLite 数据根>" --maintenance-dir "<关系维护绝对路径>"
```

可使用 `--workspace-id` 和 `--project-id` 限定范围，项目须带上所属空间。默认输出 JSON，也可用 `--output "<新文件路径>"` 保留报告，文件须放在数据根之外。巡检以只读方式打开使用回滚日志的 SQLite 数据库。若库使用 WAL，先制作一致副本再巡检。巡检重复问题保留原编号，已核对且消失的问题标记为已解决。自动遗漏的入库检查可由下次巡检补上。

## 入库后增量检查

规则巡检在同一原生项目内生成自动候选。已明确替代可生成更新候选，概念和范围相符的条目可生成同概念或差异候选，正文和标题相似产生的相关候选只在增量检查中生成，周巡检优先处理明确的更新或口径差异。不同目录上下文的适用范围仍需核对。失败的入库事务不会登记候选。

## 从 data-agent 提交 AI 建议

在已绑定的项目目录手动运行。先通过 data-agent 项目检索找到两条记忆，按顺序读取正文、已有关系和本次比对快照，再提交建议。两个命令都要求 JSON 输入。

```powershell
python -X utf8 tools/nebula_memory.py workflow relation-pair --work-directory "<项目目录>" --input "<两条记忆.json>"
python -X utf8 tools/nebula_memory.py workflow relation-advice --work-directory "<项目目录>" --input "<关系建议.json>"
```

- 第一条命令的输入包含 `from` 和 `to`，取两条记忆的完整 ID。更新关系按旧条目到新条目排列。
- 第二条命令沿用 `from`、`to`，并传回读取时得到的 `snapshot`。附上 `type`（`same`、`difference`、`related` 或 `update`）、`reason` 和 `quotes`（含 `from`、`to` 原文摘录）。
- `task` 取 `review_existing`、`discover_existing` 或 `match_new`。复核已有关系时，`action` 取 `keep`、`replace` 或 `remove`。发现和匹配用 `add`。
- 星域核验绑定范围、原文和快照。同一对条目的同类规则和 AI 建议合并到同一审核项。确认保留只保存审核回执，替换和撤销需单独勾选。更新候选沿用明确替代依据。

## 后台 AI 关系维护

在「设置 → 记忆维护」用一个全局开关启停 AI 巡检排队，默认关闭。现有「自动维护」也须开启。同一原生空间的全部原生项目自动参与，包括未绑定 data-agent 的项目。目录专属记忆继续核对有效目录绑定。

- 成功入库或修订会登记新增匹配事件。事件与记忆在同一事务提交，服务启动或定时扫描会补放未排队事件。星域按原生项目及可访问目录范围选取条目。
- 每七天安排已有关系复核和存量关系发现。服务停机期间到期的扫描会在重启后补跑。全局开关首次启用后七天开始周期扫描。
- 跨项目优先比较有共同概念标识、明确引用或关键词线索的条目。支持同概念、差异和引用。待确认候选显示双方项目、AI 依据和原文摘录。已有跨项目关系也纳入同类复核。
- 每个项目或有效目录、每次每类最多 1 至 5 对，默认为 3 对。项目内先考虑规则和关键词结果，再轮换部分没有共同词的旧条目。跨项目可比条目按项目轮流进入本次限额。同一项目的共享条目对只分派给一个绑定目录。
- 同一对未关联记忆的同一修订，在新增匹配和存量发现中共用去重记录。已有关系复核单独去重。任务领取有效期五分钟。失败最多尝试三次。条目或已有关系变化时，旧任务标为失效。
- 待处理任务保存条目 ID、归属范围、修订快照和领取状态。领取和人工确认时重新核对两侧权限及证据。确认后，关联只在原有访问权限同时覆盖两端时可用于检索。

全局启停、积压和实例授权显示在星域设置页。「巡检 Agent 授权与启动」可签发、下载和撤销本机实例凭证。签发新授权后旧凭证失效。通过 data-agent 的 HTTP 命令或 MCP 工具手动消费同一份队列。关闭开关暂停已有任务，重新开启后可接续。Agent 使用方式见 data-agent 的《星云项目记忆说明》。

HTTP 巡检 API 提供 `GET /api/relation-inspector/status`、`POST /api/relation-inspector/claim` 和 `POST /api/relation-inspector/finish`，要求 `Authorization: Bearer` 凭证和 `X-Nebula-Inspector-Instance` 实例标识。MCP 暴露对应队列、领取和回传工具。

维护库的 `relation_inspector_authorization` 保存实例凭证的 SHA-256 摘要。`relation_ai_automation` 按数据根保存全局开关、每批上限和周期时间。`relation_ai_jobs` 保存任务编号、范围、条目 ID 和快照、状态、尝试次数、可领取时间、租约及已登记的候选编号。

## 查看与确认候选

可在「记忆审核 → 关系巡检」审核，也可用下面的命令。即使自动维护关闭，也可查看和审核已有候选。每次指定数据根、端口、空间和项目，以便工具核对实际实例与范围。

```powershell
node scripts/relation-maintenance.mjs candidates --data-root "<SQLite 数据根>" --port 8898 --workspace-id "<空间 ID>" --project-id "<项目 ID>"
node scripts/relation-maintenance.mjs show --data-root "<SQLite 数据根>" --port 8898 --workspace-id "<空间 ID>" --project-id "<项目 ID>" --id "<候选 ID>"
node scripts/relation-maintenance.mjs review --data-root "<SQLite 数据根>" --port 8898 --workspace-id "<空间 ID>" --project-id "<项目 ID>" --id "<候选 ID>" --decision confirm --reviewer "<审核人>" --reason "<核对依据>"
```

先查看两端正文、版本、范围和证据。可选择 `confirm` 确认、`reject` 驳回或 `defer` 暂缓。确认时重新检查两端修订、适用范围和既有关系。任一变更会使旧候选失效，按当前证据重新检查。如果两条记忆已有关系，确认覆盖时额外提供 `--replace-existing` 与理由。

确认结果沿用现有关联写入逻辑，之后可用于原有的项目关系召回。网页审核沿用「网页手动审核」标识，无需填写审核人。审核记录保留来源标识、时间和历次决定，填写处理依据时也会保留。命令行审核仍需提交审核人和理由。本机星域的访问边界继续适用。确认写入和审核回执在同一 SQLite 事务保存，两个数据库都使用回滚日志模式。
