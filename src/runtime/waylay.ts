import type { Logger } from "pino";
import type { OneBotClient } from "../onebot/client.js";
import type { SendResult } from "../types.js";
import type { QqRuntimeAdapter, QrCodeInfo, RuntimeCapabilities, RuntimeStatus } from "./adapter.js";

interface WaylayStatusResponse {
  logged_in?: boolean;
  session_ready?: boolean;
  uin?: string;
  offline_reason?: string;
  qrcode_available?: boolean;
  qrcode_refreshable?: boolean;
  bridge_port?: number;
  bridge_host?: string;
  [key: string]: unknown;
}

function normalizePageHost(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
  url.pathname = "/qrcode";
  url.search = "";
  url.hash = "";
  return url.toString();
}

export class WaylayAdapter implements QqRuntimeAdapter {
  readonly id = "waylay";
  readonly capabilities: RuntimeCapabilities = {
    oneBotV11: true,
    loginStatus: true,
    qrPage: true,
    qrDecodedUrl: false,
    autoLogin: true,
    groupList: true,
    groupMemberList: true,
    historyBackfill: false,
    recallNotice: true,
    privateSend: true,
    mediaProxy: false
  };

  constructor(
    private readonly baseUrl: string,
    private readonly oneBotUrl: string,
    private readonly oneBotToken: string,
    private readonly oneBot: OneBotClient,
    private readonly logger: Logger
  ) {}

  async start(): Promise<void> {
    // The runtime is supervised by s6 inside the same container.
  }

  async stop(): Promise<void> {
    // The runtime lifecycle is owned by s6.
  }

  async getStatus(): Promise<RuntimeStatus> {
    try {
      const response = await fetch(`${this.baseUrl}/api/status`, {
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) throw new Error(`Waylay status HTTP ${response.status}`);
      const data = (await response.json()) as WaylayStatusResponse;
      const loggedIn = Boolean(data.logged_in);
      const sessionReady = Boolean(data.session_ready);
      const qrAvailable = Boolean(data.qrcode_available);
      const offlineReason = data.offline_reason || undefined;
      let state: RuntimeStatus["state"] = "starting";
      if (loggedIn && sessionReady) state = "online";
      else if (loggedIn) state = "connecting";
      else if (qrAvailable) state = "waiting_scan";
      else if (offlineReason) state = "offline";

      return {
        state,
        loggedIn,
        sessionReady,
        accountId: data.uin ? String(data.uin) : undefined,
        offlineReason,
        qrAvailable,
        qrRefreshable: Boolean(data.qrcode_refreshable)
      };
    } catch (error) {
      this.logger.warn({ err: error }, "failed to read Waylay status");
      return {
        state: "error",
        loggedIn: false,
        sessionReady: false,
        qrAvailable: false,
        qrRefreshable: false,
        offlineReason: "runtime_unreachable"
      };
    }
  }

  async getQrCode(): Promise<QrCodeInfo | null> {
    try {
      const response = await fetch(`${this.baseUrl}/qrcode.png`, {
        signal: AbortSignal.timeout(5000)
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`Waylay QR HTTP ${response.status}`);
      return {
        pageUrl: normalizePageHost(this.baseUrl),
        png: Buffer.from(await response.arrayBuffer())
      };
    } catch (error) {
      this.logger.warn({ err: error }, "failed to fetch Waylay QR code");
      return null;
    }
  }

  async refreshQrCode(): Promise<void> {
    const response = await fetch(`${this.baseUrl}/api/refresh-qr`, {
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok && response.status !== 503) {
      throw new Error(`Waylay refresh QR HTTP ${response.status}`);
    }
  }

  getOneBotEndpoint(): { url: string; token: string } {
    return { url: this.oneBotUrl, token: this.oneBotToken };
  }

  async sendPrivateMessage(recipient: string, content: string): Promise<SendResult> {
    try {
      const result = await this.oneBot.sendPrivateMessage(recipient, content);
      return {
        success: true,
        messageId: result.message_id == null ? undefined : String(result.message_id)
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }
}
