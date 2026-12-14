import type { Logger } from "pino";
import type { AppConfig } from "../config.js";
import type { OneBotClient } from "../onebot/client.js";
import type { QqRuntimeAdapter } from "./adapter.js";
import { MockAdapter } from "./mock.js";
import { WaylayAdapter } from "./waylay.js";

export function createRuntimeAdapter(
  config: AppConfig,
  oneBot: OneBotClient,
  logger: Logger
): QqRuntimeAdapter {
  switch (config.runtime) {
    case "waylay":
      return new WaylayAdapter(
        config.waylayBaseUrl,
        config.oneBotWsUrl,
        config.oneBotToken,
        oneBot,
        logger
      );
    case "mock":
      return new MockAdapter();
    default:
      throw new Error(`unsupported QB_RUNTIME: ${config.runtime}`);
  }
}
