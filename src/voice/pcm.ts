import { Transform, type TransformCallback } from "node:stream";

/**
 * 48 kHz stereo 16-bit signed LE PCM → 16 kHz mono 16-bit signed LE PCM.
 *
 * For each output sample, averages 3 consecutive stereo input frames
 * (6 input samples) into one mono sample. Crude but fine for speech-recognition
 * input; whisper.cpp is robust to mild aliasing.
 */
export class MonoResampler48to16 extends Transform {
  private leftover: Buffer = Buffer.alloc(0);

  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback): void {
    const combined =
      this.leftover.length === 0 ? chunk : Buffer.concat([this.leftover, chunk]);
    const frameBytes = 4; // 2 channels * 2 bytes
    const inputFrames = Math.floor(combined.length / frameBytes);
    const outputSamples = Math.floor(inputFrames / 3);

    if (outputSamples === 0) {
      this.leftover = combined;
      cb();
      return;
    }

    const out = Buffer.alloc(outputSamples * 2);
    for (let o = 0; o < outputSamples; o++) {
      let sum = 0;
      const base = o * 3 * frameBytes;
      for (let i = 0; i < 3; i++) {
        const off = base + i * frameBytes;
        const l = combined.readInt16LE(off);
        const r = combined.readInt16LE(off + 2);
        sum += (l + r) / 2;
      }
      const avg = Math.round(sum / 3);
      const clamped = avg < -32768 ? -32768 : avg > 32767 ? 32767 : avg;
      out.writeInt16LE(clamped, o * 2);
    }

    const consumed = outputSamples * 3 * frameBytes;
    this.leftover = combined.length === consumed ? Buffer.alloc(0) : combined.subarray(consumed);
    cb(null, out);
  }
}

/** Circular buffer of 16-bit signed PCM samples. */
export class PCMRingBuffer {
  private readonly buffer: Int16Array;
  private writePos = 0;
  private filledSamples = 0;

  constructor(public readonly capacitySamples: number) {
    if (!Number.isInteger(capacitySamples) || capacitySamples <= 0) {
      throw new Error(`capacitySamples must be a positive integer, got ${capacitySamples}`);
    }
    this.buffer = new Int16Array(capacitySamples);
  }

  /** Append raw 16-bit signed LE PCM bytes. */
  writeBytes(pcmBytes: Buffer): void {
    const sampleCount = Math.floor(pcmBytes.length / 2);
    for (let i = 0; i < sampleCount; i++) {
      this.buffer[this.writePos] = pcmBytes.readInt16LE(i * 2);
      this.writePos = (this.writePos + 1) % this.capacitySamples;
    }
    this.filledSamples = Math.min(this.filledSamples + sampleCount, this.capacitySamples);
  }

  get sampleCount(): number {
    return this.filledSamples;
  }

  /** Read the most recent up-to-maxSamples as Float32Array normalized to [-1, 1]. */
  readRecentAsFloat32(maxSamples: number): Float32Array {
    const n = Math.min(this.filledSamples, Math.max(0, Math.floor(maxSamples)));
    const out = new Float32Array(n);
    if (n === 0) return out;
    const start = (this.writePos - n + this.capacitySamples) % this.capacitySamples;
    for (let i = 0; i < n; i++) {
      const v = this.buffer[(start + i) % this.capacitySamples] ?? 0;
      out[i] = v / 32768;
    }
    return out;
  }

  /** Read all valid samples (oldest first) as Float32Array. */
  readAllAsFloat32(): Float32Array {
    return this.readRecentAsFloat32(this.filledSamples);
  }

  clear(): void {
    this.writePos = 0;
    this.filledSamples = 0;
  }
}
