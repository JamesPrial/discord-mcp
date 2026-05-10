import { Client, Events, GatewayIntentBits, type Guild } from "discord.js";

import { loadConfig } from "../config.js";
import { errors } from "../util/errors.js";
import { getLogger } from "../util/logger.js";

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
    ],
  });

  client.on(Events.Error, (err) => {
    log.error({ err: err.message }, "discord client error");
  });
  client.on(Events.Warn, (msg) => {
    log.warn({ msg }, "discord client warning");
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
};

export const _resetClientForTests = (): void => {
  cached = undefined;
};
