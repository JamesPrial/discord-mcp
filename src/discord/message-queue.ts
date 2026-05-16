/**
 * Bounded FIFO message queue with long-poll semantics.
 *
 * Ported from `claudebot-mcp/internal/queue/queue.go`. When the buffer is full,
 * the OLDEST message is silently dropped (ring-buffer behavior). Pollers block
 * until at least one matching message is available, the timeout elapses, or
 * the abort signal fires.
 *
 * This module is intentionally self-contained — no discord.js imports in the
 * queue itself — so the queue can be unit-tested as a pure data structure. The
 * `toQueuedMessage` helper below does import a discord.js `Message` type but
 * lives here so both the gateway `messageCreate` handler and the
 * `discord_get_messages` tool produce identical shapes.
 *
 * Intentional divergence from the Go `claudebot-mcp` reference: we expose
 * `channelId` only, not `channelName`. The claudebot agent prompts always
 * address channels by snowflake ID, so resolving names server-side adds no
 * value and would require pulling the guild cache into this module. If a
 * future agent ever wants a name, resolve it client-side via
 * `discord_get_channels`.
 */

import type { Message } from "discord.js";

export interface QueuedMessage {
  id: string;
  channelId: string;
  guildId: string | null;
  authorId: string;
  authorUsername: string;
  authorBot: boolean;
  content: string;
  timestamp: string;
}

/**
 * Map a discord.js `Message` to the `QueuedMessage` wire shape.
 *
 * Used in two places: the gateway `messageCreate` handler in `client.ts`
 * (which then `push`es into the queue) and the `discord_get_messages` MCP
 * tool (which returns the shape directly without queueing). Keep these two
 * call sites in sync by always going through this helper.
 */
export const toQueuedMessage = (msg: Message): QueuedMessage => ({
  id: msg.id,
  channelId: msg.channelId,
  guildId: msg.guildId,
  authorId: msg.author.id,
  authorUsername: msg.author.username,
  authorBot: msg.author.bot,
  content: msg.content,
  timestamp: new Date(msg.createdTimestamp).toISOString(),
});

export interface MessageQueueOptions {
  maxSize?: number;
}

export interface PollOptions {
  timeoutMs: number;
  limit: number;
  channelId?: string;
  signal?: AbortSignal;
}

const DEFAULT_MAX_SIZE = 1000;

type Waiter = () => void;

export class MessageQueue {
  private readonly maxSize: number;
  private buf: QueuedMessage[] = [];
  private waiters: Set<Waiter> = new Set();

  constructor(options: MessageQueueOptions = {}) {
    const max = options.maxSize ?? DEFAULT_MAX_SIZE;
    this.maxSize = max > 0 ? max : DEFAULT_MAX_SIZE;
  }

  /** Append a message. Drops the oldest if the buffer is full. Wakes pollers. */
  push(msg: QueuedMessage): void {
    if (this.buf.length >= this.maxSize) {
      this.buf.shift();
    }
    this.buf.push(msg);
    this.notifyAll();
  }

  /** Current number of messages in the queue. */
  size(): number {
    return this.buf.length;
  }

  /** Drop all messages and resolve any waiting pollers. */
  clear(): void {
    this.buf = [];
    this.notifyAll();
  }

  /**
   * Long-poll for up to `limit` messages, optionally filtered by `channelId`.
   *
   * - Returns immediately if matching messages exist or `timeoutMs` is 0.
   * - Otherwise waits up to `timeoutMs` for a `push` to arrive.
   * - If `signal` is aborted, resolves early with an empty array.
   * - Returned messages are removed from the queue; non-matching messages are
   *   left in place when a `channelId` filter is supplied.
   * - Throws `RangeError` if `limit <= 0`.
   */
  async poll(options: PollOptions): Promise<QueuedMessage[]> {
    const { timeoutMs, limit, channelId, signal } = options;

    if (limit <= 0) {
      throw new RangeError("limit must be positive");
    }

    // Fast path: try to satisfy from current contents.
    const immediate = this.drainMatching(channelId, limit);
    if (immediate.length > 0) {
      return immediate;
    }

    if (timeoutMs <= 0) {
      return [];
    }

    if (signal?.aborted) {
      return [];
    }

    return new Promise<QueuedMessage[]>((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      let waiter: Waiter | undefined;
      let onAbort: (() => void) | undefined;

      const cleanup = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        if (waiter !== undefined) {
          this.waiters.delete(waiter);
          waiter = undefined;
        }
        if (signal && onAbort) {
          signal.removeEventListener("abort", onAbort);
          onAbort = undefined;
        }
      };

      const settle = (value: QueuedMessage[]): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };

      waiter = (): void => {
        if (settled) return;
        const msgs = this.drainMatching(channelId, limit);
        if (msgs.length > 0) {
          settle(msgs);
        }
        // Otherwise stay registered and keep waiting.
      };
      this.waiters.add(waiter);

      timer = setTimeout(() => {
        // Final check at timeout in case a push raced with the timer firing.
        const msgs = this.drainMatching(channelId, limit);
        settle(msgs);
      }, timeoutMs);

      if (signal) {
        onAbort = (): void => settle([]);
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  /** Pull up to `limit` messages matching the optional channel filter. */
  private drainMatching(channelId: string | undefined, limit: number): QueuedMessage[] {
    if (this.buf.length === 0) return [];

    if (channelId === undefined) {
      // No filter: take from the head.
      const take = Math.min(limit, this.buf.length);
      return this.buf.splice(0, take);
    }

    const out: QueuedMessage[] = [];
    const kept: QueuedMessage[] = [];
    for (const msg of this.buf) {
      if (out.length < limit && msg.channelId === channelId) {
        out.push(msg);
      } else {
        kept.push(msg);
      }
    }
    if (out.length > 0) {
      this.buf = kept;
    }
    return out;
  }

  private notifyAll(): void {
    if (this.waiters.size === 0) return;
    // Snapshot to avoid mutation during iteration (waiters may remove themselves).
    const snapshot = Array.from(this.waiters);
    for (const w of snapshot) {
      w();
    }
  }
}

let cached: MessageQueue | undefined;

export const getMessageQueue = (): MessageQueue => {
  if (!cached) {
    cached = new MessageQueue();
  }
  return cached;
};

/** Test-only: replace the singleton with a fresh queue. */
export const _resetMessageQueueForTests = (): void => {
  cached = undefined;
};
