import http from "node:http";
import { randomUUID } from "node:crypto";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import type { Config } from "../config.js";

export type HttpTransportHandle = {
  server: http.Server;
  transport: StreamableHTTPServerTransport;
};

/**
 * Check whether the request's Authorization header matches the expected bearer token.
 * Returns true when no token is configured (auth disabled), or when the header matches exactly.
 */
const isAuthorized = (req: http.IncomingMessage, expectedToken: string | undefined): boolean => {
  if (!expectedToken) return true;
  const header = req.headers["authorization"];
  if (typeof header !== "string") return false;
  return header === `Bearer ${expectedToken}`;
};

/**
 * Create an HTTP server hosting an MCP StreamableHTTPServerTransport.
 *
 * If `cfg.AUTH_TOKEN` is set, requests without an exact `Authorization: Bearer <token>`
 * header are rejected with HTTP 401. If unset, all requests are accepted.
 *
 * The returned `http.Server` is not yet listening; callers should call `.listen(port, host)`.
 */
export const createHttpTransport = (cfg: Config): HttpTransportHandle => {
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
  });

  const server = http.createServer((req, res) => {
    if (!isAuthorized(req, cfg.AUTH_TOKEN)) {
      res.statusCode = 401;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    void transport.handleRequest(req, res);
  });

  return { server, transport };
};

/**
 * Convenience wrapper: create the http transport, connect it to the given MCP server,
 * and start listening on `cfg.HOST:cfg.PORT`.
 */
export const startHttpTransport = async (
  cfg: Config,
  mcp: McpServer,
): Promise<HttpTransportHandle> => {
  const handle = createHttpTransport(cfg);
  await mcp.connect(handle.transport);
  await new Promise<void>((resolve) => {
    handle.server.listen(cfg.PORT, cfg.HOST, resolve);
  });
  return handle;
};
