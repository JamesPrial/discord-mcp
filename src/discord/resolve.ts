import {
  ChannelType,
  type Guild,
  type GuildBasedChannel,
  type GuildMember,
  type VoiceBasedChannel,
} from "discord.js";

import { errors } from "../util/errors.js";

export type ResolvedChannel = {
  id: string;
  name: string;
  type: "voice" | "stage";
};

export type ResolvedUser = {
  id: string;
  username: string;
  displayName: string;
};

export type VoiceChannelSummary = ResolvedChannel & {
  speakers: { id: string; displayName: string }[];
};

const lc = (s: string): string => s.toLowerCase().trim();
const isSnowflake = (s: string): boolean => /^\d{17,20}$/.test(s);

const isVoiceLike = (c: GuildBasedChannel): c is VoiceBasedChannel =>
  c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice;

const channelKind = (c: VoiceBasedChannel): "voice" | "stage" =>
  c.type === ChannelType.GuildStageVoice ? "stage" : "voice";

const memberToResolved = (m: GuildMember): ResolvedUser => ({
  id: m.id,
  username: m.user.username,
  displayName: m.displayName,
});

const channelToResolved = (c: VoiceBasedChannel): ResolvedChannel => ({
  id: c.id,
  name: c.name,
  type: channelKind(c),
});

/**
 * Resolve a voice/stage channel by ID or case-insensitive name.
 * Refreshes the channel cache once on miss before failing.
 */
export const resolveVoiceChannel = async (
  guild: Guild,
  query: string,
): Promise<ResolvedChannel> => {
  if (isSnowflake(query)) {
    const cached = guild.channels.cache.get(query);
    if (cached && isVoiceLike(cached)) return channelToResolved(cached);
    const fetched = await guild.channels.fetch(query).catch(() => null);
    if (fetched && isVoiceLike(fetched)) return channelToResolved(fetched);
  }

  const target = lc(query);
  const findInCache = (): VoiceBasedChannel | null => {
    for (const c of guild.channels.cache.values()) {
      if (isVoiceLike(c) && lc(c.name) === target) return c;
    }
    return null;
  };

  let found = findInCache();
  if (!found) {
    await guild.channels.fetch();
    found = findInCache();
  }
  if (!found) throw errors.channelNotFound(query);
  return channelToResolved(found);
};

/**
 * Resolve a guild member by ID, username, or display name (server nickname).
 * Falls back to a member-search query on miss.
 */
export const resolveUser = async (guild: Guild, query: string): Promise<ResolvedUser> => {
  if (isSnowflake(query)) {
    const cached = guild.members.cache.get(query);
    if (cached) return memberToResolved(cached);
    const fetched = await guild.members.fetch(query).catch(() => null);
    if (fetched) return memberToResolved(fetched);
  }

  const target = lc(query);
  const findInCache = (): GuildMember | null => {
    for (const m of guild.members.cache.values()) {
      if (lc(m.user.username) === target) return m;
      if (lc(m.displayName) === target) return m;
    }
    return null;
  };

  let found = findInCache();
  if (!found) {
    await guild.members.fetch({ query, limit: 5 });
    found = findInCache();
  }
  if (!found) throw errors.userNotFound(query);
  return memberToResolved(found);
};

/** List all voice and stage channels in the guild with their current occupants. */
export const listVoiceChannels = async (guild: Guild): Promise<VoiceChannelSummary[]> => {
  await guild.channels.fetch();
  const out: VoiceChannelSummary[] = [];
  for (const c of guild.channels.cache.values()) {
    if (!c || !isVoiceLike(c)) continue;
    const speakers: { id: string; displayName: string }[] = [];
    for (const m of c.members.values()) {
      speakers.push({ id: m.id, displayName: m.displayName });
    }
    speakers.sort((a, b) => a.displayName.localeCompare(b.displayName));
    out.push({ ...channelToResolved(c), speakers });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
};
