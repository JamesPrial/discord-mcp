import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ChannelType, type GuildBasedChannel } from "discord.js";
import { z } from "zod";

import { loadConfig } from "../../config.js";
import { getClient } from "../../discord/client.js";
import { tryTool } from "../try-tool.js";
import { fetchSendableGuildChannel, wrapDiscordError } from "./_discord-helpers.js";

type ChannelSummary = {
  id: string;
  name: string;
  type: ChannelType;
  parent_id: string | null;
};

/** Channel types we expose to claudebot — text + voice + stage + announcement. */
const INCLUDED_CHANNEL_TYPES = new Set<ChannelType>([
  ChannelType.GuildText,
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
  ChannelType.GuildAnnouncement,
]);

export const registerChannelTools = (server: McpServer): void => {
  server.registerTool(
    "discord_get_channels",
    {
      title: "List Discord guild channels",
      description:
        "List text + voice + stage + announcement channels in a Discord guild. Excludes categories and other non-text-or-voice types. Returns `[{ id, name, type, parent_id }, ...]`. `guild_id` defaults to the configured GUILD_ID.",
      inputSchema: {
        guild_id: z
          .string()
          .optional()
          .describe("Guild (server) ID. Defaults to configured GUILD_ID."),
      },
    },
    async (args) =>
      tryTool("discord_get_channels", args, async () => {
        const cfg = loadConfig();
        const guildId = args.guild_id ?? cfg.GUILD_ID;
        const client = getClient();
        let guild;
        try {
          guild = await client.guilds.fetch(guildId);
        } catch (err) {
          throw wrapDiscordError(err, `fetch guild ${guildId}`);
        }
        // `guild.channels.cache` is the in-memory Collection of GuildBasedChannel.
        // No fetch needed — the gateway populates this on connect, and Discord
        // sends `CHANNEL_*` events to keep it fresh.
        const summaries: ChannelSummary[] = [];
        for (const channel of guild.channels.cache.values() as IterableIterator<GuildBasedChannel>) {
          if (!INCLUDED_CHANNEL_TYPES.has(channel.type)) continue;
          summaries.push({
            id: channel.id,
            name: channel.name,
            type: channel.type,
            parent_id: channel.parentId,
          });
        }
        return {
          content: [{ type: "text", text: JSON.stringify(summaries, null, 2) }],
        };
      }),
  );

  server.registerTool(
    "discord_typing",
    {
      title: "Send Discord typing indicator",
      description:
        "Send a typing indicator to a Discord guild channel. The indicator auto-clears after ~10s or when the bot sends a message.",
      inputSchema: {
        channel: z.string().min(1).describe("Channel ID (snowflake)."),
      },
    },
    async (args) =>
      tryTool("discord_typing", args, async () => {
        const channel = await fetchSendableGuildChannel(args.channel);
        try {
          await channel.sendTyping();
        } catch (err) {
          throw wrapDiscordError(err, `send typing in ${args.channel}`);
        }
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
        };
      }),
  );
};
