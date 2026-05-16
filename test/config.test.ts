import { beforeEach, describe, expect, it } from "vitest";

import { _resetConfigForTests, loadConfig } from "../src/config.js";
import { ToolError } from "../src/util/errors.js";

const minimal = {
  DISCORD_TOKEN: "tok",
  GUILD_ID: "1234567890",
  WHISPER_MODEL_PATH: "/models/ggml-base.en.bin",
};

describe("loadConfig", () => {
  beforeEach(() => _resetConfigForTests());

  it("rejects when DISCORD_TOKEN is missing", () => {
    expect(() => loadConfig({ GUILD_ID: "1", WHISPER_MODEL_PATH: "/x" })).toThrow(/DISCORD_TOKEN/);
  });

  it("rejects non-snowflake GUILD_ID", () => {
    expect(() =>
      loadConfig({ ...minimal, GUILD_ID: "not-a-snowflake" }),
    ).toThrow(/snowflake/);
  });

  it("throws ToolError with config_invalid code", () => {
    try {
      loadConfig({});
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ToolError);
      expect((err as ToolError).code).toBe("config_invalid");
    }
  });

  it("accepts minimal valid env with defaults", () => {
    const cfg = loadConfig(minimal);
    expect(cfg.DISCORD_TOKEN).toBe("tok");
    expect(cfg.GUILD_ID).toBe("1234567890");
    expect(cfg.RECORDING_BUFFER_SECONDS).toBe(300);
    expect(cfg.LOG_LEVEL).toBe("info");
    expect(cfg.PLAYBACK_FILE_ALLOW_DIR).toBeUndefined();
    expect(cfg.AUDIT_LOG_PATH).toBeUndefined();
  });

  it("coerces RECORDING_BUFFER_SECONDS from string", () => {
    const cfg = loadConfig({ ...minimal, RECORDING_BUFFER_SECONDS: "60" });
    expect(cfg.RECORDING_BUFFER_SECONDS).toBe(60);
  });

  it("rejects invalid LOG_LEVEL", () => {
    expect(() => loadConfig({ ...minimal, LOG_LEVEL: "loud" })).toThrow(/LOG_LEVEL/);
  });

  it("memoizes — second call without reset returns same object", () => {
    const a = loadConfig(minimal);
    const b = loadConfig({ ...minimal, DISCORD_TOKEN: "different" });
    expect(b).toBe(a);
  });

  it("defaults transport fields when unset", () => {
    const cfg = loadConfig(minimal);
    expect(cfg.TRANSPORT).toBe("stdio");
    expect(cfg.PORT).toBe(8080);
    expect(cfg.HOST).toBe("0.0.0.0");
    expect(cfg.AUTH_TOKEN).toBeUndefined();
  });

  it("accepts TRANSPORT=http with overridden PORT and HOST", () => {
    const cfg = loadConfig({
      ...minimal,
      TRANSPORT: "http",
      PORT: "31234",
      HOST: "127.0.0.1",
      AUTH_TOKEN: "secret",
    });
    expect(cfg.TRANSPORT).toBe("http");
    expect(cfg.PORT).toBe(31234);
    expect(cfg.HOST).toBe("127.0.0.1");
    expect(cfg.AUTH_TOKEN).toBe("secret");
  });

  it("rejects invalid TRANSPORT", () => {
    expect(() => loadConfig({ ...minimal, TRANSPORT: "websocket" })).toThrow(/TRANSPORT/);
  });

  it("rejects PORT out of range (too high)", () => {
    expect(() => loadConfig({ ...minimal, PORT: "70000" })).toThrow(/PORT/);
  });

  it("rejects PORT below 1", () => {
    expect(() => loadConfig({ ...minimal, PORT: "0" })).toThrow(/PORT/);
  });

  it("rejects non-numeric PORT", () => {
    expect(() => loadConfig({ ...minimal, PORT: "not-a-number" })).toThrow(/PORT/);
  });
});
