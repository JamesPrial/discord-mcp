import { Client, Events, GatewayIntentBits, type Guild, type Message } from "discord.js";

import { loadConfig } from "../config.js";
import { errors } from "../util/errors.js";
import { getLogger } from "../util/logger.js";
import { getMessageQueue, toQueuedMessage, _resetMessageQueueForTests } from "./message-queue.js";

const READY_TIMEOUT_MS = 30_000;

let cached: Client | undefined;

export const connectClient = async (): Promise<Client> => {
  if (cached) return cached;
  const cfg = loadConfig();
  const log = getLogger();

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildMessageReactions,
    ],
  });

  client.on(Events.Error, (err) => {
    log.error({ err: err.message }, "discord client error");
  });
  client.on(Events.Warn, (msg) => {
    log.warn({ msg }, "discord client warning");
  });

  const queue = getMessageQueue();
  client.on(Events.MessageCreate, (msg: Message) => {
    // Skip our own messages to avoid feedback loops.
    if (client.user && msg.author.id === client.user.id) return;
    queue.push(toQueuedMessage(msg));
  });

  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(errors.internal(`Discord client did not become ready within ${READY_TIMEOUT_MS}ms`));
    }, READY_TIMEOUT_MS);
    client.once(Events.ClientReady, (c) => {
      clearTimeout(timer);
      log.info({ user: c.user.tag, guilds: c.guilds.cache.size }, "discord ready");
      resolve();
    });
  });

  await client.login(cfg.DISCORD_TOKEN);
  await ready;

  const guild = client.guilds.cache.get(cfg.GUILD_ID);
  if (!guild) {
    throw errors.internal(
      `Bot is not in GUILD_ID ${cfg.GUILD_ID}. Invite the bot to the guild first.`,
    );
  }

  await guild.members.fetch();
  log.info({ members: guild.members.cache.size, channels: guild.channels.cache.size }, "guild loaded");

  cached = client;
  return cached;
};

export const getClient = (): Client => {
  if (!cached) {
    throw errors.internal("Discord client not initialized. Call connectClient() during bootstrap.");
  }
  return cached;
};

export const getGuild = (): Guild => {
  const cfg = loadConfig();
  const guild = getClient().guilds.cache.get(cfg.GUILD_ID);
  if (!guild) throw errors.internal("Configured guild is no longer in cache");
  return guild;
};

export const disconnectClient = async (): Promise<void> => {
  if (!cached) return;
  await cached.destroy();
  cached = undefined;
  getMessageQueue().clear();
};

export const _resetClientForTests = (): void => {
  cached = undefined;
  _resetMessageQueueForTests();
};

/**
 * Test-only: inject a fake Client so tool handlers that depend on
 * `getClient()` can be unit-tested without a real Discord gateway connection.
 * Pass `undefined` to revert to "not initialized".
 */
export const _setClientForTests = (fake: Client | undefined): void => {
  cached = fake;
};
