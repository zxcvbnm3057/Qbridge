import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Logger } from "pino";
import type { AppConfig } from "../config.js";
import type { QqPrivateProvider } from "../notify/provider.js";
import type { QueryService } from "../query/service.js";
import type { PurgeFilter } from "../types.js";

function textResult(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, null, 2)
      }
    ]
  };
}

function errorResult(error: unknown) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: error instanceof Error ? error.message : String(error)
      }
    ]
  };
}

function parseFilter(args: {
  before?: string | number;
  after?: string | number;
  group_ids?: Array<string | number>;
}): PurgeFilter {
  const parseTime = (value: string | number | undefined): number | undefined => {
    if (value == null) return undefined;
    if (typeof value === "number") return value;
    const asNumber = Number(value);
    if (Number.isFinite(asNumber) && /^\d+$/.test(value.trim())) return asNumber;
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) throw new Error(`invalid time: ${value}`);
    return Math.floor(parsed / 1000);
  };
  return {
    before: parseTime(args.before),
    after: parseTime(args.after),
    groupIds: args.group_ids?.map(String),
    includeMedia: true
  };
}

function hasFilter(filter: PurgeFilter): boolean {
  return filter.before != null || filter.after != null || Boolean(filter.groupIds?.length);
}

export function createReadMcpServer(
  query: QueryService,
  config: AppConfig,
  provider?: QqPrivateProvider
): McpServer {
  const server = new McpServer({
    name: "qbridge",
    version: "0.1.0"
  });

  server.tool(
    "qbridge_list_groups",
    "List discovered QQ groups.",
    {
      keyword: z.string().optional(),
      enabled_only: z.boolean().optional()
    },
    async (args) => {
      try {
        return textResult(
          await query.listGroups({
            keyword: args.keyword,
            enabledOnly: args.enabled_only
          })
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "qbridge_search_messages",
    "Search archived group messages by group, keyword, sender and time range.",
    {
      group_id: z.string().optional(),
      keyword: z.string().optional(),
      sender_id: z.string().optional(),
      start_time: z.number().int().optional(),
      end_time: z.number().int().optional(),
      limit: z.number().int().min(1).max(500).optional(),
      offset: z.number().int().min(0).optional(),
      include_media: z.boolean().optional()
    },
    async (args) => {
      try {
        return textResult(
          await query.searchMessages({
            groupId: args.group_id,
            keyword: args.keyword,
            senderId: args.sender_id,
            startTime: args.start_time,
            endTime: args.end_time,
            limit: args.limit,
            offset: args.offset,
            includeMedia: args.include_media
          })
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "qbridge_get_messages",
    "Get messages in a group and time range, ordered by time ascending.",
    {
      group_id: z.string(),
      start_time: z.number().int().optional(),
      end_time: z.number().int().optional(),
      limit: z.number().int().min(1).max(500).optional(),
      include_media: z.boolean().optional()
    },
    async (args) => {
      try {
        return textResult(
          await query.getMessages({
            groupId: args.group_id,
            startTime: args.start_time,
            endTime: args.end_time,
            limit: args.limit,
            includeMedia: args.include_media
          })
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "qbridge_get_group_members",
    "Get cached members of a QQ group.",
    {
      group_id: z.string()
    },
    async (args) => {
      try {
        return textResult(await query.getMembers(args.group_id));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "qbridge_get_message_context",
    "Get messages around a specific message.",
    {
      group_id: z.string(),
      message_id: z.string(),
      before: z.number().int().min(0).max(200).optional(),
      after: z.number().int().min(0).max(200).optional(),
      include_media: z.boolean().optional()
    },
    async (args) => {
      try {
        return textResult(
          await query.getMessageContext({
            groupId: args.group_id,
            messageId: args.message_id,
            before: args.before,
            after: args.after,
            includeMedia: args.include_media
          })
        );
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "qbridge_get_media",
    "Get media metadata and controlled download URLs for a message.",
    {
      message_id: z.string()
    },
    async (args) => {
      try {
        return textResult(await query.getMediaByMessage(args.message_id));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  // Keep the media base URL visible to clients that construct URLs themselves.
  server.tool(
    "qbridge_get_config",
    "Return non-secret QBridge configuration used by media clients.",
    {},
    async () => {
      try {
        return textResult({
          media_base_url: config.mediaBaseUrl,
          db_backend: config.dbBackend,
          groups_mode: config.groupsMode
        });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "qbridge_send_private_message",
    "Send a private QQ message. Without recipient it sends to the logged-in account. Other recipients require NOTIFY_ALLOW_OTHERS=true.",
    {
      recipient: z.string().min(1).optional(),
      content: z.string().min(1)
    },
    async (args) => {
      try {
        if (!provider) throw new Error("notification provider is not configured");
        const result = args.recipient
          ? await provider.send(args.recipient, args.content)
          : await provider.sendSelf(args.content);
        return textResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  return server;
}

export function createAdminMcpServer(query: QueryService, logger?: Logger): McpServer {
  const server = new McpServer({
    name: "qbridge-admin",
    version: "0.1.0"
  });

  server.tool(
    "qbridge_cleanup_stats",
    "Count messages and media that match a time/group cleanup filter.",
    {
      before: z.union([z.string(), z.number()]).optional(),
      after: z.union([z.string(), z.number()]).optional(),
      group_ids: z.array(z.union([z.string(), z.number()])).optional()
    },
    async (args) => {
      try {
        const filter = parseFilter(args);
        if (!hasFilter(filter)) throw new Error("at least one of before, after or group_ids is required");
        const stats = await query.cleanupStats(filter);
        logger?.info({ filter, stats }, "[admin] cleanup stats");
        return textResult(stats);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "qbridge_purge_messages",
    "Delete archived messages and associated media. Defaults to dry-run; requires confirm=true to delete.",
    {
      before: z.union([z.string(), z.number()]).optional(),
      after: z.union([z.string(), z.number()]).optional(),
      group_ids: z.array(z.union([z.string(), z.number()])).optional(),
      include_media: z.boolean().optional(),
      batch_size: z.number().int().min(1).max(5000).optional(),
      dry_run: z.boolean().optional(),
      confirm: z.boolean().optional()
    },
    async (args) => {
      try {
        const filter = parseFilter(args);
        if (!hasFilter(filter)) throw new Error("at least one of before, after or group_ids is required");
        filter.includeMedia = args.include_media !== false;
        filter.batchSize = args.batch_size;
        const dryRun = args.dry_run !== false;
        if (dryRun) {
          const stats = await query.cleanupStats(filter);
          logger?.info({ filter, stats }, "[admin] purge dry-run");
          return textResult({
            dry_run: true,
            stats
          });
        }
        if (args.confirm !== true) {
          throw new Error("confirm=true is required when dry_run=false");
        }
        const result = await query.purgeMessages(filter);
        logger?.info({ filter, result }, "[admin] purge complete");
        return textResult({
          dry_run: false,
          result
        });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  return server;
}
