# 记忆星域 · Nebula Memory Spaces

记忆星域以 [Nebula Memory](https://github.com/yb-zhai/agent-memory) 的提交
[`25adc44`](https://github.com/yb-zhai/agent-memory/commit/25adc44cb9926f1931822b3c7d868072d3c0bf60) 为基线。
原星云面板、普通记忆四臂、MCP 工具、HTTP、Node.js 库、DSH 插件和可选 Hindsight 可照常使用。
项目记忆使用本机的 data-agent Markdown 确认页，索引可重建。

## 创建空间并从 data-agent 接入

先在记忆星域工程目录创建一个工作空间：

```powershell
node scripts/project-memory.mjs create --workspace personal --name "个人"
node scripts/project-memory.mjs create --workspace studio-a --name "公司 A"
```

在该公司的 data-agent 平台目录执行连接：

```powershell
python -X utf8 tools/nebula_memory.py connect --workspace studio-a --nebula-root "<记忆星域工程目录>" --work-directory "<已登记且已有记忆绑定的业务目录>"
```

连接保存在业务目录的 `.data-agent/memory-binding.json`，继续使用已有的项目和上下文标识。
打开项目记忆页的「设置」，选择对应工作空间查看接入状态。
旧版 `attach` 和 `bind` 入口保留兼容；对已登记在同一空间的项目执行上述接入命令即可转为由 data-agent 管理。
切换公司时先创建独立空间，再由该公司的 data-agent 绑定项目。

可用 `rename --workspace studio-a --name "<新名称>"` 更新显示名称，数据继续使用相同空间 ID。默认空间保留各旧入口原有的数据目录。
命名空间的普通记忆可通过 MCP 的 `workspace_id` 选择，各空间内还可继续使用原有的 `namespace`。
同一普通库由一个写入进程维护，沿用上游的本地 JSONL 使用方式。

注册信息默认保存在本机用户目录下的 `.nebula-memory-spaces`。
如需改位置，请在 HTTP、MCP 和 CLI 进程中设置同一个 `NEBULA_SPACES_DIR`。
目录包含本机业务路径，备份或迁移时应与各自有权保留的数据一起处理。
这是单人本地工作空间隔离，运行进程本身仍依赖操作系统的用户与文件权限。

## 项目画像、检索和来源

data-agent 继续负责候选、用户确认和发布。明确确认某条长期背景及其适用范围后，
可在记忆星域中将其标为画像，正式 Markdown 原文继续由 data-agent 管理。

```powershell
node scripts/project-memory.mjs annotate --workspace studio-a --work-directory "<业务目录>" --page "knowledge/memory/P000001/时区.md" --profile
node scripts/project-memory.mjs annotate --workspace studio-a --work-directory "<业务目录>" --page "knowledge/memory/P000001/漏斗.md" --alias "注册漏斗" --alias "dws_funnel_di" --version v2
```

标记只对当前项目上下文和当前确认版本生效。原文修订后重新核对和标记。可用
`--no-profile`、`--clear-aliases` 或 `--clear-versions` 清除对应标记。
已有页面无需补全可选字段即可搜索。指定版本时仅返回明确标注该版本的页面。
画像仅从当前项目上下文的未限定版本条目中选取，最多三条，不消耗检索名额。
项目结果返回原文相对路径、确认依据、范围和命中原因。相同概念存在不同定义时提示核对。
查询不会更新访问状态、训练关系、自动合并、归档或把问题写入查询轨迹。

- 前台运行 `node server.js`，访问 `http://127.0.0.1:8898/`，进入「项目记忆」。
- CLI 运行 `node scripts/project-memory.mjs search --workspace studio-a --work-directory "<业务目录>" --query "注册漏斗" --top-k 5`。
  Python 入口为 `python -X utf8 scripts/knowledge_memory_search.py`，后续参数相同。需要主动重建索引时添加 `--rebuild`；
  日常查询会根据当前 Markdown 文件变化自动刷新。
- MCP 客户端以 `node <工程目录>/mcp-server.mjs` 启动本地源码。调用 `project_profile_get` 或
  `project_memory_search`，传入 `workspace_id` 及 `work_directory`，或一并指定 `project_id` 与 `context_id`。
  经固定空间的客户端可配置 `NEBULA_WORKSPACE_ID`。默认未配置该变量时，普通工具使用原来的默认库。
- HTTP 通过同源本地 `/api/project-memory/` 提供空间、项目、画像、搜索、关系及原文查询。
  JSON 接口只接收登记过的逻辑 ID。可视化关系标明同概念页面，候选排序仍使用词法结果。

data-agent 在分析范围确认后，按项目侧绑定调用自己的 `tools/nebula_memory.py profile` 或 `search`。打开命中的原文核对适用范围和实际数据来源。
共享 Wiki、未确认草稿和编纂材料仍走 data-agent 原来的入口。

## 公司共用与个人经验

产品和场景是同级项目，由 data-agent 管理类型、关系、审批和升级。被批准的关联场景页可供当前产品上下文检索。
公司共用知识只对声明的公司与项目可见。个人经验在项目页勾选后加入结果。
记忆星域的项目页标明每条结果的层级与待复核状态。

CLI 可在原查询命令后加 `--layered`，需要个人方法时再加 `--include-personal`。
MCP 与 HTTP 可传 `layered: true` 和 `include_personal: true`。
旧客户端省略这些选项时沿用项目内检索范围。公司资料升级应由 data-agent 的现有审核流程发起。

## 验证

```powershell
node --test scripts/test-project-memory.mjs
node scripts/self-test.mjs
npm.cmd run check:encoding:all
```
