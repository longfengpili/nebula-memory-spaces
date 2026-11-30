
# 星域关系链维护

关系维护使用 SQLite v2。在「设置 → 记忆维护」可查看上次巡检时间、下次自动巡检时间、问题数和待确认候选数。

- **自动维护**默认关闭。开启后，入库、修订、替代及原件变更提交时进行增量检查。开启满 7 天后首次自动只读巡检，此后按最近一次自动巡检重新计算间隔。停机错过时，下次启动补跑一次。关闭会取消后续自动巡检与增量检查。
- **立即巡检**在开关关闭时也可使用。手动巡检默认使用全局范围，也可在本页选择空间或项目。手动巡检不调整下次自动巡检时间。
- 点击「未解决问题」的数量可查看当前异常、可访问的记忆和发现时间。修复后从弹窗复查当前范围，异常消失后记为已解决。
- 点击「待确认候选」的数量可比对两条记忆的正文、版本与适用范围，再确认、驳回或暂缓并填写依据。若确认时会替换已有关系，须明确勾选替换。

自动设置、巡检结果、候选和审核记录保存在数据根的同级目录 `.nebula-relation-maintenance/relations.sqlite3`，按数据根区分。需要自定义位置时，使用绝对路径环境变量 `NEBULA_RELATION_MAINTENANCE_DIR`。维护记录可能含项目 ID 和引用证据，应放在私有位置，并随数据根一起备份。正式关系保存于 `nebula.sqlite3` 的 `memory_relations`。

## 命令行只读巡检

```powershell
node scripts/relation-maintenance.mjs audit --data-root "<SQLite 数据根>" --maintenance-dir "<关系维护绝对路径>"
```

可使用 `--workspace-id` 和 `--project-id` 限定范围，项目须带上所属空间。默认输出 JSON，也可用 `--output "<新文件路径>"` 保留报告，文件须放在数据根之外。巡检以只读方式打开使用回滚日志的 SQLite 数据库。若库使用 WAL，先制作一致副本再巡检。巡检重复问题保留原编号，已核对且消失的问题标记为已解决。自动遗漏的入库检查可由下次巡检补上。

## 入库后增量检查

当前只在同一原生工作空间和项目内生成自动候选。已明确替代可生成更新候选，概念和范围相符的条目可生成同概念或差异候选，正文和标题相似产生的相关候选只在增量检查中生成，周巡检优先处理明确的更新或口径差异。不同目录上下文的适用范围仍需核对。失败的入库事务不会登记候选。

## 查看与确认候选

可在「设置 → 记忆维护」审核，也可用下面的命令。即使自动维护关闭，也可查看和审核已有候选。每次指定数据根、端口、空间和项目，以便工具核对实际实例与范围。

```powershell
node scripts/relation-maintenance.mjs candidates --data-root "<SQLite 数据根>" --port 8898 --workspace-id "<空间 ID>" --project-id "<项目 ID>"
node scripts/relation-maintenance.mjs show --data-root "<SQLite 数据根>" --port 8898 --workspace-id "<空间 ID>" --project-id "<项目 ID>" --id "<候选 ID>"
node scripts/relation-maintenance.mjs review --data-root "<SQLite 数据根>" --port 8898 --workspace-id "<空间 ID>" --project-id "<项目 ID>" --id "<候选 ID>" --decision confirm --reviewer "<审核人>" --reason "<核对依据>"
```

先查看两端正文、版本、范围和证据。可选择 `confirm` 确认、`reject` 驳回或 `defer` 暂缓。确认时重新检查两端修订、适用范围和既有关系。任一变更会使旧候选失效，按当前证据重新检查。如果两条记忆已有关系，确认覆盖时额外提供 `--replace-existing` 与理由。

确认结果沿用现有关联写入逻辑，之后可用于原有的项目关系召回。审核记录保留所填审核人、理由、时间和历次决定。本机星域的访问边界继续适用。确认写入和审核回执在同一 SQLite 事务保存，两个数据库都使用回滚日志模式。
