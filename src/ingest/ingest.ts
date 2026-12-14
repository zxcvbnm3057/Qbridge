import type { Logger } from "pino";
import type { AppConfig } from "../config.js";
import type { MediaManager } from "../media/manager.js";
import type { OneBotClient } from "../onebot/client.js";
import { normalizeGroupMessage } from "../onebot/normalize.js";
import type { OneBotEvent } from "../onebot/types.js";
import type { ArchiveRepository, GroupInfo } from "../types.js";

export class IngestService {
  private readonly allowedGroups: Set<string>;
  private readonly groupNames = new Map<string, string>();
  private syncTimer?: NodeJS.Timeout;
  private syncing = false;

  constructor(
    private readonly repository: ArchiveRepository,
    private readonly mediaManager: MediaManager,
    private readonly config: AppConfig,
    private readonly logger: Logger,
    private readonly oneBot: OneBotClient
  ) {
    this.allowedGroups = new Set(config.groupIds);
  }

  async start(): Promise<void> {
    this.oneBot.on("event", (event: OneBotEvent) => {
      void this.handleEvent(event);
    });
    this.oneBot.on("ready", () => {
      void this.sync();
    });
    if (this.oneBot.isReady()) {
      await this.sync();
    }
    this.syncTimer = setInterval(() => void this.sync(), this.config.groupSyncIntervalMs);
    this.syncTimer.unref?.();
  }

  stop(): void {
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.syncTimer = undefined;
  }

  async handleEvent(event: OneBotEvent): Promise<void> {
    try {
      if (event.post_type === "message" && event.message_type === "group") {
        const groupId = event.group_id == null ? "" : String(event.group_id);
        if (!groupId) return;
        if (this.config.groupsMode === "whitelist" && !this.allowedGroups.has(groupId)) return;

        const normalized = normalizeGroupMessage(event, {
          groupName: this.groupNames.get(groupId),
          storageKind: this.config.dbBackend === "postgres" ? "db" : "file",
          storeRawEvent: this.config.storeRawEvent
        });
        if (!normalized) return;

        const result = await this.repository.ingestMessage(normalized.message, normalized.media);
        if (!result.inserted) {
          this.logger.debug(
            { groupId, messageId: normalized.message.messageId },
            "[ingest] duplicate message ignored"
          );
          return;
        }
        this.logger.info(
          {
            groupId,
            messageId: normalized.message.messageId,
            senderId: normalized.message.senderId,
            messageType: normalized.message.messageType,
            media: normalized.media.length
          },
          "[ingest] message archived"
        );
        if (normalized.media.length > 0) {
          void this.mediaManager.processList(normalized.media);
        }
        return;
      }

      if (event.post_type === "notice" && event.notice_type === "group_recall") {
        const groupId = event.group_id == null ? "" : String(event.group_id);
        const messageId = event.message_id == null ? "" : String(event.message_id);
        if (groupId && messageId) {
          await this.repository.markRecalled(groupId, messageId);
          this.logger.info({ groupId, messageId }, "[ingest] message marked recalled");
        }
      }
    } catch (error) {
      this.logger.warn({ err: error }, "[ingest] event handling failed");
    }
  }

  async sync(): Promise<void> {
    if (this.syncing || !this.oneBot.isReady()) return;
    this.syncing = true;
    try {
      const remoteGroups = await this.oneBot.getGroupList();
      const now = Math.floor(Date.now() / 1000);
      const groups: GroupInfo[] = remoteGroups.map((group) => {
        const groupId = String(group.group_id);
        const groupName = group.group_name ? String(group.group_name) : undefined;
        if (groupName) this.groupNames.set(groupId, groupName);
        return {
          groupId,
          groupName,
          firstSeen: now,
          lastSeen: now,
          enabled: this.config.groupsMode === "all" || this.allowedGroups.has(groupId)
        };
      });
      await this.repository.upsertGroups(groups);

      for (const group of groups.filter((item) => item.enabled)) {
        try {
          const remoteMembers = await this.oneBot.getGroupMemberList(group.groupId);
          await this.repository.upsertMembers(
            group.groupId,
            remoteMembers.map((member) => ({
              memberId: String(member.user_id),
              groupId: group.groupId,
              nickname: member.nickname ? String(member.nickname) : undefined,
              card: member.card ? String(member.card) : undefined,
              lastSeen: now
            }))
          );
        } catch (error) {
          this.logger.warn({ err: error, groupId: group.groupId }, "[ingest] member sync failed");
        }
      }
      this.logger.info(
        { groups: groups.length, enabled: groups.filter((g) => g.enabled).length },
        "[ingest] group sync complete"
      );
    } catch (error) {
      this.logger.warn({ err: error }, "[ingest] group sync failed");
    } finally {
      this.syncing = false;
    }
  }
}
