import http from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import type { Config } from "../config.js";

export type HttpTransportHandle = {
  server: http.Server;
  transport: StreamableHTTPServerTransport;
};

/**
 * Parse an HTTP Authorization header value and extract the bearer token if present.
 *
 * Per RFC 6750:
 * - The scheme name ("Bearer") is matched case-insensitively.
 * - One or more whitespace characters between the scheme and the token are tolerated.
 *
 * Returns the token string, or `undefined` if the header is missing/non-string/not a
 * Bearer credential. Node delivers duplicate Authorization headers as `string[]`; in
 * that case the first value is used.
 */
export const parseBearer = (
  header: string | string[] | undefined,
): string | undefined => {
  let raw = header;
  if (Array.isArray(raw)) raw = raw[0];
  if (typeof raw !== "string") return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(raw);
  if (!match) return undefined;
  return match[1];
};

/**
 * Check whether the request's Authorization header matches the expected bearer token.
 *
 * Returns true when no token is configured (auth disabled). Otherwise parses the
 * Authorization header per RFC 6750 and compares the provided token to the expected
 * token in constant time. A length mismatch short-circuits before `timingSafeEqual`
 * (which throws on unequal-length inputs).
 */
export const isAuthorized = (
  req: http.IncomingMessage,
  expectedToken: string | undefined,
): boolean => {
  if (!expectedToken) return true;
  const token = parseBearer(req.headers["authorization"]);
  if (token === undefined) return false;
  const provided = Buffer.from(token, "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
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
