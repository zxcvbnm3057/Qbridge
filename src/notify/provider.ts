import type { Logger } from "pino";
import type { AppConfig } from "../config.js";
import type { QqRuntimeAdapter } from "../runtime/adapter.js";
import type { OneBotClient } from "../onebot/client.js";
import type { ArchiveRepository, NotificationRecord, SendResult } from "../types.js";

export interface NotificationProvider {
  send(recipient: string, content: string): Promise<SendResult>;
}

export class QqPrivateProvider implements NotificationProvider {
  constructor(
    private readonly repository: ArchiveRepository,
    private readonly adapter: QqRuntimeAdapter,
    private readonly oneBot: OneBotClient,
    private readonly config: AppConfig,
    private readonly logger: Logger
  ) {}

  async sendSelf(content: string): Promise<SendResult> {
    const login = await this.oneBot.getLoginInfo();
    const selfId = String(login.user_id);
    return await this.send(selfId, content);
  }

  async send(recipient: string, content: string): Promise<SendResult> {
    const self = await this.oneBot.getLoginInfo();
    const selfId = String(self.user_id);
    if (!this.config.notifyAllowOthers && recipient !== selfId) {
      const error = `refusing to send to ${recipient}; NOTIFY_ALLOW_OTHERS is not enabled (self=${selfId})`;
      this.logger.warn({ recipient, selfId }, error);
      return { success: false, error };
    }

    const record: NotificationRecord = {
      channel: "qq_private",
      provider: "waylay-onebot",
      recipient,
      content,
      status: "pending",
      attempts: 1,
      createdAt: Math.floor(Date.now() / 1000)
    };
    const id = await this.repository.createNotification(record);
    const result = await this.adapter.sendPrivateMessage(recipient, content);
    if (result.success) {
      await this.repository.updateNotification(id, "sent", undefined, Math.floor(Date.now() / 1000));
      this.logger.info({ recipient, messageId: result.messageId }, "[notify] sent");
    } else {
      await this.repository.updateNotification(id, "failed", result.error);
      this.logger.warn({ recipient, error: result.error }, "[notify] failed");
    }
    return result;
  }
}
