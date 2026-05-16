// Audit logging (invoked by tryTool via `void audit(...)`) calls loadConfig(),
// which requires DISCORD_TOKEN, GUILD_ID, and WHISPER_MODEL_PATH. Set sane
// stubs BEFORE importing anything that transitively loads config so the
// background audit task doesn't reject and pollute test output.
process.env.DISCORD_TOKEN ??= "test-token";
process.env.GUILD_ID ??= "100000000000000000";
process.env.WHISPER_MODEL_PATH ??= "/tmp/whisper.bin";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Client } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetClientForTests,
  _setClientForTests,
} from "../src/discord/client.js";
import {
  _resetMessageQueueForTests,
  getMessageQueue,
  type QueuedMessage,
} from "../src/discord/message-queue.js";
import { registerMessageTools } from "../src/mcp/tools/messages.js";

const TOOL_NAMES = [
  "discord_poll_messages",
  "discord_send_message",
  "discord_get_messages",
  "discord_edit_message",
  "discord_delete_message",
] as const;
type ToolName = (typeof TOOL_NAMES)[number];

type ToolHandler = (
  args: Record<string, unknown>,
  extra: Record<string, unknown>,
) => Promise<CallToolResult>;

type RegisteredToolInternal = {
  handler: ToolHandler;
  description?: string;
  inputSchema?: { shape: Record<string, unknown> };
};

/** Pull a registered tool's handler + schema out of the McpServer for direct unit testing. */
const getRegisteredTool = (
  server: McpServer,
  name: ToolName,
): RegisteredToolInternal => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tools = (server as any)._registeredTools as Record<string, RegisteredToolInternal>;
  const t = tools[name];
  if (!t) throw new Error(`tool not registered: ${name}`);
  return t;
};

const callTool = async (
  server: McpServer,
  name: ToolName,
  args: Record<string, unknown>,
): Promise<CallToolResult> => {
  const tool = getRegisteredTool(server, name);
  return tool.handler(args, {});
};

const parseTextResult = (result: CallToolResult): unknown => {
  const block = result.content?.[0];
  if (!block || block.type !== "text") {
    throw new Error(`expected text content; got: ${JSON.stringify(result)}`);
  }
  return JSON.parse(block.text);
};

const makeQueuedMessage = (overrides: Partial<QueuedMessage> = {}): QueuedMessage => ({
  id: overrides.id ?? "msg-1",
  channelId: overrides.channelId ?? "chan-1",
  guildId: overrides.guildId ?? "guild-1",
  authorId: overrides.authorId ?? "user-1",
  authorUsername: overrides.authorUsername ?? "alice",
  authorBot: overrides.authorBot ?? false,
  content: overrides.content ?? "hello",
  timestamp: overrides.timestamp ?? "2026-01-01T00:00:00.000Z",
});

describe("message tools registration", () => {
  let server: McpServer;

  beforeEach(() => {
    server = new McpServer({ name: "test", version: "0.0.0" });
    registerMessageTools(server);
  });

  it("registers all five discord_* tools with the exact wire names", () => {
    for (const name of TOOL_NAMES) {
      expect(() => getRegisteredTool(server, name)).not.toThrow();
    }
  });

  it("each tool has a description", () => {
    for (const name of TOOL_NAMES) {
      const t = getRegisteredTool(server, name);
      expect(t.description).toBeTruthy();
    }
  });

  it("discord_poll_messages input schema accepts all documented fields", () => {
    const t = getRegisteredTool(server, "discord_poll_messages");
    const keys = Object.keys(t.inputSchema?.shape ?? {});
    expect(keys.sort()).toEqual(["channel", "limit", "timeout_seconds"].sort());
  });

  it("discord_send_message input schema declares channel + content + reply_to", () => {
    const t = getRegisteredTool(server, "discord_send_message");
    const keys = Object.keys(t.inputSchema?.shape ?? {});
    expect(keys.sort()).toEqual(["channel", "content", "reply_to"].sort());
  });

  it("discord_delete_message input schema requires confirm", () => {
    const t = getRegisteredTool(server, "discord_delete_message");
    const keys = Object.keys(t.inputSchema?.shape ?? {});
    expect(keys.sort()).toEqual(["channel", "confirm", "message_id"].sort());
  });
});

describe("discord_poll_messages handler", () => {
  let server: McpServer;

  beforeEach(() => {
    _resetMessageQueueForTests();
    server = new McpServer({ name: "test", version: "0.0.0" });
    registerMessageTools(server);
  });

  afterEach(() => {
    _resetMessageQueueForTests();
  });

  it("returns queued messages as a JSON array in the text content", async () => {
    const queued = makeQueuedMessage({ id: "abc", content: "hi there" });
    getMessageQueue().push(queued);

    const result = await callTool(server, "discord_poll_messages", {
      timeout_seconds: 0,
      limit: 10,
    });
    const parsed = parseTextResult(result) as QueuedMessage[];
    expect(parsed).toEqual([queued]);
    expect(getMessageQueue().size()).toBe(0);
  });

  it("returns an empty JSON array on timeout with no messages", async () => {
    const result = await callTool(server, "discord_poll_messages", {
      timeout_seconds: 0,
      limit: 10,
    });
    const parsed = parseTextResult(result) as QueuedMessage[];
    expect(parsed).toEqual([]);
  });

  it("respects the channel filter", async () => {
    getMessageQueue().push(makeQueuedMessage({ id: "a", channelId: "c1" }));
    getMessageQueue().push(makeQueuedMessage({ id: "b", channelId: "c2" }));

    const result = await callTool(server, "discord_poll_messages", {
      timeout_seconds: 0,
      limit: 10,
      channel: "c2",
    });
    const parsed = parseTextResult(result) as QueuedMessage[];
    expect(parsed.map((m) => m.id)).toEqual(["b"]);
    expect(getMessageQueue().size()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Helpers for the send/edit/delete tests: build a minimal fake Channel and
// Client surface so the tool layer can be exercised without a real gateway.
// ---------------------------------------------------------------------------

type FakeMessage = {
  id: string;
  author: { id: string };
  edit: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
};

type FakeChannel = {
  id: string;
  guild: { id: string };
  isTextBased: () => true;
  isSendable: () => true;
  isDMBased: () => false;
  send: ReturnType<typeof vi.fn>;
  messages: {
    fetch: ReturnType<typeof vi.fn>;
  };
};

const makeFakeChannel = (
  overrides: Partial<{
    id: string;
    sendResult: { id: string };
    fetchedMessage: FakeMessage | undefined;
  }> = {},
): FakeChannel => {
  const id = overrides.id ?? "chan-1";
  const sendResult = overrides.sendResult ?? { id: "sent-1" };
  const fetchedMessage = overrides.fetchedMessage;
  const channel: FakeChannel = {
    id,
    guild: { id: "guild-1" },
    isTextBased: () => true,
    isSendable: () => true,
    isDMBased: () => false,
    send: vi.fn(async () => sendResult),
    messages: {
      fetch: vi.fn(async () => {
        if (!fetchedMessage) throw new Error("no fetchedMessage configured");
        return fetchedMessage;
      }),
    },
  };
  return channel;
};

const makeFakeClient = (
  channelById: Record<string, FakeChannel | null>,
  botUserId = "bot-self",
): Client => {
  const fake = {
    user: { id: botUserId },
    channels: {
      fetch: vi.fn(async (id: string) => {
        if (!(id in channelById)) {
          throw new Error(`unknown channel ${id}`);
        }
        return channelById[id];
      }),
    },
  };
  return fake as unknown as Client;
};

describe("discord_send_message handler", () => {
  let server: McpServer;

  beforeEach(() => {
    server = new McpServer({ name: "test", version: "0.0.0" });
    registerMessageTools(server);
  });

  afterEach(() => {
    _resetClientForTests();
  });

  it("rejects missing channel with isError + invalid input", async () => {
    const result = await callTool(server, "discord_send_message", {
      content: "hi",
    });
    expect(result.isError).toBe(true);
  });

  it("rejects empty content with isError", async () => {
    const result = await callTool(server, "discord_send_message", {
      channel: "chan-1",
      content: "",
    });
    expect(result.isError).toBe(true);
  });

  it("rejects content over 2000 chars with isError invalid_input", async () => {
    const result = await callTool(server, "discord_send_message", {
      channel: "chan-1",
      content: "x".repeat(2001),
    });
    expect(result.isError).toBe(true);
    const parsed = parseTextResult(result) as { code: string };
    expect(parsed.code).toBe("invalid_input");
  });

  it("returns { ok: true, message_id } on success", async () => {
    const channel = makeFakeChannel({ sendResult: { id: "msg-sent-7" } });
    _setClientForTests(makeFakeClient({ "chan-1": channel }));

    const result = await callTool(server, "discord_send_message", {
      channel: "chan-1",
      content: "hello world",
    });
    expect(result.isError).toBeFalsy();
    const parsed = parseTextResult(result) as { ok: boolean; message_id: string };
    expect(parsed).toEqual({ ok: true, message_id: "msg-sent-7" });
    expect(channel.send).toHaveBeenCalledOnce();
    expect(channel.send).toHaveBeenCalledWith({ content: "hello world" });
  });

  it("passes reply_to as a messageReference in the send payload", async () => {
    const channel = makeFakeChannel({ sendResult: { id: "msg-sent-8" } });
    _setClientForTests(makeFakeClient({ "chan-1": channel }));

    await callTool(server, "discord_send_message", {
      channel: "chan-1",
      content: "replying",
      reply_to: "parent-msg-id",
    });
    expect(channel.send).toHaveBeenCalledWith({
      content: "replying",
      reply: { messageReference: "parent-msg-id", failIfNotExists: false },
    });
  });

  it("returns channel_not_found when the client returns null", async () => {
    _setClientForTests(makeFakeClient({ "chan-1": null }));
    const result = await callTool(server, "discord_send_message", {
      channel: "chan-1",
      content: "hi",
    });
    expect(result.isError).toBe(true);
    const parsed = parseTextResult(result) as { code: string };
    expect(parsed.code).toBe("channel_not_found");
  });
});

describe("discord_edit_message handler", () => {
  let server: McpServer;

  beforeEach(() => {
    server = new McpServer({ name: "test", version: "0.0.0" });
    registerMessageTools(server);
  });

  afterEach(() => {
    _resetClientForTests();
  });

  it("edits a message authored by the bot", async () => {
    const message: FakeMessage = {
      id: "m1",
      author: { id: "bot-self" },
      edit: vi.fn(async () => undefined),
      delete: vi.fn(),
    };
    const channel = makeFakeChannel({ fetchedMessage: message });
    _setClientForTests(makeFakeClient({ "chan-1": channel }));

    const result = await callTool(server, "discord_edit_message", {
      channel: "chan-1",
      message_id: "m1",
      content: "new content",
    });
    expect(result.isError).toBeFalsy();
    const parsed = parseTextResult(result) as { ok: boolean };
    expect(parsed).toEqual({ ok: true });
    expect(message.edit).toHaveBeenCalledWith("new content");
  });

  it("refuses to edit a message NOT authored by the bot", async () => {
    const message: FakeMessage = {
      id: "m1",
      author: { id: "some-user" },
      edit: vi.fn(),
      delete: vi.fn(),
    };
    const channel = makeFakeChannel({ fetchedMessage: message });
    _setClientForTests(makeFakeClient({ "chan-1": channel }, "bot-self"));

    const result = await callTool(server, "discord_edit_message", {
      channel: "chan-1",
      message_id: "m1",
      content: "new content",
    });
    expect(result.isError).toBe(true);
    const parsed = parseTextResult(result) as { code: string };
    expect(parsed.code).toBe("not_message_author");
    expect(message.edit).not.toHaveBeenCalled();
  });
});

describe("discord_delete_message handler", () => {
  let server: McpServer;

  beforeEach(() => {
    server = new McpServer({ name: "test", version: "0.0.0" });
    registerMessageTools(server);
  });

  afterEach(() => {
    _resetClientForTests();
  });

  it("rejects when confirm is missing", async () => {
    const result = await callTool(server, "discord_delete_message", {
      channel: "chan-1",
      message_id: "m1",
    });
    expect(result.isError).toBe(true);
  });

  it("rejects when confirm is false", async () => {
    // Even though Discord is never called, we must NOT hit the channel fetch.
    const channel = makeFakeChannel();
    _setClientForTests(makeFakeClient({ "chan-1": channel }));

    const result = await callTool(server, "discord_delete_message", {
      channel: "chan-1",
      message_id: "m1",
      confirm: false,
    });
    expect(result.isError).toBe(true);
    const parsed = parseTextResult(result) as { code: string };
    expect(parsed.code).toBe("confirmation_required");
    expect(channel.messages.fetch).not.toHaveBeenCalled();
  });

  it("deletes the message when confirm: true", async () => {
    const message: FakeMessage = {
      id: "m1",
      author: { id: "bot-self" },
      edit: vi.fn(),
      delete: vi.fn(async () => undefined),
    };
    const channel = makeFakeChannel({ fetchedMessage: message });
    _setClientForTests(makeFakeClient({ "chan-1": channel }));

    const result = await callTool(server, "discord_delete_message", {
      channel: "chan-1",
      message_id: "m1",
      confirm: true,
    });
    expect(result.isError).toBeFalsy();
    const parsed = parseTextResult(result) as { ok: boolean };
    expect(parsed).toEqual({ ok: true });
    expect(message.delete).toHaveBeenCalledOnce();
  });
});

describe("discord_get_messages handler", () => {
  let server: McpServer;

  beforeEach(() => {
    server = new McpServer({ name: "test", version: "0.0.0" });
    registerMessageTools(server);
  });

  afterEach(() => {
    _resetClientForTests();
  });

  it("returns a JSON array of QueuedMessage-shaped objects and does NOT push into the long-poll queue", async () => {
    _resetMessageQueueForTests();
    // Build two "discord.js Message"-shaped fakes; toQueuedMessage only touches
    // a small surface (id/channelId/guildId/author/content/createdTimestamp).
    const fakeMsg = (id: string, content: string) =>
      ({
        id,
        channelId: "chan-1",
        guildId: "guild-1",
        author: { id: "user-1", username: "alice", bot: false },
        content,
        createdTimestamp: 0,
      }) as unknown as import("discord.js").Message;

    const fetched = new Map<string, import("discord.js").Message>([
      ["a", fakeMsg("a", "first")],
      ["b", fakeMsg("b", "second")],
    ]);

    const channel = makeFakeChannel();
    channel.messages.fetch = vi.fn(async () => fetched);
    _setClientForTests(makeFakeClient({ "chan-1": channel }));

    const result = await callTool(server, "discord_get_messages", {
      channel: "chan-1",
      limit: 50,
    });
    expect(result.isError).toBeFalsy();
    const parsed = parseTextResult(result) as QueuedMessage[];
    expect(parsed.map((m) => m.id)).toEqual(["a", "b"]);
    expect(parsed[0]?.channelId).toBe("chan-1");
    // Critically: must NOT have been pushed into the long-poll queue.
    expect(getMessageQueue().size()).toBe(0);
  });
});
