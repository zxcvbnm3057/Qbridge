import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import jsQRModule from "jsqr";
import { PNG } from "pngjs";
import type { Logger } from "pino";
import type { QqRuntimeAdapter, QrCodeInfo, RuntimeStatus } from "./adapter.js";

function statusLine(status: RuntimeStatus): string {
  const parts = [
    `state=${status.state}`,
    `logged_in=${status.loggedIn}`,
    `session_ready=${status.sessionReady}`
  ];
  if (status.accountId) parts.push(`account=${status.accountId}`);
  if (status.offlineReason) parts.push(`reason=${status.offlineReason}`);
  return `[login] ${parts.join(" ")}`;
}

function decodeQr(png: Buffer): string | undefined {
  try {
    const jsQR = ((jsQRModule as unknown as { default?: unknown }).default ?? jsQRModule) as (
      data: Uint8ClampedArray,
      width: number,
      height: number
    ) => { data: string } | null;
    const image = PNG.sync.read(png);
    const result = jsQR(new Uint8ClampedArray(image.data), image.width, image.height);
    return result?.data;
  } catch {
    return undefined;
  }
}

export class LoginMonitor {
  private stopped = true;
  private timer?: NodeJS.Timeout;
  private lastStatusLine = "";
  private lastHeartbeatAt = 0;
  private lastQrHash = "";
  private lastRefreshAt = 0;
  private refreshBackoffMs = 5000;
  private onlineNotified = false;

  constructor(
    private readonly adapter: QqRuntimeAdapter,
    private readonly logger: Logger,
    private readonly qrPngPath: string,
    private readonly pollMs: number,
    private readonly onOnline?: () => void
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), this.pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async poll(): Promise<void> {
    if (this.stopped) return;
    try {
      const status = await this.adapter.getStatus();
      const line = statusLine(status);
      const now = Date.now();
      if (line !== this.lastStatusLine || now - this.lastHeartbeatAt >= 60000) {
        this.logger.info(
          {
            state: status.state,
            loggedIn: status.loggedIn,
            sessionReady: status.sessionReady,
            accountId: status.accountId,
            offlineReason: status.offlineReason
          },
          line
        );
        this.lastStatusLine = line;
        this.lastHeartbeatAt = now;
      }

      if (status.loggedIn) {
        this.removeQrFile();
        this.lastQrHash = "";
        if (status.sessionReady) {
          if (!this.onlineNotified) {
            this.onlineNotified = true;
            this.onOnline?.();
          }
        } else {
          this.onlineNotified = false;
        }
        return;
      }
      this.onlineNotified = false;

      if (status.qrAvailable) {
        const qr = await this.adapter.getQrCode();
        if (qr) {
          this.handleQr(qr);
          this.refreshBackoffMs = 5000;
        }
        return;
      }

      if (status.qrRefreshable && now - this.lastRefreshAt >= this.refreshBackoffMs) {
        this.lastRefreshAt = now;
        try {
          await this.adapter.refreshQrCode();
          this.logger.info({ state: status.state }, "[login] qr refresh requested");
        } catch (error) {
          this.refreshBackoffMs = Math.min(60000, this.refreshBackoffMs * 2);
          this.logger.warn({ err: error, nextBackoffMs: this.refreshBackoffMs }, "[login] qr refresh failed");
        }
      }
    } catch (error) {
      this.logger.warn({ err: error }, "[login] login monitor poll failed");
    }
  }

  private handleQr(qr: QrCodeInfo): void {
    const hash = createHash("sha256").update(qr.png).digest("hex");
    if (hash === this.lastQrHash) return;
    this.lastQrHash = hash;

    const decodedUrl = qr.decodedUrl ?? decodeQr(qr.png);
    this.writeQrFile(qr.png);
    const pageUrl = qr.pageUrl ?? "";
    this.logger.info(
      {
        qrDecodedUrl: decodedUrl,
        qrPageUrl: pageUrl,
        qrPng: this.qrPngPath,
        qrDecode: decodedUrl ? "ok" : "failed"
      },
      `[login] qr_decoded_url=${decodedUrl ?? ""} qr_page_url=${pageUrl} qr_png=${this.qrPngPath}`
    );
  }

  private writeQrFile(png: Buffer): void {
    try {
      fs.mkdirSync(path.dirname(this.qrPngPath), { recursive: true, mode: 0o700 });
      const tmp = `${this.qrPngPath}.tmp`;
      fs.writeFileSync(tmp, png, { mode: 0o600 });
      fs.renameSync(tmp, this.qrPngPath);
    } catch (error) {
      this.logger.warn({ err: error, qrPng: this.qrPngPath }, "[login] failed to write QR PNG");
    }
  }

  private removeQrFile(): void {
    try {
      if (fs.existsSync(this.qrPngPath)) fs.unlinkSync(this.qrPngPath);
    } catch {
      // ignore
    }
  }
}
