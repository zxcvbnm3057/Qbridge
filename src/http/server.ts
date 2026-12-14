import { timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Logger } from "pino";
import type { AppConfig } from "../config.js";
import type { QueryService } from "../query/service.js";
import type { QqRuntimeAdapter } from "../runtime/adapter.js";
import type { QqPrivateProvider } from "../notify/provider.js";
import { createAdminMcpServer, createReadMcpServer } from "../mcp/server.js";

function tokenMatches(provided: string | undefined, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function bearer(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer ")) return undefined;
  return header.slice("Bearer ".length).trim();
}

function safeFilename(value: string | undefined): string {
  if (!value) return "media.bin";
  return value.replace(/[^\w.\- ()\u4e00-\u9fff]/g, "_").slice(0, 180) || "media.bin";
}

function parseRange(
  header: string | undefined,
  size: number
): { start: number; end: number } | null | "invalid" {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return "invalid";
  const rawStart = match[1];
  const rawEnd = match[2];
  if (!rawStart && !rawEnd) return "invalid";
  let start: number;
  let end: number;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= size) {
    return "invalid";
  }
  return { start, end: Math.min(end, size - 1) };
}

export class HttpServer {
  private readonly app: FastifyInstance;
  private adminHits: number[] = [];

  constructor(
    private readonly config: AppConfig,
    private readonly query: QueryService,
    private readonly adapter: QqRuntimeAdapter,
    private readonly provider: QqPrivateProvider,
    private readonly logger: Logger,
    private readonly isDatabaseHealthy: () => Promise<boolean>
  ) {
    this.app = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024 });
    this.registerRoutes();
  }

  async start(): Promise<void> {
    if (this.config.enableAdminMcp && !this.config.mcpAdminToken) {
      this.logger.warn("ENABLE_ADMIN_MCP=true but MCP_ADMIN_TOKEN is empty; admin MCP endpoint disabled");
    }

    await this.app.listen({ host: this.config.mcpHost, port: this.config.mcpPort });
    this.logger.info(
      { host: this.config.mcpHost, port: this.config.mcpPort },
      "[http] listening"
    );
  }

  async stop(): Promise<void> {
    await this.app.close();
  }

  private registerRoutes(): void {
    this.app.get("/health", async () => {
      const runtime = await this.adapter.getStatus();
      const dbHealthy = await this.isDatabaseHealthy();
      return {
        status: dbHealthy ? "ok" : "degraded",
        db: this.config.dbBackend,
        db_healthy: dbHealthy,
        runtime: {
          id: this.adapter.id,
          state: runtime.state,
          logged_in: runtime.loggedIn,
          session_ready: runtime.sessionReady,
          account: runtime.accountId,
          offline_reason: runtime.offlineReason
        }
      };
    });

    this.app.get("/", async () => ({
      name: "qbridge",
      version: "0.1.0",
      mcp: "/mcp",
      media: "/media/{id}",
      health: "/health"
    }));

    this.app.get("/media/:id", async (request, reply) => {
      if (!tokenMatches(bearer(request), this.config.mcpToken)) {
        return reply.code(401).send({ error: "unauthorized" });
      }
      const params = request.params as { id?: string };
      if (!params.id) return reply.code(400).send({ error: "missing media id" });
      const content = await this.query.getMediaContent(params.id);
      if (!content) return reply.code(404).send({ error: "media not found or not downloaded" });

      const range = parseRange(request.headers.range, content.data.length);
      reply.header("Accept-Ranges", "bytes");
      reply.header("Cache-Control", "private, no-store");
      reply.header("Content-Type", content.mimeType || "application/octet-stream");
      reply.header(
        "Content-Disposition",
        `attachment; filename="${safeFilename(content.originalName)}"`
      );
      if (range === "invalid") {
        reply.header("Content-Range", `bytes */${content.data.length}`);
        return reply.code(416).send();
      }
      if (range) {
        const body = content.data.subarray(range.start, range.end + 1);
        reply.code(206);
        reply.header("Content-Range", `bytes ${range.start}-${range.end}/${content.data.length}`);
        reply.header("Content-Length", String(body.length));
        return reply.send(body);
      }
      reply.header("Content-Length", String(content.data.length));
      return reply.send(content.data);
    });

    this.app.all("/mcp", async (request, reply) => {
      if (!tokenMatches(bearer(request), this.config.mcpToken)) {
        return reply.code(401).send({ error: "unauthorized" });
      }
      return await this.handleMcp(
        () => createReadMcpServer(this.query, this.config, this.provider),
        request,
        reply
      );
    });

    this.app.all("/mcp/admin", async (request, reply) => {
      if (!this.config.enableAdminMcp || !this.config.mcpAdminToken) {
        return reply.code(404).send({ error: "not found" });
      }
      if (!tokenMatches(bearer(request), this.config.mcpAdminToken)) {
        return reply.code(401).send({ error: "unauthorized" });
      }
      const now = Date.now();
      this.adminHits = this.adminHits.filter((timestamp) => now - timestamp < 60000);
      if (this.adminHits.length >= 30) {
        return reply.code(429).send({ error: "too many admin requests" });
      }
      this.adminHits.push(now);
      return await this.handleMcp(() => createAdminMcpServer(this.query, this.logger), request, reply);
    });

    this.app.setErrorHandler((error, _request, reply) => {
      this.logger.warn({ err: error }, "[http] request failed");
      if (!reply.sent) reply.code(500).send({ error: "internal error" });
    });
  }

  private async handleMcp(
    createServer: () => McpServer,
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<void> {
    reply.hijack();
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true
    });
    try {
      await server.connect(transport);
      reply.raw.on("close", () => {
        void transport.close().catch(() => undefined);
        void server.close().catch(() => undefined);
      });
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (error) {
      this.logger.warn({ err: error }, "[mcp] request handling failed");
      if (!reply.raw.headersSent) {
        reply.raw.statusCode = 500;
        reply.raw.setHeader("Content-Type", "application/json");
        reply.raw.end(JSON.stringify({ error: "mcp error" }));
      } else {
        reply.raw.end();
      }
      await transport.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    }
  }
}
