import type { SendResult } from "../types.js";

export type RuntimeState =
  | "starting"
  | "waiting_scan"
  | "connecting"
  | "online"
  | "offline"
  | "error";

export interface RuntimeCapabilities {
  oneBotV11: boolean;
  loginStatus: boolean;
  qrPage: boolean;
  qrDecodedUrl: boolean;
  autoLogin: boolean;
  groupList: boolean;
  groupMemberList: boolean;
  historyBackfill: boolean;
  recallNotice: boolean;
  privateSend: boolean;
  mediaProxy: boolean;
}

export interface RuntimeStatus {
  state: RuntimeState;
  loggedIn: boolean;
  sessionReady: boolean;
  accountId?: string;
  offlineReason?: string;
  qrAvailable: boolean;
  qrRefreshable: boolean;
  qrExpiresAt?: number;
}

export interface QrCodeInfo {
  decodedUrl?: string;
  pageUrl?: string;
  png: Buffer;
}

export interface QqRuntimeAdapter {
  readonly id: string;
  readonly capabilities: RuntimeCapabilities;

  start(): Promise<void>;
  stop(): Promise<void>;

  getStatus(): Promise<RuntimeStatus>;
  getQrCode(): Promise<QrCodeInfo | null>;
  refreshQrCode(): Promise<void>;

  getOneBotEndpoint(): { url: string; token: string };
  sendPrivateMessage(recipient: string, content: string): Promise<SendResult>;
}
