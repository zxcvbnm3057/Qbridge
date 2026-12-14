#!/usr/bin/env node
import fs from "node:fs/promises";
import { Command } from "commander";
import { loadConfig } from "../config.js";
import { createRepository } from "../db/repository.js";
import { createLogger } from "../logger.js";
import { QqPrivateProvider } from "../notify/provider.js";
import { OneBotClient } from "../onebot/client.js";
import { QueryService } from "../query/service.js";
import { createRuntimeAdapter } from "../runtime/factory.js";
import type { PurgeFilter } from "../types.js";

function parseTime(value: string | undefined): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value);
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(`invalid time: ${value}`);
  return Math.floor(parsed / 1000);
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, ...value.split(",").map((item) => item.trim()).filter(Boolean)];
}

function buildFilter(options: {
  before?: string;
  after?: string;
  group?: string[];
  keepMedia?: boolean;
  batchSize?: string;
}): PurgeFilter {
  const filter: PurgeFilter = {
    before: parseTime(options.before),
    after: parseTime(options.after),
    groupIds: options.group,
    includeMedia: !options.keepMedia,
    batchSize: options.batchSize ? Number(options.batchSize) : undefined
  };
  if (filter.before == null && filter.after == null && (!filter.groupIds || filter.groupIds.length === 0)) {
    throw new Error("at least one of --before, --after or --group is required");
  }
  return filter;
}

async function main(): Promise<void> {
  const program = new Command();
  program
    .name("qbridge-admin")
    .description("QBridge maintenance CLI")
    .version("0.1.0");

  program
    .command("purge")
    .description("Delete archived messages and associated media")
    .option("--before <time>", "delete messages before this ISO time or Unix seconds")
    .option("--after <time>", "delete messages after this ISO time or Unix seconds")
    .option("-g, --group <id>", "group id (repeatable or comma separated)", collect, [])
    .option("--keep-media", "keep media rows/files", false)
    .option("--batch-size <n>", "delete batch size")
    .option("--vacuum", "run SQLite VACUUM or PostgreSQL VACUUM (ANALYZE)", false)
    .option("--dry-run", "only print statistics", false)
    .option("--yes", "confirm actual deletion", false)
    .action(async (options) => {
      const config = loadConfig();
      const logger = createLogger(config.logLevel);
      const repository = createRepository(config, logger);
      await repository.init();
      try {
        const filter = buildFilter(options);
        const query = new QueryService(repository, config);
        const dryRun = options.dryRun || !options.yes;
        if (dryRun) {
          const stats = await query.cleanupStats(filter);
          logger.info({ filter, stats }, "[purge] dry-run");
          process.stdout.write(`${JSON.stringify({ dry_run: true, filter, stats }, null, 2)}\n`);
          return;
        }
        const result = await query.purgeMessages(filter);
        for (const mediaPath of result.mediaPaths) {
          try {
            await fs.unlink(mediaPath);
          } catch (error) {
            logger.warn({ err: error, mediaPath }, "[purge] failed to delete media file");
          }
        }
        if (options.vacuum && repository.vacuum) await repository.vacuum();
        logger.info({ filter, result }, "[purge] complete");
        process.stdout.write(`${JSON.stringify({ dry_run: false, filter, result }, null, 2)}\n`);
      } finally {
        await repository.close();
      }
    });

  program
    .command("cleanup-stats")
    .description("Count messages and media matching a cleanup filter")
    .option("--before <time>", "count messages before this ISO time or Unix seconds")
    .option("--after <time>", "count messages after this ISO time or Unix seconds")
    .option("-g, --group <id>", "group id (repeatable or comma separated)", collect, [])
    .action(async (options) => {
      const config = loadConfig();
      const logger = createLogger(config.logLevel);
      const repository = createRepository(config, logger);
      await repository.init();
      try {
        const filter = buildFilter(options);
        const query = new QueryService(repository, config);
        const stats = await query.cleanupStats(filter);
        process.stdout.write(`${JSON.stringify({ filter, stats }, null, 2)}\n`);
      } finally {
        await repository.close();
      }
    });

  program
    .command("notify-self")
    .description("Send a private QQ message to the currently logged-in account")
    .option("--text <text>", "message text")
    .action(async (options) => {
      const config = loadConfig();
      const logger = createLogger(config.logLevel);
      const repository = createRepository(config, logger);
      await repository.init();
      const oneBot = new OneBotClient(config.oneBotWsUrl, config.oneBotToken, logger);
      try {
        const adapter = createRuntimeAdapter(config, oneBot, logger);
        const provider = new QqPrivateProvider(repository, adapter, oneBot, config, logger);
        oneBot.start();
        await oneBot.waitForReady(15000);
        const text = options.text || config.notifyTestText;
        const result = await provider.sendSelf(text);
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        if (!result.success) process.exitCode = 1;
      } finally {
        await oneBot.stop();
        await repository.close();
      }
    });

  await program.parseAsync(process.argv);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
