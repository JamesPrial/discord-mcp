import { describe, expect, it } from "vitest";

import { MonoResampler48to16, PCMRingBuffer } from "../src/voice/pcm.js";

const writeInt16LE = (samples: number[]): Buffer => {
  const buf = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => buf.writeInt16LE(s, i * 2));
  return buf;
};

const writeStereo48 = (frames: Array<[number, number]>): Buffer => {
  const buf = Buffer.alloc(frames.length * 4);
  frames.forEach(([l, r], i) => {
    buf.writeInt16LE(l, i * 4);
    buf.writeInt16LE(r, i * 4 + 2);
  });
  return buf;
};

const readAllInt16LE = (buf: Buffer): number[] => {
  const out: number[] = [];
  for (let i = 0; i < buf.length; i += 2) out.push(buf.readInt16LE(i));
  return out;
};

describe("MonoResampler48to16", () => {
  it("downsamples 3 stereo frames into 1 mono sample (averaging)", async () => {
    const r = new MonoResampler48to16();
    const input = writeStereo48([
      [600, 1200], // frame 0: avg(L,R) = 900
      [300, 900], // frame 1: avg = 600
      [900, 300], // frame 2: avg = 600
    ]);
    // Per-frame mono averages: 900, 600, 600. Output sample = round((900+600+600)/3) = 700
    const out: Buffer = await new Promise((resolve, reject) => {
      r.on("data", (chunk: Buffer) => resolve(chunk));
      r.on("error", reject);
      r.end(input);
    });
    expect(readAllInt16LE(out)).toEqual([700]);
  });

  it("holds back partial frames as leftover and emits when enough arrive", async () => {
    const r = new MonoResampler48to16();
    const chunks: Buffer[] = [];
    r.on("data", (c: Buffer) => chunks.push(c));

    // write 1 frame — not enough for an output sample (need 3)
    r.write(writeStereo48([[100, 100]]));
    expect(chunks).toHaveLength(0);

    // write 2 more frames — now we have 3 → 1 output
    await new Promise<void>((resolve) =>
      r.write(writeStereo48([[100, 100], [100, 100]]), () => resolve()),
    );
    expect(chunks.length).toBeGreaterThan(0);
    const merged = Buffer.concat(chunks);
    expect(readAllInt16LE(merged)).toEqual([100]);

    // 1 frame still leftover from the way bytes group, write 2 more
    chunks.length = 0;
    await new Promise<void>((resolve) =>
      r.write(writeStereo48([[200, 200], [200, 200], [200, 200]]), () => resolve()),
    );
    expect(readAllInt16LE(Buffer.concat(chunks))).toEqual([200]);
  });

  it("clamps to int16 range", async () => {
    const r = new MonoResampler48to16();
    const input = writeStereo48([
      [32767, 32767],
      [32767, 32767],
      [32767, 32767],
    ]);
    const out: Buffer = await new Promise((resolve) => {
      r.on("data", resolve);
      r.end(input);
    });
    expect(readAllInt16LE(out)).toEqual([32767]);
  });
});

describe("PCMRingBuffer", () => {
  it("rejects non-positive capacity", () => {
    expect(() => new PCMRingBuffer(0)).toThrow();
    expect(() => new PCMRingBuffer(-1)).toThrow();
  });

  it("reports filled samples and reads them back", () => {
    const b = new PCMRingBuffer(10);
    b.writeBytes(writeInt16LE([100, 200, 300]));
    expect(b.sampleCount).toBe(3);

    const out = b.readAllAsFloat32();
    expect(out.length).toBe(3);
    expect(out[0]).toBeCloseTo(100 / 32768);
    expect(out[1]).toBeCloseTo(200 / 32768);
    expect(out[2]).toBeCloseTo(300 / 32768);
  });

  it("wraps when capacity is exceeded, keeping only the most-recent samples", () => {
    const b = new PCMRingBuffer(4);
    b.writeBytes(writeInt16LE([1, 2, 3, 4, 5, 6]));
    expect(b.sampleCount).toBe(4);

    const out = b.readAllAsFloat32();
    expect(out.length).toBe(4);
    // After writing 6 samples to capacity 4, we should have the last 4: [3,4,5,6]
    const denorm = Array.from(out).map((v) => Math.round(v * 32768));
    expect(denorm).toEqual([3, 4, 5, 6]);
  });

  it("readRecentAsFloat32 with smaller-than-filled window returns latest", () => {
    const b = new PCMRingBuffer(10);
    b.writeBytes(writeInt16LE([1, 2, 3, 4, 5, 6, 7, 8]));
    const out = b.readRecentAsFloat32(3);
    const denorm = Array.from(out).map((v) => Math.round(v * 32768));
    expect(denorm).toEqual([6, 7, 8]);
  });

  it("readRecentAsFloat32 with maxSamples > filled returns all filled", () => {
    const b = new PCMRingBuffer(10);
    b.writeBytes(writeInt16LE([1, 2, 3]));
    const out = b.readRecentAsFloat32(100);
    expect(out.length).toBe(3);
  });

  it("clear() resets the buffer", () => {
    const b = new PCMRingBuffer(4);
    b.writeBytes(writeInt16LE([1, 2, 3]));
    b.clear();
    expect(b.sampleCount).toBe(0);
    expect(b.readAllAsFloat32().length).toBe(0);
  });
});
