export interface MessageSegment {
  type: string;
  text?: string;
  fileId?: string;
  url?: string;
  metadata?: Record<string, unknown>;
}

export interface ArchivedMessage {
  id?: number;
  accountId: string;
  messageId: string;
  groupId: string;
  senderId: string;
  groupName?: string;
  senderName?: string;
  senderCard?: string;
  messageTime: number;
  messageType: string;
  textContent: string;
  rawMessage: string;
  segments: MessageSegment[];
  rawEvent?: Record<string, unknown>;
  isSelf: boolean;
  isRecalled: boolean;
  media?: ArchivedMedia[];
}

export interface ArchivedMedia {
  id: string;
  messageId: string;
  mediaType: string;
  originalName?: string;
  storageKind: "file" | "db";
  localPath?: string;
  originalUrl?: string;
  mimeType?: string;
  fileSize?: number;
  sha256?: string;
  downloadStatus: "pending" | "downloaded" | "failed" | "skipped" | "too_large";
  error?: string;
  attempts?: number;
  createdAt: number;
  /** Populated by the MCP layer, never persisted. */
  downloadUrl?: string;
}

export interface GroupInfo {
  groupId: string;
  groupName?: string;
  firstSeen?: number;
  lastSeen?: number;
  enabled: boolean;
  messageCount?: number;
  lastMessageTime?: number;
}

export interface MemberInfo {
  memberId: string;
  groupId: string;
  nickname?: string;
  card?: string;
  lastSeen?: number;
}

export interface GroupQuery {
  keyword?: string;
  enabledOnly?: boolean;
  limit?: number;
  offset?: number;
}

export interface MessageQuery {
  groupId?: string;
  keyword?: string;
  senderId?: string;
  startTime?: number;
  endTime?: number;
  messageTypes?: string[];
  mediaType?: string;
  limit?: number;
  offset?: number;
  includeMedia?: boolean;
}

export interface ContextQuery {
  groupId: string;
  messageId: string;
  before?: number;
  after?: number;
  includeMedia?: boolean;
}

export interface GroupPage {
  groups: GroupInfo[];
  total: number;
  limit: number;
  offset: number;
}

export interface MessagePage {
  messages: ArchivedMessage[];
  total: number;
  limit: number;
  offset: number;
}

export interface PurgeFilter {
  before?: number;
  after?: number;
  groupIds?: string[];
  includeMedia?: boolean;
  batchSize?: number;
}

export interface PurgeResult {
  messages: number;
  media: number;
  bytes: number;
  mediaPaths: string[];
}

export interface CleanupStats {
  messages: number;
  media: number;
  bytes: number;
  minTime?: number;
  maxTime?: number;
  groups: string[];
}

export interface MediaContent {
  data: Buffer;
  mimeType?: string;
  originalName?: string;
}

export interface IngestResult {
  inserted: boolean;
  messageId?: number;
}

export interface NotificationRecord {
  channel: string;
  provider: string;
  recipient: string;
  content: string;
  status: "pending" | "sent" | "failed";
  error?: string;
  attempts: number;
  createdAt: number;
  sentAt?: number;
}

export interface SendResult {
  success: boolean;
  messageId?: string;
  error?: string;
}

export interface ArchiveRepository {
  init(): Promise<void>;
  close(): Promise<void>;
  ping?(): Promise<boolean>;

  upsertGroups(groups: GroupInfo[]): Promise<void>;
  upsertMembers(groupId: string, members: MemberInfo[]): Promise<void>;
  markRecalled(groupId: string, messageId: string): Promise<void>;
  ingestMessage(message: ArchivedMessage, media: ArchivedMedia[]): Promise<IngestResult>;

  listGroups(query: GroupQuery): Promise<GroupPage>;
  searchMessages(query: MessageQuery): Promise<MessagePage>;
  getMessages(query: MessageQuery): Promise<MessagePage>;
  getMessageContext(query: ContextQuery): Promise<MessagePage>;
  getMembers(groupId: string): Promise<MemberInfo[]>;

  getMediaByMessage(messageId: string): Promise<ArchivedMedia[]>;
  getMediaById(mediaId: string): Promise<ArchivedMedia | null>;
  listPendingMedia(limit: number): Promise<ArchivedMedia[]>;
  putMedia(media: ArchivedMedia, content?: Buffer): Promise<void>;
  markMediaFailed(mediaId: string, error: string): Promise<void>;
  getMediaContent(mediaId: string): Promise<MediaContent | null>;

  purgeMessages(filter: PurgeFilter): Promise<PurgeResult>;
  cleanupStats(filter: PurgeFilter): Promise<CleanupStats>;
  vacuum?(): Promise<void>;

  createNotification(record: NotificationRecord): Promise<number>;
  updateNotification(id: number, status: NotificationRecord["status"], error?: string, sentAt?: number): Promise<void>;
}
