import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { Logger } from "pino";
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
import { SQLITE_BASE_SCHEMA, SQLITE_FTS_SCHEMA } from "./schema.js";

type DB = InstanceType<typeof Database>;
type Row = Record<string, unknown>;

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

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function ftsPhrase(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function jsonParse<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function toMessage(row: Row): ArchivedMessage {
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
    segments: jsonParse(row.segments_json, []),
    rawEvent: row.raw_event_json == null ? undefined : jsonParse(row.raw_event_json, undefined),
    isSelf: Boolean(row.is_self),
    isRecalled: Boolean(row.is_recalled)
  };
}

function toMedia(row: Row): ArchivedMedia {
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

function toGroup(row: Row): GroupInfo {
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

function toMember(row: Row): MemberInfo {
  return {
    memberId: String(row.member_id),
    groupId: String(row.group_id),
    nickname: row.nickname == null ? undefined : String(row.nickname),
    card: row.card == null ? undefined : String(row.card),
    lastSeen: row.last_seen == null ? undefined : Number(row.last_seen)
  };
}

export class SqliteRepository implements ArchiveRepository {
  private db!: DB;
  private ftsAvailable = false;

  constructor(
    private readonly dbPath: string,
    private readonly logger?: Logger
  ) {}

  async init(): Promise<void> {
    if (this.dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    this.db = new Database(this.dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("busy_timeout = 5000");
    this.db.exec(SQLITE_BASE_SCHEMA);

    try {
      this.db.exec(SQLITE_FTS_SCHEMA);
      this.ftsAvailable = true;
    } catch (error) {
      this.ftsAvailable = false;
      this.logger?.warn({ err: error }, "SQLite FTS5 trigram unavailable; falling back to LIKE search");
    }

    this.db
      .prepare("INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)")
      .run("001_init", Math.floor(Date.now() / 1000));
  }

  async close(): Promise<void> {
    this.db?.close();
  }

  async ping(): Promise<boolean> {
    try {
      this.db.prepare("SELECT 1").get();
      return true;
    } catch {
      return false;
    }
  }

  async upsertGroups(groups: GroupInfo[]): Promise<void> {
    if (groups.length === 0) return;
    const now = Math.floor(Date.now() / 1000);
    const stmt = this.db.prepare(`
      INSERT INTO groups (group_id, group_name, first_seen, last_seen, enabled)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(group_id) DO UPDATE SET
        group_name = COALESCE(excluded.group_name, groups.group_name),
        last_seen = MAX(COALESCE(groups.last_seen, 0), COALESCE(excluded.last_seen, 0)),
        enabled = excluded.enabled
    `);
    const tx = this.db.transaction((items: GroupInfo[]) => {
      for (const group of items) {
        stmt.run(
          group.groupId,
          group.groupName ?? null,
          group.firstSeen ?? now,
          group.lastSeen ?? now,
          group.enabled ? 1 : 0
        );
      }
    });
    tx(groups);
  }

  async upsertMembers(groupId: string, members: MemberInfo[]): Promise<void> {
    if (members.length === 0) return;
    const now = Math.floor(Date.now() / 1000);
    const stmt = this.db.prepare(`
      INSERT INTO members (member_id, group_id, nickname, card, last_seen)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(group_id, member_id) DO UPDATE SET
        nickname = COALESCE(excluded.nickname, members.nickname),
        card = COALESCE(excluded.card, members.card),
        last_seen = MAX(COALESCE(members.last_seen, 0), COALESCE(excluded.last_seen, 0))
    `);
    const tx = this.db.transaction((items: MemberInfo[]) => {
      for (const member of items) {
        stmt.run(
          member.memberId,
          groupId,
          member.nickname ?? null,
          member.card ?? null,
          member.lastSeen ?? now
        );
      }
    });
    tx(members);
  }

  async markRecalled(groupId: string, messageId: string): Promise<void> {
    this.db
      .prepare("UPDATE messages SET is_recalled = 1 WHERE group_id = ? AND message_id = ?")
      .run(groupId, messageId);
  }

  async ingestMessage(message: ArchivedMessage, media: ArchivedMedia[]): Promise<IngestResult> {
    const tx = this.db.transaction(() => {
      const result = this.db
        .prepare(`
          INSERT OR IGNORE INTO messages (
            account_id, message_id, group_id, sender_id, sender_name, sender_card,
            message_time, message_type, text_content, raw_message, segments_json,
            raw_event_json, is_self, is_recalled
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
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
          message.isSelf ? 1 : 0,
          message.isRecalled ? 1 : 0
        );

      if (result.changes === 0) {
        return { inserted: false };
      }

      const id = Number(result.lastInsertRowid);
      const mediaStmt = this.db.prepare(`
          INSERT OR IGNORE INTO media (
            id, message_id, media_type, storage_kind, local_path, original_name,
            original_url, mime_type, file_size, sha256, download_status, error, attempts, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const item of media) {
        mediaStmt.run(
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
        );
      }
      return { inserted: true, messageId: id };
    });

    return tx();
  }

  async listGroups(query: GroupQuery): Promise<GroupPage> {
    const limit = clampLimit(query.limit, 100);
    const offset = clampOffset(query.offset);
    const where: string[] = [];
    const params: unknown[] = [];

    if (query.keyword) {
      where.push("(g.group_name LIKE ? ESCAPE '\\' OR g.group_id LIKE ? ESCAPE '\\')");
      const like = `%${escapeLike(query.keyword)}%`;
      params.push(like, like);
    }
    if (query.enabledOnly) {
      where.push("g.enabled = 1");
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const total = Number(
      (this.db.prepare(`SELECT COUNT(*) AS count FROM groups g ${whereSql}`).get(...params) as Row).count
    );
    const rows = this.db
      .prepare(`
        SELECT g.*,
          (SELECT COUNT(*) FROM messages m WHERE m.group_id = g.group_id) AS message_count,
          (SELECT MAX(m.message_time) FROM messages m WHERE m.group_id = g.group_id) AS last_message_time
        FROM groups g
        ${whereSql}
        ORDER BY COALESCE(last_message_time, g.last_seen, 0) DESC, g.group_id
        LIMIT ? OFFSET ?
      `)
      .all(...params, limit, offset) as Row[];

    return { groups: rows.map(toGroup), total, limit, offset };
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

    if (query.groupId) {
      where.push("m.group_id = ?");
      params.push(query.groupId);
    }
    if (query.senderId) {
      where.push("m.sender_id = ?");
      params.push(query.senderId);
    }
    if (query.startTime != null) {
      where.push("m.message_time >= ?");
      params.push(query.startTime);
    }
    if (query.endTime != null) {
      where.push("m.message_time <= ?");
      params.push(query.endTime);
    }
    if (query.messageTypes && query.messageTypes.length > 0) {
      where.push(`m.message_type IN (${query.messageTypes.map(() => "?").join(", ")})`);
      params.push(...query.messageTypes);
    }
    if (query.mediaType) {
      where.push("EXISTS (SELECT 1 FROM media md WHERE md.message_id = m.message_id AND md.media_type = ?)");
      params.push(query.mediaType);
    }
    if (query.keyword) {
      const keyword = query.keyword.trim();
      if (this.ftsAvailable && keyword.length >= 3) {
        where.push("m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)");
        params.push(ftsPhrase(keyword));
      } else {
        const like = `%${escapeLike(keyword)}%`;
        where.push(
          "(m.text_content LIKE ? ESCAPE '\\' OR m.sender_name LIKE ? ESCAPE '\\' OR m.sender_card LIKE ? ESCAPE '\\')"
        );
        params.push(like, like, like);
      }
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const total = Number(
      (this.db.prepare(`SELECT COUNT(*) AS count FROM messages m ${whereSql}`).get(...params) as Row).count
    );
    const rows = this.db
      .prepare(`
        SELECT m.* FROM messages m
        ${whereSql}
        ORDER BY m.message_time ${order}, m.id ${order}
        LIMIT ? OFFSET ?
      `)
      .all(...params, limit, offset) as Row[];

    const messages = rows.map(toMessage);
    if (query.includeMedia && messages.length > 0) {
      await this.attachMedia(messages);
    }

    return { messages, total, limit, offset };
  }

  async getMessageContext(query: ContextQuery): Promise<MessagePage> {
    const before = Math.max(0, Math.min(200, Math.floor(query.before ?? 20)));
    const after = Math.max(0, Math.min(200, Math.floor(query.after ?? 20)));
    const target = this.db
      .prepare("SELECT id, message_time FROM messages WHERE group_id = ? AND message_id = ? LIMIT 1")
      .get(query.groupId, query.messageId) as Row | undefined;

    if (!target) {
      return { messages: [], total: 0, limit: before + after + 1, offset: 0 };
    }

    const beforeRows = this.db
      .prepare(`
        SELECT * FROM messages
        WHERE group_id = ? AND (message_time < ? OR (message_time = ? AND id < ?))
        ORDER BY message_time DESC, id DESC
        LIMIT ?
      `)
      .all(query.groupId, target.message_time, target.message_time, target.id, before) as Row[];

    const afterRows = this.db
      .prepare(`
        SELECT * FROM messages
        WHERE group_id = ? AND (message_time > ? OR (message_time = ? AND id > ?))
        ORDER BY message_time ASC, id ASC
        LIMIT ?
      `)
      .all(query.groupId, target.message_time, target.message_time, target.id, after) as Row[];

    const targetRow = this.db.prepare("SELECT * FROM messages WHERE id = ?").get(target.id) as Row;
    const messages = [
      ...beforeRows.reverse().map(toMessage),
      toMessage(targetRow),
      ...afterRows.map(toMessage)
    ];

    if (query.includeMedia && messages.length > 0) {
      await this.attachMedia(messages);
    }

    return { messages, total: messages.length, limit: before + after + 1, offset: 0 };
  }

  async getMembers(groupId: string): Promise<MemberInfo[]> {
    const rows = this.db
      .prepare("SELECT * FROM members WHERE group_id = ? ORDER BY COALESCE(card, nickname, member_id)")
      .all(groupId) as Row[];
    return rows.map(toMember);
  }

  async getMediaByMessage(messageId: string): Promise<ArchivedMedia[]> {
    const rows = this.db
      .prepare("SELECT * FROM media WHERE message_id = ? ORDER BY created_at")
      .all(messageId) as Row[];
    return rows.map(toMedia);
  }

  async getMediaById(mediaId: string): Promise<ArchivedMedia | null> {
    const row = this.db.prepare("SELECT * FROM media WHERE id = ?").get(mediaId) as Row | undefined;
    return row ? toMedia(row) : null;
  }

  async listPendingMedia(limit: number): Promise<ArchivedMedia[]> {
    const rows = this.db
      .prepare(`
        SELECT * FROM media
        WHERE download_status = 'pending' AND original_url IS NOT NULL
        ORDER BY created_at
        LIMIT ?
      `)
      .all(Math.max(1, Math.min(100, Math.floor(limit)))) as Row[];
    return rows.map(toMedia);
  }

  async putMedia(media: ArchivedMedia): Promise<void> {
    this.db
      .prepare(`
        INSERT INTO media (
          id, message_id, media_type, storage_kind, local_path, original_name,
          original_url, mime_type, file_size, sha256, download_status, error, attempts, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          storage_kind = excluded.storage_kind,
          local_path = excluded.local_path,
          original_name = excluded.original_name,
          mime_type = excluded.mime_type,
          file_size = excluded.file_size,
          sha256 = excluded.sha256,
          download_status = excluded.download_status,
          error = excluded.error
      `)
      .run(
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
      );
  }

  async markMediaFailed(mediaId: string, error: string): Promise<void> {
    this.db
      .prepare(`
        UPDATE media
        SET attempts = attempts + 1,
            download_status = CASE WHEN attempts + 1 < 5 THEN 'pending' ELSE 'failed' END,
            error = ?
        WHERE id = ?
      `)
      .run(error.slice(0, 1000), mediaId);
  }

  async getMediaContent(mediaId: string): Promise<MediaContent | null> {
    const row = this.db.prepare("SELECT * FROM media WHERE id = ?").get(mediaId) as Row | undefined;
    if (!row || row.download_status !== "downloaded" || !row.local_path) return null;
    try {
      const data = fs.readFileSync(String(row.local_path));
      return {
        data,
        mimeType: row.mime_type == null ? undefined : String(row.mime_type),
        originalName: row.original_name == null ? undefined : String(row.original_name)
      };
    } catch {
      return null;
    }
  }

  async purgeMessages(filter: PurgeFilter): Promise<PurgeResult> {
    const includeMedia = filter.includeMedia !== false;
    const batchSize = Math.max(1, Math.min(5000, Math.floor(filter.batchSize ?? 1000)));
    const { whereSql, params } = this.buildPurgeWhere(filter);
    const result: PurgeResult = { messages: 0, media: 0, bytes: 0, mediaPaths: [] };
    const paths = new Set<string>();

    for (;;) {
      const ids = this.db
        .prepare(`SELECT m.id FROM messages m ${whereSql} ORDER BY m.id LIMIT ?`)
        .all(...params, batchSize) as Row[];
      if (ids.length === 0) break;

      const idValues = ids.map((row) => Number(row.id));
      const placeholders = idValues.map(() => "?").join(", ");
      const mediaRows = this.db
        .prepare(`SELECT * FROM media WHERE message_id IN (SELECT message_id FROM messages WHERE id IN (${placeholders}))`)
        .all(...idValues) as Row[];
      const businessMessageIds = [...new Set(mediaRows.map((row) => String(row.message_id)))];

      const tx = this.db.transaction(() => {
        if (includeMedia && businessMessageIds.length > 0) {
          const messagePlaceholders = businessMessageIds.map(() => "?").join(", ");
          this.db
            .prepare(`DELETE FROM media WHERE message_id IN (${messagePlaceholders})`)
            .run(...businessMessageIds);
        }
        this.db.prepare(`DELETE FROM messages WHERE id IN (${placeholders})`).run(...idValues);
      });
      tx();

      result.messages += idValues.length;
      if (includeMedia) {
        for (const mediaRow of mediaRows) {
          const media = toMedia(mediaRow);
          result.media += 1;
          result.bytes += media.fileSize ?? 0;
          if (media.sha256 && !this.mediaShaStillReferenced(media.sha256) && media.localPath) {
            paths.add(media.localPath);
          } else if (!media.sha256 && media.localPath && !this.mediaPathStillReferenced(media.localPath)) {
            paths.add(media.localPath);
          }
        }
      }
    }

    result.mediaPaths = [...paths];
    return result;
  }

  async cleanupStats(filter: PurgeFilter): Promise<CleanupStats> {
    const { whereSql, params } = this.buildPurgeWhere(filter);
    const row = this.db
      .prepare(`
        SELECT
          COUNT(DISTINCT m.id) AS messages,
          COUNT(md.id) AS media,
          COALESCE(SUM(md.file_size), 0) AS bytes,
          MIN(m.message_time) AS min_time,
          MAX(m.message_time) AS max_time
        FROM messages m
        LEFT JOIN media md ON md.message_id = m.message_id
        ${whereSql}
      `)
      .get(...params) as Row;
    const groups = this.db
      .prepare(`SELECT DISTINCT m.group_id FROM messages m ${whereSql} ORDER BY m.group_id`)
      .all(...params) as Row[];
    return {
      messages: Number(row.messages ?? 0),
      media: Number(row.media ?? 0),
      bytes: Number(row.bytes ?? 0),
      minTime: row.min_time == null ? undefined : Number(row.min_time),
      maxTime: row.max_time == null ? undefined : Number(row.max_time),
      groups: groups.map((g) => String(g.group_id))
    };
  }

  async vacuum(): Promise<void> {
    this.db.exec("VACUUM");
  }

  async createNotification(record: NotificationRecord): Promise<number> {
    const result = this.db
      .prepare(`
        INSERT INTO notification_records (
          channel, provider, recipient, content, status, error, attempts, created_at, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        record.channel,
        record.provider,
        record.recipient,
        record.content,
        record.status,
        record.error ?? null,
        record.attempts,
        record.createdAt,
        record.sentAt ?? null
      );
    return Number(result.lastInsertRowid);
  }

  async updateNotification(
    id: number,
    status: NotificationRecord["status"],
    error?: string,
    sentAt?: number
  ): Promise<void> {
    this.db
      .prepare("UPDATE notification_records SET status = ?, error = ?, sent_at = ? WHERE id = ?")
      .run(status, error ?? null, sentAt ?? null, id);
  }

  private buildPurgeWhere(filter: PurgeFilter): { whereSql: string; params: unknown[] } {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.before != null) {
      where.push("m.message_time < ?");
      params.push(filter.before);
    }
    if (filter.after != null) {
      where.push("m.message_time > ?");
      params.push(filter.after);
    }
    if (filter.groupIds && filter.groupIds.length > 0) {
      where.push(`m.group_id IN (${filter.groupIds.map(() => "?").join(", ")})`);
      params.push(...filter.groupIds);
    }
    return { whereSql: where.length > 0 ? `WHERE ${where.join(" AND ")}` : "", params };
  }

  private mediaShaStillReferenced(sha256: string): boolean {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM media WHERE sha256 = ?").get(sha256) as Row;
    return Number(row.count) > 0;
  }

  private mediaPathStillReferenced(localPath: string): boolean {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM media WHERE local_path = ?").get(localPath) as Row;
    return Number(row.count) > 0;
  }

  private async attachMedia(messages: ArchivedMessage[]): Promise<void> {
    const ids = [...new Set(messages.map((m) => m.messageId))];
    if (ids.length === 0) return;
    const placeholders = ids.map(() => "?").join(", ");
    const rows = this.db
      .prepare(`SELECT * FROM media WHERE message_id IN (${placeholders}) ORDER BY created_at`)
      .all(...ids) as Row[];
    const byMessage = new Map<string, ArchivedMedia[]>();
    for (const row of rows) {
      const media = toMedia(row);
      const list = byMessage.get(media.messageId) ?? [];
      list.push(media);
      byMessage.set(media.messageId, list);
    }
    for (const message of messages) {
      message.media = byMessage.get(message.messageId) ?? [];
    }
  }
}
