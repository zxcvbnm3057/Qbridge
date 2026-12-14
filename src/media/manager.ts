import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import mime from "mime-types";
import type { Logger } from "pino";
import type { AppConfig } from "../config.js";
import type { ArchiveRepository, ArchivedMedia } from "../types.js";
import { downloadMedia, MediaTooLargeError } from "./download.js";

function safeExtension(media: ArchivedMedia, mimeType?: string): string {
  const fromMime = mimeType ? mime.extension(mimeType) : false;
  const candidates = [fromMime, path.extname(media.originalName ?? "").slice(1)];
  try {
    const fromUrl = path.extname(new URL(media.originalUrl ?? "").pathname).slice(1);
    candidates.push(fromUrl);
  } catch {
    // ignore invalid URL
  }
  for (const candidate of candidates) {
    if (typeof candidate === "string" && /^[a-zA-Z0-9]{1,10}$/.test(candidate)) {
      return candidate.toLowerCase();
    }
  }
  return "bin";
}

function safeMediaType(value: string): string {
  return /^[a-z0-9_-]{1,32}$/i.test(value) ? value.toLowerCase() : "unknown";
}

export class MediaManager {
  private stopped = true;
  private timer?: NodeJS.Timeout;
  private readonly inFlight = new Set<string>();
  private readonly trustedLoopbackPorts: number[];

  constructor(
    private readonly repository: ArchiveRepository,
    private readonly config: AppConfig,
    private readonly logger: Logger
  ) {
    const ports = new Set<number>();
    for (const raw of [config.oneBotWsUrl, config.waylayBaseUrl]) {
      try {
        const url = new URL(raw);
        const port = url.port ? Number(url.port) : url.protocol === "https:" || url.protocol === "wss:" ? 443 : 80;
        ports.add(port);
      } catch {
        // ignore malformed optional URL; config validation handles the runtime base URL
      }
    }
    this.trustedLoopbackPorts = [...ports];
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.processPending();
    this.timer = setInterval(() => void this.processPending(), this.config.mediaRetryIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async processPending(): Promise<void> {
    if (this.stopped) return;
    try {
      const pending = await this.repository.listPendingMedia(this.config.mediaRetryLimit);
      await this.processList(pending);
    } catch (error) {
      this.logger.warn({ err: error }, "media retry scan failed");
    }
  }

  async processList(media: ArchivedMedia[]): Promise<void> {
    const concurrency = 3;
    let index = 0;
    const workers = Array.from({ length: Math.min(concurrency, media.length) }, async () => {
      for (;;) {
        const item = media[index++];
        if (!item) return;
        await this.processOne(item);
      }
    });
    await Promise.all(workers);
  }

  private async processOne(media: ArchivedMedia): Promise<void> {
    if (!media.originalUrl || this.inFlight.has(media.id)) return;
    this.inFlight.add(media.id);
    try {
      const downloaded = await downloadMedia(media.originalUrl, this.config.mediaMaxBytes, {
        trustedLoopbackPorts: this.trustedLoopbackPorts
      });
      const sha256 = createHash("sha256").update(downloaded.data).digest("hex");
      const mimeType = media.mimeType ?? downloaded.mimeType;
      const extension = safeExtension(media, mimeType);
      const updated: ArchivedMedia = {
        ...media,
        storageKind: this.config.dbBackend === "postgres" ? "db" : "file",
        mimeType,
        fileSize: downloaded.data.length,
        sha256,
        downloadStatus: "downloaded",
        error: undefined
      };

      if (this.config.dbBackend === "postgres") {
        await this.repository.putMedia(updated, downloaded.data);
      } else {
        const date = new Date(media.createdAt * 1000);
        const relative = path.join(
          safeMediaType(media.mediaType),
          String(date.getUTCFullYear()),
          String(date.getUTCMonth() + 1).padStart(2, "0"),
          `${sha256}.${extension}`
        );
        const absolute = path.join(this.config.mediaDir, relative);
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        if (!fs.existsSync(absolute)) {
          fs.writeFileSync(absolute, downloaded.data, { mode: 0o644 });
        }
        updated.localPath = absolute;
        await this.repository.putMedia(updated);
      }

      this.logger.info(
        {
          mediaId: media.id,
          mediaType: media.mediaType,
          bytes: downloaded.data.length,
          storageKind: updated.storageKind
        },
        "[media] downloaded"
      );
    } catch (error) {
      const tooLarge = error instanceof MediaTooLargeError;
      const message = error instanceof Error ? error.message : String(error);
      if (tooLarge) {
        await this.repository.putMedia({
          ...media,
          downloadStatus: "too_large",
          error: message
        });
      } else {
        await this.repository.markMediaFailed(media.id, message);
      }
      this.logger.warn({ err: error, mediaId: media.id }, "[media] download failed");
    } finally {
      this.inFlight.delete(media.id);
    }
  }
}
