import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { downloadMedia } from "../src/media/download.js";

describe("downloadMedia", () => {
  it("rejects private addresses", async () => {
    await expect(downloadMedia("http://127.0.0.1/a.png", 1024)).rejects.toThrow(/private address/);
    await expect(downloadMedia("http://localhost/a.png", 1024)).rejects.toThrow(/localhost/);
  });

  it("rejects non-http protocols", async () => {
    await expect(downloadMedia("file:///etc/passwd", 1024)).rejects.toThrow(/protocol/);
  });

  it("allows only explicitly trusted loopback media proxy ports", async () => {
    const server = http.createServer((_request, response) => {
      response.setHeader("content-type", "image/png");
      response.end("png");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const url = `http://127.0.0.1:${port}/file/test.png`;
      await expect(downloadMedia(url, 1024)).rejects.toThrow(/private address/);
      const result = await downloadMedia(url, 1024, { trustedLoopbackPorts: [port] });
      expect(result.data.toString()).toBe("png");
      expect(result.mimeType).toBe("image/png");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
