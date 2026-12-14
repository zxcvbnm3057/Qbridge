import type { AppConfig } from "../config.js";
import type {
  ArchiveRepository,
  ArchivedMedia,
  CleanupStats,
  ContextQuery,
  GroupPage,
  GroupQuery,
  MediaContent,
  MemberInfo,
  MessagePage,
  MessageQuery,
  PurgeFilter,
  PurgeResult
} from "../types.js";

export class QueryService {
  constructor(
    private readonly repository: ArchiveRepository,
    private readonly config: AppConfig
  ) {}

  async listGroups(query: GroupQuery): Promise<GroupPage> {
    return await this.repository.listGroups(query);
  }

  async searchMessages(query: MessageQuery): Promise<MessagePage> {
    return this.decoratePage(await this.repository.searchMessages(query));
  }

  async getMessages(query: MessageQuery): Promise<MessagePage> {
    return this.decoratePage(await this.repository.getMessages(query));
  }

  async getMessageContext(query: ContextQuery): Promise<MessagePage> {
    return this.decoratePage(await this.repository.getMessageContext(query));
  }

  async getMembers(groupId: string): Promise<MemberInfo[]> {
    return await this.repository.getMembers(groupId);
  }

  async getMediaByMessage(messageId: string): Promise<ArchivedMedia[]> {
    const media = await this.repository.getMediaByMessage(messageId);
    return media.map((item) => this.decorateMedia(item));
  }

  async getMedia(mediaId: string): Promise<ArchivedMedia | null> {
    const media = await this.repository.getMediaById(mediaId);
    return media ? this.decorateMedia(media) : null;
  }

  async getMediaContent(mediaId: string): Promise<MediaContent | null> {
    return await this.repository.getMediaContent(mediaId);
  }

  async purgeMessages(filter: PurgeFilter): Promise<PurgeResult> {
    return await this.repository.purgeMessages(filter);
  }

  async cleanupStats(filter: PurgeFilter): Promise<CleanupStats> {
    return await this.repository.cleanupStats(filter);
  }

  private decoratePage(page: MessagePage): MessagePage {
    return {
      ...page,
      messages: page.messages.map((message) => ({
        ...message,
        media: message.media?.map((item) => this.decorateMedia(item))
      }))
    };
  }

  private decorateMedia(media: ArchivedMedia): ArchivedMedia {
    const { localPath: _localPath, ...safe } = media;
    return {
      ...safe,
      downloadUrl: `${this.config.mediaBaseUrl}/media/${encodeURIComponent(media.id)}`
    };
  }
}
