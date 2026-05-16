import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type Message, type Snowflake } from "discord.js";
import { z } from "zod";

import { getClient } from "../../discord/client.js";
import { ToolError } from "../../util/errors.js";
import { tryTool } from "../try-tool.js";
import { fetchTextChannel, wrapDiscordError } from "./_discord-helpers.js";

/**
 * Discord stores reactions keyed by `emoji.id ?? emoji.name`. For unicode
 * emoji the input ("👍") is the key directly; for custom emoji the agent
 * supplies "name:id" — we must look up by id, not name.
 */
const reactionCacheKey = (emoji: string): string => {
  // Custom-emoji form is "name:id"; some agents may include angle brackets
  // ("<:name:id>" or "<a:name:id>" for animated). Strip angle brackets and
  // animated prefix, then split.
  const stripped = emoji.replace(/^<a?:/, "").replace(/>$/, "");
  const colonIdx = stripped.indexOf(":");
  if (colonIdx === -1) {
    // Plain unicode emoji.
    return stripped;
  }
  // "name:id" — return the id portion.
  return stripped.slice(colonIdx + 1);
};

export const registerReactionTools = (server: McpServer): void => {
  server.registerTool(
    "discord_add_reaction",
    {
      title: "Add Discord reaction",
      description:
        "Add a reaction emoji to a Discord message. `emoji` is either a unicode emoji like '👍' or the custom-emoji form 'name:id'.",
      inputSchema: {
        channel: z.string().min(1).describe("Channel ID (snowflake)."),
        message_id: z.string().min(1).describe("Message ID (snowflake) to react to."),
        emoji: z
          .string()
          .min(1)
          .describe("Unicode emoji (e.g. '👍') or custom-emoji form 'name:id'."),
      },
    },
    async (args) =>
      tryTool("discord_add_reaction", args, async () => {
        const channel = await fetchTextChannel(args.channel);
        let message: Message;
        try {
          message = await channel.messages.fetch(args.message_id as Snowflake);
        } catch (err) {
          throw wrapDiscordError(err, `fetch message ${args.message_id}`);
        }
        try {
          await message.react(args.emoji);
        } catch (err) {
          throw wrapDiscordError(err, `add reaction to ${args.message_id}`);
        }
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
        };
      }),
  );

  server.registerTool(
    "discord_remove_reaction",
    {
      title: "Remove Discord reaction",
      description:
        "Remove the bot's own reaction emoji from a Discord message. Only removes the bot's reaction, not other users'. `emoji` is either a unicode emoji like '👍' or the custom-emoji form 'name:id'.",
      inputSchema: {
        channel: z.string().min(1).describe("Channel ID (snowflake)."),
        message_id: z.string().min(1).describe("Message ID (snowflake)."),
        emoji: z
          .string()
          .min(1)
          .describe("Unicode emoji (e.g. '👍') or custom-emoji form 'name:id'."),
      },
    },
    async (args) =>
      tryTool("discord_remove_reaction", args, async () => {
        const client = getClient();
        const botId = client.user?.id;
        if (!botId) {
          throw new ToolError("internal", "Discord client has no user id yet.");
        }
        const channel = await fetchTextChannel(args.channel);
        let message: Message;
        try {
          message = await channel.messages.fetch(args.message_id as Snowflake);
        } catch (err) {
          throw wrapDiscordError(err, `fetch message ${args.message_id}`);
        }
        const key = reactionCacheKey(args.emoji);
        const reaction = message.reactions.cache.get(key);
        if (!reaction) {
          throw new ToolError(
            "reaction_not_found",
            `No reaction ${args.emoji} on message ${args.message_id}.`,
            { messageId: args.message_id, emoji: args.emoji },
          );
        }
        try {
          await reaction.users.remove(botId as Snowflake);
        } catch (err) {
          throw wrapDiscordError(err, `remove reaction from ${args.message_id}`);
        }
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
        };
      }),
  );
};
