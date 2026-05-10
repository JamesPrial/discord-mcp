import {
  VoiceConnectionStatus,
  entersState,
  joinVoiceChannel,
  type VoiceConnection,
} from "@discordjs/voice";

import { getGuild } from "../discord/client.js";
import type { ResolvedChannel } from "../discord/resolve.js";
import { errors } from "../util/errors.js";
import { getLogger } from "../util/logger.js";

const READY_TIMEOUT_MS = 30_000;
const DAVE_WAIT_MS = 5_000;
const DISCONNECT_GRACE_MS = 5_000;

export type ActiveConnection = {
  connection: VoiceConnection;
  channel: ResolvedChannel;
  joinedAt: number;
};

export type DaveSnapshot = {
  active: boolean;
  privacyCode: string | null;
};

let current: ActiveConnection | undefined;

const leaveHooks = new Set<() => void>();

/** Register a callback to run when the active voice connection is torn down. */
export const onLeave = (fn: () => void): (() => void) => {
  leaveHooks.add(fn);
  return () => leaveHooks.delete(fn);
};

const waitForDave = (connection: VoiceConnection, timeoutMs: number): Promise<void> =>
  new Promise((resolve) => {
    if (connection.voicePrivacyCode) {
      resolve();
      return;
    }
    const onTransitioned = (): void => {
      if (connection.voicePrivacyCode) {
        cleanup();
        resolve();
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, timeoutMs);
    const cleanup = (): void => {
      clearTimeout(timer);
      connection.off("transitioned", onTransitioned);
    };
    connection.on("transitioned", onTransitioned);
  });

const wireListeners = (connection: VoiceConnection): void => {
  const log = getLogger();

  connection.on("error", (err) => {
    log.error({ err: err.message }, "voice connection error");
  });

  connection.on(VoiceConnectionStatus.Disconnected, () => {
    log.warn("voice connection disconnected, awaiting recovery");
    Promise.race([
      entersState(connection, VoiceConnectionStatus.Signalling, DISCONNECT_GRACE_MS),
      entersState(connection, VoiceConnectionStatus.Connecting, DISCONNECT_GRACE_MS),
    ])
      .then(() => {
        log.info("voice connection recovering");
      })
      .catch(() => {
        log.warn("voice connection lost — destroying");
        if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
          connection.destroy();
        }
        if (current?.connection === connection) current = undefined;
      });
  });

  connection.on("transitioned", (transitionId) => {
    log.info({ transitionId, privacyCode: connection.voicePrivacyCode }, "dave transitioned");
  });
};

/** Join `channel`. Disconnects any active VC first. Returns a snapshot of DAVE state. */
export const joinChannel = async (channel: ResolvedChannel): Promise<DaveSnapshot> => {
  if (current) leaveChannel();

  const guild = getGuild();
  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: false,
    daveEncryption: true,
  });

  wireListeners(connection);

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, READY_TIMEOUT_MS);
  } catch (err) {
    connection.destroy();
    throw errors.internal(
      `voice connection did not become ready: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  await waitForDave(connection, DAVE_WAIT_MS);

  current = { connection, channel, joinedAt: Date.now() };

  return snapshotDave(connection);
};

export const leaveChannel = (): void => {
  if (!current) return;
  const { connection } = current;
  current = undefined;
  for (const fn of leaveHooks) {
    try {
      fn();
    } catch (err) {
      getLogger().warn(
        { err: err instanceof Error ? err.message : String(err) },
        "leave hook failed",
      );
    }
  }
  if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
    connection.destroy();
  }
};

export const requireConnected = (): ActiveConnection => {
  if (!current) throw errors.notConnected();
  return current;
};

export const getActiveConnection = (): ActiveConnection | undefined => current;

export const snapshotDave = (connection: VoiceConnection): DaveSnapshot => ({
  active: typeof connection.voicePrivacyCode === "string",
  privacyCode: connection.voicePrivacyCode ?? null,
});

export type StatusSnapshot = {
  channel: ResolvedChannel;
  state: VoiceConnectionStatus;
  joinedAt: string;
  dave: DaveSnapshot;
  ping: { ws: number | undefined; udp: number | undefined };
};

export const getStatus = (): StatusSnapshot | null => {
  if (!current) return null;
  const { connection, channel, joinedAt } = current;
  return {
    channel,
    state: connection.state.status,
    joinedAt: new Date(joinedAt).toISOString(),
    dave: snapshotDave(connection),
    ping: connection.ping,
  };
};

/** Test-only. */
export const _resetForTests = (): void => {
  current = undefined;
};
