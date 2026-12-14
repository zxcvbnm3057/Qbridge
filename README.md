# QBridge

个人 QQ 群消息归档与 MCP 网关。QBridge 使用现有个人 QQ 账号，通过 Waylay / OneBot 11 无头采集群消息，持久化到 SQLite 或 PostgreSQL，并通过 MCP Streamable HTTP 提供给 DeepSeek Harness 查询。

设计文档见 [design.md](./design.md)。

## 特性

- 完全无头运维：不提供 VNC/noVNC，二维码 URL、页面 URL 和 PNG 路径直接输出到 Docker 日志。
- 单容器：Waylay + QBridge + s6-overlay 在一个镜像中运行。
- 双数据库：SQLite WAL + 本地媒体文件，或 PostgreSQL + `media_blob` bytea。
- OneBot 11 实时采集、消息去重、撤回标记、媒体下载与重试。
- MCP 工具：群列表、搜索、时间范围、成员、上下文、媒体元数据，以及私聊发送工具。
- 受控管理工具：按时间/群号清理消息和媒体，默认 dry-run、默认关闭。
- QQ 私聊发送：默认只允许发给自己；设置 `NOTIFY_ALLOW_OTHERS=true` 后允许任意接收者。
- 运行时隔离：`Runtime Adapter` 可在 Waylay 不可用时替换实现。

## 快速开始（开发）

要求：Docker 24+、Docker Compose v2。

```bash
# 所有配置都有默认值；需要覆盖时编辑 compose 中注释掉的 environment
# token 首次启动会自动生成，默认采集所有群

docker compose -f docker-compose.dev.yml up -d --build
docker logs -f qbridge-dev
```

日志中会看到：

```text
[login] state=waiting_scan logged_in=false session_ready=false
[login] qr_decoded_url=https://txz.qq.com/...
[login] qr_page_url=http://127.0.0.1:13000/qrcode
[login] qr_png=/data/state/login/qrcode.png
```

用手机 QQ 扫描 `qr_decoded_url` 生成的二维码。没有设置端口映射，页面 URL 是容器内部地址；需要二维码图片时：

```bash
docker cp qbridge-dev:/data/state/login/qrcode.png ./qrcode.png
```

登录成功后日志变为：

```text
[login] state=online logged_in=true session_ready=true account=...
```

开发环境 MCP 地址：

```text
http://127.0.0.1:8080/mcp
Authorization: Bearer <MCP_TOKEN>
```

如果没有手动设置 `MCP_TOKEN`，从自动生成的文件读取：

```bash
docker exec qbridge-dev cat /data/state/secrets/mcp-token
```

如果 DSH 不在同一台机器，将 `MEDIA_BASE_URL` 改成 DSH 可访问的开发机地址。

## 配置

默认配置都在镜像和容器内约定好，不需要单独挂载配置文件。群采集规则放在数据目录：

```bash
mkdir -p data/config
cp config.example.yaml data/config/config.yaml
```

容器内路径是 `/data/config/config.yaml`。`config.example.yaml` 展示了 whitelist 写法；不创建该文件时默认采集所有群。

所有环境变量都是可选的。需要覆盖时直接取消 `docker-compose.*.yml` 中 `environment` 下的注释并修改；不再使用 `.env` 文件。

## 生产部署

生产环境加入 DSH 所在 Compose 网络，不发布端口：

```bash
docker compose -f docker-compose.prod.yml up -d
```

生产 compose 默认使用 `ghcr.io/zxcvbnm3057/qbridge:latest`，网络名默认 `dsh_default`；如果 DSH 所在网络名不同，修改 `docker-compose.prod.yml` 中的 `networks.dsh_net.name`。

DSH 使用：

```text
http://qbridge:8080/mcp
Authorization: Bearer <MCP_TOKEN>
```

`MCP_TOKEN` / `ONEBOT_TOKEN` 未显式设置时会自动生成并保存在容器内 `/data/state/secrets/`，重启后保持稳定。需要固定 token 时，在 compose 的 `environment` 中取消 `MCP_TOKEN` / `ONEBOT_TOKEN` 注释并填写。

读取自动生成的 token：

```bash
docker exec qbridge cat /data/state/secrets/mcp-token
```

登录二维码通过日志获取：

```bash
docker logs -f qbridge
docker cp qbridge:/data/state/login/qrcode.png ./qrcode.png
```

生产环境不发布 13000，日志里的 `qr_page_url` 是容器内部地址；优先使用解码 URL 或 PNG。

### 固定运行时版本

镜像固定使用：

```text
micuks/waylay@sha256:fe4a53ff543a38ee877c0ea2791f9ce237a667ebf579387347cf8f28b62597b5
```

当前对应 Waylay `v0.6.1`，QQ `3.2.36-55123`。升级前先在开发环境验证登录、OneBot 和消息格式。

## 数据库

默认 SQLite：

```text
DB_BACKEND=sqlite
SQLITE_PATH=/data/database/qbridge.db
```

PostgreSQL：

```text
DB_BACKEND=postgres
DATABASE_URL=postgres://user:pass@host:5432/qbridge?sslmode=require
PG_SCHEMA=public
PG_SSL=true
```

PostgreSQL 模式要求：

- 预先创建数据库；
- 账号有 schema 写权限；
- 允许创建 `pg_trgm` 扩展，或由 DBA 预先创建；没有扩展时关键词查询退化为普通 `ILIKE`。

媒体在 PostgreSQL 中写入 `media_blob.content`（bytea），消息元数据在 `media` 表。

## 运维 CLI

开发容器名为 `qbridge-dev`，生产容器名为 `qbridge`。在容器内执行：

```bash
docker exec -it qbridge node /app/qbridge/dist/admin/cli.js --help
```

清理预演（默认 dry-run）：

```bash
docker exec -it qbridge node /app/qbridge/dist/admin/cli.js purge \
  --before 2026-01-01T00:00:00+08:00 \
  --group 123456789 \
  --dry-run
```

实际删除：

```bash
docker exec -it qbridge node /app/qbridge/dist/admin/cli.js purge \
  --before 2026-01-01T00:00:00+08:00 \
  --group 123456789 \
  --yes \
  --vacuum
```

统计：

```bash
docker exec -it qbridge node /app/qbridge/dist/admin/cli.js cleanup-stats \
  --before 2026-01-01T00:00:00+08:00 \
  --group 123456789
```

给自己发通知测试：

```bash
docker exec -it qbridge node /app/qbridge/dist/admin/cli.js notify-self \
  --text "QBridge notification test"
```

`notify-self` 的接收者固定为当前登录 QQ 号。需要发给别人时，使用 MCP 工具 `qbridge_send_private_message`，并显式开启：

```text
NOTIFY_ALLOW_OTHERS=true
```

默认 `false`，此时 MCP 发送工具只允许接收者为当前登录 QQ 号。

## MCP 工具

端点 `/mcp`：

- `qbridge_list_groups`
- `qbridge_search_messages`
- `qbridge_get_messages`
- `qbridge_get_group_members`
- `qbridge_get_message_context`
- `qbridge_get_media`
- `qbridge_get_config`
- `qbridge_send_private_message`（默认只允许发给自己；`NOTIFY_ALLOW_OTHERS=true` 才允许其他接收者）

管理端点 `/mcp/admin`（默认关闭）：

- `qbridge_cleanup_stats`
- `qbridge_purge_messages`（默认 dry-run，删除需要 `confirm=true`）

启用管理端点：

```text
ENABLE_ADMIN_MCP=true
MCP_ADMIN_TOKEN=<可选；未设置时自动生成到 /data/state/secrets/mcp-admin-token>
```

媒体通过以下受控接口读取：

```text
GET /media/{mediaId}
Authorization: Bearer <MCP_TOKEN>
```

支持 `Range`，不通过 MCP 消息传输大文件。

`qbridge_send_private_message` 参数：

```json
{
  "recipient": "可选；不填表示发给自己",
  "content": "消息内容"
}
```

发送记录写入 `notification_records`。

## 镜像构建

GitHub Actions 在推送 `main`、推送 `v*` 标签或提交 PR 时构建多架构镜像（`linux/amd64`、`linux/arm64`）。推送到 `main`/标签时会发布到：

```text
ghcr.io/zxcvbnm3057/qbridge
```

镜像标签由 `docker/metadata-action` 生成，包含分支、版本标签和 commit SHA。

## 本地开发

构建与测试都在 Node 24 环境执行：

```bash
npm install
npm run typecheck
npm test
npm run build
```

端到端 mock 模式：

```bash
QB_RUNTIME=mock \
DB_BACKEND=sqlite \
SQLITE_PATH=/tmp/qbridge.db \
GROUPS_MODE=all \
MCP_TOKEN=testtoken \
ONEBOT_TOKEN=test \
node dist/index.js
```

### 测试

```bash
npm test
```

当前测试覆盖：

- 配置解析与 YAML 群配置；
- 消息标准化和媒体段提取；
- SQLite 入库、去重、搜索、上下文、媒体、清理、通知；
- 媒体下载的 SSRF/协议拦截。

PostgreSQL 契约测试需要额外提供 `TEST_DATABASE_URL`，当前实现位于 `src/db/postgres.ts`，联调安排在最后阶段。

## 目录

```text
src/
  admin/        CLI
  db/           SQLite / PostgreSQL / schema
  http/         Fastify、MCP、媒体接口
  ingest/       采集、群同步
  mcp/          MCP tools
  media/        下载、存储、重试
  notify/       通知 Provider
  onebot/       OneBot 客户端与消息标准化
  query/        查询服务
  runtime/      Runtime Adapter / Waylay / Mock / 登录监控
docker/s6/      s6-overlay 服务定义
tests/
```

## 已知限制

- Waylay 是第三方 QQ 运行时，存在账号风控和上游失效风险；建议使用非主号。
- `standalone` 模式内部会启动 Xvfb 和 QQ Electron；没有 VNC/noVNC，也不提供可交互桌面。
- Compose 固定了容器 `hostname`、MAC 和 `DEVICE_NAME`。不要随意修改这些值，否则 QQ 会把容器识别为新设备，自动快登失效并要求重新扫码。
- 当前运行时没有可靠的历史消息接口，QBridge 只保证实时采集，不做历史补齐。
- 媒体 URL 可能过期，QBridge 会尽快下载；失败会记录状态。
- Waylay 的媒体 URL 是容器内本地代理（如 `http://127.0.0.1:3001/file/...`）；QBridge 只信任运行时对应的 loopback 端口，其他内网地址仍按 SSRF 规则拒绝。
- 不实现备份/恢复；数据存储设备视为安全稳定。
