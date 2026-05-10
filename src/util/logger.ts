import pino, { type Logger } from "pino";

import { loadConfig } from "../config.js";

let cached: Logger | undefined;

export const getLogger = (): Logger => {
  if (cached) return cached;
  const cfg = loadConfig();
  cached = pino(
    { level: cfg.LOG_LEVEL, base: { name: "discord-mcp" } },
    pino.destination({ dest: 2, sync: true }),
  );
  return cached;
};

/** Test-only: clear the memoized logger. */
export const _resetLoggerForTests = (): void => {
  cached = undefined;
};
