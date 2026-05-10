import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { audit } from "../util/audit.js";
import { ToolError, toMcpError } from "../util/errors.js";
import { getLogger } from "../util/logger.js";

export type ToolContext = {
  guildId?: string;
  channelId?: string;
};

/**
 * Wrap a tool handler with uniform error mapping + audit logging.
 *
 * Handlers should throw `ToolError` (via `errors.*` factories) for known
 * failure modes. `tryTool` converts the throw into an MCP error response
 * with stable `{code, message, details}` shape and writes one audit line
 * per invocation (when AUDIT_LOG_PATH is set).
 */
export const tryTool = async (
  name: string,
  args: unknown,
  fn: () => Promise<CallToolResult> | CallToolResult,
  ctx: ToolContext = {},
): Promise<CallToolResult> => {
  const start = Date.now();
  try {
    const result = await fn();
    const durationMs = Date.now() - start;
    void audit({
      tool: name,
      args,
      result: result.isError ? "error" : "ok",
      durationMs,
      ...ctx,
    });
    return result;
  } catch (err) {
    const durationMs = Date.now() - start;
    const code = err instanceof ToolError ? err.code : "internal";
    const message = err instanceof Error ? err.message : String(err);
    getLogger().error({ tool: name, code, err: message }, "tool error");
    void audit({
      tool: name,
      args,
      result: "error",
      code,
      durationMs,
      error: message,
      ...ctx,
    });
    return toMcpError(err);
  }
};
