import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type ErrorCode =
  | "config_invalid"
  | "not_connected"
  | "already_connected"
  | "channel_not_found"
  | "channel_not_sendable"
  | "message_not_found"
  | "not_message_author"
  | "confirmation_required"
  | "invalid_input"
  | "user_not_found"
  | "guild_not_found"
  | "reaction_not_found"
  | "permission_denied"
  | "ffmpeg_failed"
  | "whisper_failed"
  | "file_not_allowed"
  | "dave_transition_timeout"
  | "internal";

export class ToolError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ToolError";
    this.code = code;
    this.details = details;
  }
}

export const errors = {
  configInvalid: (message: string, details?: Record<string, unknown>): ToolError =>
    new ToolError("config_invalid", message, details),
  notConnected: (): ToolError =>
    new ToolError("not_connected", "Not connected to a voice channel."),
  alreadyConnected: (channel: string): ToolError =>
    new ToolError("already_connected", `Already connected to ${channel}.`, { channel }),
  channelNotFound: (query: string): ToolError =>
    new ToolError("channel_not_found", `No channel matching "${query}".`, { query }),
  userNotFound: (query: string): ToolError =>
    new ToolError("user_not_found", `No user matching "${query}".`, { query }),
  permissionDenied: (permission: string, context: string): ToolError =>
    new ToolError("permission_denied", `Bot lacks ${permission} for ${context}.`, {
      permission,
      context,
    }),
  ffmpegFailed: (message: string): ToolError =>
    new ToolError("ffmpeg_failed", `ffmpeg failed: ${message}`),
  whisperFailed: (message: string): ToolError =>
    new ToolError("whisper_failed", `whisper failed: ${message}`),
  fileNotAllowed: (path: string, allowDir: string): ToolError =>
    new ToolError(
      "file_not_allowed",
      `Path "${path}" is not under PLAYBACK_FILE_ALLOW_DIR (${allowDir}).`,
      { path, allowDir },
    ),
  daveTransitionTimeout: (timeoutMs: number): ToolError =>
    new ToolError(
      "dave_transition_timeout",
      `DAVE transition did not complete within ${timeoutMs}ms.`,
      { timeoutMs },
    ),
  internal: (message: string, cause?: unknown): ToolError =>
    new ToolError(
      "internal",
      `Internal error: ${message}`,
      cause === undefined ? undefined : { cause: cause instanceof Error ? cause.message : String(cause) },
    ),
};

export const toMcpError = (err: unknown): CallToolResult => {
  if (err instanceof ToolError) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({ code: err.code, message: err.message, details: err.details }),
        },
      ],
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ code: "internal", message }),
      },
    ],
  };
};
