import http from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { _resetConfigForTests, loadConfig } from "../src/config.js";
import { createHttpTransport } from "../src/mcp/transport.js";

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
});
