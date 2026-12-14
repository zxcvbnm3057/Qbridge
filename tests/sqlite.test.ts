import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SqliteRepository } from "../src/db/sqlite.js";
import { createLogger } from "../src/logger.js";
import type { ArchivedMessage } from "../src/types.js";

const logger = createLogger("silent");

function message(overrides: Partial<ArchivedMessage> = {}): ArchivedMessage {
  return {
    accountId: "10001",
    messageId: "m1",
    groupId: "123",
    senderId: "20002",
    senderName: "Alice",
    senderCard: "A",
    messageTime: 1797000000,
    messageType: "text",
    textContent: "hello world",
    rawMessage: "hello world",
    segments: [{ type: "text", text: "hello world" }],
    isSelf: false,
    isRecalled: false,
    ...overrides
  };
}

describe("SqliteRepository", () => {
  let repository: SqliteRepository;
  let tempDir: string;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qbridge-sqlite-"));
    repository = new SqliteRepository(":memory:", logger);
    await repository.init();
  });

  afterEach(async () => {
    await repository.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("ingests, deduplicates and searches messages", async () => {
    await repository.upsertGroups([
      { groupId: "123", groupName: "Test Group", enabled: true, firstSeen: 1, lastSeen: 2 }
    ]);
    const first = await repository.ingestMessage(message(), []);
    const duplicate = await repository.ingestMessage(message(), []);
    expect(first.inserted).toBe(true);
    expect(duplicate.inserted).toBe(false);

    const search = await repository.searchMessages({ keyword: "hello" });
    expect(search.total).toBe(1);
    expect(search.messages[0]!.textContent).toBe("hello world");

    const groups = await repository.listGroups({});
    expect(groups.groups[0]!.groupName).toBe("Test Group");
    expect(groups.groups[0]!.messageCount).toBe(1);
  });

  it("returns context around a target message", async () => {
    for (let i = 1; i <= 5; i += 1) {
      await repository.ingestMessage(
        message({
          messageId: `m${i}`,
          messageTime: 1797000000 + i,
          textContent: `message ${i}`,
          rawMessage: `message ${i}`,
          segments: [{ type: "text", text: `message ${i}` }]
        }),
        []
      );
    }
    const context = await repository.getMessageContext({
      groupId: "123",
      messageId: "m3",
      before: 1,
      after: 1
    });
    expect(context.messages.map((item) => item.messageId)).toEqual(["m2", "m3", "m4"]);
  });

  it("stores media metadata and content", async () => {
    await repository.ingestMessage(message(), [
      {
        id: "media-1",
        messageId: "m1",
        mediaType: "image",
        storageKind: "file",
        downloadStatus: "pending",
        createdAt: 1797000000
      }
    ]);
    const file = path.join(tempDir, "a.png");
    fs.writeFileSync(file, Buffer.from("png"));
    await repository.putMedia(
      {
        id: "media-1",
        messageId: "m1",
        mediaType: "image",
        storageKind: "file",
        localPath: file,
        mimeType: "image/png",
        fileSize: 3,
        sha256: "abc",
        downloadStatus: "downloaded",
        createdAt: 1797000000
      },
      Buffer.from("png")
    );
    const content = await repository.getMediaContent("media-1");
    expect(content?.data.toString()).toBe("png");
    const media = await repository.getMediaByMessage("m1");
    expect(media[0]!.downloadStatus).toBe("downloaded");
  });

  it("purges messages and reports cleanup stats", async () => {
    for (let i = 0; i < 3; i += 1) {
      await repository.ingestMessage(
        message({
          messageId: `p${i}`,
          messageTime: 1797000000 + i,
          textContent: `purge ${i}`,
          rawMessage: `purge ${i}`,
          segments: [{ type: "text", text: `purge ${i}` }]
        }),
        []
      );
    }
    const stats = await repository.cleanupStats({ before: 1797000001, groupIds: ["123"] });
    expect(stats.messages).toBe(1);
    const result = await repository.purgeMessages({ before: 1797000001, groupIds: ["123"] });
    expect(result.messages).toBe(1);
    const remaining = await repository.searchMessages({});
    expect(remaining.total).toBe(2);
  });

  it("records notifications", async () => {
    const id = await repository.createNotification({
      channel: "qq_private",
      provider: "waylay-onebot",
      recipient: "10001",
      content: "test",
      status: "pending",
      attempts: 1,
      createdAt: 1797000000
    });
    await repository.updateNotification(id, "sent", undefined, 1797000001);
    expect(id).toBeGreaterThan(0);
  });
});
