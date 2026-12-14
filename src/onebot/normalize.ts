import { randomUUID } from "node:crypto";
import type { ArchivedMedia, ArchivedMessage, MessageSegment } from "../types.js";
import type { OneBotEvent } from "./types.js";

export interface NormalizedEvent {
  message: ArchivedMessage;
  media: ArchivedMedia[];
}

function stringValue(value: unknown): string | undefined {
  if (value == null) return undefined;
  return String(value);
}

function numberValue(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function segmentToText(segment: MessageSegment): string {
  switch (segment.type) {
    case "text":
      return segment.text ?? "";
    case "at":
      return `@${String(segment.metadata?.name ?? segment.metadata?.qq ?? "")}`;
    case "image":
      return "[图片]";
    case "record":
      return "[语音]";
    case "video":
      return "[视频]";
    case "file":
      return "[文件]";
    case "json":
      return "[JSON]";
    case "xml":
      return "[XML]";
    case "forward":
      return "[转发消息]";
    case "reply":
      return "";
    default:
      return segment.text ?? `[${segment.type}]`;
  }
}

function normalizeSegment(raw: unknown): MessageSegment | null {
  if (!raw || typeof raw !== "object") return null;
  const object = raw as Record<string, unknown>;
  const type = String(object.type ?? "unknown");
  const data =
    object.data && typeof object.data === "object" ? (object.data as Record<string, unknown>) : {};
  return {
    type,
    text: stringValue(data.text),
    fileId: stringValue(data.file_id ?? data.file ?? data.id),
    url: stringValue(data.url),
    metadata: data
  };
}

function normalizeMessageBody(raw: unknown): MessageSegment[] {
  if (typeof raw === "string") {
    return [{ type: "text", text: raw }];
  }
  if (!Array.isArray(raw)) return [];
  return raw.map(normalizeSegment).filter((segment): segment is MessageSegment => segment !== null);
}

function contentMessageType(segments: MessageSegment[]): string {
  if (segments.length === 0) return "unknown";
  const nonText = segments.filter((segment) => segment.type !== "text" && segment.type !== "reply");
  if (nonText.length === 0) return "text";
  const types = new Set(nonText.map((segment) => segment.type));
  return types.size === 1 ? [...types][0]! : "mixed";
}

export function normalizeGroupMessage(
  event: OneBotEvent,
  options: {
    groupName?: string;
    storageKind: "file" | "db";
    storeRawEvent: boolean;
  }
): NormalizedEvent | null {
  if (event.post_type !== "message" || event.message_type !== "group") return null;
  const groupId = stringValue(event.group_id);
  const senderId = stringValue(event.user_id ?? event.sender?.user_id);
  const messageId = stringValue(event.message_id);
  if (!groupId || !senderId || !messageId) return null;

  const segments = normalizeMessageBody(event.message);
  const textContent = segments.map(segmentToText).join("");
  const now = Math.floor(Date.now() / 1000);
  const message: ArchivedMessage = {
    accountId: stringValue(event.self_id) ?? "",
    messageId,
    groupId,
    senderId,
    groupName: options.groupName,
    senderName: stringValue(event.sender?.nickname),
    senderCard: stringValue(event.sender?.card),
    messageTime: numberValue(event.time) ?? now,
    messageType: contentMessageType(segments),
    textContent,
    rawMessage: stringValue(event.raw_message) ?? JSON.stringify(event.message ?? ""),
    segments,
    rawEvent: options.storeRawEvent ? (event as Record<string, unknown>) : undefined,
    isSelf: stringValue(event.self_id) === senderId,
    isRecalled: false
  };

  const media: ArchivedMedia[] = [];
  for (const segment of segments) {
    if (!["image", "file", "record", "video"].includes(segment.type)) continue;
    const url = segment.url;
    if (!url || !/^https?:\/\//i.test(url)) continue;
    const metadata = segment.metadata ?? {};
    media.push({
      id: randomUUID(),
      messageId,
      mediaType: segment.type,
      originalName: stringValue(metadata.name ?? metadata.file_name ?? metadata.file) ?? segment.fileId,
      storageKind: options.storageKind,
      originalUrl: url,
      mimeType: stringValue(metadata.mime ?? metadata.file_mime),
      fileSize: numberValue(metadata.file_size ?? metadata.size),
      downloadStatus: "pending",
      createdAt: now
    });
  }

  return { message, media };
}

export function normalizeGroupName(event: OneBotEvent): string | undefined {
  return stringValue(event.group_name);
}
