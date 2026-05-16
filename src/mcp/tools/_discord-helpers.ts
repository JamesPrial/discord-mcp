// Shared helpers used by the discord_* MCP tool implementations.
//
// Sibling tool files (messages.ts, reactions.ts, channels.ts, ...) should
// import from here rather than from each other — this file is the single
// place where Discord error mapping + channel-fetching logic live, so we
// don't duplicate the DiscordAPIError -> ToolError translation across tools.

import {
  DiscordAPIError,
  type Channel,
  type GuildTextBasedChannel,
  type SendableChannels,
  type TextBasedChannel,
} from "discord.js";

import { getClient } from "../../discord/client.js";
import { ToolError } from "../../util/errors.js";

/**
 * Fetch the channel from Discord and verify it is a guild text-based channel
 * that supports `.send()` and `.messages.fetch()`. DMs are intentionally
 * rejected — claudebot operates in guilds only.
 */
export const fetchSendableGuildChannel = async (
  channelId: string,
): Promise<GuildTextBasedChannel & SendableChannels> => {
  const client = getClient();
  let channel: Channel | null;
  try {
    channel = await client.channels.fetch(channelId);
  } catch (err) {
    if (err instanceof DiscordAPIError && (err.code === 10003 || err.status === 404)) {
      throw new ToolError("channel_not_found", `Channel ${channelId} not found.`, {
        channelId,
      });
    }
    throw err;
  }
  if (!channel) {
    throw new ToolError("channel_not_found", `Channel ${channelId} not found.`, {
      channelId,
    });
  }
  if (!channel.isTextBased() || !channel.isSendable()) {
    throw new ToolError(
      "channel_not_sendable",
      `Channel ${channelId} is not a sendable text channel.`,
      { channelId },
    );
  }
  if (channel.isDMBased()) {
    throw new ToolError(
      "channel_not_sendable",
      `Channel ${channelId} is a DM; discord-mcp only supports guild channels.`,
      { channelId },
    );
  }
  return channel as GuildTextBasedChannel & SendableChannels;
};

/**
 * Fetch a text-based channel — accepts DMs (Discord allows reactions in DMs)
 * but still verifies the channel supports message operations. Use this for
 * reaction add/remove tools.
 */
export const fetchTextChannel = async (channelId: string): Promise<TextBasedChannel> => {
  const client = getClient();
  let channel: Channel | null;
  try {
    channel = await client.channels.fetch(channelId);
  } catch (err) {
    if (err instanceof DiscordAPIError && (err.code === 10003 || err.status === 404)) {
      throw new ToolError("channel_not_found", `Channel ${channelId} not found.`, {
        channelId,
      });
    }
    throw err;
  }
  if (!channel) {
    throw new ToolError("channel_not_found", `Channel ${channelId} not found.`, {
      channelId,
    });
  }
  if (!channel.isTextBased()) {
    throw new ToolError(
      "channel_not_sendable",
      `Channel ${channelId} is not a text-based channel.`,
      { channelId },
    );
  }
  return channel;
};

/** Map a discord.js error into a readable ToolError. */
export const wrapDiscordError = (err: unknown, fallbackContext: string): ToolError => {
  if (err instanceof ToolError) return err;
  if (err instanceof DiscordAPIError) {
    if (err.code === 10008) {
      return new ToolError("message_not_found", `Message not found (${fallbackContext}).`, {
        code: err.code,
      });
    }
    if (err.code === 10013) {
      return new ToolError("user_not_found", `User not found (${fallbackContext}).`, {
        code: err.code,
      });
    }
    if (err.code === 10004) {
      return new ToolError("guild_not_found", `Guild not found (${fallbackContext}).`, {
        code: err.code,
      });
    }
    if (err.code === 10014) {
      return new ToolError(
        "reaction_not_found",
        `Reaction not found (${fallbackContext}).`,
        { code: err.code },
      );
    }
    if (err.code === 10003 || err.status === 404) {
      return new ToolError("channel_not_found", `Channel not found (${fallbackContext}).`, {
        code: err.code,
      });
    }
    if (err.code === 50013 || err.code === 50001 || err.status === 403) {
      return new ToolError(
        "permission_denied",
        `Discord permission denied (${fallbackContext}): ${err.message}`,
        { code: err.code },
      );
    }
    return new ToolError(
      "internal",
      `Discord API error (${fallbackContext}): ${err.message}`,
      { code: err.code, status: err.status },
    );
  }
  const message = err instanceof Error ? err.message : String(err);
  return new ToolError("internal", `Unexpected error (${fallbackContext}): ${message}`);
};
