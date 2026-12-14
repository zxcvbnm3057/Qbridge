import dns from "node:dns/promises";
import net from "node:net";

export class MediaTooLargeError extends Error {
  constructor(message = "media exceeds configured size limit") {
    super(message);
    this.name = "MediaTooLargeError";
  }
}

export interface MediaDownloadOptions {
  /** Loopback ports belonging to the trusted QQ runtime media proxy. */
  trustedLoopbackPorts?: number[];
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "[::1]" ||
    lower.endsWith(".localhost")
  );
}

function trustedLoopback(url: URL, options: MediaDownloadOptions): boolean {
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (!isLoopbackHostname(url.hostname)) return false;
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  return options.trustedLoopbackPorts?.includes(port) ?? false;
}

function isPrivateIp(address: string): boolean {
  if (net.isIPv4(address)) {
    const parts = address.split(".").map(Number);
    const a = parts[0] ?? -1;
    const b = parts[1] ?? -1;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(address)) {
    const lower = address.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
    if (lower.startsWith("fe80:")) return true;
    return false;
  }
  return false;
}

async function assertPublicHost(hostname: string): Promise<void> {
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower.endsWith(".localhost")) {
    throw new Error("media URL points to localhost");
  }
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) throw new Error("media URL points to a private address");
    return;
  }
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  if (records.length === 0) throw new Error("media URL hostname did not resolve");
  for (const record of records) {
    if (isPrivateIp(record.address)) {
      throw new Error("media URL resolves to a private address");
    }
  }
}

export async function downloadMedia(
  url: string,
  maxBytes: number,
  options: MediaDownloadOptions = {}
): Promise<{ data: Buffer; mimeType?: string; finalUrl: string }> {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`unsupported media URL protocol: ${parsed.protocol}`);
  }
  if (!trustedLoopback(parsed, options)) await assertPublicHost(parsed.hostname);

  const response = await fetch(parsed, {
    redirect: "follow",
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw new Error(`media download HTTP ${response.status}`);

  const finalUrl = response.url || url;
  const finalParsed = new URL(finalUrl);
  if (finalParsed.protocol !== "http:" && finalParsed.protocol !== "https:") {
    throw new Error("media redirect changed to an unsupported protocol");
  }
  if (!trustedLoopback(finalParsed, options)) await assertPublicHost(finalParsed.hostname);

  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader && Number(lengthHeader) > maxBytes) {
    throw new MediaTooLargeError();
  }
  const mimeType = response.headers.get("content-type")?.split(";")[0]?.trim() || undefined;
  if (!response.body) {
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > maxBytes) throw new MediaTooLargeError();
    return { data, mimeType, finalUrl };
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new MediaTooLargeError();
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return { data: Buffer.concat(chunks, total), mimeType, finalUrl };
}
