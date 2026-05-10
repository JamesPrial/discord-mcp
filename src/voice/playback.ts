import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  createAudioPlayer,
  createAudioResource,
  type AudioPlayer,
} from "@discordjs/voice";
import { existsSync } from "node:fs";
import path from "node:path";

import { loadConfig } from "../config.js";
import { errors } from "../util/errors.js";
import { getLogger } from "../util/logger.js";
import { onLeave, requireConnected } from "./connection.js";

export type PlaybackItem = {
  id: string;
  source: string;
  label: string | null;
  enqueuedAt: number;
  startedAt: number | null;
};

export type PlaybackItemView = {
  id: string;
  source: string;
  label: string | null;
  enqueuedAt: string;
  startedAt: string | null;
};

export type PlaybackStatus = {
  current: PlaybackItemView | null;
  queue: PlaybackItemView[];
};

const view = (item: PlaybackItem): PlaybackItemView => ({
  id: item.id,
  source: item.source,
  label: item.label,
  enqueuedAt: new Date(item.enqueuedAt).toISOString(),
  startedAt: item.startedAt !== null ? new Date(item.startedAt).toISOString() : null,
});

/**
 * Framework-agnostic FIFO queue. The `play` callback is invoked synchronously
 * when an item should start; the caller is responsible for telling the engine
 * when that item is done via `onFinished()` or `onError()`.
 */
export class PlaybackEngine {
  private currentItem: PlaybackItem | null = null;
  private readonly q: PlaybackItem[] = [];

  constructor(private readonly play: (item: PlaybackItem) => void) {}

  enqueue(item: PlaybackItem): { started: boolean; position: number; queueLength: number } {
    this.q.push(item);
    if (this.currentItem === null) {
      this.advance();
      return { started: true, position: 0, queueLength: this.q.length };
    }
    return { started: false, position: this.q.length, queueLength: this.q.length };
  }

  /** Item finished naturally — advance to next. */
  onFinished(): void {
    this.currentItem = null;
    this.advance();
  }

  /** Item errored — advance to next (the engine swallows the error). */
  onError(): void {
    this.currentItem = null;
    this.advance();
  }

  /** Clear queue + current. Returns the total count cleared. */
  stopAll(): number {
    const cleared = this.q.length + (this.currentItem ? 1 : 0);
    this.q.length = 0;
    this.currentItem = null;
    return cleared;
  }

  /** Stop the current item and start the next. Returns the skipped item (null if nothing was playing). */
  skip(): PlaybackItem | null {
    const skipped = this.currentItem;
    this.currentItem = null;
    this.advance();
    return skipped;
  }

  current(): PlaybackItem | null {
    return this.currentItem;
  }

  queueSnapshot(): PlaybackItem[] {
    return [...this.q];
  }

  private advance(): void {
    const next = this.q.shift();
    if (!next) {
      this.currentItem = null;
      return;
    }
    next.startedAt = Date.now();
    this.currentItem = next;
    try {
      this.play(next);
    } catch {
      this.advance();
    }
  }
}

type Active = {
  channelId: string;
  player: AudioPlayer;
  engine: PlaybackEngine;
};

let active: Active | undefined;
let leaveHookInstalled = false;

let idCounter = 0;
const nextId = (): string => `pb-${Date.now().toString(36)}-${(++idCounter).toString(36)}`;

const ensureForCurrentConnection = (): Active => {
  const conn = requireConnected();
  if (!leaveHookInstalled) {
    onLeave(teardown);
    leaveHookInstalled = true;
  }
  if (active && active.channelId !== conn.channel.id) {
    teardown();
  }
  if (!active) {
    const player = createAudioPlayer({
      behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
    });
    conn.connection.subscribe(player);
    const engine = new PlaybackEngine((item) => {
      try {
        const resource = createAudioResource(item.source, { inputType: StreamType.Arbitrary });
        player.play(resource);
      } catch (err) {
        getLogger().error(
          { err: err instanceof Error ? err.message : String(err), source: item.source },
          "createAudioResource failed",
        );
        throw err;
      }
    });
    player.on(AudioPlayerStatus.Idle, () => engine.onFinished());
    player.on("error", (err) => {
      getLogger().error(
        { err: err.message, source: engine.current()?.source },
        "audio player error",
      );
      engine.onError();
    });
    active = { channelId: conn.channel.id, player, engine };
  }
  return active;
};

const teardown = (): void => {
  if (!active) return;
  try {
    active.player.stop(true);
  } catch {
    // ignore
  }
  active.player.removeAllListeners();
  active = undefined;
};

const validateSource = (source: string): void => {
  if (/^https?:\/\//i.test(source)) return;
  if (/^[a-z][a-z0-9+\-.]*:\/\//i.test(source)) {
    throw errors.fileNotAllowed(source, loadConfig().PLAYBACK_FILE_ALLOW_DIR ?? "<unset>");
  }
  const cfg = loadConfig();
  const absSource = path.resolve(source);
  if (cfg.PLAYBACK_FILE_ALLOW_DIR) {
    const absAllow = path.resolve(cfg.PLAYBACK_FILE_ALLOW_DIR);
    const inside = absSource === absAllow || absSource.startsWith(absAllow + path.sep);
    if (!inside) throw errors.fileNotAllowed(source, cfg.PLAYBACK_FILE_ALLOW_DIR);
  }
  if (!existsSync(absSource)) {
    throw errors.ffmpegFailed(`file not found: ${source}`);
  }
};

export type EnqueueResult = {
  started: boolean;
  position: number;
  queueLength: number;
  current: PlaybackItemView;
};

export const playSource = (source: string, label?: string): EnqueueResult => {
  validateSource(source);
  const a = ensureForCurrentConnection();
  const item: PlaybackItem = {
    id: nextId(),
    source,
    label: label ?? null,
    enqueuedAt: Date.now(),
    startedAt: null,
  };
  const r = a.engine.enqueue(item);
  const playing = a.engine.current();
  if (!playing) throw errors.internal("playback engine in inconsistent state");
  return { started: r.started, position: r.position, queueLength: r.queueLength, current: view(playing) };
};

export const stopPlayback = (): { stopped: boolean; cleared: number } => {
  if (!active) return { stopped: false, cleared: 0 };
  const cleared = active.engine.stopAll();
  try {
    active.player.stop(true);
  } catch {
    // ignore
  }
  return { stopped: cleared > 0, cleared };
};

export const skipCurrent = (): { skipped: PlaybackItemView | null; next: PlaybackItemView | null } => {
  if (!active) return { skipped: null, next: null };
  const skipped = active.engine.current();
  try {
    active.player.stop(true);
  } catch {
    // ignore
  }
  // player.stop fires Idle which calls engine.onFinished → advance to next
  const next = active.engine.current();
  return {
    skipped: skipped ? view(skipped) : null,
    next: next && next !== skipped ? view(next) : null,
  };
};

export const getPlaybackStatus = (): PlaybackStatus => {
  if (!active) return { current: null, queue: [] };
  const cur = active.engine.current();
  return {
    current: cur ? view(cur) : null,
    queue: active.engine.queueSnapshot().map(view),
  };
};

/** Test-only. */
export const _resetForTests = (): void => teardown();
