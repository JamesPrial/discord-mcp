import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { getGuild } from "../../discord/client.js";
import { listVoiceChannels, resolveUser } from "../../discord/resolve.js";
import { tryTool } from "../try-tool.js";

export const registerHelperTools = (server: McpServer): void => {
  server.registerTool(
    "voice_channel_list",
    {
      title: "List voice channels",
      description:
        "List voice and stage channels in the configured guild with their current speakers.",
      inputSchema: {},
    },
    async (args) =>
      tryTool("voice_channel_list", args, async () => {
        const channels = await listVoiceChannels(getGuild());
        return {
          content: [{ type: "text", text: JSON.stringify(channels, null, 2) }],
        };
      }),
  );

  server.registerTool(
    "user_resolve",
    {
      title: "Resolve user",
      description:
        "Resolve a username, server nickname, or user ID to {id, username, displayName}.",
      inputSchema: {
        name: z
          .string()
          .min(1)
          .describe("User ID (snowflake), username, or server nickname (case-insensitive)."),
      },
    },
    async (args) =>
      tryTool("user_resolve", args, async () => {
        const guild = getGuild();
        const user = await resolveUser(guild, args.name);
        return {
          content: [{ type: "text", text: JSON.stringify(user, null, 2) }],
        };
      }),
  );
};
