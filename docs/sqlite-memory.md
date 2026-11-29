# SQLite 存储与迁移

数据根使用 %USERPROFILE%\.nebula-memory-data，或由 NEBULA_SPACES_DIR 指定。新存储包含 nebula.sqlite3 和 sources/。记忆正文、画像范围、项目绑定、来源登记、审核、关联、设置和检索历史保存在 SQLite，Excel、PDF 和截图等归档原件保存在 sources/。备份时把同一时点的数据库和原件一起保存。

## 从旧库迁移

1. 停止读写旧库的应用和 MCP 写入者，准备一份完整副本。旧库路径用于计算旧画像引用。从副本迁移时通过 --legacy-root 指向迁移前的绝对数据根。
2. 确认迁移目标为尚未创建的目录，然后运行以下命令。

   ~~~powershell
   node scripts/migrate-memory-sqlite.mjs --source <旧库副本> --destination <新目标> --legacy-root <原数据根>
   ~~~

3. 检查迁移记录数、SQLite 完整性和原件 SHA-256。用备用端口启动服务，确认检索、星图、画像、原件和 data-agent 目录绑定后再切换。失败时重新选择空目标运行。
4. 停止旧服务后，将通过验证的新目录配置为正式数据根。保留完整的旧库副本以便回退。

正式运行由星域统一写入。项目自动记忆和审核流程沿用原有授权边界。记忆总览的时间筛选和右侧最近更新列表按正式更新时间读取。原件或正文等正式内容变化才记为更新，浏览和检索只记录使用情况。
