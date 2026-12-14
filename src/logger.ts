import pino, { type Logger } from "pino";

export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { service: "qbridge" },
    redact: {
      paths: [
        "authorization",
        "headers.authorization",
        "token",
        "*.token",
        "*.cookie",
        "password"
      ],
      censor: "[redacted]"
    },
    timestamp: pino.stdTimeFunctions.isoTime
  });
}
