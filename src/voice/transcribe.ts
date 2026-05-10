import { existsSync } from "node:fs";
import { Whisper, WhisperSamplingStrategy, type TranscribeSimpleResult } from "smart-whisper";

import { loadConfig } from "../config.js";
import { errors } from "../util/errors.js";
import { getLogger } from "../util/logger.js";

export type Segment = {
  /** Start time in milliseconds, relative to the start of the transcribed audio. */
  startMs: number;
  /** End time in milliseconds. */
  endMs: number;
  text: string;
};

let whisper: Whisper | undefined;
let loadPromise: Promise<void> | undefined;

const ensureLoaded = async (): Promise<Whisper> => {
  if (whisper) return whisper;
  if (loadPromise) {
    await loadPromise;
    if (!whisper) throw errors.whisperFailed("model failed to load");
    return whisper;
  }

  const cfg = loadConfig();
  if (!existsSync(cfg.WHISPER_MODEL_PATH)) {
    throw errors.whisperFailed(`model file not found: ${cfg.WHISPER_MODEL_PATH}`);
  }

  const log = getLogger();
  const start = Date.now();
  log.info({ path: cfg.WHISPER_MODEL_PATH }, "loading whisper model");

  const instance = new Whisper(cfg.WHISPER_MODEL_PATH, {
    gpu: true,
    offload: 600,
  });

  loadPromise = (async () => {
    try {
      await instance.load();
      whisper = instance;
      log.info({ ms: Date.now() - start }, "whisper model loaded");
    } catch (err) {
      loadPromise = undefined;
      throw errors.whisperFailed(
        `failed to load model: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  })();

  await loadPromise;
  if (!whisper) throw errors.whisperFailed("model load resolved without instance");
  return whisper;
};

/**
 * Transcribe 16 kHz mono PCM (as Float32 normalized samples) to text segments.
 * Returns an empty array when there's no usable audio (e.g. shorter than ~250 ms).
 */
export const transcribePcm = async (
  pcm: Float32Array,
  language?: string,
): Promise<Segment[]> => {
  if (pcm.length < 16000 / 4) {
    // less than 0.25s — whisper will reject or produce noise
    return [];
  }
  const w = await ensureLoaded();
  const task = await w.transcribe(pcm, {
    language: language ?? "en",
    strategy: WhisperSamplingStrategy.WHISPER_SAMPLING_GREEDY,
    suppress_blank: true,
    suppress_non_speech_tokens: true,
    no_context: true,
    no_speech_thold: 0.9,
    temperature: 0,
    temperature_inc: 0,
    format: "simple",
  });
  const results = (await task.result) as TranscribeSimpleResult[];
  return results.map((r) => ({
    startMs: r.from,
    endMs: r.to,
    text: r.text.trim(),
  }));
};

/** Eagerly load the model. Useful at startup to surface model errors early. */
export const preloadModel = async (): Promise<void> => {
  await ensureLoaded();
};

/** Free the model (for shutdown). */
export const unloadModel = async (): Promise<void> => {
  if (whisper) {
    try {
      await whisper.free();
    } catch {
      // ignore
    }
    whisper = undefined;
    loadPromise = undefined;
  }
};

/** Test-only. */
export const _resetForTests = (): void => {
  whisper = undefined;
  loadPromise = undefined;
};
