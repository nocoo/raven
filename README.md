<p align="center">
  <img src="assets/brand/icon-rounded.png" width="128" alt="Raven logo" />
</p>
<h1 align="center">Raven</h1>
<p align="center">在本机将 GitHub Copilot 适配为 Anthropic、OpenAI 与 Gemini 接口，并查看 API 调用记录。</p>
<p align="center">
  <a href="docs/README.en.md">English</a>
</p>

## 这是什么

Raven 是用于个人研究和开发的 GitHub Copilot API 代理与本地 Edge 调度器。Bun / Hono 服务支持 **`proxy`**（直连本机 Copilot）、**`hybrid`**（本机 Copilot 优先 + 远端 Raven 节点）与 **`edge`**（纯本地调度，无需本机登录 Copilot）三种运行模式，接收 Anthropic Messages、OpenAI Chat Completions、Responses、Gemini 和 Copilot 原生接口请求，并配套终端 TUI（`@raven/tui`）与 Next.js Dashboard。

在 `proxy` / `hybrid` 模式下启动会自动完成或复用本地 GitHub 设备认证；在 SQLite `user_version = 4` 中持久化 API keys、IP 策略、请求与压缩审计记录、Copilot 模型目录，以及 Edge 远端节点（含多路由 `alt_urls`）和模型组配置。远端节点密钥单独保存在 `0600` 权限的 `edge_secrets.json` 中，按目标 URL 强绑定。

## 功能

| 操作 | 当前行为 |
| --- | --- |
| 适配客户端协议 | 为 Messages、Chat Completions、Responses、Gemini 和 Embeddings 提供入口，自动按 Copilot 模型声明的端点透传或跨协议转换。 |
| 管理 Copilot 目录 | 启动恢复本地缓存并按小时后台刷新，支持在 Dashboard 显式触发刷新。 |
| 查看调用情况 | 统计请求量、token、延迟、首 token 时间与错误，按模型、客户端、API key 或会话分组。 |
| 跟踪即时状态 | 查看实时日志和 Copilot token 刷新状态，读取模型目录与账号配额信息。 |
| 管理连接 | 在 Connect 创建、撤销和删除 API key，管理 IP 白名单与 SOCKS5 出站代理。 |
| Edge 多节点调度与压缩 | 在 `hybrid`/`edge` 模式下统一管理多个远端 Raven 节点（支持单节点多路由 `--alt-url`、25s HTTP/2 PING RTT 迟滞选路与零 CAS 冷启动故障切换）、6h Sticky + Rendezvous Hash 亲和调度，以及 `cas-v1` Prefix-Chunking + `zstd` 上传压缩。[Raven Edge 架构与运维](docs/33-raven-edge.md)。 |
| 执行网络搜索 | 在支持的 Messages 路径中，将 `web_search` 交给 Tavily 执行；需要配置 Tavily key。 |

| 客户端入口 | Copilot 支持方式 |
| --- | --- |
| `POST /v1/messages` | 按模型能力原生透传到 Copilot `/v1/messages`，或自动转换到 Chat / Responses。 |
| `POST /v1/chat/completions` | 原生 Chat，或自动转换到 Responses / Messages。 |
| `POST /v1/responses` | 原生 Responses，或自动转换到 Chat / Messages。 |
| `POST /v1beta/models/{model}:generateContent` / `:streamGenerateContent` | Gemini 客户端直连现有 Proxy，转换到 Chat 上游。[Gemini CLI 配置与兼容范围](docs/32-gemini-cli.md)。 |
| `GET /v1beta/models` / `POST /v1beta/models/{model}:countTokens` | Gemini 格式的缓存模型列表与本地 token 估算。 |
| `POST /v1/systemone` | Native Microsoft Decision JSON passthrough on Copilot; no chat conversion or retries. [Protocol and live evidence](docs/30-systemone.md). |
| `POST /v1/embeddings` | Copilot 嵌入接口透传。 |
| `GET /v1/models` | 仅读已有缓存，返回所有已知 Copilot 模型 ID，精确去重。 |

客户端直接传入明确的模型 ID，不再使用 `auto` 虚拟模型。转换支持文本、普通工具及相应 JSON/SSE；不支持的跨协议特性会明确拒绝。`/v1/messages/count_tokens` 做本地估算，不请求上游，无法估算时返回哨兵值 1。

## 使用

### 安装与配置

需要 Bun 1.5 或更新版本（见 `packageManager`）、Node.js 26（精确版本见 [.node-version](.node-version)），以及能访问 Copilot 的 GitHub 账号（纯 `edge` 模式本机无需 GitHub 账号）。仓库使用 Bun workspaces。

```bash
git clone https://github.com/nocoo/raven.git
cd raven
bun install --frozen-lockfile
```

分别为客户端调用和 Dashboard / Edge 管理生成随机密钥，例如运行两次：

```bash
openssl rand -hex 32
```

创建 `packages/proxy/.env.local`（建议 `chmod 600`），用生成的值替换示例：

```dotenv
RAVEN_HOST=127.0.0.1
RAVEN_PORT=7024
RAVEN_API_KEY=replace-with-client-key
RAVEN_INTERNAL_KEY=replace-with-management-key
```

> **密钥前缀注意**：数据库创建的客户端 key 以 `rk-` 开头；环境变量 `RAVEN_API_KEY` **不要加 `rk-` 前缀**（直接使用 `openssl rand -hex 32` 输出的随机串，否则校验会走数据库 key 查找而返回 401）。`RAVEN_HOST=127.0.0.1` 将监听绑定到本机回环；仅当需要局域网或反向代理跨机访问时才留空或指定监听地址。

默认登录公共 `github.com`。如果账号属于启用数据驻留的 GitHub Enterprise Cloud，在 `packages/proxy/.env.local` 另外配置企业租户域名和独立的 token 文件：

```dotenv
RAVEN_GITHUB_HOST=octocorp.ghe.com
RAVEN_TOKEN_PATH=/absolute/path/to/private-directory/github_token_ghe
```

将域名替换为实际的 `SUBDOMAIN.ghe.com`，不要填写 API 域名、路径或端口。将 token 路径替换为已存在的私有目录中的文件；不同 GitHub host 使用不同文件，避免复用旧账户的 token。启动 Proxy 后，在终端打开设备登录地址，输入验证码并使用企业账户授权。Raven 根据租户域名确定 Device Flow 和 REST API 地址，模型与推理优先使用经校验的 Copilot token endpoint。参见 GitHub 官方的 [Copilot data residency 文档](https://docs.github.com/en/enterprise-cloud@latest/admin/data-residency/github-copilot-with-data-residency)。

创建 `packages/dashboard/.env.local`，其中管理密钥与 Proxy 保持一致：

```dotenv
RAVEN_PROXY_URL=http://127.0.0.1:7024
RAVEN_INTERNAL_KEY=replace-with-management-key
```

完整变量示例分别在 [Proxy 模板](packages/proxy/.env.example)和 [Dashboard 模板](packages/dashboard/.env.example)。Proxy 模板中的 `RAVEN_TOKEN_PATH=data/github_token` 会覆盖默认数据路径；使用平台默认目录时省略该变量。

### Docker

生产镜像、Docker Compose、GHCR 发布与 `compose.prod.yaml` 拉取、首次 GitHub 设备授权、Caddy、OAuth 与持久卷的完整步骤见 [Docker 部署文档](docs/31-docker-deployment.md)。Compose 只把端口绑定到宿主机 `127.0.0.1`，并使用新的 named volume，不挂载或读取宿主机现有 Raven 数据。

### 启动与运行模式

Raven 支持三种运行模式（CLI `--mode <proxy|hybrid|edge>` 优先于环境变量 `RAVEN_MODE`，默认 `proxy`），Web Dashboard 与 TUI 可独立启停：

| 启动方式 | 说明 |
| --- | --- |
| `bun run dev` | 同时启动 Proxy（`:7024`）与 Dashboard（`:7023`），读取 `.env.local`。 |
| `bun run start:proxy` | 仅启动 Proxy（默认 `proxy` 模式）；交互式终端完成认证后自动打开内置 TUI（传 `--no-tui` 或 `RAVEN_NO_TUI=1` 关闭，传 `--web` 或 `RAVEN_WEB=1` 一并拉起 Dashboard）。 |
| `bun run start:edge -- --no-tui` | 纯 `edge` 模式常驻运行（不登录本机 Copilot、不触碰 `github_token`、不启 Web）；可配合 `RAVEN_HOST=127.0.0.1` 仅监听回环，适合工作站对接 Magpie 与远端 Raven 节点。 |
| `bun run tui` | 独立挂载 `@raven/tui` 到已运行的本机实例（读取 `RAVEN_PROXY_URL` 与 `RAVEN_INTERNAL_KEY`）。 |

首次在 `proxy`/`hybrid` 模式启动时，终端会显示 GitHub Device Flow 地址和验证码；在浏览器完成授权后，Proxy 初始化 Copilot token、恢复本地模型缓存并启动后台刷新。本机通过 `http://127.0.0.1:7023`（或本地反向代理 HTTPS 地址）打开 Dashboard，在 Connect 中查看连接信息和管理 API key。

#### Raven Edge 快速配置（多节点 + 多路由）

在 `edge` 或 `hybrid` 模式下，使用内置 CLI（读取 `RAVEN_PROXY_URL` 与 `RAVEN_INTERNAL_KEY`）管理远端节点、备用直连/Tailscale 路由与调度策略：

```bash
# 添加远端 Raven 节点（主路 + 备用直连/内网路由，密钥通过 stdin 传入不落历史）
printf '%s' "$ORIGIN_A_KEY" | bun run edge -- origin add origin-a \
  --name "Origin A" \
  --url https://origin-a.example.com \
  --alt-url https://origin-a-direct.example.net \
  --key-stdin

# 调整全局顺序与推荐参数（6h 粘性会话 + 自动 CAS-v1/Zstd 压缩）
bun run edge -- order origin-a origin-b
bun run edge -- config set --strategy auto --compression auto --session-ttl 21600 --request-deadline 120000
bun run edge -- origin probe origin-a
bun run edge -- status
```

Edge 自动在同源多条路由上并行探测、通过 25s HTTP/2 `PING` RTT 迟滞选路（更快 `>=30ms` 且 `>=20%` 才切换），并在传输层异常（建连失败、代理 `413`、Cloudflare `521`/`522`/`523`）时零 CAS 冷启动切换到同源备路；运行日志会打印切路/故障转移事件与每条请求的 `<origin>@<routeHost>` 标识。完整配置与 Magpie 接入见 [Raven Edge 文档](docs/33-raven-edge.md)。

AI 接口接受 `Authorization: Bearer ...` 或 `x-api-key`（Gemini 另接受 `x-goog-api-key`），始终需要有效客户端 key。`RAVEN_INTERNAL_KEY` 只用于本机回环的管理接口（`/api/*` 与 `/ws/logs`）。

在当前终端设置 `RAVEN_API_KEY` 后，可检查服务和模型目录：

```bash
curl http://127.0.0.1:7024/health
curl -H "Authorization: Bearer $RAVEN_API_KEY" \
  http://127.0.0.1:7024/v1/models
```

支持 Anthropic 协议的客户端使用 Base URL `http://127.0.0.1:7024`；支持 OpenAI 协议的客户端通常使用 `http://127.0.0.1:7024/v1`。在 Connect 创建 key 并选择所需的 Copilot 模型 ID；具体客户端的配置方式以其文档为准。

### 访问范围与数据

Dashboard 缺少 `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`NEXTAUTH_SECRET` 中任意一项时，处于无需登录的 Local 模式。Proxy 的 `/api/*` 管理接口和 `/ws/logs` 日志流始终要求 **本机回环连接 + `RAVEN_INTERNAL_KEY`**（绝不接受客户端 key，也不会在数据库为空时放宽认证）。

仅本机使用时，建议在 `packages/proxy/.env.local` 中显式设置 `RAVEN_HOST=127.0.0.1`（或启动传 `--host 127.0.0.1`）；Dashboard 默认已绑定 `127.0.0.1:7023`（可通过 `RAVEN_DASHBOARD_HOST` 覆盖）。提供网络访问时，需要同时配置 Dashboard 的 Google OAuth、`ALLOWED_EMAILS` 和 Proxy 访问控制；空邮箱名单接受所有已登录 Google 账号。更多配置见[部署文档](docs/14-vps-deployment.md)。

默认凭据、Edge 密钥与数据库位置如下：

| 平台 | 配置与数据目录 |
| --- | --- |
| macOS | `~/Library/Application Support/raven/`（含 `github_token`、`edge_secrets.json`、`raven.db`） |
| Linux | 配置 `~/.config/raven/`（`github_token`、`edge_secrets.json`），数据 `~/.local/share/raven/`（`raven.db`），遵循 XDG 覆盖值 |

`RAVEN_CONFIG_DIR` / `RAVEN_DATA_DIR` 可修改目录，`RAVEN_TOKEN_PATH` / `RAVEN_DB_PATH` / `RAVEN_EDGE_SECRETS_PATH` 可指定完整路径。数据库 key 保存为摘要；`github_token` 与 `edge_secrets.json` 均为 `0600` 权限本地凭据文件（不入 Git），数据库包含请求与压缩记录、设置、Edge 节点元数据与 Copilot 模型目录缓存。

## 开发

`packages/proxy/` 包含路由、协议转换、Edge 调度与压缩传输、上游客户端与 SQLite 数据访问；`packages/tui/` 为终端 TUI（`@opentui/react`）；`packages/dashboard/` 为 Next.js Dashboard 页面和 BFF 服务端接口。

```bash
bun run dev:proxy
bun run dev:dashboard
```

这两条分别启动服务，可按需要在不同终端运行。Dashboard 构建与构建后启动：

```bash
bun run build
bun run start:proxy
```

另一个终端运行：

```bash
bun run start:dashboard
```

两种启动方式都会使用实际配置；Proxy 启动会连接 GitHub。`bun run start` 则先构建 Dashboard，再同时启动两个服务。

## 测试

安装依赖后在仓库根目录运行：

| 范围 | 命令 |
| --- | --- |
| Proxy 与 Dashboard 单元测试 | `bun run test:all` |
| 根脚本与全仓单元测试 | `bun run test:root` |
| 路由与 handler 集成，模拟上游 | `bun run test:l2` |
| 隔离 58 用例协议评估 | `bun run test:eval` |
| 覆盖率、安全与架构门禁 | `bun run gate:coverage` / `bun run gate:security` / `bun run gate:arch` |
| 隔离 Dashboard 生产浏览器验收，先构建 | `bun scripts/verify-ui.ts` |
| 授权真实上游诊断（需先备好配置） | `bun run test:live` / `bun run test:typed-models` |

隔离 UI 验收使用临时 SQLite、合成凭据、本地模拟 Copilot 上游和随机端口，清理运行数据后保留截图与报告。构建和运行方法见[运维文档](docs/26-agent-operations.md#isolated-dashboard-browser-acceptance)。它覆盖核心管理与代理工作流，不代表全应用已达到完整 L2/L3/D1 隔离标准。

运行浏览器验收前需先在 `packages/dashboard/` 执行 `bunx playwright install chromium`。`test:live` 与 `test:typed-models` 仅用于授权的真实上游诊断，使用实际配置并向上游发起单次请求，不用于常规隔离验证。

## 技术栈

| 技术 | 用途 |
| --- | --- |
| Bun / TypeScript / Hono | Proxy / Edge 运行环境、HTTP/2 持久池、`cas-v1+zstd` 压缩与 SSE |
| SQLite (`user_version = 4`) | API key 摘要、请求与压缩审计、设置、Edge 节点/分组与 Copilot 目录缓存 |
| OpenTUI / React | `@raven/tui` 终端实时监控与 Edge 管理界面 |
| Next.js / React | Dashboard 页面与 BFF 服务端接口 |
| Basalt / Tailwind CSS | 组件与样式 |
| SWR / Recharts | 数据更新与统计图表 |
| NextAuth / Google OAuth | 可选的 Dashboard 登录 |
| Zod / gpt-tokenizer | 请求校验与本地 token 估算 |
| socks / Tavily | 可选出站代理与服务端网络搜索 |
| Bun 1.5 (`bun test`/`lint`/`fmt`) / Playwright | 单元、协议、架构门禁与浏览器验收测试 |

## 文档

- [文档索引](docs/README.md)
- [Raven Edge 多节点调度与多路由](docs/33-raven-edge.md)
- [Docker 部署](docs/31-docker-deployment.md)
- [认证设计背景](docs/09-unified-auth.md)
- [服务端搜索工具](docs/13-server-tools.md)
- [协议处理架构](docs/20-architecture-refactor.md)
- [Token Sentinel](docs/23-token-sentinel.md)
- [Chat Completions 到 Responses 的转换](docs/24-chat-responses-shim.md)
- [版本记录](CHANGELOG.md)

## 许可证

[MIT](LICENSE)
