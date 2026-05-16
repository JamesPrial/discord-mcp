import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type Snowflake } from "discord.js";
import { z } from "zod";

import { getClient } from "../../discord/client.js";
import { tryTool } from "../try-tool.js";
import { wrapDiscordError } from "./_discord-helpers.js";

export const registerUserTools = (server: McpServer): void => {
  server.registerTool(
    "discord_get_user",
    {
      title: "Get Discord user",
      description:
        "Fetch a Discord user by snowflake ID. Returns `{ id, username, global_name, bot, created_at }`. Raises `user_not_found` if Discord returns 10013.",
      inputSchema: {
        user_id: z.string().min(1).describe("Discord user ID (snowflake)."),
      },
    },
    async (args) =>
      tryTool("discord_get_user", args, async () => {
        const client = getClient();
        let user;
        try {
          user = await client.users.fetch(args.user_id as Snowflake);
        } catch (err) {
          throw wrapDiscordError(err, `fetch user ${args.user_id}`);
        }
        // `global_name` may be null for older accounts that haven't migrated
        // to Pomelo (Discord's username/display-name split).
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                id: user.id,
                username: user.username,
                global_name: user.globalName,
                bot: user.bot,
                created_at: user.createdAt.toISOString(),
              }),
            },
          ],
        };
      }),
  );
};
