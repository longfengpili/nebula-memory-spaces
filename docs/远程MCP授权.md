# 用 Codex 连接远程星域

**本人连接**　在 MCP 设置中填写 `https://你的星域域名/mcp` 并发起登录。在浏览器选择「以实例本人身份连接」，登录后确认授权并返回客户端。单人和团队模式均支持。每个客户端连接可单独撤销。

**团队成员连接**　按以下步骤使用管理员签发的文件。

1. 请管理员在团队接入页选择 MCP 接入类型，签发成员自己的 `.nebula` 文件，并提供实例的 HTTPS 地址。本机联调可用 HTTP 回环地址。
2. 在 Codex 的 MCP 设置中添加 Streamable HTTP 服务，URL 填 `https://你的星域域名/mcp`。命令行可运行 `codex mcp add nebula --url https://你的星域域名/mcp`。
3. 选择登录。如果命令行尚未提示登录，运行 `codex mcp login nebula`。在授权页面核对浏览器地址、客户端自报名称及回调地址，再选择成员文件。
4. 点击“预览授权”，核对成员、接入名称、空间、项目和权限，再点击“确认授权并返回客户端”。命令行显示成功后即可使用已授权的工具。
5. 在无自动浏览器的环境中运行 `codex mcp login nebula --no-browser`，按 Codex 的提示打开授权地址，将回调地址仅交回本次登录的终端。

管理员调整权限或撤销凭据后，服务从下一次请求起使用新授权状态。文件在首次成功交换授权码时消耗一次。如果授权页超时，重新发起登录。已消耗的文件需要管理员换发后才能重新登录；旧连接会随换发失效。访问令牌有效期 1 小时。客户端可自动轮换刷新令牌，刷新期限从首次交换起算 30 天。

## 部署与发现

将 `NEBULA_TEAM_ORIGIN` 设置为成员浏览器及 Codex 均可到达的 HTTPS 来源地址。反向代理需转发以下入口并保留认证响应头。每个实例的授权库应持久化，以保存客户端登记、令牌摘要和撤销状态。

| 入口 | 用途 |
| --- | --- |
| `/mcp` | 唯一受此 OAuth 令牌保护的资源。未认证响应通过 `WWW-Authenticate` 公布元数据 URL。 |
| `/.well-known/oauth-protected-resource/mcp` | 返回资源地址、授权服务器和 `nebula.mcp` 范围。根路径版本也可用于发现。 |
| `/.well-known/oauth-authorization-server` | 公布动态注册、授权及令牌端点。 |
| `/oauth/register` | 为公共客户端动态登记回调 URI。HTTPS 或本机 HTTP 回环地址均需精确匹配。 |
| `/oauth/authorize`、`/oauth/preview`、`/oauth/approve` | 建立 10 分钟的浏览器授权流程，校验接入文件与成员的明确同意。 |
| `/oauth/token` | 通过 PKCE S256 交换 60 秒有效的一次性授权码，或轮换刷新令牌。 |

授权请求和授权码交换均携带同一 `resource`，值为该实例的完整 MCP URL。OAuth 的 `nebula.mcp` 代表连接入口，具体可读写的数据范围来自成员当前授权。令牌仅适用于签发实例的该资源。授权流程和待交换的授权码仅在签发服务进程内有效，重启后需要重新开始登录。

协议依据见 [MCP Authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)。
