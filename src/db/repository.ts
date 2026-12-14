import type { Logger } from "pino";
import type { AppConfig } from "../config.js";
import type { ArchiveRepository } from "../types.js";
import { PostgresRepository } from "./postgres.js";
import { SqliteRepository } from "./sqlite.js";

export function createRepository(config: AppConfig, logger: Logger): ArchiveRepository {
  if (config.dbBackend === "postgres") {
    if (!config.databaseUrl) {
      throw new Error("DATABASE_URL is required for PostgreSQL");
    }
    return new PostgresRepository(
      config.databaseUrl,
      config.pgSchema,
      config.pgSsl,
      config.pgPoolMax,
      logger
    );
  }
  return new SqliteRepository(config.sqlitePath, logger);
}
