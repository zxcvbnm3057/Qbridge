import type { Logger } from "pino";
import { Pool, type PoolClient, type QueryResultRow } from "pg";
import type {
  ArchiveRepository,
  ArchivedMedia,
  ArchivedMessage,
  CleanupStats,
  ContextQuery,
  GroupInfo,
  GroupPage,
  GroupQuery,
  IngestResult,
  MediaContent,
  MemberInfo,
  MessagePage,
  MessageQuery,
  NotificationRecord,
  PurgeFilter,
  PurgeResult
} from "../types.js";
import { POSTGRES_BASE_SCHEMA } from "./schema.js";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

function clampLimit(value: number | undefined, fallback = DEFAULT_LIMIT): number {
  if (!Number.isFinite(value) || !value || value <= 0) return fallback;
  return Math.min(Math.floor(value), MAX_LIMIT);
}

function clampOffset(value: number | undefined): number {
  if (!Number.isFinite(value) || !value || value < 0) return 0;
  return Math.floor(value);
}

function toMessage(row: QueryResultRow): ArchivedMessage {
  return {
    id: Number(row.id),
    accountId: String(row.account_id),
    messageId: String(row.message_id),
    groupId: String(row.group_id),
    senderId: String(row.sender_id),
    senderName: row.sender_name == null ? undefined : String(row.sender_name),
    senderCard: row.sender_card == null ? undefined : String(row.sender_card),
    messageTime: Number(row.message_time),
    messageType: String(row.message_type),
    textContent: row.text_content == null ? "" : String(row.text_content),
    rawMessage: row.raw_message == null ? "" : String(row.raw_message),
    segments: Array.isArray(row.segments_json) ? row.segments_json : [],
    rawEvent: row.raw_event_json && typeof row.raw_event_json === "object" ? row.raw_event_json : undefined,
    isSelf: Boolean(row.is_self),
    isRecalled: Boolean(row.is_recalled)
  };
}

function toMedia(row: QueryResultRow): ArchivedMedia {
  return {
    id: String(row.id),
    messageId: String(row.message_id),
    mediaType: String(row.media_type),
    storageKind: row.storage_kind === "db" ? "db" : "file",
    localPath: row.local_path == null ? undefined : String(row.local_path),
    originalName: row.original_name == null ? undefined : String(row.original_name),
    originalUrl: row.original_url == null ? undefined : String(row.original_url),
    mimeType: row.mime_type == null ? undefined : String(row.mime_type),
    fileSize: row.file_size == null ? undefined : Number(row.file_size),
    sha256: row.sha256 == null ? undefined : String(row.sha256),
    downloadStatus: String(row.download_status) as ArchivedMedia["downloadStatus"],
    error: row.error == null ? undefined : String(row.error),
    attempts: row.attempts == null ? 0 : Number(row.attempts),
    createdAt: Number(row.created_at)
  };
}

function toGroup(row: QueryResultRow): GroupInfo {
  return {
    groupId: String(row.group_id),
    groupName: row.group_name == null ? undefined : String(row.group_name),
    firstSeen: row.first_seen == null ? undefined : Number(row.first_seen),
    lastSeen: row.last_seen == null ? undefined : Number(row.last_seen),
    enabled: Boolean(row.enabled),
    messageCount: row.message_count == null ? undefined : Number(row.message_count),
    lastMessageTime: row.last_message_time == null ? undefined : Number(row.last_message_time)
  };
}

function toMember(row: QueryResultRow): MemberInfo {
  return {
    memberId: String(row.member_id),
    groupId: String(row.group_id),
    nickname: row.nickname == null ? undefined : String(row.nickname),
    card: row.card == null ? undefined : String(row.card),
    lastSeen: row.last_seen == null ? undefined : Number(row.last_seen)
  };
}

export class PostgresRepository implements ArchiveRepository {
  private pool!: Pool;
  private ftsAvailable = false;

  constructor(
    private readonly connectionString: string,
    private readonly schema: string,
    private readonly ssl: boolean,
    private readonly poolMax: number,
    private readonly logger?: Logger
  ) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema)) {
      throw new Error(`Invalid PG_SCHEMA: ${schema}`);
    }
  }

  async init(): Promise<void> {
    this.pool = new Pool({
      connectionString: this.connectionString,
      max: this.poolMax,
      ssl: this.ssl ? { rejectUnauthorized: false } : false
    });
    this.pool.on("connect", (client) => {
      client.query(`SET search_path TO "${this.schema}", public`).catch((error) => {
        this.logger?.warn({ err: error }, "failed to set PostgreSQL search_path");
      });
    });

    const client = await this.pool.connect();
    try {
      await client.query(`CREATE SCHEMA IF NOT EXISTS "${this.schema}"`);
      await client.query(`SET search_path TO "${this.schema}", public`);
      try {
        await client.query("CREATE EXTENSION IF NOT EXISTS pg_trgm");
        this.ftsAvailable = true;
      } catch (error) {
        this.ftsAvailable = false;
        this.logger?.warn({ err: error }, "pg_trgm unavailable; keyword search will use plain ILIKE");
      }

      await client.query("BEGIN");
      await client.query(POSTGRES_BASE_SCHEMA);
      if (this.ftsAvailable) {
        await client.query(`
          CREATE INDEX IF NOT EXISTS messages_text_trgm_idx
            ON messages USING gin (text_content gin_trgm_ops);
          CREATE INDEX IF NOT EXISTS messages_sender_name_trgm_idx
            ON messages USING gin (sender_name gin_trgm_ops);
          CREATE INDEX IF NOT EXISTS messages_sender_card_trgm_idx
            ON messages USING gin (sender_card gin_trgm_ops);
        `);
      }
      await client.query(
        "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING",
        ["001_init", Math.floor(Date.now() / 1000)]
      );
      await client.query("COMMIT");
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // ignore rollback failure
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool?.end();
  }

  async ping(): Promise<boolean> {
    try {
      await this.pool.query("SELECT 1");
      return true;
    } catch {
      return false;
    }
  }

  async upsertGroups(groups: GroupInfo[]): Promise<void> {
    if (groups.length === 0) return;
    const now = Math.floor(Date.now() / 1000);
    await this.withTransaction(async (client) => {
      for (const group of groups) {
        await client.query(
          `
          INSERT INTO groups (group_id, group_name, first_seen, last_seen, enabled)
          VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (group_id) DO UPDATE SET
            group_name = COALESCE(EXCLUDED.group_name, groups.group_name),
            last_seen = GREATEST(COALESCE(groups.last_seen, 0), COALESCE(EXCLUDED.last_seen, 0)),
            enabled = EXCLUDED.enabled
          `,
          [
            group.groupId,
            group.groupName ?? null,
            group.firstSeen ?? now,
            group.lastSeen ?? now,
            group.enabled
          ]
        );
      }
    });
  }

  async upsertMembers(groupId: string, members: MemberInfo[]): Promise<void> {
    if (members.length === 0) return;
    const now = Math.floor(Date.now() / 1000);
    await this.withTransaction(async (client) => {
      for (const member of members) {
        await client.query(
          `
          INSERT INTO members (member_id, group_id, nickname, card, last_seen)
          VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (group_id, member_id) DO UPDATE SET
            nickname = COALESCE(EXCLUDED.nickname, members.nickname),
            card = COALESCE(EXCLUDED.card, members.card),
            last_seen = GREATEST(COALESCE(members.last_seen, 0), COALESCE(EXCLUDED.last_seen, 0))
          `,
          [
            member.memberId,
            groupId,
            member.nickname ?? null,
            member.card ?? null,
            member.lastSeen ?? now
          ]
        );
      }
    });
  }

  async markRecalled(groupId: string, messageId: string): Promise<void> {
    await this.pool.query(
      "UPDATE messages SET is_recalled = TRUE WHERE group_id = $1 AND message_id = $2",
      [groupId, messageId]
    );
  }

  async ingestMessage(message: ArchivedMessage, media: ArchivedMedia[]): Promise<IngestResult> {
    return this.withTransaction(async (client) => {
      const result = await client.query<{ id: string }>(
        `
        INSERT INTO messages (
          account_id, message_id, group_id, sender_id, sender_name, sender_card,
          message_time, message_type, text_content, raw_message, segments_json,
          raw_event_json, is_self, is_recalled
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13, $14)
        ON CONFLICT (account_id, group_id, message_id) DO NOTHING
        RETURNING id
        `,
        [
          message.accountId,
          message.messageId,
          message.groupId,
          message.senderId,
          message.senderName ?? null,
          message.senderCard ?? null,
          message.messageTime,
          message.messageType,
          message.textContent,
          message.rawMessage,
          JSON.stringify(message.segments ?? []),
          message.rawEvent ? JSON.stringify(message.rawEvent) : null,
          message.isSelf,
          message.isRecalled
        ]
      );
      if (result.rowCount === 0) return { inserted: false };

      for (const item of media) {
        await client.query(
          `
          INSERT INTO media (
            id, message_id, media_type, storage_kind, local_path, original_name,
            original_url, mime_type, file_size, sha256, download_status, error, attempts, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
          ON CONFLICT (id) DO UPDATE SET
            storage_kind = EXCLUDED.storage_kind,
            local_path = EXCLUDED.local_path,
            original_name = EXCLUDED.original_name,
            mime_type = EXCLUDED.mime_type,
            file_size = EXCLUDED.file_size,
            sha256 = EXCLUDED.sha256,
            download_status = EXCLUDED.download_status,
            error = EXCLUDED.error
          `,
          [
            item.id,
            item.messageId,
            item.mediaType,
            item.storageKind,
            item.localPath ?? null,
            item.originalName ?? null,
            item.originalUrl ?? null,
            item.mimeType ?? null,
            item.fileSize ?? null,
            item.sha256 ?? null,
            item.downloadStatus,
            item.error ?? null,
            item.attempts ?? 0,
            item.createdAt
          ]
        );
      }

      return { inserted: true, messageId: Number(result.rows[0]?.id) };
    });
  }

  async listGroups(query: GroupQuery): Promise<GroupPage> {
    const limit = clampLimit(query.limit, 100);
    const offset = clampOffset(query.offset);
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.keyword) {
      where.push("(g.group_name ILIKE $1 OR g.group_id ILIKE $1)");
      params.push(`%${query.keyword}%`);
    }
    if (query.enabledOnly) where.push("g.enabled = TRUE");
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const totalResult = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM groups g ${whereSql}`,
      params
    );
    const result = await this.pool.query(
      `
      SELECT g.*,
        (SELECT COUNT(*) FROM messages m WHERE m.group_id = g.group_id) AS message_count,
        (SELECT MAX(m.message_time) FROM messages m WHERE m.group_id = g.group_id) AS last_message_time
      FROM groups g
      ${whereSql}
      ORDER BY COALESCE(
        (SELECT MAX(m2.message_time) FROM messages m2 WHERE m2.group_id = g.group_id),
        g.last_seen,
        0
      ) DESC, g.group_id
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
      `,
      [...params, limit, offset]
    );
    return {
      groups: result.rows.map(toGroup),
      total: Number(totalResult.rows[0]?.count ?? 0),
      limit,
      offset
    };
  }

  async searchMessages(query: MessageQuery): Promise<MessagePage> {
    return this.queryMessages(query, "DESC");
  }

  async getMessages(query: MessageQuery): Promise<MessagePage> {
    return this.queryMessages(query, "ASC");
  }

  private async queryMessages(query: MessageQuery, order: "ASC" | "DESC"): Promise<MessagePage> {
    const limit = clampLimit(query.limit, DEFAULT_LIMIT);
    const offset = clampOffset(query.offset);
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(sql.replace("$?", `$${params.length}`));
    };

    if (query.groupId) add("m.group_id = $?", query.groupId);
    if (query.senderId) add("m.sender_id = $?", query.senderId);
    if (query.startTime != null) add("m.message_time >= $?", query.startTime);
    if (query.endTime != null) add("m.message_time <= $?", query.endTime);
    if (query.messageTypes && query.messageTypes.length > 0) {
      const placeholders = query.messageTypes.map((type) => {
        params.push(type);
        return `$${params.length}`;
      });
      where.push(`m.message_type IN (${placeholders.join(", ")})`);
    }
    if (query.mediaType) {
      params.push(query.mediaType);
      where.push(
        `EXISTS (SELECT 1 FROM media md WHERE md.message_id = m.message_id AND md.media_type = $${params.length})`
      );
    }
    if (query.keyword && query.keyword.trim()) {
      const keyword = query.keyword.trim();
      params.push(`%${keyword}%`);
      where.push(
        `(m.text_content ILIKE $${params.length} OR m.sender_name ILIKE $${params.length} OR m.sender_card ILIKE $${params.length})`
      );
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const totalResult = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM messages m ${whereSql}`,
      params
    );
    const result = await this.pool.query(
      `
      SELECT m.* FROM messages m
      ${whereSql}
      ORDER BY m.message_time ${order}, m.id ${order}
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
      `,
      [...params, limit, offset]
    );
    const messages = result.rows.map(toMessage);
    if (query.includeMedia && messages.length > 0) {
      await this.attachMedia(messages);
    }
    return { messages, total: Number(totalResult.rows[0]?.count ?? 0), limit, offset };
  }

  async getMessageContext(query: ContextQuery): Promise<MessagePage> {
    const before = Math.max(0, Math.min(200, Math.floor(query.before ?? 20)));
    const after = Math.max(0, Math.min(200, Math.floor(query.after ?? 20)));
    const targetResult = await this.pool.query(
      "SELECT id, message_time FROM messages WHERE group_id = $1 AND message_id = $2 LIMIT 1",
      [query.groupId, query.messageId]
    );
    const target = targetResult.rows[0];
    if (!target) return { messages: [], total: 0, limit: before + after + 1, offset: 0 };

    const beforeResult = await this.pool.query(
      `
      SELECT * FROM messages
      WHERE group_id = $1 AND (message_time < $2 OR (message_time = $2 AND id < $3))
      ORDER BY message_time DESC, id DESC
      LIMIT $4
      `,
      [query.groupId, target.message_time, target.id, before]
    );
    const afterResult = await this.pool.query(
      `
      SELECT * FROM messages
      WHERE group_id = $1 AND (message_time > $2 OR (message_time = $2 AND id > $3))
      ORDER BY message_time ASC, id ASC
      LIMIT $4
      `,
      [query.groupId, target.message_time, target.id, after]
    );
    const targetRow = await this.pool.query("SELECT * FROM messages WHERE id = $1", [target.id]);
    const messages = [
      ...beforeResult.rows.reverse().map(toMessage),
      toMessage(targetRow.rows[0]),
      ...afterResult.rows.map(toMessage)
    ];
    if (query.includeMedia && messages.length > 0) await this.attachMedia(messages);
    return { messages, total: messages.length, limit: before + after + 1, offset: 0 };
  }

  async getMembers(groupId: string): Promise<MemberInfo[]> {
    const result = await this.pool.query(
      "SELECT * FROM members WHERE group_id = $1 ORDER BY COALESCE(card, nickname, member_id)",
      [groupId]
    );
    return result.rows.map(toMember);
  }

  async getMediaByMessage(messageId: string): Promise<ArchivedMedia[]> {
    const result = await this.pool.query("SELECT * FROM media WHERE message_id = $1 ORDER BY created_at", [
      messageId
    ]);
    return result.rows.map(toMedia);
  }

  async getMediaById(mediaId: string): Promise<ArchivedMedia | null> {
    const result = await this.pool.query("SELECT * FROM media WHERE id = $1", [mediaId]);
    return result.rows[0] ? toMedia(result.rows[0]) : null;
  }

  async listPendingMedia(limit: number): Promise<ArchivedMedia[]> {
    const result = await this.pool.query(
      `
      SELECT * FROM media
      WHERE download_status = 'pending' AND original_url IS NOT NULL
      ORDER BY created_at
      LIMIT $1
      `,
      [Math.max(1, Math.min(100, Math.floor(limit)))]
    );
    return result.rows.map(toMedia);
  }

  async putMedia(media: ArchivedMedia, content?: Buffer): Promise<void> {
    await this.withTransaction(async (client) => {
      await client.query(
        `
        INSERT INTO media (
          id, message_id, media_type, storage_kind, local_path, original_name,
          original_url, mime_type, file_size, sha256, download_status, error, attempts, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        ON CONFLICT (id) DO UPDATE SET
          storage_kind = EXCLUDED.storage_kind,
          local_path = EXCLUDED.local_path,
          original_name = EXCLUDED.original_name,
          mime_type = EXCLUDED.mime_type,
          file_size = EXCLUDED.file_size,
          sha256 = EXCLUDED.sha256,
          download_status = EXCLUDED.download_status,
          error = EXCLUDED.error
        `,
        [
          media.id,
          media.messageId,
          media.mediaType,
          media.storageKind,
          media.localPath ?? null,
          media.originalName ?? null,
          media.originalUrl ?? null,
          media.mimeType ?? null,
          media.fileSize ?? null,
          media.sha256 ?? null,
          media.downloadStatus,
          media.error ?? null,
          media.attempts ?? 0,
          media.createdAt
        ]
      );
      if (content && media.sha256) {
        await client.query(
          `
          INSERT INTO media_blob (sha256, content, file_size, created_at)
          VALUES ($1, $2, $3, $4)
          ON CONFLICT (sha256) DO NOTHING
          `,
          [media.sha256, content, content.length, media.createdAt]
        );
      }
    });
  }

  async markMediaFailed(mediaId: string, error: string): Promise<void> {
    await this.pool.query(
      `
      UPDATE media
      SET attempts = attempts + 1,
          download_status = CASE WHEN attempts + 1 < 5 THEN 'pending' ELSE 'failed' END,
          error = $1
      WHERE id = $2
      `,
      [error.slice(0, 1000), mediaId]
    );
  }

  async getMediaContent(mediaId: string): Promise<MediaContent | null> {
    const result = await this.pool.query(
      `
      SELECT md.mime_type, md.original_name, b.content
      FROM media md
      JOIN media_blob b ON b.sha256 = md.sha256
      WHERE md.id = $1 AND md.download_status = 'downloaded'
      LIMIT 1
      `,
      [mediaId]
    );
    const row = result.rows[0];
    if (!row?.content) return null;
    return {
      data: Buffer.isBuffer(row.content) ? row.content : Buffer.from(row.content),
      mimeType: row.mime_type ?? undefined,
      originalName: row.original_name ?? undefined
    };
  }

  async purgeMessages(filter: PurgeFilter): Promise<PurgeResult> {
    const includeMedia = filter.includeMedia !== false;
    const batchSize = Math.max(1, Math.min(5000, Math.floor(filter.batchSize ?? 1000)));
    const { whereSql, params } = this.buildPurgeWhere(filter);
    const result: PurgeResult = { messages: 0, media: 0, bytes: 0, mediaPaths: [] };

    for (;;) {
      const idsResult = await this.pool.query<{ id: string }>(
        `SELECT m.id FROM messages m ${whereSql} ORDER BY m.id LIMIT $${params.length + 1}`,
        [...params, batchSize]
      );
      if (idsResult.rows.length === 0) break;
      const ids = idsResult.rows.map((row) => row.id);
      const placeholders = ids.map((_, index) => `$${index + 1}`).join(", ");

      await this.withTransaction(async (client) => {
        const mediaResult = await client.query(
          `SELECT * FROM media WHERE message_id IN (SELECT message_id FROM messages WHERE id IN (${placeholders}))`,
          ids
        );
        const businessIds = [...new Set(mediaResult.rows.map((row) => String(row.message_id)))];
        if (includeMedia && businessIds.length > 0) {
          const messagePlaceholders = businessIds.map((_, index) => `$${index + 1}`).join(", ");
          await client.query(`DELETE FROM media WHERE message_id IN (${messagePlaceholders})`, businessIds);
        }
        await client.query(`DELETE FROM messages WHERE id IN (${placeholders})`, ids);
        if (includeMedia) {
          await client.query(`
            DELETE FROM media_blob b
            WHERE NOT EXISTS (SELECT 1 FROM media m WHERE m.sha256 = b.sha256)
          `);
        }
        result.messages += ids.length;
        for (const row of mediaResult.rows) {
          result.media += 1;
          result.bytes += Number(row.file_size ?? 0);
        }
      });
    }
    return result;
  }

  async cleanupStats(filter: PurgeFilter): Promise<CleanupStats> {
    const { whereSql, params } = this.buildPurgeWhere(filter);
    const result = await this.pool.query(
      `
      SELECT
        COUNT(DISTINCT m.id) AS messages,
        COUNT(md.id) AS media,
        COALESCE(SUM(md.file_size), 0) AS bytes,
        MIN(m.message_time) AS min_time,
        MAX(m.message_time) AS max_time
      FROM messages m
      LEFT JOIN media md ON md.message_id = m.message_id
      ${whereSql}
      `,
      params
    );
    const groupsResult = await this.pool.query(
      `SELECT DISTINCT m.group_id FROM messages m ${whereSql} ORDER BY m.group_id`,
      params
    );
    const row = result.rows[0] ?? {};
    return {
      messages: Number(row.messages ?? 0),
      media: Number(row.media ?? 0),
      bytes: Number(row.bytes ?? 0),
      minTime: row.min_time == null ? undefined : Number(row.min_time),
      maxTime: row.max_time == null ? undefined : Number(row.max_time),
      groups: groupsResult.rows.map((g) => String(g.group_id))
    };
  }

  async vacuum(): Promise<void> {
    await this.pool.query("VACUUM (ANALYZE)");
  }

  async createNotification(record: NotificationRecord): Promise<number> {
    const result = await this.pool.query<{ id: string }>(
      `
      INSERT INTO notification_records (
        channel, provider, recipient, content, status, error, attempts, created_at, sent_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING id
      `,
      [
        record.channel,
        record.provider,
        record.recipient,
        record.content,
        record.status,
        record.error ?? null,
        record.attempts,
        record.createdAt,
        record.sentAt ?? null
      ]
    );
    return Number(result.rows[0]?.id);
  }

  async updateNotification(
    id: number,
    status: NotificationRecord["status"],
    error?: string,
    sentAt?: number
  ): Promise<void> {
    await this.pool.query(
      "UPDATE notification_records SET status = $1, error = $2, sent_at = $3 WHERE id = $4",
      [status, error ?? null, sentAt ?? null, id]
    );
  }

  private buildPurgeWhere(filter: PurgeFilter): { whereSql: string; params: unknown[] } {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.before != null) {
      params.push(filter.before);
      where.push(`m.message_time < $${params.length}`);
    }
    if (filter.after != null) {
      params.push(filter.after);
      where.push(`m.message_time > $${params.length}`);
    }
    if (filter.groupIds && filter.groupIds.length > 0) {
      const placeholders = filter.groupIds.map((id) => {
        params.push(id);
        return `$${params.length}`;
      });
      where.push(`m.group_id IN (${placeholders.join(", ")})`);
    }
    return { whereSql: where.length > 0 ? `WHERE ${where.join(" AND ")}` : "", params };
  }

  private async attachMedia(messages: ArchivedMessage[]): Promise<void> {
    const ids = [...new Set(messages.map((m) => m.messageId))];
    if (ids.length === 0) return;
    const placeholders = ids.map((_, index) => `$${index + 1}`).join(", ");
    const result = await this.pool.query(
      `SELECT * FROM media WHERE message_id IN (${placeholders}) ORDER BY created_at`,
      ids
    );
    const byMessage = new Map<string, ArchivedMedia[]>();
    for (const row of result.rows) {
      const media = toMedia(row);
      const list = byMessage.get(media.messageId) ?? [];
      list.push(media);
      byMessage.set(media.messageId, list);
    }
    for (const message of messages) {
      message.media = byMessage.get(message.messageId) ?? [];
    }
  }

  private async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // ignore
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
