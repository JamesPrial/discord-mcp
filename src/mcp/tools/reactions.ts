import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Routes, type Message, type Snowflake } from "discord.js";
import { z } from "zod";

import { getClient } from "../../discord/client.js";
import { ToolError } from "../../util/errors.js";
import { tryTool } from "../try-tool.js";
import { fetchTextChannel, wrapDiscordError } from "./_discord-helpers.js";

/**
 * Normalize the agent-supplied emoji into the form Discord's REST API expects
 * in the `{emoji}` path segment for reaction routes:
 *   - unicode emoji ("👍")            -> "👍"           (the codepoint itself)
 *   - custom emoji  ("name:id")       -> "name:id"
 *   - "<:name:id>" / "<a:name:id>"    -> "name:id"
 *
 * The returned value is NOT URL-encoded — call `encodeURIComponent` on it
 * before substituting into the route. (Routes helpers in discord-api-types
 * explicitly document that the caller must URL-encode the emoji segment.)
 */
const normalizeEmojiForRest = (emoji: string): string =>
  emoji.replace(/^<a?:/, "").replace(/>$/, "");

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
        if (!client.user?.id) {
          throw new ToolError("internal", "Discord client has no user id yet.");
        }
        // Verify the channel exists / is text-based for a clean error before
        // we touch REST. We don't actually need the message body to remove
        // the bot's own reaction (the REST endpoint addresses it by emoji),
        // but we still fetch the message so a deleted/unknown message
        // surfaces as `message_not_found` rather than `reaction_not_found`.
        const channel = await fetchTextChannel(args.channel);
        let message: Message;
        try {
          message = await channel.messages.fetch(args.message_id as Snowflake);
        } catch (err) {
          throw wrapDiscordError(err, `fetch message ${args.message_id}`);
        }
        // Bypass `message.reactions.cache` entirely — it's lazily populated
        // from live MESSAGE_REACTION_ADD gateway events, so freshly-fetched
        // messages have an empty cache even when reactions exist on
        // Discord's servers. Hit the REST endpoint directly:
        //   DELETE /channels/{c}/messages/{m}/reactions/{emoji}/@me
        // Discord responds with 10014 (Unknown Emoji) if the bot never
        // reacted; `wrapDiscordError` maps that to `reaction_not_found`.
        const encodedEmoji = encodeURIComponent(normalizeEmojiForRest(args.emoji));
        try {
          await client.rest.delete(
            Routes.channelMessageOwnReaction(
              channel.id as Snowflake,
              message.id as Snowflake,
              encodedEmoji,
            ),
          );
        } catch (err) {
          throw wrapDiscordError(err, `remove reaction from ${args.message_id}`);
        }
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
        };
      }),
  );
};
