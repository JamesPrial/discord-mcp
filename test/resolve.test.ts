import { ChannelType, type Guild } from "discord.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listVoiceChannels,
  resolveUser,
  resolveVoiceChannel,
} from "../src/discord/resolve.js";
import { ToolError } from "../src/util/errors.js";

type FakeMember = { id: string; user: { username: string }; displayName: string };
type FakeChannel = {
  id: string;
  name: string;
  type: ChannelType;
  members: Map<string, FakeMember>;
};

const member = (id: string, username: string, displayName: string): FakeMember => ({
  id,
  user: { username },
  displayName,
});

const voiceChannel = (
  id: string,
  name: string,
  occupants: FakeMember[] = [],
  stage = false,
): FakeChannel => ({
  id,
  name,
  type: stage ? ChannelType.GuildStageVoice : ChannelType.GuildVoice,
  members: new Map(occupants.map((m) => [m.id, m])),
});

const textChannel = (id: string, name: string): FakeChannel => ({
  id,
  name,
  type: ChannelType.GuildText,
  members: new Map(),
});

type Fixture = {
  channels: FakeChannel[];
  members: FakeMember[];
  guild: Guild;
  fetchChannelsMock: ReturnType<typeof vi.fn>;
  fetchMembersMock: ReturnType<typeof vi.fn>;
};

const makeGuild = (channels: FakeChannel[], members: FakeMember[]): Fixture => {
  const channelCache = new Map<string, FakeChannel>(channels.map((c) => [c.id, c]));
  const memberCache = new Map<string, FakeMember>(members.map((m) => [m.id, m]));

  const fetchChannelsMock = vi.fn(async () => undefined);
  const fetchMembersMock = vi.fn(async () => undefined);

  const guild = {
    channels: {
      cache: channelCache,
      fetch: fetchChannelsMock,
    },
    members: {
      cache: memberCache,
      fetch: fetchMembersMock,
    },
  } as unknown as Guild;

  return { channels, members, guild, fetchChannelsMock, fetchMembersMock };
};

describe("resolveVoiceChannel", () => {
  let fx: Fixture;

  beforeEach(() => {
    fx = makeGuild(
      [
        voiceChannel("100000000000000001", "general-voice"),
        voiceChannel("100000000000000002", "Music Lounge"),
        voiceChannel("100000000000000003", "stage-room", [], true),
        textChannel("200000000000000001", "general"),
      ],
      [],
    );
  });

  it("resolves by ID when channel exists and is voice-like", async () => {
    const r = await resolveVoiceChannel(fx.guild, "100000000000000001");
    expect(r).toEqual({ id: "100000000000000001", name: "general-voice", type: "voice" });
  });

  it("resolves by name (case-insensitive)", async () => {
    const r = await resolveVoiceChannel(fx.guild, "MUSIC LOUNGE");
    expect(r.id).toBe("100000000000000002");
  });

  it("identifies stage channels as type 'stage'", async () => {
    const r = await resolveVoiceChannel(fx.guild, "stage-room");
    expect(r.type).toBe("stage");
  });

  it("rejects non-voice channels by ID lookup", async () => {
    await expect(resolveVoiceChannel(fx.guild, "200000000000000001")).rejects.toBeInstanceOf(
      ToolError,
    );
  });

  it("throws channel_not_found for unknown name", async () => {
    try {
      await resolveVoiceChannel(fx.guild, "nope");
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ToolError);
      expect((err as ToolError).code).toBe("channel_not_found");
    }
    expect(fx.fetchChannelsMock).toHaveBeenCalledOnce();
  });
});

describe("resolveUser", () => {
  let fx: Fixture;

  beforeEach(() => {
    fx = makeGuild(
      [],
      [
        member("300000000000000001", "alice", "Alice"),
        member("300000000000000002", "bob", "Bobby"),
      ],
    );
  });

  it("resolves by ID", async () => {
    const r = await resolveUser(fx.guild, "300000000000000001");
    expect(r).toEqual({ id: "300000000000000001", username: "alice", displayName: "Alice" });
  });

  it("resolves by username (case-insensitive)", async () => {
    const r = await resolveUser(fx.guild, "ALICE");
    expect(r.id).toBe("300000000000000001");
  });

  it("resolves by display name", async () => {
    const r = await resolveUser(fx.guild, "Bobby");
    expect(r.id).toBe("300000000000000002");
  });

  it("throws user_not_found and triggers a fetch on miss", async () => {
    try {
      await resolveUser(fx.guild, "carol");
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ToolError);
      expect((err as ToolError).code).toBe("user_not_found");
    }
    expect(fx.fetchMembersMock).toHaveBeenCalledOnce();
  });
});

describe("listVoiceChannels", () => {
  it("returns voice + stage channels with speakers, sorted by name", async () => {
    const fx = makeGuild(
      [
        voiceChannel(
          "100000000000000001",
          "Zebra",
          [
            member("a", "alice", "Alice"),
            member("b", "bob", "Bobby"),
          ],
        ),
        voiceChannel("100000000000000002", "Alpha", []),
        voiceChannel("100000000000000003", "Beta-stage", [], true),
        textChannel("200000000000000001", "general"),
      ],
      [],
    );
    const result = await listVoiceChannels(fx.guild);
    expect(result.map((c) => c.name)).toEqual(["Alpha", "Beta-stage", "Zebra"]);
    const beta = result.find((c) => c.name === "Beta-stage");
    expect(beta?.type).toBe("stage");
    const zebra = result.find((c) => c.name === "Zebra");
    expect(zebra?.speakers.map((s) => s.displayName)).toEqual(["Alice", "Bobby"]);
    expect(fx.fetchChannelsMock).toHaveBeenCalledOnce();
  });

  it("excludes text channels", async () => {
    const fx = makeGuild(
      [textChannel("200000000000000001", "general"), textChannel("200000000000000002", "off-topic")],
      [],
    );
    expect(await listVoiceChannels(fx.guild)).toEqual([]);
  });
});
