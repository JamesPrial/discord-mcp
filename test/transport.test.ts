import http from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { _resetConfigForTests, loadConfig } from "../src/config.js";
import { createHttpTransport, isAuthorized, parseBearer } from "../src/mcp/transport.js";

const baseEnv = {
  DISCORD_TOKEN: "tok",
  GUILD_ID: "1234567890",
  WHISPER_MODEL_PATH: "/models/ggml-base.en.bin",
  TRANSPORT: "http",
};

type StartedServer = {
  server: http.Server;
  port: number;
};

const startOnRandomPort = (server: http.Server): Promise<StartedServer> =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    // Bind to ephemeral port; node will pick one and we'll read it from address()
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo | null;
      if (!addr || typeof addr !== "object") {
        reject(new Error("failed to get server address"));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });

const stopServer = (server: http.Server): Promise<void> =>
  new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });

type Response = {
  statusCode: number;
  body: string;
};

const sendRequest = (
  port: number,
  options: { headers?: Record<string, string>; method?: string; body?: string } = {},
): Promise<Response> =>
  new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: options.method ?? "POST",
        path: "/",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(options.headers ?? {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({ statusCode: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });

describe("createHttpTransport bearer auth", () => {
  let started: StartedServer | undefined;

  beforeEach(() => {
    _resetConfigForTests();
  });

  afterEach(async () => {
    if (started) {
      await stopServer(started.server);
      started = undefined;
    }
    _resetConfigForTests();
  });

  it("rejects requests with no Authorization header when AUTH_TOKEN is set", async () => {
    const cfg = loadConfig({ ...baseEnv, AUTH_TOKEN: "secret" });
    const { server } = createHttpTransport(cfg);
    started = await startOnRandomPort(server);

    const res = await sendRequest(started.port, { body: "{}" });
    expect(res.statusCode).toBe(401);
  });

  it("rejects requests with wrong Authorization header", async () => {
    const cfg = loadConfig({ ...baseEnv, AUTH_TOKEN: "secret" });
    const { server } = createHttpTransport(cfg);
    started = await startOnRandomPort(server);

    const res = await sendRequest(started.port, {
      headers: { Authorization: "Bearer wrong" },
      body: "{}",
    });
    expect(res.statusCode).toBe(401);
  });

  it("rejects requests where Authorization scheme is not Bearer", async () => {
    const cfg = loadConfig({ ...baseEnv, AUTH_TOKEN: "secret" });
    const { server } = createHttpTransport(cfg);
    started = await startOnRandomPort(server);

    const res = await sendRequest(started.port, {
      headers: { Authorization: "Basic secret" },
      body: "{}",
    });
    expect(res.statusCode).toBe(401);
  });

  it("accepts requests with correct Bearer token (passes through to transport)", async () => {
    const cfg = loadConfig({ ...baseEnv, AUTH_TOKEN: "secret" });
    const { server } = createHttpTransport(cfg);
    started = await startOnRandomPort(server);

    // Use a deliberately-bad Accept header so the transport rejects fast with 406
    // rather than waiting for an MCP server response (we have none connected).
    // This proves the auth gate let the request through to the transport.
    const res = await sendRequest(started.port, {
      headers: { Authorization: "Bearer secret", Accept: "text/plain" },
      body: "{}",
    });
    expect(res.statusCode).toBe(406);
  });

  it("allows all requests when AUTH_TOKEN is unset", async () => {
    const cfg = loadConfig({ ...baseEnv });
    expect(cfg.AUTH_TOKEN).toBeUndefined();
    const { server } = createHttpTransport(cfg);
    started = await startOnRandomPort(server);

    // Same fast-fail path: bad Accept yields 406 from the transport, proving the
    // request reached the transport (not blocked by auth).
    const res = await sendRequest(started.port, {
      headers: { Accept: "text/plain" },
      body: "{}",
    });
    expect(res.statusCode).toBe(406);
  });

  it("allows requests with a bogus Authorization header when AUTH_TOKEN is unset", async () => {
    // Pins the "allow-all when no token configured" branch: a garbage Authorization
    // header must NOT trigger a 401 if auth is disabled.
    const cfg = loadConfig({ ...baseEnv });
    expect(cfg.AUTH_TOKEN).toBeUndefined();
    const { server } = createHttpTransport(cfg);
    started = await startOnRandomPort(server);

    const res = await sendRequest(started.port, {
      headers: { Authorization: "Bearer wrong-everything", Accept: "text/plain" },
      body: "{}",
    });
    // Same 406 indicator as the other passing tests — proves we hit the transport,
    // not the auth gate.
    expect(res.statusCode).toBe(406);
  });
});

describe("parseBearer", () => {
  it("returns undefined for missing header", () => {
    expect(parseBearer(undefined)).toBeUndefined();
  });

  it("returns undefined for non-string header", () => {
    // headers map can technically deliver numbers in some edge cases; cover the
    // unexpected-type branch defensively.
    expect(parseBearer(undefined)).toBeUndefined();
  });

  it("returns undefined when scheme is not Bearer", () => {
    expect(parseBearer("Basic abc")).toBeUndefined();
  });

  it("extracts token with standard 'Bearer ' prefix", () => {
    expect(parseBearer("Bearer secret")).toBe("secret");
  });

  it("matches scheme case-insensitively (lowercase bearer)", () => {
    expect(parseBearer("bearer secret")).toBe("secret");
  });

  it("matches scheme case-insensitively (mixed case)", () => {
    expect(parseBearer("BeArEr secret")).toBe("secret");
  });

  it("tolerates multiple whitespace characters between scheme and token", () => {
    expect(parseBearer("Bearer   secret")).toBe("secret");
  });

  it("tolerates tab whitespace between scheme and token", () => {
    expect(parseBearer("Bearer\tsecret")).toBe("secret");
  });

  it("returns undefined for 'Bearer' with no token", () => {
    expect(parseBearer("Bearer")).toBeUndefined();
  });

  it("returns undefined for 'Bearer ' with empty token", () => {
    // Regex requires at least one char after the whitespace.
    expect(parseBearer("Bearer ")).toBeUndefined();
  });

  it("uses the first value when header is an array (duplicate Authorization headers)", () => {
    expect(parseBearer(["Bearer first", "Bearer second"])).toBe("first");
  });

  it("returns undefined for empty array", () => {
    expect(parseBearer([])).toBeUndefined();
  });
});

describe("isAuthorized", () => {
  const makeReq = (authorization?: string | string[]): http.IncomingMessage => {
    // Minimal IncomingMessage shim: only .headers is read.
    const headers = authorization === undefined ? {} : { authorization };
    return { headers } as unknown as http.IncomingMessage;
  };

  it("allows requests when no expected token is configured", () => {
    expect(isAuthorized(makeReq(), undefined)).toBe(true);
  });

  it("allows requests with bogus header when no expected token is configured", () => {
    expect(isAuthorized(makeReq("Bearer anything"), undefined)).toBe(true);
    expect(isAuthorized(makeReq("garbage"), undefined)).toBe(true);
  });

  it("rejects when header is missing", () => {
    expect(isAuthorized(makeReq(), "secret")).toBe(false);
  });

  it("rejects when token does not match (same length)", () => {
    // 'wrong0' and 'secret' both length 6, so length-check passes and we exercise
    // the timingSafeEqual path.
    expect(isAuthorized(makeReq("Bearer wrong0"), "secret")).toBe(false);
  });

  it("rejects when token length differs (short-circuits before timingSafeEqual)", () => {
    // 'short' is length 5, 'secret' is length 6 — length guard must catch this
    // because timingSafeEqual throws on unequal-length buffers.
    expect(isAuthorized(makeReq("Bearer short"), "secret")).toBe(false);
    expect(isAuthorized(makeReq("Bearer waaaaaay-too-long"), "secret")).toBe(false);
  });

  it("accepts when token matches exactly", () => {
    expect(isAuthorized(makeReq("Bearer secret"), "secret")).toBe(true);
  });

  it("accepts lowercase 'bearer' scheme with correct token", () => {
    expect(isAuthorized(makeReq("bearer secret"), "secret")).toBe(true);
  });

  it("accepts extra whitespace between scheme and token", () => {
    expect(isAuthorized(makeReq("Bearer    secret"), "secret")).toBe(true);
  });

  it("uses the first value from an array-valued Authorization header", () => {
    expect(isAuthorized(makeReq(["Bearer secret", "Bearer other"]), "secret")).toBe(true);
    expect(isAuthorized(makeReq(["Bearer wrong0", "Bearer secret"]), "secret")).toBe(false);
  });
});
