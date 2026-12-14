import { EventEmitter } from "node:events";
import WebSocket from "ws";
import type { Logger } from "pino";
import type { OneBotActionResponse, OneBotEvent } from "./types.js";

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

export class OneBotClient extends EventEmitter {
  private ws?: WebSocket;
  private stopped = true;
  private reconnectAttempt = 0;
  private reconnectTimer?: NodeJS.Timeout;
  private seq = 0;
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly logger: Logger
  ) {
    super();
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    for (const [echo, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error("OneBot client stopped"));
      this.pending.delete(echo);
    }
    const ws = this.ws;
    this.ws = undefined;
    if (ws && ws.readyState === WebSocket.OPEN) {
      await new Promise<void>((resolve) => {
        ws.once("close", () => resolve());
        ws.close();
      });
    } else {
      ws?.terminate();
    }
  }

  isReady(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  async waitForReady(timeoutMs = 10000): Promise<void> {
    if (this.isReady()) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.off("ready", onReady);
        reject(new Error("OneBot WebSocket did not become ready in time"));
      }, timeoutMs);
      const onReady = () => {
        clearTimeout(timer);
        resolve();
      };
      this.once("ready", onReady);
    });
  }

  async call<T = unknown>(action: string, params: Record<string, unknown> = {}, timeoutMs = 15000): Promise<T> {
    if (!this.isReady()) throw new Error("OneBot WebSocket is not connected");
    const echo = `qbridge-${++this.seq}`;
    const payload = JSON.stringify({ action, params, echo });
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(echo);
        reject(new Error(`OneBot action timeout: ${action}`));
      }, timeoutMs);
      this.pending.set(echo, {
        resolve: (value) => resolve(value as T),
        reject,
        timer
      });
      this.ws?.send(payload, (error) => {
        if (error) {
          clearTimeout(timer);
          this.pending.delete(echo);
          reject(error);
        }
      });
    });
  }

  async getLoginInfo(): Promise<{ user_id: number | string; nickname?: string }> {
    return await this.call("get_login_info");
  }

  async getGroupList(): Promise<Array<{ group_id: number | string; group_name?: string }>> {
    return await this.call("get_group_list");
  }

  async getGroupMemberList(groupId: string): Promise<
    Array<{
      user_id: number | string;
      nickname?: string;
      card?: string;
      last_sent_time?: number;
    }>
  > {
    return await this.call("get_group_member_list", { group_id: groupId });
  }

  async sendPrivateMessage(userId: string, message: string): Promise<{ message_id?: string | number }> {
    return await this.call("send_private_msg", {
      user_id: userId,
      message,
      auto_escape: false
    });
  }

  private connect(): void {
    if (this.stopped) return;
    const ws = new WebSocket(this.url, {
      headers: { Authorization: `Bearer ${this.token}` }
    });
    this.ws = ws;

    ws.on("open", () => {
      this.reconnectAttempt = 0;
      this.logger.info({ url: this.url }, "OneBot WebSocket connected");
      this.emit("ready");
    });

    ws.on("message", (raw) => {
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch (error) {
        this.logger.warn({ err: error }, "invalid OneBot payload");
        return;
      }
      this.handlePayload(payload);
    });

    ws.on("error", (error) => {
      this.logger.warn({ err: error }, "OneBot WebSocket error");
    });

    ws.on("close", () => {
      if (this.ws === ws) this.ws = undefined;
      if (this.stopped) return;
      this.scheduleReconnect();
    });
  }

  private handlePayload(payload: unknown): void {
    if (!payload || typeof payload !== "object") return;
    const object = payload as Record<string, unknown>;
    if (typeof object.echo === "string" && this.pending.has(object.echo)) {
      const pending = this.pending.get(object.echo)!;
      clearTimeout(pending.timer);
      this.pending.delete(object.echo);
      const response = object as unknown as OneBotActionResponse;
      if (response.status === "ok" && response.retcode === 0) {
        pending.resolve(response.data);
      } else {
        pending.reject(new Error(response.wording || `OneBot action failed: ${response.retcode}`));
      }
      return;
    }
    if (typeof object.post_type === "string") {
      this.emit("event", object as OneBotEvent);
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const delay = Math.min(60000, 1000 * 2 ** Math.min(this.reconnectAttempt, 6)) + Math.floor(Math.random() * 500);
    this.reconnectAttempt += 1;
    this.logger.warn({ delay, attempt: this.reconnectAttempt }, "OneBot reconnect scheduled");
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }
}
