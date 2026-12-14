import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { z } from "zod";

const booleanish = z
  .union([z.boolean(), z.string()])
  .transform((value) => {
    if (typeof value === "boolean") return value;
    return ["1", "true", "yes", "on"].includes(value.toLowerCase());
  });

const numberish = z.coerce.number().int().finite();

const envSchema = z.object({
  NODE_ENV: z.string().default("production"),
  LOG_LEVEL: z.string().default("info"),
  TZ: z.string().optional(),

  QB_RUNTIME: z.string().default("waylay"),
  WAYLAY_BASE_URL: z.string().url().default("http://127.0.0.1:13000"),
  ONEBOT_WS_URL: z.string().default("ws://127.0.0.1:3001"),
  ONEBOT_TOKEN: z.string().default("qbridge-dev-token"),

  MCP_HOST: z.string().default("0.0.0.0"),
  MCP_PORT: numberish.default(8080),
  MCP_TOKEN: z.string().default("qbridge-dev-token"),
  MCP_ADMIN_TOKEN: z.string().optional(),
  ENABLE_ADMIN_MCP: booleanish.default(false),

  MEDIA_BASE_URL: z.string().url().default("http://127.0.0.1:8080"),
  MEDIA_MAX_SIZE_MB: numberish.default(100),
  DATA_DIR: z.string().default("/data"),
  SQLITE_PATH: z.string().optional(),
  MEDIA_DIR: z.string().optional(),
  LOGIN_QR_PNG: z.string().optional(),

  DB_BACKEND: z.enum(["sqlite", "postgres"]).default("sqlite"),
  DATABASE_URL: z.string().optional(),
  PG_SCHEMA: z.string().default("public"),
  PG_SSL: booleanish.default(false),
  PG_POOL_MAX: numberish.default(10),

  GROUPS_MODE: z.enum(["whitelist", "all"]).default("all"),
  GROUP_IDS: z.string().default(""),
  CONFIG_PATH: z.string().optional(),

  LOGIN_POLL_MS: numberish.default(5000),
  GROUP_SYNC_INTERVAL_MS: numberish.default(600000),
  MEDIA_RETRY_INTERVAL_MS: numberish.default(60000),
  MEDIA_RETRY_LIMIT: numberish.default(20),
  PURGE_BATCH_SIZE: numberish.default(1000),

  NOTIFY_ALLOW_OTHERS: booleanish.default(false),
  NOTIFY_TEST_TEXT: z.string().default("QBridge notification test"),

  STORE_RAW_EVENT: booleanish.default(true)
});

export type AppConfig = {
  nodeEnv: string;
  logLevel: string;
  runtime: string;
  waylayBaseUrl: string;
  oneBotWsUrl: string;
  oneBotToken: string;
  mcpHost: string;
  mcpPort: number;
  mcpToken: string;
  mcpAdminToken?: string;
  enableAdminMcp: boolean;
  mediaBaseUrl: string;
  mediaMaxBytes: number;
  dataDir: string;
  sqlitePath: string;
  mediaDir: string;
  loginQrPng: string;
  dbBackend: "sqlite" | "postgres";
  databaseUrl?: string;
  pgSchema: string;
  pgSsl: boolean;
  pgPoolMax: number;
  groupsMode: "whitelist" | "all";
  groupIds: string[];
  loginPollMs: number;
  groupSyncIntervalMs: number;
  mediaRetryIntervalMs: number;
  mediaRetryLimit: number;
  purgeBatchSize: number;
  notifyAllowOthers: boolean;
  notifyTestText: string;
  storeRawEvent: boolean;
};

type FileConfig = {
  qq?: {
    groups?: {
      mode?: "whitelist" | "all";
      ids?: Array<string | number>;
    };
  };
};

function loadFileConfig(env: NodeJS.ProcessEnv): FileConfig {
  const candidates = [
    env.CONFIG_PATH,
    "/app/config/config.yaml",
    path.resolve(process.cwd(), "config/config.yaml")
  ].filter(Boolean) as string[];

  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const parsed = yaml.load(fs.readFileSync(candidate, "utf8"));
      if (parsed && typeof parsed === "object") return parsed as FileConfig;
    } catch {
      // A malformed optional config file should not silently change behavior.
      throw new Error(`Failed to parse config file: ${candidate}`);
    }
  }
  return {};
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  const file = loadFileConfig(env);

  const dataDir = parsed.DATA_DIR;
  const sqlitePath = parsed.SQLITE_PATH || path.join(dataDir, "database", "qbridge.db");
  const mediaDir = parsed.MEDIA_DIR || path.join(dataDir, "media");
  const loginQrPng = parsed.LOGIN_QR_PNG || path.join(dataDir, "state", "login", "qrcode.png");

  const fileGroups = file.qq?.groups;
  const fileIds = (fileGroups?.ids ?? []).map(String);
  const envIds = parsed.GROUP_IDS.split(",")
    .map((v) => v.trim())
    .filter(Boolean);

  const groupIds = fileIds.length > 0 ? fileIds : envIds;
  const groupsMode = fileGroups?.mode ?? parsed.GROUPS_MODE;

  if (parsed.DB_BACKEND === "postgres" && !parsed.DATABASE_URL) {
    throw new Error("DB_BACKEND=postgres requires DATABASE_URL");
  }

  return {
    nodeEnv: parsed.NODE_ENV,
    logLevel: parsed.LOG_LEVEL,
    runtime: parsed.QB_RUNTIME,
    waylayBaseUrl: parsed.WAYLAY_BASE_URL.replace(/\/+$/, ""),
    oneBotWsUrl: parsed.ONEBOT_WS_URL,
    oneBotToken: parsed.ONEBOT_TOKEN,
    mcpHost: parsed.MCP_HOST,
    mcpPort: parsed.MCP_PORT,
    mcpToken: parsed.MCP_TOKEN,
    mcpAdminToken: parsed.MCP_ADMIN_TOKEN,
    enableAdminMcp: parsed.ENABLE_ADMIN_MCP,
    mediaBaseUrl: parsed.MEDIA_BASE_URL.replace(/\/+$/, ""),
    mediaMaxBytes: parsed.MEDIA_MAX_SIZE_MB * 1024 * 1024,
    dataDir,
    sqlitePath,
    mediaDir,
    loginQrPng,
    dbBackend: parsed.DB_BACKEND,
    databaseUrl: parsed.DATABASE_URL,
    pgSchema: parsed.PG_SCHEMA,
    pgSsl: parsed.PG_SSL,
    pgPoolMax: parsed.PG_POOL_MAX,
    groupsMode,
    groupIds,
    loginPollMs: parsed.LOGIN_POLL_MS,
    groupSyncIntervalMs: parsed.GROUP_SYNC_INTERVAL_MS,
    mediaRetryIntervalMs: parsed.MEDIA_RETRY_INTERVAL_MS,
    mediaRetryLimit: parsed.MEDIA_RETRY_LIMIT,
    purgeBatchSize: parsed.PURGE_BATCH_SIZE,
    notifyAllowOthers: parsed.NOTIFY_ALLOW_OTHERS,
    notifyTestText: parsed.NOTIFY_TEST_TEXT,
    storeRawEvent: parsed.STORE_RAW_EVENT
  };
}
