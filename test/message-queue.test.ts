import { describe, expect, it } from "vitest";

import {
  MessageQueue,
  type QueuedMessage,
} from "../src/discord/message-queue.js";

const makeMsg = (overrides: Partial<QueuedMessage> = {}): QueuedMessage => ({
  id: overrides.id ?? "1",
  channelId: overrides.channelId ?? "chanA",
  guildId: overrides.guildId ?? "guild1",
  authorId: overrides.authorId ?? "user1",
  authorUsername: overrides.authorUsername ?? "alice",
  authorBot: overrides.authorBot ?? false,
  content: overrides.content ?? "hello",
  timestamp: overrides.timestamp ?? new Date().toISOString(),
});

describe("MessageQueue", () => {
  it("push then poll returns the message and queue becomes empty", async () => {
    const q = new MessageQueue();
    const msg = makeMsg({ id: "m1" });
    q.push(msg);

    const got = await q.poll({ timeoutMs: 0, limit: 10 });
    expect(got).toEqual([msg]);
    expect(q.size()).toBe(0);
  });

  it("poll with timeoutMs: 0 on empty queue returns [] immediately", async () => {
    const q = new MessageQueue();
    const start = Date.now();
    const got = await q.poll({ timeoutMs: 0, limit: 10 });
    expect(got).toEqual([]);
    expect(Date.now() - start).toBeLessThan(50);
  });

  it("poll blocks until a push arrives within timeout", async () => {
    const q = new MessageQueue();
    const msg = makeMsg({ id: "m2" });
    const pending = q.poll({ timeoutMs: 1000, limit: 10 });
    setTimeout(() => q.push(msg), 20);
    const got = await pending;
    expect(got).toEqual([msg]);
  });

  it("poll returns empty array if timeout elapses with no matching message", async () => {
    const q = new MessageQueue();
    const got = await q.poll({ timeoutMs: 30, limit: 10 });
    expect(got).toEqual([]);
  });

  it("channel filter: push to A and B, poll for A returns only A", async () => {
    const q = new MessageQueue();
    const a = makeMsg({ id: "a", channelId: "chanA" });
    const b = makeMsg({ id: "b", channelId: "chanB" });
    q.push(a);
    q.push(b);

    const got = await q.poll({ timeoutMs: 0, limit: 10, channelId: "chanA" });
    expect(got).toEqual([a]);
    // The non-matching message should remain.
    expect(q.size()).toBe(1);
  });

  it("channel filter: poll waits for matching channel even when other-channel messages arrive", async () => {
    const q = new MessageQueue();
    const wanted = makeMsg({ id: "want", channelId: "target" });
    const other = makeMsg({ id: "other", channelId: "noise" });

    const pending = q.poll({ timeoutMs: 1000, limit: 10, channelId: "target" });
    setTimeout(() => q.push(other), 10);
    setTimeout(() => q.push(wanted), 30);

    const got = await pending;
    expect(got).toEqual([wanted]);
    // The non-matching message should still be in queue.
    expect(q.size()).toBe(1);
  });

  it("limit caps the returned slice; remaining messages stay in queue", async () => {
    const q = new MessageQueue();
    const msgs = [1, 2, 3, 4, 5].map((i) => makeMsg({ id: `m${i}` }));
    for (const m of msgs) q.push(m);

    const got = await q.poll({ timeoutMs: 0, limit: 2 });
    expect(got.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(q.size()).toBe(3);
  });

  it("ring-buffer eviction: with maxSize: 3, push 5 messages → only last 3 remain", async () => {
    const q = new MessageQueue({ maxSize: 3 });
    for (const i of [1, 2, 3, 4, 5]) {
      q.push(makeMsg({ id: `m${i}` }));
    }
    expect(q.size()).toBe(3);
    const got = await q.poll({ timeoutMs: 0, limit: 10 });
    expect(got.map((m) => m.id)).toEqual(["m3", "m4", "m5"]);
  });

  it("AbortSignal aborts an in-flight poll early with []", async () => {
    const q = new MessageQueue();
    const ctrl = new AbortController();
    const pending = q.poll({ timeoutMs: 5000, limit: 10, signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 10);
    const start = Date.now();
    const got = await pending;
    expect(got).toEqual([]);
    expect(Date.now() - start).toBeLessThan(500);
  });

  it("AbortSignal already aborted returns [] without waiting", async () => {
    const q = new MessageQueue();
    const ctrl = new AbortController();
    ctrl.abort();
    const start = Date.now();
    const got = await q.poll({ timeoutMs: 5000, limit: 10, signal: ctrl.signal });
    expect(got).toEqual([]);
    expect(Date.now() - start).toBeLessThan(50);
  });

  it("throws RangeError when limit <= 0", async () => {
    const q = new MessageQueue();
    await expect(q.poll({ timeoutMs: 0, limit: 0 })).rejects.toBeInstanceOf(RangeError);
    await expect(q.poll({ timeoutMs: 0, limit: -1 })).rejects.toBeInstanceOf(RangeError);
  });

  it("clear() empties the queue", () => {
    const q = new MessageQueue();
    q.push(makeMsg({ id: "a" }));
    q.push(makeMsg({ id: "b" }));
    expect(q.size()).toBe(2);
    q.clear();
    expect(q.size()).toBe(0);
  });

  it("empty string channelId is a literal filter, not 'no filter'", async () => {
    const q = new MessageQueue();
    q.push(makeMsg({ id: "a", channelId: "chanA" }));
    const got = await q.poll({ timeoutMs: 0, limit: 10, channelId: "" });
    expect(got).toEqual([]);
    expect(q.size()).toBe(1);
  });

  it("two waiters, one push: both wake and re-check; one takes the message", async () => {
    const q = new MessageQueue();
    const msg = makeMsg({ id: "shared" });

    const p1 = q.poll({ timeoutMs: 200, limit: 10 });
    const p2 = q.poll({ timeoutMs: 200, limit: 10 });

    setTimeout(() => q.push(msg), 10);

    const [r1, r2] = await Promise.all([p1, p2]);
    const total = r1.length + r2.length;
    // The single pushed message can only be delivered once.
    expect(total).toBe(1);
    // Exactly one waiter got the message; the other timed out with [].
    expect(r1.length === 1 ? r2 : r1).toEqual([]);
    expect(q.size()).toBe(0);
  });
});
