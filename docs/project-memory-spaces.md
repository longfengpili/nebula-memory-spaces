# 记忆星域 · Nebula Memory Spaces

记忆星域以 [Nebula Memory](https://github.com/yb-zhai/agent-memory) 的提交
[`25adc44`](https://github.com/yb-zhai/agent-memory/commit/25adc44cb9926f1931822b3c7d868072d3c0bf60) 为基线。
原星云面板、个人与业务记忆四路召回、MCP 工具、HTTP、Node.js 库、DSH 插件和可选 Hindsight 可照常使用。
首页星图和「记忆总览」使用同一份记忆目录。个人层提供个人画像与个人知识。空间层提供空间画像与空间记忆。产品和场景都是空间下的项目，项目层提供项目画像与项目记忆。「个人记忆」是总览中的展示名称，包含个人知识和已提炼的个人方法。可关联的文件和报告显示在「资料原件」。
点击节点查看正文；业务节点还显示归属和确认依据。 资料原件靠近最近确认的关联记忆，其他关联仍可查看。未关联原件集中到「独立资料」，可从原件详情添加关联。待确认候选留在收件箱，项目检索仍按项目绑定和可见范围执行。

「记忆总览」位于 `/memories`。个人画像固定居中，个人知识沿内圈运行，各工作空间沿不同的外圈轨道缓慢移动。进入空间后以空间名称为中心，空间记忆和项目沿各自的轨道运行，并默认展开空间记忆和最近更新的项目记忆。进入项目后以项目名称为中心，项目知识沿轨道移动，已关联的资料原件跟随对应记忆点。空画像保留导航入口。拖动调整镜头角度，搜索、拖动或打开详情时暂停轨道。
此处展示本机普通库及已确认业务记忆，每条一个点。悬停可见标题和归属，点击打开正文弹窗。
「浏览分类」可筛选个人画像、个人记忆、空间记忆、项目记忆和资料原件。选定空间或项目后，可查看对应的画像、适用范围和原文来源。关键词搜索仍使用「检索范围」。
正式业务可使用星云原生存储。旧 data-agent Markdown 接入方式继续兼容历史空间。

~~~mermaid
flowchart TB
  U["个人"] --> UP["个人画像"]
  U --> UM["个人知识"]
  W["空间"] --> WP["空间画像"]
  W --> WM["空间记忆"]
  W --> P["项目：产品或场景"]
  P --> PP["项目画像"]
  P --> PM["项目记忆"]
  WP -.-> WM
  PP -.-> PM
  UP --> AL["正式分析加载适用画像"]
  WP --> AL
  PP --> AL
  WM --> S["统一关键词检索"]
  PM --> S
  UM --> S
~~~

虚线表示画像引用正式记忆。各组画像按适用范围加载，原件仍从对应的记忆条目查看。

## 用 Codex 手动巡检

在运行星域的电脑上，用 Codex 打开星域安装目录。进入「设置 → 记忆巡检 → 用 Codex 手动处理」，使用已签发的有效授权，或点击签发并下载。重新签发或撤销会使旧授权失效。只向 Codex 提供授权文件的本机路径。

首次连接时复制以下指令并替换路径。

```text
请读取星域的手动巡检规则。运行 node bin/nebula.mjs inspect connect --input "<授权文件完整路径>" 导入授权，再用 inspect status 回报实例、端口和待办数量。这次只核验连接。
```

核对实例与端口后，发送「处理星域待巡检任务，本次最多 10 项」。先核对队列，然后每次用 `inspect claim` 领取一项任务，用 `inspect finish --input <结果 JSON 路径>` 提交编号、租约与结果。队列为空或达到指定上限时，报告领取、建议、跳过、失败和剩余待办数量。初次核验授权与查看状态都只读，不会领取任务。

- 关系建议需给出两端连续原文、适用范围和判断依据。证据不足时提交 `skip`。只使用当前任务允许读取的材料。
- 画像推荐需说明适用层级及适合提前加载的依据，并提供原正文中的连续摘录，最多 600 字。
- 建议在星域「记忆审核」确认。MCP 客户端可用 `get_inspection_queue`、`claim_inspection_task` 和 `submit_inspection_result` 操作同一队列。

### 手动巡检中断后恢复

1. 先用 `node bin/nebula.mjs inspect status` 核对实例、端口和队列状态，确认原授权仍有效、巡检仍开启。查看原领取响应中的任务编号 `id` 和到期时间 `lease_expires_at`。租约自领取起有效 5 分钟，到期时刻起失效。
2. 租约仍有效时，核对当前证据后，用原任务编号和租约执行 `node bin/nebula.mjs inspect finish --input "<结果 JSON 路径>"`。如果提交后断线且租约仍有效，可以重传同一份结果。已登记的结果会返回原回执，只登记一次。
3. 租约已到期或回传提示领取失效时，执行 `node bin/nebula.mjs inspect claim`，由队列按当前策略分配任务。只有重领到同一 `id`，且重新核对当前证据、版本和适用范围后原结论仍成立，才可复用已有分析。更新结果 JSON 中的 `lease` 后再回传，旧租约已失效。
4. 若领到其他任务，按新任务及其证据独立分析。若队列没有返回任务，报告当前状态并结束本次处理。

授权默认存于 `~/.nebula-memory/inspection-auth.json`。CLI 的 `--auth-file` 和 `NEBULA_INSPECTOR_AUTH_FILE` 可指定路径。已有 data-agent 巡检授权可继续读取。

## 从空库使用星云原生业务记忆

在「设置 → 记忆管理」（`/memory-settings`）的新建弹窗里登记空间、产品或场景。
空间和项目可修改显示名称。在 data-agent 中选择该业务目录要接入的空间和项目，再由 data-agent 发起绑定。
同一个星云项目可接入多个业务目录，每个目录有独立上下文。在「设置 → 记忆管理」选择项目后，页面的「已绑定的业务目录」
会显示电脑名、业务路径与状态。本机目录可逐个撤销绑定。撤销在星域立即生效，停止该目录的检索和自动入库。data-agent 在核验绑定时同步撤销，重新绑定使用新上下文。星图仍可查看已收录的原文。
星域用保存在用户目录 `~/.nebula-memory-device.json` 的本机标识区分设备。该文件独立于记忆数据目录，换电脑恢复记忆时由新电脑生成自己的标识。
其他电脑的路径由原电脑核验。旧记录缺少设备标识时显示「设备未登记」，确认原目录确属本机后可从 data-agent 执行 `--claim-device` 补登记。
在另一台电脑从 data-agent 接入原空间和项目。任一有效绑定都能检索该项目的已确认记忆，包括旧目录离线前的口径。结果保留来源上下文，原交付证据按其来源另行核对访问授权。如同步目录带来了失效的旧绑定，经用户确认可用 `--new-context` 分配新编号；平台安装路径随设备登记。本机安装路径变化且旧路径失效时，经用户确认可用 `--reattach-platform` 更新。
项目编号由星域分配。data-agent 通过已认领实例的本人连接发起目录绑定。

也可以用命令创建原生空间：

```powershell
node bin/nebula.mjs project create --native --workspace studio-a --name "公司 A"
```

在 data-agent 平台根目录运行绑定命令，为已登记的业务目录分配上下文。

```powershell
python -X utf8 -m data_agent memory setup bind --workspace studio-a --project-id P000001 --work-directory "<data-agent 已登记的业务目录>"
```

连接只使用 data-agent 的项目索引和绑定；候选、正文、授权、空间审核及升级记录由星云保存在
`NEBULA_SPACES_DIR/business-memory`。获准跨公司保留的个人方法另存 `NEBULA_SPACES_DIR/native-personal`，
只含提炼后的可携带内容。新空间从空库启用。正式业务记忆不会参与普通记忆的自动强化或遗忘。

新建项目默认开启自动记忆，可在创建时取消勾选。通过接口创建项目时，省略 `auto_memory` 也会默认开启。
已登记项目沿用原项目开关。有效绑定默认继承该开关。data-agent 的 `python -m data_agent memory capture authorize` 和 `revoke` 只调整当前目录。自动收录须同时满足项目开关已开启、绑定有效、目录已授权或继承。data-agent 在分析交付收尾时从已保存的任务证据提取可复用口径，
使用 `python -m data_agent memory capture delivered` 自动写入星云正式项目记忆，并保留原分析审核状态。交付请求只附当前任务已核验且获准归档的原件，合计最多 8 MiB。签发后可从星域归档查看证据。
条目随即参与项目检索并进入星图。此前进入收件箱的待确认项目候选可在记忆总览的「业务记忆」处理。

data-agent 可通过 `python -m data_agent memory workflow` 提出空间记忆候选。在「记忆审核」页核对正文、原件和适用项目后，点「通过并发布」即可直接发布。选择「审核不通过」时填写原因，候选移到「审核未通过」。原件和审核记录可继续查看，修订稿重新送审后会进入待处理队列。星域记录审核途径、结论和时间。个人升级仍通过 data-agent 工作流提交确认依据。
普通记忆的自动强化和自动遗忘在「全局行为」标签页保存，独立于项目正式记忆。

每个原生存储目录使用一个星云服务进程负责写入。本机接口依赖本机账号和操作者的信任边界。
交付证据由 data-agent 收尾工具核对，审核记录由实际独立 Reviewer 提交。

原生工作空间支持画像配置、版本和别名标记。项目、场景和空间记忆检索遵守当前绑定与适用范围，
项目检索默认纳入个人知识和获准跨公司保留的个人方法，并标记为方法参考。

## 创建历史兼容空间并从 data-agent 接入

先在记忆星域工程目录创建一个工作空间：

```powershell
node bin/nebula.mjs project create --workspace personal --name "个人"
node bin/nebula.mjs project create --workspace studio-a --name "公司 A"
```

确认接入历史空间，并核对业务目录已登记的项目和上下文后，在 data-agent 平台根目录运行以下命令。

```powershell
python -X utf8 -m data_agent memory connect --legacy --workspace studio-a --nebula-root "<记忆星域工程目录>" --work-directory "<data-agent 已登记的业务目录>"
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
新网页服务的 `POST /api/profiles` 接受明确标记 `layer: "personal", source_type: "text"` 的画像写入。
两个入口各自维护 JSONL，总览可一起检索。业务记忆、个人经验、绑定和设置也在同一根目录下。
如需改位置，请在 HTTP、MCP 和 CLI 进程中设置同一个 `NEBULA_SPACES_DIR`。
`MEMORY_NEBULA_DATA_DIR` 可覆盖网页普通库。MCP 的旧 `NEBULA_DATA_DIR` 只用于检查是否还有待迁移记录。
从仓库内的旧目录迁移时，先停止星云和 MCP，再把整个 `.nebula-memory-data` 复制到用户目录并核对文件。重启并验证项目绑定、检索和原件后，可以将旧目录移出仓库。如果用户目录没有数据而仓库内已有数据，启动时会提示迁移。已有数据的目录请分别保留，避免合并覆盖。
这是单人本地工作空间隔离，运行进程本身仍依赖操作系统的用户与文件权限。

## 资料原件留存

SQLite 模式下归档原件位于数据根的 `sources/`，正文和归档元数据由 SQLite 保存。记忆详情可直接读取正文、关联和原件。 [迁移及备份说明](sqlite-memory.md)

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

## 三级画像、检索和来源

在「设置 → 记忆管理」选择画像与对应的记忆入口。空间和项目画像引用原记忆的条目 ID、正文和原件。在画像中停用条目后，原记忆仍在原来的检索范围内可查。

| 层级 | 如何配置 | 正式分析加载条件 |
| --- | --- | --- |
| 个人画像 | 对现有个人画像条目开启「用于正式分析」 | 条目有效且已开启。用于协作、核对与交付偏好 |
| 空间画像 | 从已发布的空间记忆中选入 | 条目有效且符合当前项目的适用范围，包括全部项目、全部产品和指定项目 |
| 项目画像 | 从已确认的项目记忆中选入。项目有多个有效绑定时，按目录上下文管理 | 条目仍适用于当前绑定上下文，且未限定到单独版本 |

正式分析开始时，data-agent 读取以上三组全部合格画像，保存到本次任务快照。个人偏好用于决定协作和交付方式，采用的业务口径来自适用的空间或项目规则。冲突与双方来源单独返回，提交给当前任务的口径确认。失效或待复核的画像会在管理入口显示状态。

data-agent 负责交付证据核对和发起空间记忆候选。项目画像也可以用现有 CLI 标记：

```powershell
node bin/nebula.mjs project annotate --workspace studio-a --work-directory "<业务目录>" --page "knowledge/memory/P000001/时区.md" --profile
node bin/nebula.mjs project annotate --workspace studio-a --work-directory "<业务目录>" --page "knowledge/memory/P000001/漏斗.md" --alias "注册漏斗" --alias "dws_funnel_di" --version v2
```

标记只对当前项目上下文和当前确认版本生效。原文修订后重新核对和标记。可用
`--no-profile`、`--clear-aliases` 或 `--clear-versions` 清除对应标记。
原生业务默认使用四路召回。词法区分标题、概念标识、别名、适用范围和正文，检索历史可查看排序原因。
业务同义词在 `lib/recall/retrieval-query.mjs` 维护，项目别名跟随已登记条目。
总览分别处理业务口径、方法说明和原件意图，引用的其他资料可单独显示。来源编号及明确版本按原值匹配。
关系召回只从可靠词法命中出发。时间匹配支持指定版本与最近收录。
问题中的单一版本号可用于筛选，也可用 `--version` 明确指定。主结果仅纳入该版本的业务口径。
相关但未标版本的内容可以单独显示为待核对参考。用「最近收录」或 `--recent` 按收录时间优先查看相关口径。
收录日期不代表业务生效日期。查询未要求最近收录时，不按记忆年龄降分。
关系召回按已登记的来源、升级和已开放场景内的同概念关系扩散，最多两跳，路径上的所有条目须在当前查询范围内。
画像读取不使用关键词，返回全部适用条目。普通搜索继续按问题和范围排序，命中原记忆时可显示画像标记，同一条记忆只显示一次。正式分析加载的画像单列，不占用关键词结果的 `top_k`。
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

- 前台运行 `node bin/nebula.mjs serve`，访问 `http://127.0.0.1:8898/memories`，默认「全部记忆」搜索当前可见的个人画像、个人知识、业务知识和资料原件。选择空间和项目可切换到项目检索。项目搜索涵盖当前已绑定的目录，data-agent 仍按各自目录检索。两个范围都返回四路召回结果，且各自遵循适用范围。原 `/projects` 链接跳转到此处。
- 立体星图以个人为中心，空间内部以空间记忆为中心。总览默认就地展开最近更新和最近检索的空间，
  重合时只展开一个。点空间或项目可以进入，拖动旋转，滚轮或双指缩放。
- CLI 运行 `node bin/nebula.mjs project search --workspace studio-a --work-directory "<业务目录>" --query "注册漏斗" --top-k 5`。
  Python 入口为 `python -X utf8 scripts/knowledge_memory_search.py`，后续参数相同。需要主动重建索引时添加 `--rebuild`；
  日常查询会根据当前 Markdown 文件变化自动刷新。
- MCP 客户端以 `node <工程目录>/bin/nebula.mjs mcp` 启动本地源码。使用 `get_applicable_profiles` 按个人、空间和项目范围查看适用画像，可用 `layer` 只看一层。
  调用 `search_memories` 或读取项目范围画像时，传入 `workspace_id` 及 `work_directory`，或一并指定 `project_id` 与 `context_id`。
  经固定空间的客户端可配置 `NEBULA_WORKSPACE_ID`。默认未配置该变量时，普通工具使用原来的默认库。
- HTTP 通过同源本地 `/api` 提供空间、项目、画像、搜索、关系及原文查询。
  JSON 接口只接收登记过的逻辑 ID。支持 `mode=lexical`、`version` 和 `recent=true`。
  搜索响应的 `profile` 与 `recall.profile` 说明该次召回中的画像分路，`version_unverified` 为适用版本待核对的参考。
  `recall` 按路列出已返回的条目和原因，四路明细与 data-agent 共用该响应。
  多目录项目的总览保留项目汇总，并可切换到某个已绑定目录核对 data-agent 对同一查询的返回顺序。

data-agent 在正式任务首次带任务编号检索前，按项目绑定读取分析画像，保存到 `planning/memory-profile.json`。搜索继续沿用同一任务编号和范围。需要单独查看项目画像时，可运行 `python -m data_agent memory profile`。打开采用条目的原文核对适用范围和实际数据来源。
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

读取正文使用 `GET /api/memories/{id}`，下载原件使用 `GET /api/sources/{archive_id}/files/0`。导入已确认的项目资料使用 `POST /api/workspaces/{workspace_id}/projects/{project_id}/imports`，分析交付自动记忆使用同一项目资源下的 `POST .../captures`。

### 画像接口

| 方法和路径 | 参数与返回 |
| --- | --- |
| 管理画像 | `GET /api/profiles?scope=personal/workspace/project`。空间层传 `workspace_id`，项目层另传 `project_id`，可选 `context_id`。`items` 是已启用条目，`entries` 包含可管理的画像与来源，条目的 `layer` 表示归属层级。 |
| 创建文本画像 | `POST /api/profiles`。传 `layer`、`source_type=text`、`title`、`text`，可传 `enabled`，默认停用。 |
| 选用来源记忆 | `POST /api/profiles`。传 `layer`、`source_type=memory`、适用范围、`source_id`、来源的 `source.revision` 作为 `expected_revision` 及 `confirmation_ref`。 |
| 更新与修订 | `PATCH /api/profiles/{profile_id}`。传当前条目的 `revision` 作为 `expected_revision`。可编辑文本画像或启停选用，版本冲突返回 409。`GET /api/profiles/{profile_id}/revisions` 按从新到旧返回修订。 |
| 查看可用范围及项目汇总 | `GET /api/profiles/scopes`、`GET /api/profiles/overview`。 |
| `GET /api/profiles/applicable?scope=project` | 传空间和项目 ID。可选上下文 ID，传入时也加载该目录画像。一次返回三层全部适用画像，画像数量独立于关键词 `top_k`。`applicability` 说明适用规则，`source` 说明来源修订、适用版本和已登记的确认依据。冲突在 `conflicts` 中列出差异定义和各自来源。 |

分析画像为空时返回空分组，来源冲突单独返回。data-agent 单独记录画像读取故障，关键词检索仍可继续。画像响应附来源，可按条目打开原文或下载原件。普通关键词检索会给实际命中的画像原条目标记 `profile_kind`，相关性排序规则沿用原有检索。

## 画像管理

在顶部「画像」选择个人、空间或项目。「已有画像」可查看、编辑和启停文本画像，并以双栏 Markdown 对比修订。「文本新建」可以直接保存或保存并启用。「记忆选用」可浏览已确认的同层记忆，右侧显示正文、原件、关联和修订。选用时保存来源快照。来源变化后标记为待复核，核对差异后可重新确认新版。取消选用会保留来源和选用快照。项目范围旁的「实际加载」显示当前上下文适用的三层画像。

文本画像可在详情选择「转为同层记忆」。转换采用当前版本的名称、正文、原件引用与适用范围。空间转换和发生口径冲突的转换进入「记忆审核」。正式收录或复用已有正式记忆后，星域停用提交时的画像版本。审核期间画像若已修订，星域保留它的当前状态。记忆详情可打开来源画像对应版本，画像详情可回看收录结果。

API 新增使用 `POST /api/profiles`。`layer` 取 `personal`、`workspace` 或 `project`。文本画像传 `source_type=text`、`title`、`text` 和可选的 `enabled`，默认未启用。空间层传 `workspace_id`，可用 `target_scope` 配置 `all_projects`、`all_products` 或 `selected_projects`。指定项目时传 `targets` 数组。项目层传 `workspace_id` 和 `project_id`，可选已绑定的 `context_id`。

更新使用 `PATCH /api/profiles/{profile_id}`，将返回的 `revision` 传入 `expected_revision` 和需更新的字段。用 `GET /api/profiles/{profile_id}/revisions` 读取当前及历史正文。选好项目与目录后，「实际加载」按个人、空间、项目三层显示与 data-agent 和 MCP 相同的适用画像及冲突。

### AI 推荐个人、空间和项目画像

在「画像」选定层级后点击「AI 推荐画像」。个人检查已收录的个人记忆，空间检查当前空间已发布的空间记忆，项目检查该项目可选用的已发布记忆，无需绑定目录。已有目录画像仍仅在对应目录加载，项目级画像在项目内通用。三层任务进入同一实例巡检队列，按现有任务上限排队，同一范围内的同一来源版本只排一次。已授权的巡检 Agent 领取任务，回传推荐理由和连续原文摘录。

打开「记忆审核 → 画像推荐」，可核对适用范围、来源正文和推荐理由。「确认并启用」保存来源快照并启用该层画像。「驳回推荐」保存处理结果。来源修订、移除或已被选用的旧候选会移到「已替代」。

## 个人知识与空间记忆候选的直接导入

个人资料可通过本机 `POST /api/memories` 写入。传入 `scope=personal`、`title` 和 `text`。可附加 `original`（`filename`、`base64`、`sha256`）归档一份 PDF。正文用于阅读和检索，PDF 原件可单独下载，整个 JSON 请求上限为 1 MiB。

没有业务目录绑定的跨项目资料，可通过本机 `POST /api/workspaces/{workspace_id}/memory-candidates` 提交。请求使用 JSON，包含 `import_key`、`concept_key`、`title`、`scope`、`definition`、`proposer` 和 `original`（含 `filename`、`base64`、`sha256`）。原件支持 Markdown、Excel、PDF 和 Word（.docx）。PDF 和 Word 原件可以下载，候选正文使用提炼后的内容。相同批次重复提交返回原候选。修改待审核或审核未通过的固定稿时，用新批次和同一概念标识，并传入旧稿的 `supersedes_id`。旧稿及审核记录保留，新稿单独送审。data-agent 从项目提炼空间候选时，也可以在提交流程中传入 `supersedes_id`，标记替换当前上下文中同一概念的旧稿。

适用范围由 `target_scope` 指定：

- `all_projects` 覆盖空间内当前及以后新增的产品和场景。该模式省略 `targets`。
- `all_products` 按项目类型实时判断，覆盖当前和以后新增的产品。该模式省略 `targets`。
- `selected_projects` 传入非空 `targets`，只接受本空间登记的项目 ID。省略 `target_scope` 时默认使用此模式。

- `GET /api/workspaces/{workspace_id}/memory-candidates` 查看待审核及待发布候选。原件可从「记忆审核」页下载，也可通过候选资源的 `GET .../{id}/source` 查询。
- 网页使用 `POST /api/reviews/{review_id}/decisions`，提交 `workspace_id` 和 `decision`。API 提交审核使用 `POST /api/workspaces/{workspace_id}/memory-candidates/{id}/reviews`；项目提炼的候选使用 `POST /api/workspaces/{workspace_id}/projects/{project_id}/bindings/{context_id}/candidates/{id}/reviews`。审核途径由服务端登记为网页或 API。`FAIL` 须提供 `evidence_ref`（不通过原因），`PASS` 可省略。
- 提交 `PASS` 后，同一次写入保存审核记录和发布状态，正式条目进入星图及适用范围的检索。`FAIL` 会移出待处理队列，审核状态为 `review_failed`。可通过「记忆审核」页的「审核未通过」查看。`POST .../{id}/publish` 可发布已有审核通过记录的历史待发布候选。

## 空间记忆与个人经验

产品和场景是同级项目，由 data-agent 管理类型、关系、审批和升级。被批准的关联场景页可供当前产品上下文检索。
空间记忆在同一空间内按登记的项目适用范围提供。项目搜索默认包含个人知识和获准跨公司保留的个人经验，可取消勾选。口径问题优先采用当前项目及适用的空间口径，方法问题可优先返回高度相关的个人知识。已确认的跨层关系只在本次检索允许的范围内参与关系扩散。项目、空间和上下文的四路检索从最多 5 个可靠词法结果出发，最多两跳，保留得分最高的路径。来源、引用与同概念边优先于普通关联，版本对比问句提高更新与差异边的权重。通用的全库检索沿用相邻节点提示。`recall.graph` 与检索历史返回 `graph_path` 和顺序对应的 `graph_edges`。
业务检索结果标明每条记忆的层级与待复核状态。

CLI 可加 `--layered` 纳入适用的场景及空间记忆。
MCP 与 HTTP 可传 `layered: true` 和 `include_personal: true`。
旧客户端省略这些选项时沿用项目内检索范围。空间记忆提炼应由 data-agent 的现有审核流程发起。

## 验证

```powershell
node --test tests/test-project-memory.mjs
node scripts/self-test.mjs
npm.cmd run check:encoding:all
```

## 项目适用画像

首页、记忆总览和检索历史都可打开项目适用画像。网页、MCP 与 data-agent 统一使用绑定上下文的画像接口。一个项目有多个可用上下文时，先确定本次查询所用的上下文。已明确上下文的普通检索也保存当时的画像，重复检索在画像版本变化后保留新旧两条记录。旧记录无快照时，可另行查看当前版本。

## 四路召回设置

在「设置 → 四路召回」保存 BM25F、弱命中补查、优先最近收录、关系扩散及最大跳数、搜索画像提示。BM25F 和补查默认关闭。配置保存后用于首页和记忆总览的下一次检索。全库 BM25F 在各索引内排序，再结合各索引的名次合并结果。总览可为单次检索指定版本、业务生效日或更新时间范围。正式分析画像按各层适用规则加载。

首页显示四路返回数和本次参数。总览右侧按路展示命中理由和关系路径，选中条目后标出它的明细。搜索响应的 `recall_run` 提供生效参数，历史记录保留当时的取值。

## 按业务时点检索

项目、空间及已绑定上下文支持四路检索参数 `as_of=YYYY-MM-DD`。问句也可写「截至 2026 年 10 月 1 日」。`version` 仍筛选明确的适用版本，`updated_after` 仍筛选记录更新时间，这些条件可以同时使用。最近收录依据正式收录时间。

初版从已绑定项目的正式记忆登记生效区间，登记需提供业务证据。生效日包含在区间内，失效日为区间结束边界。没有有效区间证据的匹配项在 `validity_unverified` 返回。历史重查使用当时的业务时点条件和当前可见数据。

使用项目记忆 CLI 的 `annotate --valid-from 2026-10-01 --validity-ref "<依据>"` 登记证据，可带 `--valid-to` 或使用 `--clear-validity` 清除登记。查询使用 `search --mode hybrid --as-of 2026-10-01`。已绑定上下文的 MCP 工具 `search_memories` 也接收 `as_of`。

## 备份完整记忆库

在网页「设置 → 记忆库备份」选择本机备份目录。支持绝对路径和以星域工程为基准的相对路径。默认是星域工程同级的 `../nebula-memory-data`。更换安装目录或电脑后，可在设置页重新选择。源目录使用当前星域数据根，备份直接更新目标目录根目录，保持原有相对路径。备份使用星域内置功能，备份说明与其他文档从正式目录同步。

- 快照包含 `nebula.sqlite3`、原件、README、`docs/` 及数据目录其他普通文件。SQLite 更新日志和共享内存属于临时文件，已由一致性快照处理。Git 备份的清单随提交保存，记录文件哈希和空目录。Git 属性保存在仓库的本地元数据中，本地非 Git 备份的清单保存在星域本机运行目录。
- 只做本地备份时，点击「立即备份」即可。启用 Git 版本记录后，星域在备份目录独立提交。有现成仓库时先点「检查目录」，空目录可点「初始化 Git 仓库」。
- 填写并确认 GitHub 私库 HTTPS 地址和当前分支后，可点击「立即备份并推送」。断网会保留本地提交，可点击「重试推送」；在开启自动推送时也会后台重试。认证沿用系统 Git 凭据。
- 自动备份和自动推送分别开启，默认关闭。服务运行时每五分钟检查一次，启动时也会补查。正式记忆、原件、管理设置和目录内的文档变更会触发备份。仅检索不会单独触发。
- 恢复时先停止星域与 MCP。重新克隆私库时使用 `git -c core.autocrlf=false clone` 保留原始换行。按提交中的清单校验文件并补建空目录，将数据文件恢复到独立目录后启动星域。备份路径、推送设置和凭据按本机保留。

### 从 GitHub 私库恢复

换电脑后，先在系统 Git 凭据中登录有权读取私库的 GitHub 账号，并独立运行星域服务。打开「设置 → 记忆库备份」，在「备份设置」填写并保存共用的 GitHub 私库地址和分支。然后在「从私库恢复」查询并选择带校验清单的备份提交。仅用于恢复时，可先保存私库配置，稍后再设置 Git 版本记录和自动任务。

「下载并校验」按选定提交下载 ZIP，核对文件原始字节、SQLite 完整性和外键。确认前继续使用原数据目录。原目录已有数据时，需勾选保留并替换；执行切换前停止 MCP 和其他写入该目录的进程。

「恢复并重启」会保留原目录，并在新实例通过启动检查后显示恢复回执。新实例启动失败时尝试恢复原目录。备份路径和 Git 凭据仍按本机管理；已有自动备份和推送会暂停，核对并保存备份设置后可重新启用。旧电脑的 data-agent 目录绑定需要在新电脑上按实际路径重新绑定。
