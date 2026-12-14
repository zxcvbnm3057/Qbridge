import type { SendResult } from "../types.js";
import type { QqRuntimeAdapter, QrCodeInfo, RuntimeCapabilities, RuntimeStatus } from "./adapter.js";

export class MockAdapter implements QqRuntimeAdapter {
  readonly id = "mock";
  readonly capabilities: RuntimeCapabilities = {
    oneBotV11: true,
    loginStatus: true,
    qrPage: true,
    qrDecodedUrl: true,
    autoLogin: true,
    groupList: true,
    groupMemberList: true,
    historyBackfill: false,
    recallNotice: true,
    privateSend: true,
    mediaProxy: false
  };

  status: RuntimeStatus = {
    state: "waiting_scan",
    loggedIn: false,
    sessionReady: false,
    qrAvailable: true,
    qrRefreshable: true
  };
  qr: QrCodeInfo | null = {
    decodedUrl: "https://example.invalid/qr",
    pageUrl: "http://127.0.0.1:13000/qrcode",
    png: Buffer.from([])
  };
  sent: Array<{ recipient: string; content: string }> = [];

  async start(): Promise<void> {}
  async stop(): Promise<void> {}

  async getStatus(): Promise<RuntimeStatus> {
    return { ...this.status };
  }

  async getQrCode(): Promise<QrCodeInfo | null> {
    return this.qr;
  }

  async refreshQrCode(): Promise<void> {}

  getOneBotEndpoint(): { url: string; token: string } {
    return { url: "ws://127.0.0.1:3001", token: "mock" };
  }

  async sendPrivateMessage(recipient: string, content: string): Promise<SendResult> {
    this.sent.push({ recipient, content });
    return { success: true, messageId: String(this.sent.length) };
  }
}
