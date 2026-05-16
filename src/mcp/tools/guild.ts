import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type Snowflake } from "discord.js";
import { z } from "zod";

import { loadConfig } from "../../config.js";
import { getClient } from "../../discord/client.js";
import { tryTool } from "../try-tool.js";
import { wrapDiscordError } from "./_discord-helpers.js";

export const registerGuildTools = (server: McpServer): void => {
  server.registerTool(
    "discord_get_guild",
    {
      title: "Get Discord guild",
      description:
        "Fetch a Discord guild by ID. Returns `{ id, name, owner_id, member_count, created_at, icon_url }`. `guild_id` defaults to the configured GUILD_ID. Raises `guild_not_found` if Discord returns 10004.",
      inputSchema: {
        guild_id: z
          .string()
          .optional()
          .describe("Guild (server) ID. Defaults to configured GUILD_ID."),
      },
    },
    async (args) =>
      tryTool("discord_get_guild", args, async () => {
        const cfg = loadConfig();
        const guildId = args.guild_id ?? cfg.GUILD_ID;
        const client = getClient();
        let guild;
        try {
          guild = await client.guilds.fetch(guildId as Snowflake);
        } catch (err) {
          throw wrapDiscordError(err, `fetch guild ${guildId}`);
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                id: guild.id,
                name: guild.name,
                owner_id: guild.ownerId,
                member_count: guild.memberCount ?? guild.approximateMemberCount ?? null,
                created_at: guild.createdAt.toISOString(),
                icon_url: guild.iconURL(),
              }),
            },
          ],
        };
      }),
  );
};
