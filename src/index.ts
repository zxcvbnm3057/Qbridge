import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { createRepository } from "./db/repository.js";
import { HttpServer } from "./http/server.js";
import { IngestService } from "./ingest/ingest.js";
import { createLogger } from "./logger.js";
import { MediaManager } from "./media/manager.js";
import { QqPrivateProvider } from "./notify/provider.js";
import { OneBotClient } from "./onebot/client.js";
import { QueryService } from "./query/service.js";
import { createRuntimeAdapter } from "./runtime/factory.js";
import { LoginMonitor } from "./runtime/login-monitor.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);

  if (config.mcpToken === "qbridge-dev-token") {
    logger.warn("MCP_TOKEN is using the development default; set a long random token");
  }
  if (config.oneBotToken === "qbridge-dev-token") {
    logger.warn("ONEBOT_TOKEN is using the development default; set a long random token");
  }
  if (config.groupsMode === "whitelist" && config.groupIds.length === 0) {
    logger.warn("whitelist mode has no groups; all incoming group messages will be ignored");
  }

  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.mediaDir, { recursive: true });
  fs.mkdirSync(path.dirname(config.loginQrPng), { recursive: true });

  const repository = createRepository(config, logger);
  await repository.init();
  const query = new QueryService(repository, config);
  const oneBot = new OneBotClient(config.oneBotWsUrl, config.oneBotToken, logger);
  const adapter = createRuntimeAdapter(config, oneBot, logger);
  const provider = new QqPrivateProvider(repository, adapter, oneBot, config, logger);
  const media = new MediaManager(repository, config, logger);
  const ingest = new IngestService(repository, media, config, logger, oneBot);
  const login = new LoginMonitor(adapter, logger, config.loginQrPng, config.loginPollMs, () => {
    logger.info("[login] session online; scheduling group sync");
    void ingest.sync();
  });
  const http = new HttpServer(config, query, adapter, provider, logger, async () => {
    try {
      return (await repository.ping?.()) ?? true;
    } catch {
      return false;
    }
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "[main] shutting down");
    login.stop();
    ingest.stop();
    media.stop();
    try {
      await http.stop();
    } catch (error) {
      logger.warn({ err: error }, "[main] http shutdown failed");
    }
    try {
      await oneBot.stop();
    } catch (error) {
      logger.warn({ err: error }, "[main] OneBot shutdown failed");
    }
    try {
      await repository.close();
    } catch (error) {
      logger.warn({ err: error }, "[main] repository shutdown failed");
    }
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  await adapter.start();
  oneBot.start();
  await ingest.start();
  media.start();
  login.start();
  await http.start();

  logger.info(
    {
      runtime: adapter.id,
      dbBackend: config.dbBackend,
      groupsMode: config.groupsMode,
      mcpPort: config.mcpPort
    },
    "[main] QBridge started"
  );
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
