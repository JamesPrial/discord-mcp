// Audit logging (invoked by tryTool via `void audit(...)`) calls loadConfig(),
// which requires DISCORD_TOKEN, GUILD_ID, and WHISPER_MODEL_PATH. Set sane
// stubs BEFORE importing anything that transitively loads config so the
// background audit task doesn't reject and pollute test output.
process.env.DISCORD_TOKEN ??= "test-token";
process.env.GUILD_ID ??= "100000000000000000";
process.env.WHISPER_MODEL_PATH ??= "/tmp/whisper.bin";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ChannelType, DiscordAPIError, Routes, type Client } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetClientForTests,
  _setClientForTests,
} from "../src/discord/client.js";
import { registerChannelTools } from "../src/mcp/tools/channels.js";
import { registerGuildTools } from "../src/mcp/tools/guild.js";
import { registerReactionTools } from "../src/mcp/tools/reactions.js";
import { registerUserTools } from "../src/mcp/tools/users.js";

const TOOL_NAMES = [
  "discord_add_reaction",
  "discord_remove_reaction",
  "discord_get_channels",
  "discord_typing",
  "discord_get_user",
  "discord_get_guild",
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

const registerAll = (server: McpServer): void => {
  registerReactionTools(server);
  registerChannelTools(server);
  registerUserTools(server);
  registerGuildTools(server);
};

// ---------------------------------------------------------------------------
// Fakes for client / channel / message / reaction
// ---------------------------------------------------------------------------

type FakeReaction = {
  users: { remove: ReturnType<typeof vi.fn> };
};

type FakeMessage = {
  id: string;
  react: ReturnType<typeof vi.fn>;
  reactions: { cache: Map<string, FakeReaction> };
};

type FakeTextChannel = {
  id: string;
  isTextBased: () => true;
  isSendable: () => true;
  isDMBased: () => false;
  sendTyping: ReturnType<typeof vi.fn>;
  messages: { fetch: ReturnType<typeof vi.fn> };
};

const makeFakeMessage = (
  reactionsByKey: Record<string, FakeReaction> = {},
): FakeMessage => ({
  id: "m1",
  react: vi.fn(async () => undefined),
  reactions: { cache: new Map(Object.entries(reactionsByKey)) },
});

const makeFakeChannel = (
  fetchedMessage?: FakeMessage,
): FakeTextChannel => ({
  id: "chan-1",
  isTextBased: () => true,
  isSendable: () => true,
  isDMBased: () => false,
  sendTyping: vi.fn(async () => undefined),
  messages: {
    fetch: vi.fn(async () => {
      if (!fetchedMessage) throw new Error("no fetchedMessage configured");
      return fetchedMessage;
    }),
  },
});

type ClientStubs = {
  channels?: Record<string, FakeTextChannel | null>;
  users?: Record<string, unknown> | ((id: string) => unknown);
  guilds?: Record<string, unknown> | ((id: string) => unknown);
  botUserId?: string;
  restDelete?: (route: string) => unknown;
};

type FakeClient = {
  rest: { delete: ReturnType<typeof vi.fn> };
} & Client;

const makeFakeClient = (stubs: ClientStubs = {}): FakeClient => {
  const fake = {
    user: { id: stubs.botUserId ?? "bot-self" },
    channels: {
      fetch: vi.fn(async (id: string) => {
        if (!stubs.channels) throw new Error("no channels configured");
        if (!(id in stubs.channels)) throw new Error(`unknown channel ${id}`);
        return stubs.channels[id];
      }),
    },
    users: {
      fetch: vi.fn(async (id: string) => {
        if (typeof stubs.users === "function") return stubs.users(id);
        if (!stubs.users) throw new Error("no users configured");
        if (!(id in stubs.users)) throw new Error(`unknown user ${id}`);
        return stubs.users[id];
      }),
    },
    guilds: {
      fetch: vi.fn(async (id: string) => {
        if (typeof stubs.guilds === "function") return stubs.guilds(id);
        if (!stubs.guilds) throw new Error("no guilds configured");
        if (!(id in stubs.guilds)) throw new Error(`unknown guild ${id}`);
        return stubs.guilds[id];
      }),
    },
    rest: {
      delete: vi.fn(async (route: string) => {
        if (stubs.restDelete) return stubs.restDelete(route);
        return undefined;
      }),
    },
  };
  return fake as unknown as FakeClient;
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("aux tools registration", () => {
  let server: McpServer;

  beforeEach(() => {
    server = new McpServer({ name: "test", version: "0.0.0" });
    registerAll(server);
  });

  it("registers all six discord_* aux tools with the exact wire names", () => {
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

  it("discord_add_reaction input schema declares channel + message_id + emoji", () => {
    const t = getRegisteredTool(server, "discord_add_reaction");
    const keys = Object.keys(t.inputSchema?.shape ?? {});
    expect(keys.sort()).toEqual(["channel", "emoji", "message_id"].sort());
  });

  it("discord_get_channels input schema accepts optional guild_id", () => {
    const t = getRegisteredTool(server, "discord_get_channels");
    const keys = Object.keys(t.inputSchema?.shape ?? {});
    expect(keys).toEqual(["guild_id"]);
  });

  it("discord_typing input schema requires channel only", () => {
    const t = getRegisteredTool(server, "discord_typing");
    const keys = Object.keys(t.inputSchema?.shape ?? {});
    expect(keys).toEqual(["channel"]);
  });

  it("discord_get_user input schema requires user_id only", () => {
    const t = getRegisteredTool(server, "discord_get_user");
    const keys = Object.keys(t.inputSchema?.shape ?? {});
    expect(keys).toEqual(["user_id"]);
  });

  it("discord_get_guild input schema accepts optional guild_id", () => {
    const t = getRegisteredTool(server, "discord_get_guild");
    const keys = Object.keys(t.inputSchema?.shape ?? {});
    expect(keys).toEqual(["guild_id"]);
  });
});

describe("discord_add_reaction handler", () => {
  let server: McpServer;

  beforeEach(() => {
    server = new McpServer({ name: "test", version: "0.0.0" });
    registerAll(server);
  });

  afterEach(() => {
    _resetClientForTests();
  });

  it("calls message.react(emoji) and returns { ok: true }", async () => {
    const message = makeFakeMessage();
    const channel = makeFakeChannel(message);
    _setClientForTests(makeFakeClient({ channels: { "chan-1": channel } }));

    const result = await callTool(server, "discord_add_reaction", {
      channel: "chan-1",
      message_id: "m1",
      emoji: "👍",
    });
    expect(result.isError).toBeFalsy();
    const parsed = parseTextResult(result) as { ok: boolean };
    expect(parsed).toEqual({ ok: true });
    expect(message.react).toHaveBeenCalledOnce();
    expect(message.react).toHaveBeenCalledWith("👍");
  });
});

describe("discord_remove_reaction handler", () => {
  let server: McpServer;

  beforeEach(() => {
    server = new McpServer({ name: "test", version: "0.0.0" });
    registerAll(server);
  });

  afterEach(() => {
    _resetClientForTests();
  });

  it("removes the bot's own reaction via REST /@me (unicode emoji)", async () => {
    // Populate the cache to prove we DON'T depend on it — the handler
    // should hit REST regardless.
    const cachedReaction: FakeReaction = {
      users: { remove: vi.fn(async () => undefined) },
    };
    const message = makeFakeMessage({ "👍": cachedReaction });
    const channel = makeFakeChannel(message);
    const client = makeFakeClient({
      channels: { "chan-1": channel },
      botUserId: "bot-self",
    });
    _setClientForTests(client);

    const result = await callTool(server, "discord_remove_reaction", {
      channel: "chan-1",
      message_id: "m1",
      emoji: "👍",
    });
    expect(result.isError).toBeFalsy();
    expect(client.rest.delete).toHaveBeenCalledOnce();
    const calledRoute = client.rest.delete.mock.calls[0][0] as string;
    // The route helper produces the canonical path; assert /@me + encoded
    // emoji so we know the bot's reaction (not someone else's) is targeted.
    expect(calledRoute).toBe(
      Routes.channelMessageOwnReaction("chan-1", "m1", encodeURIComponent("👍")),
    );
    expect(calledRoute.endsWith("/@me")).toBe(true);
    // The cached reaction's users.remove must NOT be called — that was the
    // old, cache-dependent code path.
    expect(cachedReaction.users.remove).not.toHaveBeenCalled();
  });

  it("removes reaction even when not in cache (cold-cache cold path)", async () => {
    // Empty cache — simulates a freshly-fetched message whose reactions
    // haven't yet been observed via gateway events.
    const message = makeFakeMessage({});
    const channel = makeFakeChannel(message);
    const client = makeFakeClient({
      channels: { "chan-1": channel },
      botUserId: "bot-self",
    });
    _setClientForTests(client);

    const result = await callTool(server, "discord_remove_reaction", {
      channel: "chan-1",
      message_id: "m1",
      emoji: "👍",
    });
    expect(result.isError).toBeFalsy();
    expect(client.rest.delete).toHaveBeenCalledOnce();
    const calledRoute = client.rest.delete.mock.calls[0][0] as string;
    expect(calledRoute).toBe(
      Routes.channelMessageOwnReaction("chan-1", "m1", encodeURIComponent("👍")),
    );
  });

  it("encodes custom-emoji 'name:id' for the REST route", async () => {
    const message = makeFakeMessage({});
    const channel = makeFakeChannel(message);
    const client = makeFakeClient({
      channels: { "chan-1": channel },
      botUserId: "bot-self",
    });
    _setClientForTests(client);

    const result = await callTool(server, "discord_remove_reaction", {
      channel: "chan-1",
      message_id: "m1",
      emoji: "custom_emoji:123456",
    });
    expect(result.isError).toBeFalsy();
    const calledRoute = client.rest.delete.mock.calls[0][0] as string;
    expect(calledRoute).toBe(
      Routes.channelMessageOwnReaction(
        "chan-1",
        "m1",
        encodeURIComponent("custom_emoji:123456"),
      ),
    );
  });

  it("strips angle brackets / animated prefix from custom emoji input", async () => {
    const message = makeFakeMessage({});
    const channel = makeFakeChannel(message);
    const client = makeFakeClient({
      channels: { "chan-1": channel },
      botUserId: "bot-self",
    });
    _setClientForTests(client);

    await callTool(server, "discord_remove_reaction", {
      channel: "chan-1",
      message_id: "m1",
      emoji: "<a:fancy:9876>",
    });
    const calledRoute = client.rest.delete.mock.calls[0][0] as string;
    expect(calledRoute).toBe(
      Routes.channelMessageOwnReaction(
        "chan-1",
        "m1",
        encodeURIComponent("fancy:9876"),
      ),
    );
  });

  it("maps Discord 10014 from REST to reaction_not_found", async () => {
    const message = makeFakeMessage({});
    const channel = makeFakeChannel(message);
    const err = new DiscordAPIError(
      { code: 10014, message: "Unknown Emoji" } as unknown as never,
      10014,
      404,
      "DELETE",
      "/channels/chan-1/messages/m1/reactions/%F0%9F%91%8E/@me",
      {},
    );
    const client = makeFakeClient({
      channels: { "chan-1": channel },
      botUserId: "bot-self",
      restDelete: () => {
        throw err;
      },
    });
    _setClientForTests(client);

    const result = await callTool(server, "discord_remove_reaction", {
      channel: "chan-1",
      message_id: "m1",
      emoji: "👎",
    });
    expect(result.isError).toBe(true);
    const parsed = parseTextResult(result) as { code: string };
    expect(parsed.code).toBe("reaction_not_found");
  });
});

describe("discord_get_channels handler", () => {
  let server: McpServer;

  beforeEach(() => {
    server = new McpServer({ name: "test", version: "0.0.0" });
    registerAll(server);
  });

  afterEach(() => {
    _resetClientForTests();
  });

  it("returns text/voice/stage/announcement channels and excludes categories", async () => {
    // Build a tiny in-memory channels.cache shaped Collection (Map works for our use).
    const channelEntries = [
      { id: "t1", name: "general", type: ChannelType.GuildText, parentId: "cat1" },
      { id: "v1", name: "lobby", type: ChannelType.GuildVoice, parentId: "cat1" },
      { id: "s1", name: "stage", type: ChannelType.GuildStageVoice, parentId: null },
      { id: "a1", name: "announce", type: ChannelType.GuildAnnouncement, parentId: null },
      // Excluded: categories + forum
      { id: "cat1", name: "category", type: ChannelType.GuildCategory, parentId: null },
      { id: "f1", name: "forum", type: ChannelType.GuildForum, parentId: null },
    ];
    const cache = new Map(channelEntries.map((c) => [c.id, c]));
    const guild = { channels: { cache } };
    _setClientForTests(
      makeFakeClient({
        guilds: { "100000000000000000": guild },
      }),
    );

    const result = await callTool(server, "discord_get_channels", {});
    expect(result.isError).toBeFalsy();
    const parsed = parseTextResult(result) as Array<{
      id: string;
      name: string;
      type: number;
      parent_id: string | null;
    }>;
    const ids = parsed.map((c) => c.id).sort();
    expect(ids).toEqual(["a1", "s1", "t1", "v1"]);
    const text = parsed.find((c) => c.id === "t1");
    expect(text).toEqual({
      id: "t1",
      name: "general",
      type: ChannelType.GuildText,
      parent_id: "cat1",
    });
  });

  it("honors explicit guild_id parameter", async () => {
    const cache = new Map([
      ["t1", { id: "t1", name: "general", type: ChannelType.GuildText, parentId: null }],
    ]);
    const guild = { channels: { cache } };
    const fetchFn = vi.fn(async (_id: string) => guild);
    _setClientForTests(makeFakeClient({ guilds: fetchFn }));

    await callTool(server, "discord_get_channels", { guild_id: "999" });
    expect(fetchFn).toHaveBeenCalledWith("999");
  });
});

describe("discord_typing handler", () => {
  let server: McpServer;

  beforeEach(() => {
    server = new McpServer({ name: "test", version: "0.0.0" });
    registerAll(server);
  });

  afterEach(() => {
    _resetClientForTests();
  });

  it("invokes channel.sendTyping() and returns { ok: true }", async () => {
    const channel = makeFakeChannel();
    _setClientForTests(makeFakeClient({ channels: { "chan-1": channel } }));

    const result = await callTool(server, "discord_typing", { channel: "chan-1" });
    expect(result.isError).toBeFalsy();
    const parsed = parseTextResult(result) as { ok: boolean };
    expect(parsed).toEqual({ ok: true });
    expect(channel.sendTyping).toHaveBeenCalledOnce();
  });
});

describe("discord_get_user handler", () => {
  let server: McpServer;

  beforeEach(() => {
    server = new McpServer({ name: "test", version: "0.0.0" });
    registerAll(server);
  });

  afterEach(() => {
    _resetClientForTests();
  });

  it("returns id/username/global_name/bot/created_at", async () => {
    const createdAt = new Date("2024-06-01T12:34:56.000Z");
    const fakeUser = {
      id: "user-1",
      username: "alice",
      globalName: "Alice the Great",
      bot: false,
      createdAt,
    };
    _setClientForTests(makeFakeClient({ users: { "user-1": fakeUser } }));

    const result = await callTool(server, "discord_get_user", { user_id: "user-1" });
    expect(result.isError).toBeFalsy();
    const parsed = parseTextResult(result) as Record<string, unknown>;
    expect(parsed).toEqual({
      id: "user-1",
      username: "alice",
      global_name: "Alice the Great",
      bot: false,
      created_at: createdAt.toISOString(),
    });
    expect(parsed.bot).toBe(false);
    expect(parsed.created_at).toBe(createdAt.toISOString());
  });

  it("maps Discord 10013 to user_not_found", async () => {
    const err = new DiscordAPIError(
      // raw payload — discord.js inspects .code and .status
      { code: 10013, message: "Unknown User" } as unknown as never,
      10013,
      404,
      "GET",
      "/users/x",
      {},
    );
    _setClientForTests(
      makeFakeClient({
        users: () => {
          throw err;
        },
      }),
    );

    const result = await callTool(server, "discord_get_user", { user_id: "ghost" });
    expect(result.isError).toBe(true);
    const parsed = parseTextResult(result) as { code: string };
    expect(parsed.code).toBe("user_not_found");
  });
});

describe("discord_get_guild handler", () => {
  let server: McpServer;

  beforeEach(() => {
    server = new McpServer({ name: "test", version: "0.0.0" });
    registerAll(server);
  });

  afterEach(() => {
    _resetClientForTests();
  });

  it("returns id/name/owner_id/member_count/created_at/icon_url", async () => {
    const createdAt = new Date("2020-01-01T00:00:00.000Z");
    const guild = {
      id: "100000000000000000",
      name: "Test Guild",
      ownerId: "owner-1",
      memberCount: 42,
      createdAt,
      iconURL: vi.fn(() => "https://cdn.example/guild.png"),
    };
    _setClientForTests(
      makeFakeClient({ guilds: { "100000000000000000": guild } }),
    );

    const result = await callTool(server, "discord_get_guild", {});
    expect(result.isError).toBeFalsy();
    const parsed = parseTextResult(result) as Record<string, unknown>;
    expect(parsed).toEqual({
      id: "100000000000000000",
      name: "Test Guild",
      owner_id: "owner-1",
      member_count: 42,
      created_at: createdAt.toISOString(),
      icon_url: "https://cdn.example/guild.png",
    });
  });
});
