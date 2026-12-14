import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { SqliteRepository } from "../src/db/sqlite.js";
import { createLogger } from "../src/logger.js";
import { QqPrivateProvider } from "../src/notify/provider.js";
import type { OneBotClient } from "../src/onebot/client.js";
import { MockAdapter } from "../src/runtime/mock.js";

describe("QqPrivateProvider", () => {
  const cleanup: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const fn of cleanup.reverse()) await fn();
    cleanup.length = 0;
  });

  it("only sends to the logged-in account", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qbridge-notify-"));
    cleanup.push(() => fs.rmSync(tempDir, { recursive: true, force: true }));
    const config = loadConfig({
      DATA_DIR: tempDir,
      SQLITE_PATH: path.join(tempDir, "test.db"),
      MEDIA_DIR: path.join(tempDir, "media"),
      LOGIN_QR_PNG: path.join(tempDir, "qr.png"),
      GROUPS_MODE: "all",
      MCP_TOKEN: "test"
    });
    const repository = new SqliteRepository(config.sqlitePath, createLogger("silent"));
    await repository.init();
    cleanup.push(() => repository.close());
    const adapter = new MockAdapter();
    const oneBot = {
      getLoginInfo: async () => ({ user_id: 10001, nickname: "Bot" })
    } as unknown as OneBotClient;
    const provider = new QqPrivateProvider(
      repository,
      adapter,
      oneBot,
      config,
      createLogger("silent")
    );

    const self = await provider.sendSelf("hello self");
    expect(self.success).toBe(true);
    expect(adapter.sent).toHaveLength(1);
    expect(adapter.sent[0]!.recipient).toBe("10001");

    const other = await provider.send("999", "nope");
    expect(other.success).toBe(false);
    expect(other.error).toMatch(/NOTIFY_ALLOW_OTHERS/);

    const allowingProvider = new QqPrivateProvider(
      repository,
      adapter,
      oneBot,
      { ...config, notifyAllowOthers: true },
      createLogger("silent")
    );
    const allowed = await allowingProvider.send("999", "allowed");
    expect(allowed.success).toBe(true);
    expect(adapter.sent[adapter.sent.length - 1]!.recipient).toBe("999");
  });
});
