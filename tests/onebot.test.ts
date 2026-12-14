import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { loadConfig } from "../src/config.js";
import { SqliteRepository } from "../src/db/sqlite.js";
import { IngestService } from "../src/ingest/ingest.js";
import { createLogger } from "../src/logger.js";
import { MediaManager } from "../src/media/manager.js";
import { OneBotClient } from "../src/onebot/client.js";

const logger = createLogger("silent");

describe("OneBot client and ingest", () => {
  const cleanup: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const fn of cleanup.reverse()) await fn();
    cleanup.length = 0;
  });

  it("authenticates, syncs groups and archives a group message", async () => {
    let authHeader = "";
    const wss = new WebSocketServer({ port: 0 });
    cleanup.push(async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    });
    wss.on("connection", (ws, request) => {
      authHeader = String(request.headers.authorization ?? "");
      ws.on("message", (raw) => {
        const payload = JSON.parse(String(raw)) as {
          action?: string;
          echo?: string;
          params?: Record<string, unknown>;
        };
        if (!payload.action) return;
        const response = {
          status: "ok",
          retcode: 0,
          data:
            payload.action === "get_group_list"
              ? [{ group_id: 123, group_name: "Test Group" }]
              : payload.action === "get_group_member_list"
                ? [{ user_id: 20002, nickname: "Alice", card: "A" }]
                : payload.action === "get_login_info"
                  ? { user_id: 10001, nickname: "Bot" }
                  : {},
          echo: payload.echo
        };
        ws.send(JSON.stringify(response));
      });
    });

    const address = wss.address();
    if (!address || typeof address === "string") throw new Error("no test server address");
    const port = address.port;

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qbridge-onebot-"));
    cleanup.push(() => fs.rmSync(tempDir, { recursive: true, force: true }));
    const config = loadConfig({
      DATA_DIR: tempDir,
      SQLITE_PATH: path.join(tempDir, "test.db"),
      MEDIA_DIR: path.join(tempDir, "media"),
      LOGIN_QR_PNG: path.join(tempDir, "qr.png"),
      GROUPS_MODE: "whitelist",
      GROUP_IDS: "123",
      ONEBOT_WS_URL: `ws://127.0.0.1:${port}`,
      ONEBOT_TOKEN: "secret",
      MCP_TOKEN: "test",
      LOGIN_POLL_MS: "60000"
    });

    const repository = new SqliteRepository(config.sqlitePath, logger);
    await repository.init();
    cleanup.push(() => repository.close());
    const oneBot = new OneBotClient(config.oneBotWsUrl, config.oneBotToken, logger);
    const media = new MediaManager(repository, config, logger);
    const ingest = new IngestService(repository, media, config, logger, oneBot);
    cleanup.push(() => oneBot.stop());
    cleanup.push(() => ingest.stop());

    oneBot.start();
    await oneBot.waitForReady(5000);
    expect(authHeader).toBe("Bearer secret");
    await ingest.start();

    for (const client of wss.clients) {
      client.send(
        JSON.stringify({
          post_type: "message",
          message_type: "group",
          self_id: 10001,
          group_id: 123,
          user_id: 20002,
          message_id: 777,
          time: 1797000000,
          raw_message: "hello",
          sender: { nickname: "Alice", card: "A" },
          message: [{ type: "text", data: { text: "hello" } }]
        })
      );
    }

    let found = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const page = await repository.searchMessages({ groupId: "123" });
      if (page.total === 1) {
        found = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(found).toBe(true);
    const groups = await repository.listGroups({});
    expect(groups.groups[0]?.groupName).toBe("Test Group");
  });
});
