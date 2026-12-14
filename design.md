# QBridge — Personal QQ Intelligence Gateway

**项目名称：** QBridge  
**项目定位：** 个人 QQ 消息采集、归档与 AI Agent 接入服务  
**目标平台：** Linux AMD64 / ARM64  
**部署方式：** 独立 Docker 容器（单容器，内置 QQ 运行时）  
**QQ 接入：** 个人 QQ 账号 + Waylay / OneBot 11  
**数据库：** SQLite / PostgreSQL 双后端  
**外部接口：** MCP Streamable HTTP  
**主要消费者：** DeepSeek Harness (DSH)

---

# 1. 项目目标

QBridge 是一个独立运行的个人 QQ 消息接入服务。

通过现有 QQ 个人账号登录，持续监听指定 QQ 群的消息，将消息和附件持久化到数据库，并通过 MCP 向外提供统一的查询能力。

QBridge 不承担 AI 推理任务。DeepSeek Harness 通过 MCP 获取群聊数据，并根据用户指令完成消息分析、检索和总结。

## 1.1 核心需求

1. 使用现有 QQ 个人账号，不使用 QQ 官方 Bot。
2. 支持 Linux + Docker 独立部署。
3. 无头运行：不依赖 VNC/noVNC，不要求用户操作图形界面；允许运行时为 QQ 内核启动内部虚拟显示。
4. 登录状态通过 Docker 日志输出：打印当前状态、二维码解码 URL、二维码页面 URL 和二维码 PNG 路径。
5. 持久化 QQ 登录状态，容器重启后尽可能自动恢复。
6. 实时监听指定 QQ 群的消息。
7. 记录消息内容、发送者、群信息、时间及消息类型。
8. 支持图片、文件、语音、视频等附件归档。
9. 默认使用 SQLite 持久化消息及元数据，同时支持将全部数据（含媒体二进制）存入远程 PostgreSQL。
10. 提供 MCP Server，允许 DSH 按需检索和读取消息。
11. 支持群列表、时间范围、关键词、发送者等维度查询。
12. 提供历史数据清理能力，可按时间和群号删除消息及关联媒体；提供 CLI 脚本和受控的 MCP 管理工具。
13. 实现 QQ 个人账号私聊发送能力；默认只允许给自己（当前登录 QQ 号），显式开启环境变量后可发给其他 QQ。
14. 当前版本不主动参与群聊，不自动回复。

## 1.2 非目标

当前版本不实现：

- QQ 群内 AI 对话。
- 群消息触发 LLM 推理。
- 自动回复或自动 @ 群成员。
- 为每个群创建独立 Agent Session。
- QQ 官方 Bot 接入。
- 自动定时生成 AI 摘要。
- 邮件通知。
- 通知规则管理、通知调度任务。
- Web 管理后台及复杂可视化。
- 备份与恢复。数据存储设备视为安全稳定，不实现备份、快照或恢复流程。
- 对历史消息的完整补齐。当前运行时没有可靠的历史消息接口，实时监听是唯一主数据源。
- 将 VNC/noVNC 作为登录或运维入口。

## 1.3 关键风险与约束

1. **QQ 运行时是第三方实现。** Waylay 不是腾讯官方接口，存在账号被风控、踢下线、协议失效的风险。建议使用非主号。
2. **上游可能再次消失。** SnowLuma（2026-11）和 NapCat（2026-11）均已停止公开维护；Waylay 当前可用，但不能假设永久稳定。QBridge 必须通过 Runtime Adapter 隔离运行时，固定镜像 digest，并保留快速切换能力。
3. **登录二维码是敏感信息。** 二维码解码 URL 等同于一次登录授权入口，日志必须视为敏感数据，不能公开暴露 `docker logs` 或日志聚合。
4. **Waylay 不提供可靠的历史消息接口。** `get_group_msg_history` 在当前实现中为空，因此不承诺断线期间的完整补齐。
5. **媒体 URL 可能过期。** 收到消息后应尽快下载；下载失败保留引用并重试。
6. **PostgreSQL 模式依赖远程数据库。** 远程网络、TLS、延迟和数据库容量都会影响可用性；媒体 bytea 会让数据库体积增长较快。
7. **单容器是当前交付形态。** 运行时和业务进程在同一镜像中，升级时必须整体替换；适配层负责降低运行时替换成本。
8. **Waylay `standalone` 内部使用 Xvfb。** 这是 QQ `wrapper.node` 初始化所需，不向用户暴露、不运行 VNC/noVNC；如果需要连 Xvfb 都不启动，只能改用需要外部签名服务的 `protocol` 模式。

---

# 2. 总体架构

采用单容器部署，内部由多个独立模块组成。QQ 运行时以子进程方式运行，业务模块通过 Runtime Adapter 与 OneBot 11 访问运行时。

```text
                       Existing DSH
                            |
                            | MCP / Streamable HTTP
                            |
                  +---------v------------------+
                  |          QBridge           |
                  |          (container)       |
                  |                            |
                  |    MCP Server              |
                  |    Media HTTP              |
                  |         |                  |
                  |    Query Service            |
                  |         |                  |
                  |    Archive Repository       |
                  |      |            |        |
                  |   SQLite       PostgreSQL   |
                  |      |            |        |
                  |    local files   media_blob |
                  |         ^                  |
                  |         |                  |
                  |  Message Ingest            |
                  |         ^                  |
                  |         |                  |
                  |  Runtime Adapter           |
                  |         ^                  |
                  |         |                  |
                  |  Waylay (OneBot 11)        |
                  |         |                  |
                  |    Linux QQ wrapper         |
                  |                            |
                  |  Login Monitor             |
                  |  Health Monitor            |
                  |  Admin CLI                 |
                  +---------|------------------+
                            |
                            |
                      QQ Personal
                         Account

              Remote PostgreSQL (optional)
```

说明：

- 默认 SQLite + 本地媒体目录；切换到 PostgreSQL 后，元数据和媒体二进制都进入远程数据库。
- Waylay 以无头模式运行，不启动用户可交互桌面、不运行 VNC/noVNC；`standalone` 内部使用 Xvfb 供 QQ Electron 初始化。
- DSH 只通过 MCP 访问 QBridge，不直接访问 QQ 运行时。
- Runtime Adapter 是运行时替换边界；Waylay 专属逻辑不得进入消息归档和 MCP 业务层。

## 2.1 模块划分

| 模块 | 职责 |
|---|---|
| Runtime Adapter | 统一运行时生命周期、登录状态、二维码、OneBot 端点、能力声明 |
| Waylay Runtime | 运行无头 QQ 协议端，维护个人账号登录状态 |
| Login Monitor | 轮询运行时状态、获取二维码、解码 URL、输出日志、写二维码 PNG |
| Message Ingest | 实时事件接收、过滤、去重和消息入库 |
| Message Processor | 消息标准化、消息段解析 |
| Media Manager | 附件下载、存储和元数据管理；SQLite 写文件，PostgreSQL 写 bytea |
| Archive Repository | 统一持久化接口，SQLite/PostgreSQL 两种实现 |
| Search Service | 群消息检索、分页和上下文查询 |
| Maintenance Service | 按时间/群号统计与清理消息、媒体和孤立数据 |
| Notification Service | 预留通知编排；当前只实现给自己发测试消息 |
| MCP Server | 对外提供 MCP 读取工具、受控私聊发送工具和管理工具 |
| Admin CLI | 清理、统计、通知自测等运维命令 |
| Health Monitor | 连接状态、登录状态、采集状态监控 |

模块之间通过内部接口解耦。

虽然运行在同一个 Docker 容器内，但各模块应保持独立，避免将 QQ 协议实现与消息归档、MCP 业务逻辑耦合。

## 2.2 技术栈

| 项目 | 选择 |
|---|---|
| 语言 | TypeScript |
| 运行时 | Node.js 24（与 Waylay 基础镜像一致） |
| HTTP / MCP | Fastify + `@modelcontextprotocol/sdk` |
| WebSocket | `ws` |
| SQLite | `better-sqlite3`（构建阶段编译）或 Node 内置 `node:sqlite` |
| PostgreSQL | `pg` |
| 二维码解码 | `jsQR` + `pngjs`（纯 JS，避免额外系统依赖） |
| 日志 | `pino`，JSON 输出到 stdout |
| 配置校验 | `zod` |
| CLI | `commander` |
| 进程管理 | s6-overlay |
| 测试 | Vitest；适配层契约测试 + SQLite/PostgreSQL 双后端契约测试 |

选择 TypeScript/Node 的原因：

- Waylay 本身是 Node.js 项目，单容器内进程和依赖模型一致。
- MCP、OneBot WebSocket、PostgreSQL 生态成熟。
- 二维码解码、图片处理、日志和 CLI 都有成熟的纯 JS 库。

---

# 3. QQ 接入层

## 3.1 QQ Runtime

采用 Waylay 作为当前 QQ 协议运行时。

项目地址：

```text
https://github.com/Micuks/waylay-qq-bridge
```

许可证：Apache-2.0。

使用方式：

- 使用 `micuks/waylay@sha256:fe4a53ff543a38ee877c0ea2791f9ce237a667ebf579387347cf8f28b62597b5` 固定镜像（Waylay v0.6.1），不跟随 `latest`。
- 当前镜像使用的 QQ 版本：Linux QQ 3.2.36（AMD64 / ARM64）。
- 已静态检查并启动验证：`/api/status`、`/qrcode.png` 和二维码生成正常；实际扫码登录和 OneBot 群消息仍需在 Phase 1 验证。
- 运行模式：`WAYLAY_MODE=standalone`。
  - 不启动用户可交互的桌面会话。
  - 不启动 VNC/noVNC。
  - 由 Waylay 在内部 Xvfb 中启动 QQ Electron 和 `wrapper.node` 内核，维护登录和 OneBot 连接。
- 不使用 `desktop` 模式；`desktop` 面向需要人工桌面操作的调试场景，可能依赖 VNC。
- `protocol` 模式可作为后续备选，但需要额外签名服务（`SIGN_API_URL`），当前不作为默认方案。

目标能力：

- Linux AMD64 / ARM64。
- 个人 QQ 账号登录。
- OneBot 11 正向 WebSocket。
- 登录状态持久化。
- 二维码页面和二维码 PNG。
- QQ 群消息接收。
- 群列表、群成员查询。
- 私聊发送（默认只允许给自己，可配置允许其他接收者）。

已知限制：

- Waylay 不提供可靠的群历史消息接口，`get_group_msg_history` 当前为空实现。
- Waylay 是社区项目，不是腾讯官方接口；账号存在风控风险。
- 镜像和 QQ 版本必须固定，升级前需要单独验证。
- 二维码解码 URL 默认不通过 API 暴露；QBridge 从 `/qrcode.png` 解码获得。

QBridge 不直接依赖 Waylay 的内部数据库结构，而是通过 Runtime Adapter、OneBot 11 和少量 HTTP 状态接口进行交互。

SnowLuma 和 NapCat 已停止公开维护，不作为当前交付依赖；它们只能作为历史实现参考，或作为未来适配器的候选。

## 3.2 OneBot 连接

使用 OneBot 11 正向 WebSocket。

容器内默认地址：

```text
ws://127.0.0.1:3001
```

Waylay 只监听容器回环地址；不发布到宿主机或公网。

主要订阅事件：

- `message.group`
- `message.private`
- `notice.group_recall`
- `notice.group_increase`
- `notice.group_decrease`
- `notice.group_upload`
- `meta_event.lifecycle`
- `meta_event.heartbeat`

当前版本主要处理群消息事件。

私聊事件不进入群消息归档流程；私聊能力用于通知模块，默认只允许给自己。

如果运行时没有提供 `meta_event`，Health Monitor 通过 Waylay `/api/status` 轮询补充连接状态，不把心跳事件作为唯一健康判据。

OneBot 连接配置：

- `ONEBOT_WS_PORT=3001`
- `ONEBOT_WS_HOST=127.0.0.1`
- `ONEBOT_TOKEN=<random>`
- QBridge 侧使用同一个 token 握手。

## 3.3 个人账号登录

使用现有个人 QQ 账号登录。

登录状态保存在持久化 Volume 中：

```text
/data/state/waylay/
```

登录流程：

1. QBridge 容器启动。
2. s6-overlay 启动 Waylay 子进程。
3. Runtime Adapter 轮询 Waylay `/api/status`。
4. 如果已登录且会话可用，建立 OneBot 连接。
5. 如果未登录，Login Monitor 获取 `/qrcode.png`。
6. 解码二维码，得到 QQ 登录 URL。
7. 在 Docker 日志打印状态、解码 URL、二维码页面 URL、二维码 PNG 路径。
8. 用户使用 QQ 手机客户端扫码。
9. 登录成功后状态变为 `logged_in` / `session_ready`，开始群消息采集。
10. 登录凭证保存在 `/data/state/waylay/`，容器重启后由 `AUTO_LOGIN_QQ` 尝试快速登录。
11. 遇到安全踢线时暂停自动重登，等待用户重新扫码。

登录凭证、Cookie、token 不得写入日志。

二维码 URL 本身具有登录授权能力，按敏感信息处理；只输出到容器日志，不暴露到公网。

## 3.4 Runtime Adapter 抽象

Runtime Adapter 是 QBridge 的硬性架构边界。目的不是抽象 OneBot 协议本身，而是隔离“运行时如何启动、如何登录、如何提供二维码、有哪些能力”。

核心接口：

```typescript
type RuntimeState =
  | "starting"
  | "waiting_scan"
  | "connecting"
  | "online"
  | "offline"
  | "error";

interface RuntimeCapabilities {
  oneBotV11: boolean;
  loginStatus: boolean;
  qrPage: boolean;
  qrDecodedUrl: boolean;
  autoLogin: boolean;
  groupList: boolean;
  groupMemberList: boolean;
  historyBackfill: boolean;
  recallNotice: boolean;
  privateSend: boolean;
  mediaProxy: boolean;
}

interface RuntimeStatus {
  state: RuntimeState;
  loggedIn: boolean;
  sessionReady: boolean;
  accountId?: string;
  offlineReason?: string;
  qrAvailable: boolean;
  qrExpiresAt?: number;
}

interface QrCodeInfo {
  decodedUrl?: string;
  pageUrl?: string;
  png: Buffer;
}

interface QqRuntimeAdapter {
  readonly id: string;
  readonly capabilities: RuntimeCapabilities;

  start(): Promise<void>;
  stop(): Promise<void>;

  getStatus(): Promise<RuntimeStatus>;
  getQrCode(): Promise<QrCodeInfo | null>;
  refreshQrCode(): Promise<void>;

  getOneBotEndpoint(): { url: string; token: string };
  sendPrivateMessage(recipient: string, content: string): Promise<SendResult>;
}
```

实现约束：

1. 业务层只依赖 `QqRuntimeAdapter`，不直接 import Waylay 代码。
2. Waylay 专属逻辑集中在 `adapters/waylay/`。
3. 通过 `QB_RUNTIME` 选择实现，默认 `waylay`。
4. 提供 `mock` 适配器用于单元测试和契约测试。
5. 未来新增运行时只需要实现适配器，并补充能力矩阵，不改消息归档和 MCP 层。
6. 适配器既支持“内置子进程”，也支持“外部运行时”：
   - 内置模式：适配器负责启动/停止子进程。
   - 外部模式：适配器只连接已有 HTTP/WS 端点，适合后续拆成 sidecar。
7. 能力布尔值用于功能降级：
   - `qrDecodedUrl=false` 时，Login Monitor 从 PNG 解码。
   - `historyBackfill=false` 时，不启动历史补齐。
   - `privateSend=false` 时，通知模块返回不支持。

当前能力矩阵：

| 能力 | Waylay（当前） | 未来运行时（目标） |
|---|---|---|
| OneBot 11 | 是 | 必须 |
| 登录状态 | 是（`/api/status`） | 必须 |
| 二维码页面 | 是（`/qrcode`） | 可选 |
| 二维码解码 URL | 否（QBridge 解码 PNG） | 优先支持 |
| 自动登录 | 是（`AUTO_LOGIN_QQ`） | 必须 |
| 群列表 | 是 | 必须 |
| 群成员 | 是 | 必须 |
| 历史补齐 | 否 | 可选 |
| 撤回通知 | 是 | 必须 |
| 私聊发送 | 是 | 通知需要时提供 |
| 媒体代理 | 部分 | 可选 |

## 3.5 运行时替换流程

如果 Waylay 后续不可用，按以下步骤切换：

1. 新增 `adapters/<runtime>/`，实现 `QqRuntimeAdapter`。
2. 补齐能力矩阵和契约测试。
3. 在单容器构建中替换基础镜像或运行时启动脚本。
4. 设置 `QB_RUNTIME=<runtime>`。
5. 保留 OneBot 消息模型和存储层不变。
6. 用 `mock` 适配器回归消息归档、查询和 MCP。

切换运行时不要求修改：

- 消息标准化模型。
- SQLite/PostgreSQL Schema。
- Query Service。
- MCP Tools。
- 清理和通知的业务接口。

---

# 4. 无头登录与二维码

## 4.1 设计目标

无头运行（无用户可交互界面）。

- 不使用 VNC/noVNC。
- 不要求用户进入容器内部操作图形界面。
- 不提供 QBridge 自己的 HTTP 登录页面。
- 不依赖用户可交互的桌面环境或浏览器。
- Waylay `standalone` 内部可能启动 Xvfb 供 `wrapper.node` 初始化；该显示不暴露、不提供 VNC/noVNC 入口。
- 登录所需信息只通过 Docker 日志和持久化目录提供。

用户只需要：

1. 执行 `docker logs -f qbridge`。
2. 从日志读取二维码解码 URL 或二维码 PNG 路径。
3. 用任意二维码工具生成二维码并扫码；或直接使用 PNG。
4. 观察日志中的登录状态变化。

## 4.2 登录状态与二维码输出

QBridge 不提供自己的 HTTP 登录页面或二维码接口。登录所需信息只通过 Docker 日志和持久化文件提供。

登录状态通过 Docker 日志输出，格式为结构化单行日志，便于 grep 和日志采集。

等待扫码：

```text
[login] state=waiting_scan logged_in=false session_ready=false qr_available=true
[login] qr_decoded_url=https://...
[login] qr_page_url=http://127.0.0.1:13000/qrcode
[login] qr_png=/data/state/login/qrcode.png
```

登录成功：

```text
[login] state=online logged_in=true session_ready=true account=123456789
```

离线/需要重新扫码：

```text
[login] state=waiting_scan logged_in=false session_ready=false reason=security_kick
```

字段说明：

| 字段 | 说明 |
|---|---|
| `state` | `starting` / `waiting_scan` / `connecting` / `online` / `offline` / `error` |
| `logged_in` | 运行时是否确认已登录 |
| `session_ready` | 会话是否可用；刚扫码成功时可能短暂为 false |
| `account` | 登录 QQ 号；只在已登录时输出 |
| `reason` | 离线原因，例如 `security_kick`、`msf_auth_invalid` |
| `qr_decoded_url` | 二维码中编码的 QQ 登录 URL，可直接生成二维码 |
| `qr_page_url` | 运行时二维码页面地址；生产环境是容器内部地址，默认不发布 |
| `qr_png` | 二维码 PNG 的持久化路径，便于 `docker cp` 取出 |

输出规则：

- 状态变化时立即输出。
- 等待扫码期间至少每 60 秒输出一次状态，避免刷屏。
- 二维码 URL 只在二维码变化时输出，不每秒重复。
- 二维码 PNG 原子写入 `0600` 权限文件。
- 不输出任何 Cookie、token、密码、登录凭证。
- 二维码 URL 按敏感信息处理，不进入公开日志系统。

二维码页面 URL 的处理：

- 开发环境通过 `127.0.0.1:13000` 发布，可直接打开。
- 生产环境不发布端口；页面 URL 仍然打印，但只在容器内部可达。
- 生产环境优先使用 `qr_decoded_url` 或 `qr_png`；需要页面时临时端口映射或 `docker cp`。
- 如果运行时返回 `0.0.0.0` 作为监听地址，Login Monitor 在日志中统一归一化为 `127.0.0.1`，避免输出不可点击的地址。

## 4.3 二维码管理

需要处理：

- 二维码自动刷新。
- 二维码过期检测。
- 登录成功后二维码失效。
- 防止浏览器缓存旧二维码。
- 登录状态实时更新。
- 扫码失败后允许重新生成二维码。
- 安全踢线后暂停自动重登，等待手动扫码。
- 二维码过期后避免高频刷新，使用退避。

Waylay 提供：

- `GET /qrcode`：二维码页面。
- `GET /qrcode.png`：当前二维码 PNG；未生成/已失效/已登录时返回 404。
- `GET /api/status`：登录和会话状态。
- `GET /api/refresh-qr`：请求刷新二维码。

QBridge 的 Login Monitor：

1. 每 5 秒轮询 `/api/status`。
2. `qrcode_available=true` 时拉取 `/qrcode.png`。
3. 解码二维码，得到 `qr_decoded_url`。
4. 写入 `/data/state/login/qrcode.png`。
5. 输出状态日志。
6. 二维码过期或不可用时，调用 `/api/refresh-qr`，并退避重试。
7. 登录成功后停止拉取二维码。

## 4.4 二维码获取实现

优先使用 Waylay 的二维码 PNG：

```text
GET http://127.0.0.1:13000/qrcode.png
```

QBridge 使用 `jsQR` + `pngjs` 解码 PNG，得到二维码中的 QQ 登录 URL。

如果解码失败：

- 仍然输出 `qr_page_url` 和 `qr_png`。
- 输出 `qr_decode=failed`，不输出错误内容中的敏感信息。
- 允许用户直接使用 PNG。

如果未来运行时直接提供解码 URL：

- 适配器设置 `capabilities.qrDecodedUrl=true`。
- Login Monitor 优先使用适配器返回值，跳过 PNG 解码。

二维码处理必须与 OneBot 消息采集模块分离。

不使用屏幕截图、X11 抓屏或 VNC。

## 4.5 登录安全

- 生产环境 Waylay 的二维码页面只监听容器回环地址；开发环境仅在容器内临时监听 `0.0.0.0`，并只映射到宿主机 `127.0.0.1`。
- 生产环境不发布 13000 端口。
- 开发环境的宿主机端口只绑定 `127.0.0.1`，不绑定 `0.0.0.0`；容器内 Waylay 的 `0.0.0.0` 仅用于把页面映射出来。
- 二维码 PNG 设置 `0600` 权限。
- 二维码 URL 不进入公开日志、监控系统或错误上报。
- 不将登录凭证写入日志。
- 容器日志访问权限按敏感数据管理。
- 登录成功后及时清理旧二维码文件。
- OneBot WebSocket 只监听回环地址，并设置随机 token。
- 运行时管理接口不对 DSH 或公网暴露。

---

# 5. 群消息采集

## 5.1 群管理

支持两种采集模式：

```yaml
qq:
  groups:
    mode: whitelist
    ids:
      - "123456789"
      - "987654321"
```

模式：

| 模式 | 行为 |
|---|---|
| whitelist | 仅采集指定群 |
| all | 采集当前账号可以接收的所有群消息 |

默认使用 all；需要限制采集范围时改为 whitelist 并配置群号。

群列表由 Waylay 通过 OneBot `get_group_list` 获取并同步到数据库。

群成员通过 `get_group_member_list` 同步；失败不阻塞消息采集。

## 5.2 采集流程

```text
OneBot Group Message
        |
        v
Runtime Adapter
        |
        v
Event Receiver
        |
        v
Group Filter
        |
        v
Message Parser
        |
        v
Deduplication
        |
        v
Media Metadata
        |
        v
Repository Transaction
   (SQLite / PostgreSQL)
        |
        v
Archive Complete
```

采集过程不调用任何 LLM。

媒体下载与消息入库解耦：先写消息和媒体元数据，再异步下载媒体内容。

## 5.3 消息标准化模型

内部消息统一采用以下结构：

```typescript
interface ArchivedMessage {
  accountId: string;
  messageId: string;

  groupId: string;
  senderId: string;

  groupName?: string;
  senderName?: string;
  senderCard?: string;

  messageTime: number; // Unix 秒

  messageType: string;
  textContent: string;

  rawMessage: string;
  segments: MessageSegment[];

  rawEvent?: Record<string, unknown>;

  isSelf: boolean;
  isRecalled: boolean;
}
```

消息段：

```typescript
interface MessageSegment {
  type: string;

  text?: string;

  fileId?: string;
  url?: string;

  metadata?: Record<string, unknown>;
}
```

保留原始 OneBot 事件，便于后续升级解析器。`rawEvent` 可通过配置关闭，以节省数据库空间。

## 5.4 消息类型

| 类型 | 归档内容 |
|---|---|
| text | 文本 |
| image | 图片及元数据 |
| file | 文件及元数据 |
| record | 语音及元数据 |
| video | 视频及元数据 |
| reply | 引用消息 ID |
| at | 被 @ 成员 |
| json | JSON 卡片原始内容 |
| xml | XML 卡片原始内容 |
| forward | 转发消息结构 |
| unknown | 未识别消息段的原始结构 |

无法解析的消息必须保留原始数据，不能直接丢弃。

## 5.5 消息去重

使用以下字段建立唯一约束：

- QQ Account ID
- Group ID
- Message ID

SQLite 使用 `INSERT OR IGNORE`，PostgreSQL 使用 `ON CONFLICT DO NOTHING`。

特殊消息如果缺少可靠 Message ID，则使用辅助指纹：

- 群 ID
- 发送者 ID
- 消息时间
- 消息内容哈希

媒体按 SHA256 去重；SQLite 使用内容寻址文件路径，PostgreSQL 使用 `media_blob.sha256` 唯一键。

## 5.6 撤回与成员变化

- `notice.group_recall`：按 `group_id + message_id` 更新 `is_recalled=1`，不物理删除消息。
- `notice.group_increase` / `notice.group_decrease`：更新成员缓存，可选记录事件；当前版本不单独建事件表。
- 成员信息以最近一次同步为准，不保证历史成员名称可追溯。

---

# 6. 媒体文件管理

## 6.1 存储策略

媒体存储随数据库后端切换：

### SQLite 模式

数据库只保存媒体元数据和本地文件路径。

实际媒体内容保存在独立目录：

```text
/data/
  database/
    qbridge.db

  media/
    images/
      2026/12/
    files/
      2026/12/
    records/
      2026/12/
    videos/
      2026/12/
```

文件采用内容寻址：

```text
/data/media/<type>/<yyyy>/<mm>/<sha256>.<ext>
```

### PostgreSQL 模式

元数据写入 `media` 表，媒体二进制写入 `media_blob` 表的 `BYTEA` 字段。

不要求本地媒体目录；临时下载文件只用于中转，入库后删除。

```text
media
  └── sha256 ──> media_blob (content BYTEA)
```

限制：

- 单文件最大大小可配置（默认 100 MiB）。
- 超过限制的文件只记录元数据，标记 `download_status=too_large`。
- 大文件会让 PostgreSQL 体积快速增长，需在部署前评估容量。
- 不使用 `lo` 大对象；当前选择 `BYTEA`，实现简单，迁移由数据库负责。

媒体文件与数据库必须处于同一持久化保障范围内：

- SQLite：媒体目录和数据库都在 `/data`。
- PostgreSQL：媒体和元数据都在远程数据库。

## 6.2 媒体元数据

```typescript
interface ArchivedMedia {
  id: string;
  messageId: string;

  mediaType: string;

  originalName?: string;
  storageKind: "file" | "db";
  localPath?: string; // 仅内部使用，不通过 MCP 暴露

  originalUrl?: string;

  mimeType?: string;
  fileSize?: number;
  sha256?: string;

  downloadStatus: string;
  error?: string;

  downloadUrl?: string; // 由 MCP 层生成
}
```

MCP 返回媒体信息时不暴露宿主机本地路径，只返回媒体 ID、元数据和受控下载 URL。

## 6.3 媒体下载策略

- 收到消息后优先下载附件。
- 下载失败时保留消息及附件引用。
- 支持后台重试，使用指数退避。
- 使用 SHA256 检测重复文件。
- 限制单文件最大下载大小。
- 对媒体文件进行 MIME 检测。
- 文件名进行安全处理，不使用原始文件名作为路径。
- SQLite 模式不将媒体二进制写入数据库。
- PostgreSQL 模式将二进制写入 `media_blob`，并保证同一 SHA256 只存一份。
- 下载 URL 只允许 `http` / `https`，禁止内网地址和文件协议，防止 SSRF。例外：Waylay 本地媒体代理（loopback 上的 OneBot/HTTP 端口，如 `127.0.0.1:3001/file/...`）是受信任来源，由 Runtime Adapter 对应的本机端口自动加入白名单；其他内网地址仍然拒绝。
- 下载完成后先落临时文件或内存，校验大小和哈希，再入库/落盘。

## 6.4 媒体访问接口

媒体内容不直接塞进 MCP 消息。

提供受控 HTTP 接口：

```text
GET /media/{mediaId}
Authorization: Bearer <MCP_TOKEN>
```

行为：

- 校验 token。
- 校验媒体 ID，禁止路径拼接。
- 返回正确的 `Content-Type` 和 `Content-Disposition`。
- 支持 `Range` 请求。
- 限制单次响应大小。
- SQLite 模式流式读取本地文件。
- PostgreSQL 模式流式读取 `media_blob.content`。
- 媒体不存在或下载未完成时返回 404/409。

MCP `qbridge_get_media` 返回 `download_url`：

```text
${MEDIA_BASE_URL}/media/{mediaId}
```

开发环境 `MEDIA_BASE_URL=http://127.0.0.1:8080`；生产环境使用 `http://qbridge:8080`。

---

# 7. 数据存储（SQLite / PostgreSQL）

默认使用 SQLite WAL 模式；通过 `DB_BACKEND=postgres` 切换到远程 PostgreSQL。

两种后端使用同一套 Repository 接口和同一套消息模型，Schema 在类型上保持可移植。

## 7.1 groups

| 字段 | 类型（SQLite / PG） | 说明 |
|---|---|---|
| group_id | TEXT / TEXT | QQ 群 ID，主键 |
| group_name | TEXT / TEXT | 群名称 |
| first_seen | INTEGER / BIGINT | 首次发现时间 |
| last_seen | INTEGER / BIGINT | 最近活动时间 |
| enabled | INTEGER / BOOLEAN | 是否采集 |

## 7.2 members

| 字段 | 类型（SQLite / PG） | 说明 |
|---|---|---|
| member_id | TEXT / TEXT | QQ 用户 ID |
| group_id | TEXT / TEXT | 所属群 |
| nickname | TEXT / TEXT | 昵称 |
| card | TEXT / TEXT | 群名片 |
| last_seen | INTEGER / BIGINT | 最近活动时间 |

联合主键：`group_id + member_id`。

## 7.3 messages

| 字段 | 类型（SQLite / PG） | 说明 |
|---|---|---|
| id | INTEGER PK AUTOINCREMENT / BIGSERIAL PK | 自增主键 |
| account_id | TEXT / TEXT | QQ 账号 |
| message_id | TEXT / TEXT | 原始消息 ID |
| group_id | TEXT / TEXT | 群 ID |
| sender_id | TEXT / TEXT | 发送者 ID |
| sender_name | TEXT / TEXT | 发送者昵称快照 |
| sender_card | TEXT / TEXT | 群名片快照 |
| message_time | INTEGER / BIGINT | 消息时间（Unix 秒） |
| message_type | TEXT / TEXT | 消息类型 |
| text_content | TEXT / TEXT | 提取文本 |
| raw_message | TEXT / TEXT | 原始消息 |
| segments_json | TEXT / JSONB | 消息段 JSON |
| raw_event_json | TEXT / JSONB | 原始 OneBot 事件，可空 |
| is_self | INTEGER / BOOLEAN | 是否自己发送 |
| is_recalled | INTEGER / BOOLEAN | 是否撤回 |

唯一约束：

```text
(account_id, group_id, message_id)
```

索引：

- `group_id + message_time`
- `sender_id + message_time`
- `message_time`
- `group_id + sender_id + message_time`

## 7.4 media

| 字段 | 类型（SQLite / PG） | 说明 |
|---|---|---|
| id | TEXT / TEXT | 媒体 ID（UUID） |
| message_id | TEXT / TEXT | 关联消息 |
| media_type | TEXT / TEXT | 媒体类型 |
| storage_kind | TEXT / TEXT | `file` / `db` |
| local_path | TEXT / TEXT | SQLite 本地路径；PG 为空 |
| original_name | TEXT / TEXT | 原始名称 |
| original_url | TEXT / TEXT | 原始 URL |
| mime_type | TEXT / TEXT | MIME |
| file_size | INTEGER / BIGINT | 文件大小 |
| sha256 | TEXT / TEXT | 文件哈希 |
| download_status | TEXT / TEXT | 下载状态 |
| error | TEXT / TEXT | 失败原因 |
| attempts | INTEGER / INTEGER | 下载尝试次数，用于有界重试 |
| created_at | INTEGER / BIGINT | 创建时间 |

索引：

- `message_id`
- `sha256`
- `download_status + created_at`

## 7.5 media_blob（仅 PostgreSQL）

| 字段 | 类型 | 说明 |
|---|---|---|
| sha256 | TEXT PK | 内容哈希，天然去重 |
| content | BYTEA | 媒体二进制 |
| file_size | BIGINT | 文件大小 |
| created_at | BIGINT | 创建时间 |

说明：

- 同一 SHA256 只存一份；`media` 通过 `sha256` 关联。
- 删除 `media` 记录后，由 Maintenance Service 清理无引用的 `media_blob`。
- 插入使用事务；重复内容使用 `ON CONFLICT DO NOTHING`。
- 读取时流式返回，不一次性复制到 MCP 消息中。

SQLite 模式没有 `media_blob` 表，媒体内容在 `/data/media/`。

## 7.6 notification_records

用于 QQ 私聊通知自测和未来扩展。

| 字段 | 类型（SQLite / PG） | 说明 |
|---|---|---|
| id | INTEGER PK AUTOINCREMENT / BIGSERIAL PK | 主键 |
| channel | TEXT / TEXT | `qq_private` |
| provider | TEXT / TEXT | `waylay-onebot` |
| recipient | TEXT / TEXT | QQ 接收者 |
| content | TEXT / TEXT | 消息内容摘要或全文 |
| status | TEXT / TEXT | `pending` / `sent` / `failed` |
| error | TEXT / TEXT | 失败原因 |
| attempts | INTEGER / INTEGER | 尝试次数 |
| created_at | INTEGER / BIGINT | 创建时间 |
| sent_at | INTEGER / BIGINT | 发送时间 |

索引：

- `status + created_at`
- `recipient + created_at`

默认只允许接收者为登录 QQ 号；设置 `NOTIFY_ALLOW_OTHERS=true` 后才允许其他接收者。

## 7.7 schema_migrations、FTS 与索引

### schema_migrations

| 字段 | 类型 | 说明 |
|---|---|---|
| version | TEXT PK | 迁移版本 |
| applied_at | BIGINT | 应用时间 |

迁移文件按后端分开：

```text
migrations/
  sqlite/
  postgres/
```

启动时自动迁移；迁移失败则拒绝启动并输出明确错误。

### SQLite 全文检索

使用 FTS5：

```sql
CREATE VIRTUAL TABLE messages_fts USING fts5(
  text_content,
  sender_name,
  sender_card,
  content='messages',
  content_rowid='id',
  tokenize='trigram'
);
```

说明：

- `trigram` 适合中文子串匹配，但查询关键词至少 3 个字符。
- 1–2 个中文字符的查询回退到 `LIKE '%kw%'`。
- 通过触发器或应用层同步 `messages_fts`。

### PostgreSQL 全文检索

使用 `pg_trgm`：

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX messages_text_trgm_idx
  ON messages USING gin (text_content gin_trgm_ops);

CREATE INDEX messages_sender_name_trgm_idx
  ON messages USING gin (sender_name gin_trgm_ops);

CREATE INDEX messages_sender_card_trgm_idx
  ON messages USING gin (sender_card gin_trgm_ops);
```

查询使用 `ILIKE '%keyword%'`，由 GIN 索引加速。

不依赖 `zhparser`/`pg_jieba` 等第三方中文分词扩展，避免部署环境不可用。

部署时需要数据库管理员预先启用 `pg_trgm`，或给 QBridge 账号授予 `CREATE EXTENSION` 权限。生产环境建议由 DBA 预先创建扩展，QBridge 只使用。

### 其他索引

- `messages(group_id, message_time)`
- `messages(sender_id, message_time)`
- `messages(message_time)`
- `messages(group_id, sender_id, message_time)`
- `media(message_id)`
- `media(sha256)`
- `media(download_status, created_at)`
- `notification_records(status, created_at)`

## 7.8 存储后端抽象与迁移

配置：

```text
DB_BACKEND=sqlite | postgres
SQLITE_PATH=/data/database/qbridge.db
DATABASE_URL=postgres://user:pass@host:5432/qbridge?sslmode=require
PG_SCHEMA=public
PG_POOL_MAX=10
PG_SSL=true
```

Repository 接口：

```typescript
interface ArchiveRepository {
  migrate(): Promise<void>;

  ingestMessage(message: ArchivedMessage): Promise<IngestResult>;
  upsertGroups(groups: GroupInfo[]): Promise<void>;
  upsertMembers(groupId: string, members: MemberInfo[]): Promise<void>;
  markRecalled(groupId: string, messageId: string): Promise<void>;

  listGroups(query: GroupQuery): Promise<GroupPage>;
  searchMessages(query: MessageQuery): Promise<MessagePage>;
  getMessages(query: MessageQuery): Promise<MessagePage>;
  getMessageContext(query: ContextQuery): Promise<MessagePage>;
  getMembers(groupId: string): Promise<MemberInfo[]>;
  getMediaByMessage(messageId: string): Promise<ArchivedMedia[]>;
  getMediaById(mediaId: string): Promise<ArchivedMedia | null>;

  putMedia(media: ArchivedMedia, content?: Buffer): Promise<void>;
  markMediaFailed(mediaId: string, error: string): Promise<void>;

  purgeMessages(filter: PurgeFilter): Promise<PurgeResult>;
  cleanupStats(filter: PurgeFilter): Promise<CleanupStats>;
}
```

实现约束：

1. 消息和媒体元数据在同一事务内写入；媒体二进制可以异步补齐。
2. 去重依赖数据库唯一约束，不依赖应用层先查后插。
3. PostgreSQL 使用连接池，启动时重试连接；失败时 Health Monitor 报 degraded。
4. SQLite 启用 `journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout`。
5. 时间统一使用 Unix 秒。
6. JSON 字段在 SQLite 以 TEXT 存储，在 PostgreSQL 以 JSONB 存储；Repository 负责序列化。
7. 所有查询必须分页并设置上限，禁止无界 `SELECT *`。
8. PostgreSQL 远程连接要求 TLS；使用最小权限账号，只授予 schema 内必要权限。
9. 迁移和清理操作必须可重复执行（幂等）。
10. 双后端使用同一组契约测试；PostgreSQL 联调安排在最后阶段。

---

# 8. 消息检索与维护服务

Query Service 为 MCP 提供统一的数据查询接口，底层由 Repository 屏蔽 SQLite/PostgreSQL 差异。

支持：

- 按群 ID 查询。
- 按群名称查询。
- 按关键词查询。
- 按发送者查询。
- 按时间范围查询。
- 按消息类型查询。
- 按附件类型查询。
- 获取消息上下文。
- 获取指定消息的附件。

## 8.1 全文检索

SQLite 使用 FTS5 trigram；PostgreSQL 使用 `pg_trgm` + GIN。

建立消息文本索引：

- `text_content`
- `sender_name`
- `sender_card`

查询规则：

- 关键词长度 ≥ 3：使用全文索引。
- 关键词长度 1–2（中文常见）：回退 `LIKE`，并限制时间范围和结果数量。
- 关键词做转义，避免 FTS/ILIKE 注入和语法错误。
- 多关键词默认 AND；不实现复杂布尔表达式。
- 结果按 `message_time DESC` 排序，支持分页。

## 8.2 上下文查询

支持围绕指定消息获取前后 N 条消息。

例如：

```json
{
  "group_id": "123456789",
  "message_id": "123456",
  "before": 20,
  "after": 20
}
```

实现方式：

1. 先定位目标消息的 `message_time` 和内部 `id`。
2. 查询同群、时间早于目标的消息，倒序取 `before` 条。
3. 查询同群、时间晚于目标的消息，正序取 `after` 条。
4. 合并后按时间正序返回。
5. 同一时间戳使用内部 `id` 作为稳定排序键。

方便 DSH 理解讨论上下文，而不是只看到关键词匹配结果。

## 8.3 历史数据清理

清理是显式运维操作，不自动执行。

### CLI

提供：

```bash
qbridge-admin purge \
  --before 2026-01-01T00:00:00+08:00 \
  --group 123456789 \
  --group 987654321 \
  --include-media \
  --batch-size 1000 \
  --vacuum \
  --dry-run
```

参数：

| 参数 | 说明 |
|---|---|
| `--before` | 删除该时间之前的消息；支持 ISO8601 或 Unix 秒 |
| `--after` | 可选，删除该时间之后的消息 |
| `--group` | 可重复，限定群号；不填表示所有群 |
| `--include-media` | 同时删除关联媒体；默认开启 |
| `--keep-media` | 只删消息，不删媒体 |
| `--batch-size` | 分批删除，避免长事务和锁表 |
| `--vacuum` | 删除后执行 SQLite `VACUUM` 或 PostgreSQL `VACUUM (ANALYZE)` |
| `--dry-run` | 只统计，不删除；默认行为 |
| `--yes` | 确认执行删除；没有该参数时拒绝实际删除 |

统计命令：

```bash
qbridge-admin cleanup-stats --before 2026-01-01T00:00:00+08:00 --group 123456789
```

### 删除语义

1. 按过滤条件统计消息数量、媒体数量、媒体字节数。
2. 删除 `messages` 中匹配的记录。
3. 删除关联 `media` 记录。
4. SQLite：删除无其他引用的媒体文件（按 SHA256 去重，避免误删共享文件）。
5. PostgreSQL：删除无引用的 `media_blob`。
6. 不删除 `groups`、`members` 和 `notification_records`。
7. 分批提交，记录每批数量。
8. 失败时停止并输出已完成批次，避免半删状态不可追踪。
9. 不自动清理，除非运维显式执行。

### 输出

```text
[dry-run] messages=12345 media=456 bytes=789012345
[purge] group=123456789 before=2026-01-01T00:00:00+08:00 batch=1000 deleted_messages=1000
[purge] done messages=12345 media=456 bytes=789012345 duration=12.3s
```

不在日志中输出消息正文。

### MCP 管理工具

见 9.4。默认关闭，必须显式开启并配置独立管理 token。

---

# 9. MCP Server

## 9.1 接入协议

使用 MCP Streamable HTTP。

默认地址：

```text
http://qbridge:8080/mcp
```

开发环境：

```text
http://127.0.0.1:8080/mcp
```

生产环境通过 Docker Compose 内部网络连接 DSH，不发布端口。

MCP 必须配置独立访问 Token：

```text
Authorization: Bearer <MCP_TOKEN>
```

管理工具使用独立 token：

```text
Authorization: Bearer <MCP_ADMIN_TOKEN>
```

健康检查：

```text
GET /health
```

返回服务状态、数据库后端、运行时状态；不需要 MCP token，但只监听容器内部地址。

## 9.2 MCP Tools

### qbridge_list_groups

获取已经发现的群列表。

参数：

```json
{
  "keyword": "NAS",
  "enabled_only": true
}
```

返回：

- 群 ID
- 群名称
- 最近消息时间
- 消息数量
- 采集状态

### qbridge_search_messages

按条件搜索消息。

参数：

```json
{
  "group_id": "123456789",
  "keyword": "Qwen",
  "sender_id": null,
  "start_time": 1797000000,
  "end_time": 1797086400,
  "limit": 100,
  "offset": 0
}
```

### qbridge_get_messages

获取指定群某个时间范围的消息。

参数：

```json
{
  "group_id": "123456789",
  "start_time": 1797000000,
  "end_time": 1797086400,
  "limit": 500,
  "include_media": true
}
```

返回按时间排序的消息。

### qbridge_get_group_members

获取指定群成员信息。

参数：

```json
{
  "group_id": "123456789"
}
```

### qbridge_get_message_context

获取指定消息的上下文。

参数：

```json
{
  "group_id": "123456789",
  "message_id": "123456",
  "before": 20,
  "after": 20
}
```

### qbridge_get_media

获取指定消息关联的附件信息。

参数：

```json
{
  "message_id": "123456"
}
```

返回：

- 媒体 ID
- 类型
- 原始文件名
- 文件大小
- SHA256
- 存储类型（`file` / `db`）
- 下载状态
- 受控下载 URL

不返回宿主机本地路径。

实际媒体内容通过 `GET /media/{id}` 提供，不直接将大文件传输到 MCP 消息中。

### qbridge_get_config

返回非敏感的客户端配置，主要是 `media_base_url`、`db_backend` 和 `groups_mode`，方便调用方拼接媒体地址。

### qbridge_send_private_message

通过当前登录的 QQ 账号发送私聊消息。

参数：

```json
{
  "recipient": "可选；不填表示发送给自己",
  "content": "消息内容"
}
```

规则：

- `recipient` 为空时，接收者固定为当前登录 QQ 号。
- `NOTIFY_ALLOW_OTHERS=false`（默认）时，`recipient` 不是当前登录 QQ 号会被拒绝。
- `NOTIFY_ALLOW_OTHERS=true` 时允许任意 QQ 接收者，当前不做 allowlist 限制。
- 每次发送写入 `notification_records`，返回 `SendResult`。

## 9.3 MCP 设计原则

1. MCP 默认只负责读取归档数据。
2. 不直接暴露 QQ Runtime 管理接口。
3. MCP 发送 QQ 消息只通过受控工具 `qbridge_send_private_message`；默认只允许给自己发，其他接收者需显式开启 `NOTIFY_ALLOW_OTHERS=true`。
4. 不调用 LLM。
5. 不创建 Agent Session。
6. 不自动触发 DSH 推理。
7. 大量消息采用分页返回。
8. 时间统一使用 Unix Timestamp。
9. 保留原始消息结构。
10. 对媒体文件访问实施 token、路径限制和大小限制。
11. 管理类工具默认不注册；必须显式开启。
12. 管理类工具使用独立 token，和普通工具 token 分离。

DSH 负责消息理解、聚类和总结。

## 9.4 管理类 MCP 工具

管理工具挂载在独立端点 `/mcp/admin`；读取和私聊发送工具使用 `/mcp`。两个端点使用不同 token。

仅在以下条件同时满足时注册：

```text
ENABLE_ADMIN_MCP=true
MCP_ADMIN_TOKEN 已配置
```

### qbridge_purge_messages

按时间和群号清理历史消息。

参数：

```json
{
  "before": "2026-01-01T00:00:00+08:00",
  "after": null,
  "group_ids": ["123456789"],
  "include_media": true,
  "batch_size": 1000,
  "dry_run": true,
  "confirm": false
}
```

规则：

- `dry_run` 默认 `true`。
- 实际删除必须同时满足 `dry_run=false` 且 `confirm=true`。
- 返回消息数、媒体数、字节数和执行耗时。
- 不使用 `--vacuum` 的自动行为；需要时由 CLI 显式执行。
- 只删除消息和媒体，不删除群和成员。

### qbridge_cleanup_stats

统计待清理数据。

参数：

```json
{
  "before": "2026-01-01T00:00:00+08:00",
  "group_ids": ["123456789"]
}
```

返回：

- 消息数
- 媒体数
- 媒体字节数
- 时间范围
- 群列表

管理工具需要：

- 独立 token。
- 速率限制。
- 审计日志（只记录过滤条件、数量和结果，不记录正文）。
- 失败时不重试删除，避免重复操作。

---

# 10. 通知模块

通知功能与群消息归档完全独立。

当前版本实现 QQ 私聊发送能力：默认只允许给自己（当前登录 QQ 号）发消息；显式开启环境变量后可发给其他 QQ。发送能力同时通过 CLI 和 MCP 工具 `qbridge_send_private_message` 暴露。

## 10.1 架构

```text
Internal Event / CLI
          |
          v
Notification Service
          |
          v
Notification Provider
          |
          v
QQ Private Adapter
          |
          v
Waylay OneBot 11
  send_private_msg
          |
          v
Existing Personal QQ
```

## 10.2 当前版本

实现以下结构：

```typescript
interface NotificationProvider {
  send(message: NotificationMessage): Promise<SendResult>;
}

interface NotificationMessage {
  recipient: string;
  title?: string;
  content: string;
  metadata?: Record<string, unknown>;
}

interface SendResult {
  success: boolean;
  messageId?: string;
  error?: string;
}
```

当前实现：

1. `QqPrivateProvider` 使用 Waylay OneBot `send_private_msg`。
2. 通过 `get_login_info` 获取当前登录 QQ 号。
3. `NOTIFY_ALLOW_OTHERS=false`（默认）时，只允许当前登录 QQ 号作为接收者；请求其他接收者会被拒绝并记录原因。
4. `NOTIFY_ALLOW_OTHERS=true` 时允许任意接收者，当前不限制 allowlist。
5. 每次发送写入 `notification_records`。
6. MCP 工具 `qbridge_send_private_message` 使用同一套 Provider；`recipient` 省略时发送给自己。
7. 提供 CLI 自测：

```bash
qbridge-admin notify-self --text "QBridge notification test"
```

8. 可选配置：

```text
NOTIFY_ALLOW_OTHERS=false
NOTIFY_TEST_TEXT="QBridge notification test"
```

9. 发送结果输出到日志：

```text
[notify] channel=qq_private recipient=self status=sent message_id=...
```

当前不实现：

- 通知规则。
- 通知调度任务。
- 通知模板管理。
- 自动通知。

开启任意接收者后，后续可按需要增加 allowlist、速率限制和独立授权。

## 10.3 安全与边界

- 默认只允许给自己发消息。
- 只有显式设置 `NOTIFY_ALLOW_OTHERS=true` 才允许其他接收者。
- 发送失败不无限重试；记录失败原因。
- 通知内容不写入 MCP 响应。
- 不向群聊发送通知。
- 不自动回复群消息。
- 发送能力只通过 `qbridge_send_private_message` 暴露。
- 其他接收者能力必须由环境变量显式开启。

---

# 11. Docker 部署

## 11.1 单容器架构

QBridge 以一个 Docker 镜像交付，内部运行：

1. Waylay（无头 QQ 运行时）。
2. Runtime Adapter。
3. Login Monitor。
4. Message Ingest。
5. Media Manager。
6. Archive Repository（SQLite / PostgreSQL）。
7. Search Service。
8. Maintenance Service。
9. Notification Service。
10. MCP Server。
11. Health Monitor。
12. Admin CLI。

使用 s6-overlay 协调内部进程。

镜像构建方式：

- 以固定 digest 的 `micuks/waylay@sha256:fe4a53ff543a38ee877c0ea2791f9ce237a667ebf579387347cf8f28b62597b5`（v0.6.1）为基础镜像。
- 在镜像内加入 QBridge Node.js 应用、s6-overlay 服务定义和健康检查脚本。
- Waylay 运行在 `standalone` 模式。
- 不启动用户可交互的桌面、不运行 VNC/noVNC。
- `standalone` 内部 Xvfb 仅用于 QQ Electron 初始化，不映射、不提供操作入口。
- 业务进程以非 root 用户运行；s6 只做进程管理，必要时在启动阶段降权。
- `/data` 由运行用户可写。
- 镜像内把 Waylay 的 QQ 数据目录 `/home/node/.config/QQ` 链接到 `/data/state/waylay`，因此只需要挂载 `/data` 即可保留登录态。
- 基础镜像的 Apache-2.0 许可和 QBridge 的许可声明保留。

进程布局：

```text
s6-overlay
  ├── waylay
  │     ├── HTTP 127.0.0.1:13000  (状态/二维码；开发环境可设 0.0.0.0)
  │     └── OneBot WS 127.0.0.1:3001
  └── qbridge
        ├── MCP / media / health 0.0.0.0:8080
        └── 连接 127.0.0.1:3001
```

端口约束：

- `3001` 只在容器内回环地址监听，绝不发布。
- `13000` 默认只在容器内回环地址监听；开发环境可临时设为 `0.0.0.0` 并映射到宿主机 `127.0.0.1`。
- `8080` 是唯一对外服务端口；生产环境通过 Compose 网络访问，不发布到宿主机。

升级方式：

- 固定 Waylay 镜像 digest 和 QQ 版本。
- 升级 QBridge 时整体重建镜像。
- 升级 Waylay 前单独验证登录、OneBot 和消息格式。
- 运行时不可用时，通过 Runtime Adapter 切换，而不是修改业务代码。

## 11.2 Docker Compose

开发环境在当前远程开发机上运行，允许把 MCP 和二维码页面绑定到 `127.0.0.1` 方便调试。

### 开发环境 compose

```yaml
services:
  qbridge:
    build: .
    image: qbridge:dev
    container_name: qbridge-dev
    restart: unless-stopped
    hostname: ${WAYLAY_HOSTNAME:-qbridge}
    mac_address: "${WAYLAY_MAC_ADDRESS:-02:42:ac:11:00:52}"

    ports:
      - "127.0.0.1:8080:8080"    # MCP / media / health
      - "127.0.0.1:13000:13000"  # Waylay 二维码页面，仅开发调试

    volumes:
      - ./data:/data
      - ./config:/app/config:ro

    environment:
      TZ: Asia/Shanghai
      QB_RUNTIME: waylay
      WAYLAY_MODE: standalone
      WAYLAY_HOSTNAME: qbridge
      DEVICE_NAME: ${DEVICE_NAME:-qbridge}
      AUTO_LOGIN_QQ: ${AUTO_LOGIN_QQ:-}
      ONEBOT_TOKEN: ${ONEBOT_TOKEN:-}
      ONEBOT_WS_PORT: "3001"
      ONEBOT_WS_HOST: 127.0.0.1
      BRIDGE_PORT: "13000"
      BRIDGE_HOST: 0.0.0.0

      DB_BACKEND: ${DB_BACKEND:-sqlite}
      SQLITE_PATH: /data/database/qbridge.db
      DATABASE_URL: ${DATABASE_URL:-}
      PG_SCHEMA: ${PG_SCHEMA:-public}
      PG_SSL: ${PG_SSL:-false}

      MCP_TOKEN: ${MCP_TOKEN:-}
      MCP_ADMIN_TOKEN: ${MCP_ADMIN_TOKEN:-}
      ENABLE_ADMIN_MCP: ${ENABLE_ADMIN_MCP:-false}

      MEDIA_BASE_URL: ${MEDIA_BASE_URL:-http://127.0.0.1:8080}
      MEDIA_MAX_SIZE_MB: ${MEDIA_MAX_SIZE_MB:-100}
      LOGIN_QR_PNG: /data/state/login/qrcode.png

      GROUPS_MODE: ${GROUPS_MODE:-all}
      GROUP_IDS: ${GROUP_IDS:-}

      NOTIFY_ALLOW_OTHERS: ${NOTIFY_ALLOW_OTHERS:-false}

    shm_size: 512mb

    healthcheck:
      test: ["CMD", "/app/qbridge/healthcheck"]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 120s
```

开发环境说明：

- `8080` 只绑定 `127.0.0.1`，通过 SSH 隧道或 DSH 所在网络访问。
- `13000` 只用于开发时打开二维码页面；如果不需要页面，可以删除该端口映射。
- 如果 DSH 在另一台机器或另一个容器中，使用开发机 IP `192.168.137.50:8080` 或 `host.docker.internal:8080`，并确保只在内网可达。
- 如果 DSH 通过开发机 IP 访问，`MEDIA_BASE_URL` 也要改成 `http://192.168.137.50:8080`，否则 MCP 返回的媒体下载 URL 会指向 DSH 自己。
- 当前开发机内存约 2 GB，建议不要同时在本机运行本地 PostgreSQL；PostgreSQL 联调优先连接远程实例。

### 生产环境 compose

生产环境部署到 DSH 所在的 Compose 网络内部，不发布端口，使用 Compose 服务名访问。

```yaml
services:
  qbridge:
    image: qbridge:stable
    container_name: qbridge
    restart: unless-stopped
    hostname: ${WAYLAY_HOSTNAME:-qbridge}
    mac_address: "${WAYLAY_MAC_ADDRESS:-02:42:ac:11:00:52}"

    # 不发布 ports；只加入 DSH 内部网络
    expose:
      - "8080"

    volumes:
      - ./data:/data
      - ./config:/app/config:ro

    environment:
      TZ: Asia/Shanghai
      QB_RUNTIME: waylay
      WAYLAY_MODE: standalone
      WAYLAY_HOSTNAME: qbridge
      DEVICE_NAME: ${DEVICE_NAME:-qbridge}
      AUTO_LOGIN_QQ: ${AUTO_LOGIN_QQ:-}
      ONEBOT_TOKEN: ${ONEBOT_TOKEN:-}
      ONEBOT_WS_PORT: "3001"
      ONEBOT_WS_HOST: 127.0.0.1
      BRIDGE_PORT: "13000"
      BRIDGE_HOST: 127.0.0.1

      DB_BACKEND: ${DB_BACKEND:-sqlite}
      SQLITE_PATH: /data/database/qbridge.db
      DATABASE_URL: ${DATABASE_URL:-}
      PG_SCHEMA: ${PG_SCHEMA:-public}
      PG_SSL: ${PG_SSL:-true}

      MCP_TOKEN: ${MCP_TOKEN:-}
      MCP_ADMIN_TOKEN: ${MCP_ADMIN_TOKEN:-}
      ENABLE_ADMIN_MCP: ${ENABLE_ADMIN_MCP:-false}

      MEDIA_BASE_URL: http://qbridge:8080
      MEDIA_MAX_SIZE_MB: ${MEDIA_MAX_SIZE_MB:-100}
      LOGIN_QR_PNG: /data/state/login/qrcode.png

      GROUPS_MODE: ${GROUPS_MODE:-all}
      GROUP_IDS: ${GROUP_IDS:-}

      NOTIFY_ALLOW_OTHERS: ${NOTIFY_ALLOW_OTHERS:-false}

    shm_size: 512mb

    networks:
      - dsh_net

    healthcheck:
      test: ["CMD", "/app/qbridge/healthcheck"]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 120s

networks:
  dsh_net:
    external: true
    name: ${DSH_NETWORK:-dsh_default}
```

生产环境说明：

- 不发布任何端口；DSH 通过 `http://qbridge:8080/mcp` 访问。
- `MCP_TOKEN` 和 `ONEBOT_TOKEN` 未设置时，容器首次启动自动生成并持久化到 `/data/state/secrets/`；`MCP_ADMIN_TOKEN` 在 `ENABLE_ADMIN_MCP=true` 且未设置时同样自动生成。DSH 配置时读取 `/data/state/secrets/mcp-token`。
- Waylay 的二维码页面只监听容器回环地址；开发环境为了打开页面才临时使用 `BRIDGE_HOST=0.0.0.0` 并映射到宿主机 `127.0.0.1`。
- 生产环境默认先使用 SQLite；PostgreSQL 联调通过后，将 `DB_BACKEND` 改为 `postgres` 并配置 `DATABASE_URL`。
- `DSH_NETWORK` 是 DSH 所在 Compose 网络名；部署时按实际网络填写。
- 登录二维码通过 `docker logs -f qbridge` 获取；需要图片时：

```bash
docker cp qbridge:/data/state/login/qrcode.png ./qrcode.png
```

- 生产环境不提供二维码页面端口；日志中的 `qr_page_url` 是容器内部地址。
- 如果临时需要页面，可临时加 `127.0.0.1:13000:13000` 映射，登录完成后删除。
- 镜像在开发机构建后，通过 registry 推送，或 `docker save` / `docker load` 转移到生产机。

### 端口

| 端口 | 功能 | 是否发布 |
|---|---|---|
| 8080 | MCP / media / health | 生产不发布，开发绑定 127.0.0.1 |
| 13000 | Waylay 二维码页面 | 仅开发可选发布，生产不发布 |
| 3001 | Waylay OneBot WS | 永不发布，仅容器回环 |

### 健康检查

`/app/qbridge/healthcheck` 检查：

- QBridge HTTP `8080` 可响应。
- SQLite 可写，或 PostgreSQL 可连接。
- Waylay `/api/status` 可响应。

登录未完成时健康检查仍返回成功，避免容器因等待扫码被反复重启；登录状态作为返回体字段暴露给监控。

## 11.3 持久化目录

```text
/data/
  database/
    qbridge.db          # 仅 SQLite

  media/                # 仅 SQLite
    images/
    files/
    records/
    videos/

  state/
    waylay/             # Waylay 登录态、session、machine-id
    login/
      qrcode.png        # 当前二维码，登录后清理
    secrets/            # 未显式设置时自动生成的 MCP/OneBot 内部 token

  logs/
```

Waylay 默认把登录态写入 `/home/node/.config/QQ`；镜像内该路径链接到 `/data/state/waylay`，因此 `/data` 卷同时覆盖 QQ 登录态、`machine-id` 和 session 数据。

固定容器 hostname（当前为 `qbridge`）和稳定的容器 MAC 有助于提高快速登录成功率；如果部署平台支持，建议同时在 Compose 中固定 MAC。

PostgreSQL 模式下：

- `/data/database` 和 `/data/media` 不使用。
- `/data/state/waylay` 仍然必须持久化。
- 媒体和消息都在远程 PostgreSQL。

容器删除或重建后，登录状态、SQLite 数据库和本地媒体必须保留。

## 11.4 资源建议

| 资源 | 初始建议 |
|---|---|
| CPU | 1–2 核 |
| RAM | 1–2 GB |
| 系统空间 | 2 GB 以上 |
| 数据空间 | SQLite 模式按附件数量决定；PostgreSQL 模式看数据库容量 |
| 网络 | 持续在线 |

参考：

- Waylay `standalone` 模式常驻内存约 150 MB 起，实际取决于 QQ Electron/Xvfb 的运行情况。
- QBridge Node.js 进程约 100–300 MB。
- 单容器整体建议至少 1 GB，推荐 2 GB。
- 当前开发机约 1.9 GB 内存，足够开发验证，但不建议同时跑本地 PostgreSQL 和大型媒体处理任务。
- 如果 Xvfb/QQ Electron 出现崩溃或花屏，优先把 `shm_size` 从 512 MB 提高到 1 GB。

实际使用量需要在长时间运行后测量。

---

# 12. 稳定性设计

## 12.1 QQ 断线重连

- OneBot WebSocket 断开自动重连。
- 使用指数退避和抖动。
- 通过 Waylay `/api/status` 检查登录状态和会话状态。
- 登录失效时切换到等待扫码状态。
- 安全踢线时暂停自动重登，等待用户手动扫码。
- 重新连接后恢复群消息监听。
- Waylay 进程崩溃时由 s6-overlay 重启；QBridge 等待运行时恢复。
- 避免在二维码过期或登录失败时高频重试。

## 12.2 数据可靠性

- 先将消息写入数据库，再处理后续任务。
- 使用消息 ID 去重。
- 媒体下载与消息入库解耦。
- 失败媒体进入重试队列。
- 记录最近一次成功接收事件时间。
- SQLite 定期执行完整性检查。
- PostgreSQL 定期检查连接池和数据库可用性。
- 所有写入使用事务和幂等约束。
- 清理操作必须支持 dry-run、分批和确认，避免误删。

## 12.3 历史消息缺口

实时监听是唯一主数据源。

当前 Waylay 的 `get_group_msg_history` 为空实现，不能依赖它补齐历史消息。

需要明确：

- 首次部署前的消息无法恢复。
- 断线期间的消息可能丢失。
- QBridge 不承诺完整历史。
- 记录最近一次成功接收事件时间，便于判断缺口范围。
- 如果未来运行时提供可靠历史接口，适配器设置 `historyBackfill=true` 后再实现补齐。
- 不将历史消息 API 视为可靠的全量数据源。

---

# 13. 安全设计

1. MCP 工具使用 Token 认证。
2. MCP 管理工具使用独立管理 Token，默认关闭。
3. 媒体下载接口使用 Token 认证，并支持大小限制和 Range。
4. QQ Runtime 不对公网暴露。
5. OneBot WebSocket 仅监听容器回环地址，并设置随机 token。
6. 登录凭证、Cookie、token 不进入日志。
7. 二维码 URL 视为敏感信息，不进入公开日志系统。
8. 媒体下载限制文件大小。
9. 媒体下载限制访问协议和目标地址，防止 SSRF。
10. 文件名安全处理，禁止路径穿越。
11. MCP 默认只允许读取和给自己发送；其他接收者需要显式开启环境变量。
12. 管理类 MCP 工具必须显式开启。
13. 通知默认只允许给自己发消息；其他接收者必须显式开启 `NOTIFY_ALLOW_OTHERS=true`。
14. PostgreSQL 使用 TLS 和最小权限账号；密码通过环境变量或 secret 注入。
15. SQLite 和媒体文件设置适当权限。
16. 不启用 VNC/noVNC，不暴露桌面。
17. 容器以非 root 用户运行，不挂载 Docker socket。

---

# 14. 开发阶段

## Phase 1：QQ Runtime 验证

目标：验证个人 QQ 账号在 Linux Docker 中的无头可用性。

- 固定 Waylay 镜像 digest 和 QQ 版本。
- 以 `standalone` 模式启动容器。
- 确认没有 VNC/noVNC 和用户可交互桌面；允许内部 Xvfb 进程存在。
- 完成个人 QQ 扫码登录。
- 从 Docker 日志获取状态和二维码 URL。
- 验证二维码 PNG 解码。
- 验证登录状态持久化。
- 验证容器重启后的登录恢复。
- 验证 OneBot WebSocket。
- 验证群消息事件。
- 验证图片、文件等消息类型。
- 验证 `send_private_msg` 给自己发消息。
- 验证安全踢线后的手动扫码流程。
- 验证历史消息接口不可用时的降级行为。

## Phase 2：基础服务

- 搭建 QBridge 项目结构。
- 定义 Runtime Adapter 接口。
- 实现 Waylay Adapter。
- 实现 Mock Adapter。
- 实现 Login Monitor。
- 实现二维码解码和日志输出。
- 实现配置加载和校验。
- 实现 Health Monitor。
- 实现 s6-overlay 服务定义和单容器构建。

## Phase 3：消息归档

- 实现消息标准化。
- 实现 SQLite Schema 和迁移。
- 实现消息去重。
- 实现群白名单。
- 实现媒体下载。
- 实现 SQLite 媒体文件存储。
- 实现断线重连。
- 明确不实现历史补齐。
- 实现基础统计日志。

## Phase 4：MCP

- 实现 MCP Streamable HTTP。
- 实现群列表查询。
- 实现消息检索。
- 实现时间范围查询。
- 实现成员查询。
- 实现上下文查询。
- 实现附件查询和媒体下载接口。
- 实现 Token 认证。
- 接入现有 DSH 进行端到端测试。

## Phase 5：PostgreSQL、清理、通知与生产化

- 实现 PostgreSQL Schema 和 Repository。
- 实现 `media_blob` bytea 存储。
- 实现 PostgreSQL 全文检索。
- 运行双后端契约测试。
- 实现清理 CLI。
- 实现清理 MCP 管理工具（默认关闭）。
- 实现通知 Provider 和给自己发消息。
- 实现 `notification_records`。
- 实现生产环境 Compose 网络模式。
- 验证无端口映射时 DSH 可通过 `qbridge:8080` 访问。
- 完成 PostgreSQL 远程联调（最后进行）。
- 验证 Runtime Adapter 替换流程。

## Phase 6：稳定性与安全

- 长时间运行测试。
- 账号断线恢复测试。
- 安全踢线测试。
- 资源占用测试。
- MCP 权限测试。
- 清理操作 dry-run 和误删防护测试。
- 媒体下载安全测试。
- 二维码日志敏感性检查。

---

# 15. 验收标准

| 项目 | 验收条件 |
|---|---|
| 独立部署 | 一个 Docker 容器启动 |
| QQ 登录 | 使用现有个人 QQ 账号扫码 |
| 无头运行 | 不依赖 VNC/noVNC，不需要图形界面操作；内部 Xvfb 不作为操作入口 |
| 二维码输出 | Docker 日志包含状态、二维码解码 URL、二维码页面 URL、二维码 PNG 路径 |
| 登录持久化 | 重启后尽可能自动恢复 |
| 实时采集 | 指定群消息自动入库 |
| 消息完整性 | 保留文本、发送者、时间、原始结构 |
| 媒体归档 | SQLite 写本地文件；PostgreSQL 写 bytea |
| 去重 | 重复事件不产生重复记录 |
| 查询能力 | 支持群、时间、关键词和发送者查询 |
| MCP | DSH 可以直接检索消息 |
| 数据库 | SQLite 和 PostgreSQL 均可运行 |
| 清理 | CLI 支持按时间/群号 dry-run 和删除；MCP 管理工具默认关闭 |
| 通知 | 默认可给自己发送私聊；开启 `NOTIFY_ALLOW_OTHERS` 后可发给其他接收者 |
| 被动模式 | 不主动回复群消息 |
| 数据持久化 | 容器重建不丢失登录状态和数据 |
| 运行时替换 | 通过 Runtime Adapter 和 Mock 契约测试验证可替换 |
| 生产网络 | 不发布端口，DSH 通过 Compose 服务名访问 |
| 安全性 | 不向公网暴露 QQ Runtime、OneBot 和二维码页面 |

---

# 16. 最终技术决策

| 项目 | 决策 |
|---|---|
| 项目名称 | QBridge |
| 项目定位 | Personal QQ Intelligence Gateway |
| 部署方式 | 单 Docker 容器 |
| QQ 身份 | 现有个人 QQ |
| QQ Runtime | Waylay，固定镜像 digest 和 QQ 版本 |
| 运行时抽象 | Runtime Adapter，支持 Waylay / Mock / 未来实现 |
| QQ 协议接口 | OneBot 11 |
| 消息传输 | WebSocket |
| 登录方式 | 无头二维码，Docker 日志输出状态、解码 URL、页面 URL 和 PNG 路径 |
| 数据库 | SQLite WAL / PostgreSQL |
| 全文检索 | SQLite FTS5 trigram / PostgreSQL pg_trgm |
| 媒体存储 | SQLite 本地文件 / PostgreSQL bytea |
| 外部接口 | MCP Streamable HTTP |
| MCP 权限 | 默认读取 + 给自己发送；管理工具独立 token、默认关闭 |
| 清理方式 | CLI + 受控 MCP 管理工具 |
| AI 推理 | 由现有 DSH 承担 |
| 通知渠道 | QQ 个人账号私聊；默认仅自己，可配置允许他人 |
| 通知实现 | 基础 Provider + CLI + MCP 工具；默认只给自己，`NOTIFY_ALLOW_OTHERS=true` 才允许其他接收者 |
| 群聊行为 | 纯被动监听 |

**QBridge 的核心定位：一个长期运行、独立部署、无头运维的个人 QQ 消息接入与数据服务。它维护 QQ 登录状态，持续采集群消息，负责消息和附件持久化，支持 SQLite 和远程 PostgreSQL，并通过 MCP 向 DeepSeek Harness 提供按需访问能力。运行时通过适配层隔离，Waylay 不可用时可以快速替换。**
