import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("parses group ids and defaults", () => {
    const config = loadConfig({
      GROUP_IDS: "123, 456",
      DATA_DIR: "/tmp/qbridge-test",
      GROUPS_MODE: "whitelist"
    });
    expect(config.groupIds).toEqual(["123", "456"]);
    expect(config.dbBackend).toBe("sqlite");
    expect(config.sqlitePath).toBe("/tmp/qbridge-test/database/qbridge.db");
    expect(config.loginQrPng).toBe("/tmp/qbridge-test/state/login/qrcode.png");
  });

  it("requires DATABASE_URL for postgres", () => {
    expect(() =>
      loadConfig({
        DB_BACKEND: "postgres",
        DATA_DIR: "/tmp/qbridge-test"
      })
    ).toThrow(/DATABASE_URL/);
  });

  it("reads group configuration from YAML", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qbridge-config-"));
    const file = path.join(dir, "config.yaml");
    fs.writeFileSync(file, "qq:\n  groups:\n    mode: whitelist\n    ids:\n      - '999'\n");
    const config = loadConfig({
      CONFIG_PATH: file,
      DATA_DIR: "/tmp/qbridge-test"
    });
    expect(config.groupsMode).toBe("whitelist");
    expect(config.groupIds).toEqual(["999"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("reads config.yaml from DATA_DIR/config", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qbridge-config-data-"));
    fs.mkdirSync(path.join(dir, "config"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "config", "config.yaml"),
      "qq:\n  groups:\n    mode: whitelist\n    ids:\n      - '555'\n"
    );
    const config = loadConfig({ DATA_DIR: dir });
    expect(config.groupsMode).toBe("whitelist");
    expect(config.groupIds).toEqual(["555"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
