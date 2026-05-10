import { describe, expect, it } from "vitest";

import { ToolError, errors, toMcpError } from "../src/util/errors.js";

describe("ToolError factories", () => {
  it("notConnected has correct code", () => {
    const e = errors.notConnected();
    expect(e).toBeInstanceOf(ToolError);
    expect(e.code).toBe("not_connected");
  });

  it("channelNotFound includes query in details", () => {
    const e = errors.channelNotFound("general");
    expect(e.code).toBe("channel_not_found");
    expect(e.details).toEqual({ query: "general" });
    expect(e.message).toContain("general");
  });

  it("permissionDenied includes permission and context", () => {
    const e = errors.permissionDenied("MUTE_MEMBERS", "channel #123");
    expect(e.details).toEqual({ permission: "MUTE_MEMBERS", context: "channel #123" });
  });

  it("internal stringifies cause when present", () => {
    const e = errors.internal("boom", new Error("kaboom"));
    expect(e.code).toBe("internal");
    expect(e.details).toEqual({ cause: "kaboom" });
  });

  it("internal omits details when no cause", () => {
    const e = errors.internal("boom");
    expect(e.details).toBeUndefined();
  });
});

describe("toMcpError", () => {
  it("maps ToolError to isError result with code+message+details", () => {
    const e = errors.fileNotAllowed("/etc/passwd", "/sounds");
    const result = toMcpError(e);
    expect(result.isError).toBe(true);
    expect(result.content).toHaveLength(1);
    const block = result.content[0];
    if (!block || block.type !== "text") {
      expect.fail("expected text content block");
    }
    const parsed = JSON.parse(block.text) as {
      code: string;
      message: string;
      details: Record<string, unknown>;
    };
    expect(parsed.code).toBe("file_not_allowed");
    expect(parsed.details).toEqual({ path: "/etc/passwd", allowDir: "/sounds" });
  });

  it("maps unknown Error to internal code", () => {
    const result = toMcpError(new Error("plain"));
    const block = result.content[0];
    if (!block || block.type !== "text") expect.fail("expected text content block");
    const parsed = JSON.parse(block.text) as { code: string; message: string };
    expect(parsed.code).toBe("internal");
    expect(parsed.message).toBe("plain");
  });

  it("maps non-Error throws to internal code", () => {
    const result = toMcpError("just a string");
    const block = result.content[0];
    if (!block || block.type !== "text") expect.fail("expected text content block");
    const parsed = JSON.parse(block.text) as { code: string; message: string };
    expect(parsed.code).toBe("internal");
    expect(parsed.message).toBe("just a string");
  });
});
