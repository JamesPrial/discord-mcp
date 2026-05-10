import { appendFile } from "node:fs/promises";

import { loadConfig } from "../config.js";
import { getLogger } from "./logger.js";

export type AuditRecord = {
  tool: string;
  args?: unknown;
  result?: "ok" | "error";
  code?: string;
  guildId?: string;
  channelId?: string;
  durationMs?: number;
  error?: string;
};

let resolvedPath: string | null | undefined;

const ensurePath = (): string | null => {
  if (resolvedPath !== undefined) return resolvedPath;
  resolvedPath = loadConfig().AUDIT_LOG_PATH ?? null;
  return resolvedPath;
};

export const audit = async (record: AuditRecord): Promise<void> => {
  const path = ensurePath();
  if (!path) return;
  const line = JSON.stringify({ ts: new Date().toISOString(), ...record }) + "\n";
  try {
    await appendFile(path, line, "utf8");
  } catch (err) {
    getLogger().warn(
      { err: err instanceof Error ? err.message : String(err), path },
      "audit write failed",
    );
  }
};

/** Test-only: clear memoized path so next call re-reads config. */
export const _resetAuditForTests = (): void => {
  resolvedPath = undefined;
};
