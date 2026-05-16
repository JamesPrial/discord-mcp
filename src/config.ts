import { z } from "zod";

import { errors } from "./util/errors.js";

const schema = z.object({
  DISCORD_TOKEN: z.string().min(1, "DISCORD_TOKEN is required"),
  GUILD_ID: z.string().regex(/^\d+$/, "GUILD_ID must be a Discord snowflake (digits only)"),
  WHISPER_MODEL_PATH: z.string().min(1, "WHISPER_MODEL_PATH is required"),
  RECORDING_BUFFER_SECONDS: z.coerce.number().int().positive().default(300),
  PLAYBACK_FILE_ALLOW_DIR: z.string().optional(),
  AUDIT_LOG_PATH: z.string().optional(),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  TRANSPORT: z.enum(["stdio", "http"]).default("stdio"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  HOST: z.string().default("0.0.0.0"),
  AUTH_TOKEN: z.string().optional(),
});

export type Config = z.infer<typeof schema>;

let cached: Config | undefined;

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => {
  if (cached) return cached;
  const result = schema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw errors.configInvalid(`Invalid configuration:\n${issues}`);
  }
  cached = result.data;
  return cached;
};

/** Test-only: clear the memoized config so the next loadConfig re-parses env. */
export const _resetConfigForTests = (): void => {
  cached = undefined;
};
