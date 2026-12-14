import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { PostgresRepository } from "../src/db/postgres.js";
import { createLogger } from "../src/logger.js";
import type { ArchivedMessage } from "../src/types.js";

const connectionString = process.env.TEST_DATABASE_URL;
const schema = `qbridge_test_${Date.now()}`;
const logger = createLogger("silent");

function message(overrides: Partial<ArchivedMessage> = {}): ArchivedMessage {
  return {
    accountId: "10001",
    messageId: "pg1",
    groupId: "123",
    senderId: "20002",
    senderName: "Alice",
    senderCard: "A",
    messageTime: 1797000000,
    messageType: "text",
    textContent: "hello postgres",
    rawMessage: "hello postgres",
    segments: [{ type: "text", text: "hello postgres" }],
    isSelf: false,
    isRecalled: false,
    ...overrides
  };
}

describe.skipIf(!connectionString)("PostgresRepository", () => {
  const repository = new PostgresRepository(
    connectionString!,
    schema,
    false,
    5,
    logger
  );

  afterAll(async () => {
    await repository.close();
    const pool = new Pool({ connectionString });
    try {
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await pool.end();
    }
  });

  it("supports the full repository contract", async () => {
    await repository.init();
    await repository.upsertGroups([
      { groupId: "123", groupName: "PG Group", enabled: true, firstSeen: 1, lastSeen: 2 }
    ]);
    expect((await repository.ingestMessage(message(), [])).inserted).toBe(true);
    expect((await repository.ingestMessage(message(), [])).inserted).toBe(false);

    const search = await repository.searchMessages({ keyword: "postgres" });
    expect(search.total).toBe(1);
    const groups = await repository.listGroups({});
    expect(groups.groups[0]?.messageCount).toBe(1);

    await repository.ingestMessage(
      message({
        messageId: "pg2",
        messageTime: 1797000001,
        textContent: "second",
        rawMessage: "second",
        segments: [{ type: "text", text: "second" }]
      }),
      []
    );
    const context = await repository.getMessageContext({
      groupId: "123",
      messageId: "pg2",
      before: 1,
      after: 0
    });
    expect(context.messages.map((item) => item.messageId)).toEqual(["pg1", "pg2"]);

    await repository.putMedia(
      {
        id: "pg-media",
        messageId: "pg1",
        mediaType: "file",
        storageKind: "db",
        originalName: "a.txt",
        mimeType: "text/plain",
        fileSize: 5,
        sha256: "abc123",
        downloadStatus: "downloaded",
        createdAt: 1797000000
      },
      Buffer.from("hello")
    );
    const media = await repository.getMediaContent("pg-media");
    expect(media?.data.toString()).toBe("hello");

    const stats = await repository.cleanupStats({ before: 1797000001 });
    expect(stats.messages).toBe(1);
    const purged = await repository.purgeMessages({ before: 1797000001 });
    expect(purged.messages).toBe(1);
    expect((await repository.searchMessages({})).total).toBe(1);
  });
});
