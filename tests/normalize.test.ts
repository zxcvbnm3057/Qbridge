import { describe, expect, it } from "vitest";
import { normalizeGroupMessage } from "../src/onebot/normalize.js";

describe("normalizeGroupMessage", () => {
  it("normalizes text and media segments", () => {
    const normalized = normalizeGroupMessage(
      {
        post_type: "message",
        message_type: "group",
        self_id: 10001,
        group_id: 123456,
        user_id: 20002,
        message_id: 88,
        time: 1797000000,
        raw_message: "hello [image]",
        sender: { nickname: "Alice", card: "A" },
        message: [
          { type: "text", data: { text: "hello " } },
          {
            type: "image",
            data: {
              url: "https://example.com/a.png",
              file: "a.png",
              file_size: 12
            }
          }
        ]
      },
      { groupName: "Test Group", storageKind: "file", storeRawEvent: true }
    );

    expect(normalized).not.toBeNull();
    expect(normalized!.message.textContent).toBe("hello [图片]");
    expect(normalized!.message.messageType).toBe("image");
    expect(normalized!.message.groupName).toBe("Test Group");
    expect(normalized!.message.rawEvent).toBeDefined();
    expect(normalized!.media).toHaveLength(1);
    expect(normalized!.media[0]!.originalUrl).toBe("https://example.com/a.png");
    expect(normalized!.media[0]!.downloadStatus).toBe("pending");
  });

  it("ignores non-group messages", () => {
    expect(
      normalizeGroupMessage(
        { post_type: "message", message_type: "private", user_id: 1, message_id: 2 },
        { storageKind: "file", storeRawEvent: true }
      )
    ).toBeNull();
  });
});
