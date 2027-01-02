# raven — docs

| # | Document | Description |
|---|----------|-------------|
| 02 | [Key Management](./02-key-management.md) | 多 Key 管理系统：数据库 + Dashboard UI + Proxy 验证 |
| 03 | [Unified Logging](./03-unified-logging.md) | 统一日志系统：LogEmitter 事件总线 + 三路 fan-out |
| 04 | [Proxy Rewrite](./04-proxy-rewrite.md) | Proxy 重写：基于 copilot-api 的整体替换方案 |
| 05 | [Test Coverage](./05-test-coverage.md) | 测试覆盖率提升：Hot Path → 全量 95%+ |
| 06 | [Dashboard Test Plan](./06-dashboard-test-plan.md) | Dashboard 测试计划 |
| 07 | [Session Tracking](./07-session-tracking.md) | Session 识别 + 并行会话统计 UI |
| 08 | [Local Auth Mode](./08-dev-auth-mode.md) | Dashboard local 模式：无 Google OAuth 时跳过认证 |
| 09 | [Unified Auth](./09-unified-auth.md) | 统一认证架构：分离 AI API 认证与 Dashboard 管理认证 |
| 10 | [Request Optimizations](./10-request-optimizations.md) | 可配置的请求优化项：协议兼容性修复，Settings 页面逐一开关 |
| 11 | [Custom Upstream Routing](./11-custom-upstream-routing.md) | Historical pattern-based routing, superseded by 28 |
| 12 | [Quality System Upgrade](./12-quality-system-upgrade.md) | 质量体系升级：A- → S 级，D1 隔离 + 文档同步 |
| 13 | [Server-Side Tools](./13-server-tools.md) | Server-side tool 拦截替换：web_search → Tavily，pure/mixed 双模式 |
| 14 | [VPS Deployment](./14-vps-deployment.md) | 远程部署：Bun + systemd + Nginx + HTTPS + 安全须知 |
| 14b | [Extended Thinking](./14-extended-thinking.md) | Extended Thinking 支持：effort 参数 + budget_tokens |
| 15 | [Message Sanitization](./15-message-sanitization-pipeline.md) | Copilot 兼容性清洗：过滤不支持的 block 类型与字段 |
| 16 | [OpenAI Responses API](./16-openai-responses-api.md) | `/v1/responses` 端点支持：Codex CLI 兼容 |
| 17 | [SOCKS5 Proxy Relay](./17-socks5-proxy-relay.md) | SOCKS5 代理中继：隐藏出口 IP，per-upstream 路由策略 |
| 18 | [Native Anthropic Messages](./18-native-anthropic-messages.md) | 原生 Anthropic 透传：Claude 模型默认走 `/v1/messages` |
| 19 | [Pipeline Refactor](./19-pipeline-refactor.md) | 请求处理管线重构 |
| 20 | [Architecture Refactor](./20-architecture-refactor.md) | 七层架构 + Strategy/Runner 重构 |
| 21 | [Dashboard Analytics](./21-dashboard-analytics-enhancement.md) | Dashboard 分析增强 |
| 22 | [Dashboard Design System](./22-dashboard-design-system.md) | Dashboard 设计系统 |
| 23 | [Token Sentinel](./23-token-sentinel.md) | Copilot token 单写者刷新架构：哨兵 loop + 信号通道，天然线程安全 |
| 24 | [Chat ↔ Responses Shim](./24-chat-responses-shim.md) | Chat Completions 入向自动转 Responses 上游：catalog-driven 热更新 |
| 25 | [Messages ↔ Responses Shim](./25-messages-responses-shim.md) | Historical proposal; implemented through the shared protocol-converted strategy in 28 |
| 26 | [Agent Operations](./26-agent-operations.md) | Proxy layers, shared logging and local operations |
| 27 | [Monitor Dashboard](./27-monitor-dashboard.md) | Overview, model/key usage, protocol paths and request investigation |
| 28 | [Key-Bound Routing](./28-key-bound-routing.md) | Historical R3 routing/quota design (removed in SQLite schema v2 pure-Copilot simplification) |
| 29 | [Live Proxy Acceptance](./29-live-proxy-acceptance.md) | Reusable default-rule native/translated acceptance matrix, private reports and explicitly authorized reruns |
| 30 | [Native Microsoft Decision / Luna / Image](./30-systemone.md) | Unified-key native Systemone, Luna decisions and Flare image generations/multipart edits; exact catalog and API destination |
| 31 | [Docker Deployment](./31-docker-deployment.md) | Production multi-stage image, loopback Compose, first-run OAuth, named-volume persistence and Caddy security |
| 32 | [Gemini CLI](./32-gemini-cli.md) | Direct Gemini-compatible client endpoints, Chat conversion, configuration and isolated CLI verification |
| 33 | [Raven Edge](./33-raven-edge.md) | Local multi-origin & multi-route scheduler (`proxy`/`hybrid`/`edge`), H2 persistent pool + 25s PING RTT hysteresis, Prefix-Chunking `cas-v1` + `zstd`, route logging, and CLI/TUI/Web parity |
| — | [Interactive Proxy Architecture](./proxy-architecture.html) | Offline route explorer, eight protocol repairs with local commits, and fresh UT/coverage evidence |

## Archive

| # | Document | Description |
|---|----------|-------------|
| 01 | [MVP](./archive/01-mvp.md) | 初始 MVP 设计文档（已被 04-proxy-rewrite 取代） |
