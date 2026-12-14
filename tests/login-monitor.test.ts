import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger } from "../src/logger.js";
import { LoginMonitor } from "../src/runtime/login-monitor.js";
import { MockAdapter } from "../src/runtime/mock.js";

describe("LoginMonitor", () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    for (const fn of cleanup.reverse()) fn();
    cleanup.length = 0;
  });

  it("notifies when a session becomes online", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qbridge-login-"));
    cleanup.push(() => fs.rmSync(tempDir, { recursive: true, force: true }));
    const adapter = new MockAdapter();
    let onlineCalls = 0;
    const monitor = new LoginMonitor(
      adapter,
      createLogger("silent"),
      path.join(tempDir, "qrcode.png"),
      10,
      () => {
        onlineCalls += 1;
      }
    );
    monitor.start();
    cleanup.push(() => monitor.stop());

    adapter.status = {
      state: "online",
      loggedIn: true,
      sessionReady: true,
      accountId: "10001",
      qrAvailable: false,
      qrRefreshable: false
    };
    for (let attempt = 0; attempt < 50 && onlineCalls === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(onlineCalls).toBe(1);
  });
});
