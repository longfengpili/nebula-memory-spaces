# 记忆星域 · Nebula Memory Spaces

记忆星域以 [Nebula Memory](https://github.com/yb-zhai/agent-memory) 的提交
[`25adc44`](https://github.com/yb-zhai/agent-memory/commit/25adc44cb9926f1931822b3c7d868072d3c0bf60) 为基线。
原星云面板、普通记忆四臂、MCP 工具、HTTP、Node.js 库、DSH 插件和可选 Hindsight 可照常使用。
首页星图和「记忆总览」使用同一份记忆目录，分为个人画像、个人记忆、空间记忆、项目记忆和资料原件。个人记忆包含知识条目、个人方法和未标记为画像的本地记录。空间记忆是同一空间内可按授权共用的知识，项目记忆归属具体项目。
点击节点查看正文；业务节点还显示归属和确认依据。 资料原件靠近最近确认的关联记忆，其他关联仍可查看。未关联原件集中到「独立资料」，可从原件详情添加关联。待确认候选留在收件箱，项目检索仍按项目绑定和可见范围执行。

「记忆总览」位于 `/memories`。个人画像固定居中，个人知识沿内圈运行，各工作空间沿不同的外圈轨道缓慢移动。进入空间后以空间名称为中心，公共知识和项目沿各自的轨道运行，并默认展开公共知识和最近更新的项目记忆。进入项目后以项目名称为中心，项目知识沿轨道移动，已关联的资料原件跟随对应记忆点。空画像保留导航入口。拖动调整镜头角度，搜索、拖动或打开详情时暂停轨道。
此处展示本机普通库及已确认业务记忆，每条一个点。悬停可见标题和归属，点击打开正文弹窗。
「浏览分类」为五类分别提供入口。个人画像只展示明确标记为画像的记录。已有记忆归入对应类别，尚无记忆分类的原始材料归入「资料原件」。旧库已发布的知识条目归入个人记忆，旧库登记的原始材料归入资料原件。关键词搜索仍使用「检索范围」。
正式业务可使用星云原生存储。旧 data-agent Markdown 接入方式继续兼容历史空间。

## 从空库使用星云原生业务记忆

在「设置 → 记忆管理」（`/memory-settings`）的新建弹窗里登记空间、产品或场景。
空间和项目可修改显示名称。在 data-agent 中选择该业务目录要接入的空间和项目，再由 data-agent 发起绑定。
同一个星云项目可接入多个业务目录，每个目录有独立上下文。在「设置 → 记忆管理」选择项目后，页面的「已绑定的业务目录」
会显示电脑名、业务路径与状态。本机有效目录可逐个解绑，解绑会停止该目录的检索和自动入库。星图仍可查看已收录的原文。
星域用保存在用户目录 `~/.nebula-memory-device.json` 的本机标识区分设备。该文件独立于记忆数据目录，换电脑恢复记忆时由新电脑生成自己的标识。
其他电脑的路径由原电脑核验。旧记录缺少设备标识时显示「设备未登记」，确认原目录确属本机后可从 data-agent 执行 `--claim-device` 补登记。
在另一台电脑从 data-agent 接入原空间和项目。任一有效绑定都能检索该项目的已确认记忆，包括旧目录离线前的口径。结果保留来源上下文，原交付证据按其来源另行核对访问授权。如同步目录带来了失效的旧绑定，经用户确认可用 `--new-context` 分配新编号；平台安装路径随设备登记。本机安装路径变化且旧路径失效时，经用户确认可用 `--reattach-platform` 更新。
如需指定本机接入程序，启动星云前设置 `NEBULA_DATA_AGENT_ROOT` 为 data-agent 工程绝对路径，
并使用当前环境可运行的 Python。

也可以用命令创建原生空间：

```powershell
node scripts/project-memory.mjs create --native --workspace studio-a --name "公司 A"
```

data-agent 通过 `tools/nebula_setup.py bind` 为已登记目录分配上下文并完成接入。
连接只使用 data-agent 的项目索引和绑定；候选、正文、授权、公司审核及升级记录由星云保存在
`NEBULA_SPACES_DIR/business-memory`。获准跨公司保留的个人方法另存 `NEBULA_SPACES_DIR/native-personal`，
只含提炼后的可携带内容。新空间从空库启用。正式业务记忆不会参与普通记忆的自动强化或遗忘。

在「项目设置」开启自动记忆并确认一次授权，或在 data-agent 执行
`tools/knowledge_memory_capture.py authorize`。data-agent 在分析交付收尾时从已保存的任务证据提取可复用口径，
使用 `tools/knowledge_memory_capture.py delivered` 自动写入星云正式项目记忆，并保留原分析审核状态。
条目随即参与项目检索并进入星图。此前进入收件箱的待确认项目候选可在记忆总览的「业务记忆」处理。

空间共用候选由 data-agent 通过 `tools/nebula_memory.py workflow` 提出并记录独立审核，
审核通过后由用户在记忆总览的「业务记忆」确认发布。个人升级仍通过 data-agent 工作流提交确认依据。
普通记忆的自动强化和自动遗忘在「全局行为」标签页保存，独立于项目正式记忆。

每个原生存储目录使用一个星云服务进程负责写入。本机接口依赖本机账号和操作者的信任边界。
交付证据由 data-agent 收尾工具核对，审核记录由实际独立 Reviewer 提交。

原生工作空间仍支持下文的项目画像、版本和别名标记。项目、场景和公司共享检索受当前绑定约束，
项目检索默认纳入个人知识和获准跨公司保留的个人方法，并标记为方法参考。

## 创建历史兼容空间并从 data-agent 接入

先在记忆星域工程目录创建一个工作空间：

```powershell
node scripts/project-memory.mjs create --workspace personal --name "个人"
node scripts/project-memory.mjs create --workspace studio-a --name "公司 A"
```

在该公司的 data-agent 平台目录执行连接。仅在明确接入历史空间时附加 `--legacy`：

```powershell
python -X utf8 tools/nebula_setup.py bind --workspace studio-a --project-id P000001 --nebula-root "<记忆星域工程目录>" --work-directory "<data-agent 已登记的业务目录>"
```

连接保存在业务目录的 `.data-agent/memory-binding.json`，继续使用已有的项目和上下文标识。
打开记忆总览，在搜索框后的「检索范围」选择空间，查看下方接入状态。
旧版 `attach` 和 `bind` 入口保留兼容；对已登记在同一空间的项目执行上述接入命令即可转为由 data-agent 管理。
切换公司时先创建独立空间，再由该公司的 data-agent 绑定项目。

可用 `rename --workspace studio-a --name "<新名称>"` 更新显示名称，数据继续使用相同空间 ID。默认空间保留各旧入口原有的数据目录。
MCP 可用 `workspace_id` 限定检索范围，旧 `namespace` 已停用。
同一普通库由一个写入进程维护，沿用上游的本地 JSONL 使用方式。

本地记忆与登记默认保存在用户目录 `~/.nebula-memory-data`（Windows 为 `%USERPROFILE%\.nebula-memory-data`），首次使用时按需创建。
个人画像使用 `ordinary/personal-profile`。MCP 与网页共用统一记忆，`ordinary/mcp` 仅保留旧数据核对用途。
旧网页默认库 `ordinary/default` 已停用。升级时运行 `node scripts/migrate-personal-profile.mjs`
复制其中的画像并保留记忆 ID。验证画像、关联和召回后，可将旧目录移到数据根之外作备份。
新网页服务的 `POST /api/personal/profile` 接受明确标记 `scope: "personal_profile"` 的画像写入。
两个入口各自维护 JSONL，总览可一起检索。业务记忆、个人经验、绑定和设置也在同一根目录下。
如需改位置，请在 HTTP、MCP 和 CLI 进程中设置同一个 `NEBULA_SPACES_DIR`。
`MEMORY_NEBULA_DATA_DIR` 可覆盖网页普通库。MCP 的旧 `NEBULA_DATA_DIR` 只用于检查是否还有待迁移记录。
从仓库内的旧目录迁移时，先停止星云和 MCP，再把整个 `.nebula-memory-data` 复制到用户目录并核对文件。重启并验证项目绑定、检索和原件后，可以将旧目录移出仓库。如果用户目录没有数据而仓库内已有数据，启动时会提示迁移。已有数据的目录请分别保留，避免合并覆盖。
这是单人本地工作空间隔离，运行进程本身仍依赖操作系统的用户与文件权限。

## 资料原件留存

个人资料在星云工程目录用原件归档命令按来源编号和版本登记。重复传入 `--file` 即可归档同组原件。
授权的业务交付保存候选所引用、核验通过的任务文件。
同一空间、同一项目的同概念现行定义发生变化时，候选暂留「待确认记忆」，等待用户
选择并存、替代或不收录。同批其他符合条件的候选继续自动收录。
替代只作用于当前目录，旧口径保留历史记录，已标注适用版本的旧口径仍可按版本复核。
原件保存在数据根目录的 `source-archive/`，登记记录包含逐文件 SHA-256。
在记忆总览用「全部记忆」搜索资料标题，打开「资料原件」结果后可下载各文件。
聊天导入时先整理结论、决策和可复用规则到 Markdown 总结，再把总结和逐字原件一起登记。
```powershell
node scripts/source-archive.mjs --source-id "<来源编号>" --version "<版本>" --title "<标题>" --file "<对话.md>" --chat-summary "<总结.md>"
```

对已有来源，用星云命令传 `--source-id`、`--version` 和 `--chat-summary` 即可更新总结。
星云在详情、检索和内容关联中使用总结，逐字对话和截图保存在原件下载区。
正式业务搜索仍按项目范围读取口径，原文弹窗可打开与该次交付关联的原件。

## 项目画像、检索和来源

data-agent 负责交付证据核对和发起空间共用候选。明确确认某条长期背景及其适用范围后，
可在记忆星域中将其标为画像，正式 Markdown 原文继续由 data-agent 管理。

```powershell
node scripts/project-memory.mjs annotate --workspace studio-a --work-directory "<业务目录>" --page "knowledge/memory/P000001/时区.md" --profile
node scripts/project-memory.mjs annotate --workspace studio-a --work-directory "<业务目录>" --page "knowledge/memory/P000001/漏斗.md" --alias "注册漏斗" --alias "dws_funnel_di" --version v2
```

标记只对当前项目上下文和当前确认版本生效。原文修订后重新核对和标记。可用
`--no-profile`、`--clear-aliases` 或 `--clear-versions` 清除对应标记。
原生业务默认使用四路召回。词法区分标题、概念标识、别名、适用范围和正文，检索历史可查看排序原因。
业务同义词在 `lib/retrieval-query.mjs` 维护，项目别名跟随已登记条目。
总览分别处理业务口径、方法说明和原件意图，引用的其他资料可单独显示。来源编号及明确版本按原值匹配。
关系召回只从可靠词法命中出发。时间匹配支持指定版本与最近收录。
问题中的单一版本号可用于筛选，也可用 `--version` 明确指定。主结果仅纳入该版本的业务口径。
相关但未标版本的内容可以单独显示为待核对参考。用「最近收录」或 `--recent` 按收录时间优先查看相关口径。
收录日期不代表业务生效日期。查询未要求最近收录时，不按记忆年龄降分。
关系召回按已登记的来源、升级和已开放场景内的同概念关系扩散，最多两跳，路径上的所有条目须在当前查询范围内。
画像仅从当前项目上下文的未限定版本条目中选取，最多三条，不消耗检索名额。
项目结果返回原文相对路径、确认依据、范围和命中原因。相同概念存在不同定义时提示核对。
空间或项目检索成功执行时，为星图单独登记所属空间的最近检索时间，零命中也登记。
全库搜索、个人知识搜索、打开详情、未执行的查询不会更新时间。业务检索不会强化关系、自动遗忘或归档。
用 `--mode lexical` 可对照原词法结果。

搜索框旁的「检索历史」保存实际执行的网页、data-agent、MCP、CLI 和本地 API 检索，包括零命中。
可以按来源、日期、检索词和业务范围筛选，点开查看当时返回的条目、实际条件和入口返回的召回明细。
历史位于本机数据目录的 `search-history/query.jsonl`，一行一条完整记录，最多保留最近 90 天内的 1,000 条。
查询、范围和检索条件相同的记录会更新到列表顶部，保留原编号。首页「试一次召回」不会写入历史。
删除历史不会删除记忆。历史不复制记忆正文或附件。
升级时同时重启网页、MCP 等可能记录检索的旧进程。新版首次写历史时自动合并旧 JSON 文件，旧文件原地保留作备份。之后查询、删除和清空只使用 `query.jsonl`。

- 前台运行 `node server.js`，访问 `http://127.0.0.1:8898/memories`，默认「全部记忆」搜索当前可见的个人画像、个人知识、业务知识和资料原件。选择空间和项目可切换到项目检索。项目搜索涵盖当前已绑定的目录，data-agent 仍按各自目录检索。两个范围都返回四路召回结果，且各自遵循适用范围。原 `/projects` 链接跳转到此处。
- 立体星图以个人为中心，空间内部以公共知识为中心。总览默认就地展开最近更新和最近检索的空间，
  重合时只展开一个。点空间或项目可以进入，拖动旋转，滚轮或双指缩放。
- CLI 运行 `node scripts/project-memory.mjs search --workspace studio-a --work-directory "<业务目录>" --query "注册漏斗" --top-k 5`。
  Python 入口为 `python -X utf8 scripts/knowledge_memory_search.py`，后续参数相同。需要主动重建索引时添加 `--rebuild`；
  日常查询会根据当前 Markdown 文件变化自动刷新。
- MCP 客户端以 `node <工程目录>/mcp-server.mjs` 启动本地源码。调用 `get_project_profile` 或
  `search_project_memories`，传入 `workspace_id` 及 `work_directory`，或一并指定 `project_id` 与 `context_id`。
  经固定空间的客户端可配置 `NEBULA_WORKSPACE_ID`。默认未配置该变量时，普通工具使用原来的默认库。
- HTTP 通过同源本地 `/api` 提供空间、项目、画像、搜索、关系及原文查询。
  JSON 接口只接收登记过的逻辑 ID。支持 `mode=lexical`、`version` 和 `recent=true`。
  四路结果的 `profile` 为独立画像，`version_unverified` 为适用版本待核对的参考。
  `recall` 按路列出已返回的条目和原因，四路明细与 data-agent 共用该响应。
  多目录项目的总览保留项目汇总，并可切换到某个已绑定目录核对 data-agent 对同一查询的返回顺序。

data-agent 在分析范围确认后，按项目侧绑定调用自己的 `tools/nebula_memory.py profile` 或 `search`。打开命中的原文核对适用范围和实际数据来源。
共享 Wiki、未确认草稿和编纂材料仍走 data-agent 原来的入口。

## HTTP 接口

检索统一使用 `GET /api/memories/search?scope=...&query=...`。不同范围要求以下逻辑 ID。

| scope | 逻辑 ID |
| --- | --- |
| `global` | 无 |
| `personal` | 无 |
| `workspace` | `workspace_id` |
| `project` | `workspace_id`、`project_id` |
| `context` | `workspace_id`、`project_id`、`context_id` |

读取正文使用 `GET /api/memories/source?id=...`，下载原件使用 `GET /api/sources/files?id=...&file=0`。导入已确认的项目资料使用 `POST /api/workspaces/{workspace_id}/projects/{project_id}/imports`，分析交付自动记忆使用同一项目资源下的 `POST .../captures`。

## 个人知识与空间共用候选的直接导入

个人资料可通过本机 `POST /api/personal/memories` 写入。传入 `title` 和 `text`。可附加 `original`（`filename`、`base64`、`sha256`）归档一份 PDF。正文用于阅读和检索，PDF 原件可单独下载，整个 JSON 请求上限为 1 MiB。

没有业务目录绑定的跨项目资料，可通过本机 `POST /api/workspaces/{workspace_id}/memory-candidates` 提交。请求使用 JSON，包含 `import_key`、`concept_key`、`title`、`scope`、`definition`、`proposer` 和 `original`（含 `filename`、`base64`、`sha256`）。原件支持 Markdown、Excel、PDF 和 Word（.docx）。PDF 和 Word 原件可以下载，候选正文使用提炼后的内容。相同批次重复提交返回原候选。修改待审核或待发布的固定稿时，用新批次和同一概念标识，并传入旧稿的 `supersedes_id`。旧稿及审核记录保留，新稿单独送审。

适用范围由 `target_scope` 指定：

- `all_projects` 覆盖空间内当前及以后新增的产品和场景。该模式省略 `targets`。
- `all_products` 按项目类型实时判断，覆盖当前和以后新增的产品。该模式省略 `targets`。
- `selected_projects` 传入非空 `targets`，只接受本空间登记的项目 ID。省略 `target_scope` 时默认使用此模式。

- `GET /api/workspaces/{workspace_id}/memory-candidates` 查看待审核及待发布候选。原件可从收件箱下载，也可通过候选资源的 `GET .../{id}/source` 查询。
- 独立审核人通过 `POST /api/workspaces/{workspace_id}/memory-candidates/{id}/reviews` 登记 `reviewer`、`decision`（`PASS` 或 `FAIL`）及 `evidence_ref`。审核人与编纂人须不同。
- 最近一次审核通过后，用户在记忆总览确认发布，或通过 `POST /api/workspaces/{workspace_id}/memory-candidates/{id}/publish` 提交 `confirm: true` 和 `confirmation_ref`。正式条目和原件随后进入星图及适用范围的检索。

## 空间共用与个人经验

产品和场景是同级项目，由 data-agent 管理类型、关系、审批和升级。被批准的关联场景页可供当前产品上下文检索。
空间共用知识只对登记空间中指定的项目可见。项目搜索默认包含个人知识和获准跨公司保留的个人经验，可取消勾选。口径问题优先采用当前项目及适用的空间口径，方法问题可优先返回高度相关的个人知识。已确认的跨层关系只在本次检索允许的范围内参与关系扩散。
业务检索结果标明每条记忆的层级与待复核状态。

CLI 可加 `--layered` 纳入适用的场景及空间共用记忆。
MCP 与 HTTP 可传 `layered: true` 和 `include_personal: true`。
旧客户端省略这些选项时沿用项目内检索范围。公司资料升级应由 data-agent 的现有审核流程发起。

## 验证

```powershell
node --test scripts/test-project-memory.mjs
node scripts/self-test.mjs
npm.cmd run check:encoding:all
```
