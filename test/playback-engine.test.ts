import { describe, expect, it, vi } from "vitest";

import { PlaybackEngine, type PlaybackItem } from "../src/voice/playback.js";

const makeItem = (id: string, source: string): PlaybackItem => ({
  id,
  source,
  label: null,
  enqueuedAt: Date.now(),
  startedAt: null,
});

describe("PlaybackEngine", () => {
  it("plays the first enqueued item immediately and reports started=true", () => {
    const play = vi.fn();
    const engine = new PlaybackEngine(play);
    const item = makeItem("a", "one.mp3");

    const result = engine.enqueue(item);

    expect(result).toEqual({ started: true, position: 0, queueLength: 0 });
    expect(play).toHaveBeenCalledOnce();
    expect(play.mock.calls[0]?.[0]).toBe(item);
    expect(engine.current()).toBe(item);
  });

  it("queues subsequent items behind the playing one", () => {
    const play = vi.fn();
    const engine = new PlaybackEngine(play);
    engine.enqueue(makeItem("a", "one.mp3"));
    const r2 = engine.enqueue(makeItem("b", "two.mp3"));
    const r3 = engine.enqueue(makeItem("c", "three.mp3"));

    expect(r2.started).toBe(false);
    expect(r3.started).toBe(false);
    expect(play).toHaveBeenCalledOnce();
    expect(engine.queueSnapshot().map((i) => i.id)).toEqual(["b", "c"]);
  });

  it("advances to the next item on onFinished()", () => {
    const play = vi.fn();
    const engine = new PlaybackEngine(play);
    const a = makeItem("a", "one.mp3");
    const b = makeItem("b", "two.mp3");
    engine.enqueue(a);
    engine.enqueue(b);

    engine.onFinished();

    expect(play).toHaveBeenCalledTimes(2);
    expect(play.mock.calls[1]?.[0]).toBe(b);
    expect(engine.current()).toBe(b);
    expect(engine.queueSnapshot()).toEqual([]);
  });

  it("clears current and queue idle after final item finishes", () => {
    const play = vi.fn();
    const engine = new PlaybackEngine(play);
    engine.enqueue(makeItem("a", "one.mp3"));
    engine.onFinished();
    expect(engine.current()).toBeNull();
  });

  it("advances on onError() (treats errors as 'done')", () => {
    const play = vi.fn();
    const engine = new PlaybackEngine(play);
    engine.enqueue(makeItem("a", "one.mp3"));
    engine.enqueue(makeItem("b", "two.mp3"));

    engine.onError();

    expect(play).toHaveBeenCalledTimes(2);
    expect(engine.current()?.id).toBe("b");
  });

  it("skip() stops current and starts next", () => {
    const play = vi.fn();
    const engine = new PlaybackEngine(play);
    const a = makeItem("a", "one.mp3");
    const b = makeItem("b", "two.mp3");
    engine.enqueue(a);
    engine.enqueue(b);

    const skipped = engine.skip();

    expect(skipped).toBe(a);
    expect(engine.current()).toBe(b);
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("skip() returns null when nothing is playing", () => {
    const engine = new PlaybackEngine(vi.fn());
    expect(engine.skip()).toBeNull();
  });

  it("stopAll() clears queue + current and returns total cleared", () => {
    const play = vi.fn();
    const engine = new PlaybackEngine(play);
    engine.enqueue(makeItem("a", "one.mp3"));
    engine.enqueue(makeItem("b", "two.mp3"));
    engine.enqueue(makeItem("c", "three.mp3"));

    expect(engine.stopAll()).toBe(3);
    expect(engine.current()).toBeNull();
    expect(engine.queueSnapshot()).toEqual([]);
  });

  it("stopAll() returns 0 when idle", () => {
    expect(new PlaybackEngine(vi.fn()).stopAll()).toBe(0);
  });

  it("re-enqueue after drain starts immediately again", () => {
    const play = vi.fn();
    const engine = new PlaybackEngine(play);
    engine.enqueue(makeItem("a", "one.mp3"));
    engine.onFinished();
    const r = engine.enqueue(makeItem("b", "two.mp3"));
    expect(r.started).toBe(true);
    expect(engine.current()?.id).toBe("b");
  });

  it("stamps startedAt when an item begins playing", () => {
    const play = vi.fn();
    const engine = new PlaybackEngine(play);
    const item = makeItem("a", "one.mp3");
    expect(item.startedAt).toBeNull();
    engine.enqueue(item);
    expect(item.startedAt).not.toBeNull();
  });

  it("skips items whose play callback throws and continues to next", () => {
    let calls = 0;
    const play = vi.fn((item: PlaybackItem) => {
      calls++;
      if (item.id === "a") throw new Error("ffmpeg explode");
    });
    const engine = new PlaybackEngine(play);
    engine.enqueue(makeItem("a", "bad.mp3"));
    engine.enqueue(makeItem("b", "good.mp3"));

    expect(calls).toBe(2);
    expect(engine.current()?.id).toBe("b");
  });
});
