import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type Message, type Snowflake } from "discord.js";
import { z } from "zod";

import { getClient } from "../../discord/client.js";
import {
  getMessageQueue,
  toQueuedMessage,
  type QueuedMessage,
} from "../../discord/message-queue.js";
import { ToolError } from "../../util/errors.js";
import { tryTool } from "../try-tool.js";
import { fetchSendableGuildChannel, wrapDiscordError } from "./_discord-helpers.js";

const MAX_CONTENT_LENGTH = 2000;
const MAX_TIMEOUT_SECONDS = 300;
const DEFAULT_TIMEOUT_SECONDS = 30;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export const registerMessageTools = (server: McpServer): void => {
  server.registerTool(
    "discord_poll_messages",
    {
      title: "Poll Discord messages",
      description:
        "Long-poll the in-memory message queue for incoming Discord messages. Returns matching messages and removes them from the queue. Blocks up to timeout_seconds (max 300, default 30) for at least one message to arrive; returns [] on timeout.",
      inputSchema: {
        timeout_seconds: z
          .number()
          .int()
          .min(0)
          .max(MAX_TIMEOUT_SECONDS)
          .optional()
          .describe(
            `Seconds to wait for messages. Default ${DEFAULT_TIMEOUT_SECONDS}, max ${MAX_TIMEOUT_SECONDS}.`,
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_LIMIT)
          .optional()
          .describe(`Maximum number of messages to return. Default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}.`),
        channel: z
          .string()
          .optional()
          .describe("Channel ID to filter messages (optional). Non-matching messages stay queued."),
      },
    },
    async (args) =>
      tryTool("discord_poll_messages", args, async () => {
        const timeoutSec = args.timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS;
        const limit = args.limit ?? DEFAULT_LIMIT;
        const channelId = args.channel;

        const msgs = await getMessageQueue().poll({
          timeoutMs: timeoutSec * 1000,
          limit,
          channelId,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(msgs, null, 2) }],
        };
      }),
  );

  server.registerTool(
    "discord_send_message",
    {
      title: "Send Discord message",
      description:
        "Send a text message to a Discord guild channel by channel ID. Optionally reply to an existing message by ID. Content is hard-capped at 2000 characters (Discord limit); longer payloads return an error rather than truncating or chunking.",
      inputSchema: {
        channel: z.string().min(1).describe("Channel ID (snowflake) to send to."),
        content: z
          .string()
          .min(1)
          .max(MAX_CONTENT_LENGTH)
          .describe(`Message content. Max ${MAX_CONTENT_LENGTH} characters.`),
        reply_to: z
          .string()
          .optional()
          .describe("Message ID (snowflake) to reply to (optional)."),
      },
    },
    async (args) =>
      tryTool("discord_send_message", args, async () => {
        if (args.content.length > MAX_CONTENT_LENGTH) {
          throw new ToolError(
            "invalid_input",
            `content exceeds Discord's ${MAX_CONTENT_LENGTH}-char limit (got ${args.content.length}).`,
            { length: args.content.length, max: MAX_CONTENT_LENGTH },
          );
        }
        const channel = await fetchSendableGuildChannel(args.channel);
        try {
          const sent: Message = args.reply_to
            ? await channel.send({
                content: args.content,
                reply: {
                  messageReference: args.reply_to as Snowflake,
                  failIfNotExists: false,
                },
              })
            : await channel.send({ content: args.content });
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ ok: true, message_id: sent.id }),
              },
            ],
          };
        } catch (err) {
          throw wrapDiscordError(err, `send to ${args.channel}`);
        }
      }),
  );

  server.registerTool(
    "discord_get_messages",
    {
      title: "Get Discord messages",
      description:
        "Fetch recent messages from a Discord guild channel by channel ID. Returns up to `limit` messages (default 50, max 100) in QueuedMessage shape. Does NOT push into the long-poll queue. Use `before` for pagination.",
      inputSchema: {
        channel: z.string().min(1).describe("Channel ID (snowflake) to fetch from."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_LIMIT)
          .optional()
          .describe(`Number of messages to retrieve. Default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}.`),
        before: z
          .string()
          .optional()
          .describe("Message ID for pagination — return messages older than this ID."),
      },
    },
    async (args) =>
      tryTool("discord_get_messages", args, async () => {
        const limit = args.limit ?? DEFAULT_LIMIT;
        const channel = await fetchSendableGuildChannel(args.channel);
        try {
          const fetched = await channel.messages.fetch({
            limit,
            ...(args.before ? { before: args.before as Snowflake } : {}),
          });
          // `.fetch()` returns a Collection keyed by message ID. Newest-first
          // is the Discord API default; we preserve that ordering on the wire.
          const summaries: QueuedMessage[] = Array.from(fetched.values()).map(toQueuedMessage);
          return {
            content: [{ type: "text", text: JSON.stringify(summaries, null, 2) }],
          };
        } catch (err) {
          throw wrapDiscordError(err, `fetch from ${args.channel}`);
        }
      }),
  );

  server.registerTool(
    "discord_edit_message",
    {
      title: "Edit Discord message",
      description:
        "Edit a message previously sent by this bot. Discord rejects edits to other users' messages; this tool checks authorship up front and fails fast with `not_message_author`.",
      inputSchema: {
        channel: z.string().min(1).describe("Channel ID (snowflake)."),
        message_id: z.string().min(1).describe("Message ID (snowflake) to edit."),
        content: z
          .string()
          .min(1)
          .max(MAX_CONTENT_LENGTH)
          .describe(`New message content. Max ${MAX_CONTENT_LENGTH} characters.`),
      },
    },
    async (args) =>
      tryTool("discord_edit_message", args, async () => {
        if (args.content.length > MAX_CONTENT_LENGTH) {
          throw new ToolError(
            "invalid_input",
            `content exceeds Discord's ${MAX_CONTENT_LENGTH}-char limit (got ${args.content.length}).`,
            { length: args.content.length, max: MAX_CONTENT_LENGTH },
          );
        }
        const channel = await fetchSendableGuildChannel(args.channel);
        const client = getClient();
        let message: Message;
        try {
          message = await channel.messages.fetch(args.message_id as Snowflake);
        } catch (err) {
          throw wrapDiscordError(err, `fetch message ${args.message_id}`);
        }
        if (message.author.id !== client.user?.id) {
          throw new ToolError(
            "not_message_author",
            `Cannot edit message ${args.message_id}: authored by ${message.author.id}, not the bot.`,
            { authorId: message.author.id, botId: client.user?.id ?? null },
          );
        }
        try {
          await message.edit(args.content);
        } catch (err) {
          throw wrapDiscordError(err, `edit message ${args.message_id}`);
        }
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
        };
      }),
  );

  server.registerTool(
    "discord_delete_message",
    {
      title: "Delete Discord message",
      description:
        "DESTRUCTIVE: permanently delete a Discord message. Requires `confirm: true` to execute — any other value (including omitted) returns `confirmation_required`. The bot must have Manage Messages permission to delete messages it did not author.",
      inputSchema: {
        channel: z.string().min(1).describe("Channel ID (snowflake)."),
        message_id: z.string().min(1).describe("Message ID (snowflake) to delete."),
        confirm: z
          .boolean()
          .describe("Must be literally `true` to proceed. Any other value rejects the call."),
      },
    },
    async (args) =>
      tryTool("discord_delete_message", args, async () => {
        if (args.confirm !== true) {
          throw new ToolError(
            "confirmation_required",
            "confirm must be true to delete a message",
            { messageId: args.message_id, channelId: args.channel },
          );
        }
        const channel = await fetchSendableGuildChannel(args.channel);
        let message: Message;
        try {
          message = await channel.messages.fetch(args.message_id as Snowflake);
        } catch (err) {
          throw wrapDiscordError(err, `fetch message ${args.message_id}`);
        }
        try {
          await message.delete();
        } catch (err) {
          throw wrapDiscordError(err, `delete message ${args.message_id}`);
        }
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
        };
      }),
  );
};
