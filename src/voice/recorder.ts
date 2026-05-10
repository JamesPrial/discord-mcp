import { EndBehaviorType, type AudioReceiveStream } from "@discordjs/voice";
import prism from "prism-media";

import { loadConfig } from "../config.js";
import { getGuild } from "../discord/client.js";
import { resolveUser } from "../discord/resolve.js";
import { errors } from "../util/errors.js";
import { getLogger } from "../util/logger.js";
import { onLeave, requireConnected } from "./connection.js";
import { MonoResampler48to16, PCMRingBuffer } from "./pcm.js";
import { transcribePcm, type Segment } from "./transcribe.js";

const SAMPLE_RATE_HZ = 16000;

export type SpeakerInfo = {
  id: string;
  username: string;
  displayName: string;
};

type SpeakerCapture = {
  info: SpeakerInfo;
  receive: AudioReceiveStream;
  decoder: InstanceType<typeof prism.opus.Decoder>;
  resampler: MonoResampler48to16;
  buffer: PCMRingBuffer;
  firstAudioAt: number | null;
};

type RecorderState = {
  channelId: string;
  allowedUserIds: Set<string> | null;
  startedAt: number;
  captures: Map<string, SpeakerCapture>;
  onStart: (userId: string) => void;
};

let state: RecorderState | undefined;
let leaveHookInstalled = false;

const ensureLeaveHook = (): void => {
  if (leaveHookInstalled) return;
  onLeave(() => teardown());
  leaveHookInstalled = true;
};

const startCapture = (userId: string): SpeakerCapture | null => {
  if (!state) return null;
  if (state.captures.has(userId)) return state.captures.get(userId) ?? null;

  const guild = getGuild();
  const member = guild.members.cache.get(userId);
  if (!member) return null;
  if (member.user.bot) return null;

  const conn = requireConnected();
  const cfg = loadConfig();

  const receive = conn.connection.receiver.subscribe(userId, {
    end: { behavior: EndBehaviorType.Manual },
  });
  const decoder = new prism.opus.Decoder({ frameSize: 960, channels: 2, rate: 48000 });
  const resampler = new MonoResampler48to16();
  const buffer = new PCMRingBuffer(cfg.RECORDING_BUFFER_SECONDS * SAMPLE_RATE_HZ);

  const log = getLogger();
  const onError = (where: string) => (err: Error) => {
    log.warn({ userId, where, err: err.message }, "recorder stream error");
  };
  receive.on("error", onError("receive"));
  decoder.on("error", onError("decoder"));
  resampler.on("error", onError("resampler"));

  const capture: SpeakerCapture = {
    info: {
      id: userId,
      username: member.user.username,
      displayName: member.displayName,
    },
    receive,
    decoder,
    resampler,
    buffer,
    firstAudioAt: null,
  };

  resampler.on("data", (chunk: Buffer) => {
    if (capture.firstAudioAt === null) capture.firstAudioAt = Date.now();
    capture.buffer.writeBytes(chunk);
  });

  receive.pipe(decoder).pipe(resampler);

  state.captures.set(userId, capture);
  log.info({ userId, displayName: member.displayName }, "recorder subscribed to speaker");
  return capture;
};

const stopCapture = (cap: SpeakerCapture): void => {
  try {
    cap.receive.destroy();
  } catch {
    // ignore
  }
  try {
    cap.decoder.destroy();
  } catch {
    // ignore
  }
  try {
    cap.resampler.destroy();
  } catch {
    // ignore
  }
};

const teardown = (): void => {
  if (!state) return;
  const conn = state;
  conn.captures.forEach((cap) => stopCapture(cap));
  conn.captures.clear();
  try {
    const c = requireConnected();
    c.connection.receiver.speaking.off("start", conn.onStart);
  } catch {
    // not connected anymore — speaking emitter already gone
  }
  state = undefined;
};

export type RecordStartResult = {
  recording: true;
  channel: { id: string; name: string };
  filter: SpeakerInfo[] | null;
  speakers: SpeakerInfo[];
};

export const startRecording = async (
  userQueries: string[] | undefined,
): Promise<RecordStartResult> => {
  const conn = requireConnected();
  ensureLeaveHook();

  if (state) teardown();

  const guild = getGuild();
  let allowedUserIds: Set<string> | null = null;
  let filterInfos: SpeakerInfo[] | null = null;
  if (userQueries && userQueries.length > 0) {
    allowedUserIds = new Set();
    filterInfos = [];
    for (const q of userQueries) {
      const u = await resolveUser(guild, q);
      allowedUserIds.add(u.id);
      filterInfos.push({ id: u.id, username: u.username, displayName: u.displayName });
    }
  }

  const onStart = (userId: string): void => {
    if (!state) return;
    if (state.allowedUserIds && !state.allowedUserIds.has(userId)) return;
    if (state.captures.has(userId)) return;
    startCapture(userId);
  };

  state = {
    channelId: conn.channel.id,
    allowedUserIds,
    startedAt: Date.now(),
    captures: new Map(),
    onStart,
  };

  conn.connection.receiver.speaking.on("start", onStart);

  // Pre-subscribe to anyone already speaking right now.
  for (const userId of conn.connection.receiver.speaking.users.keys()) {
    onStart(userId);
  }

  return {
    recording: true,
    channel: { id: conn.channel.id, name: conn.channel.name },
    filter: filterInfos,
    speakers: [...state.captures.values()].map((c) => c.info),
  };
};

export type SpeakerTranscript = {
  user: SpeakerInfo;
  firstAudioAt: string | null;
  text: string;
  segments: Segment[];
  audioSeconds: number;
};

const minSamplesForTranscription = SAMPLE_RATE_HZ / 4; // 0.25s

const transcribeCapture = async (
  cap: SpeakerCapture,
  language: string | undefined,
  windowSamples?: number,
): Promise<SpeakerTranscript> => {
  const pcm = windowSamples !== undefined
    ? cap.buffer.readRecentAsFloat32(windowSamples)
    : cap.buffer.readAllAsFloat32();
  const audioSeconds = pcm.length / SAMPLE_RATE_HZ;
  let segments: Segment[] = [];
  if (pcm.length >= minSamplesForTranscription) {
    segments = await transcribePcm(pcm, language);
  }
  return {
    user: cap.info,
    firstAudioAt: cap.firstAudioAt !== null ? new Date(cap.firstAudioAt).toISOString() : null,
    text: segments.map((s) => s.text).join(" ").trim(),
    segments,
    audioSeconds: Math.round(audioSeconds * 100) / 100,
  };
};

const sortChronologically = (a: SpeakerTranscript, b: SpeakerTranscript): number => {
  if (a.firstAudioAt === b.firstAudioAt) return 0;
  if (a.firstAudioAt === null) return 1;
  if (b.firstAudioAt === null) return -1;
  return a.firstAudioAt.localeCompare(b.firstAudioAt);
};

export type StopAndTranscribeResult = {
  recording: false;
  durationSeconds: number;
  transcripts: SpeakerTranscript[];
};

export const stopAndTranscribe = async (
  language: string | undefined,
): Promise<StopAndTranscribeResult> => {
  if (!state) throw errors.internal("voice_record_start has not been called");
  const captures = [...state.captures.values()];
  const startedAt = state.startedAt;
  // Stop all captures BEFORE transcribing so no new data arrives mid-transcribe.
  captures.forEach((c) => stopCapture(c));
  try {
    const conn = requireConnected();
    conn.connection.receiver.speaking.off("start", state.onStart);
  } catch {
    // not connected — emitter already gone
  }

  const transcripts: SpeakerTranscript[] = [];
  for (const cap of captures) {
    try {
      transcripts.push(await transcribeCapture(cap, language));
    } catch (err) {
      getLogger().error(
        { userId: cap.info.id, err: err instanceof Error ? err.message : String(err) },
        "transcribe failed",
      );
    } finally {
      cap.buffer.clear();
    }
  }

  state = undefined;

  transcripts.sort(sortChronologically);

  return {
    recording: false,
    durationSeconds: Math.round((Date.now() - startedAt) / 100) / 10,
    transcripts,
  };
};

export type TranscribeRecentResult = {
  recording: boolean;
  windowSeconds: number;
  transcripts: SpeakerTranscript[];
};

export const transcribeRecent = async (
  seconds: number,
  language: string | undefined,
): Promise<TranscribeRecentResult> => {
  if (!state) throw errors.internal("voice_record_start has not been called");
  if (!(seconds > 0)) throw errors.internal("seconds must be > 0");

  const cfg = loadConfig();
  const cappedSeconds = Math.min(seconds, cfg.RECORDING_BUFFER_SECONDS);
  const windowSamples = Math.floor(cappedSeconds * SAMPLE_RATE_HZ);

  const transcripts: SpeakerTranscript[] = [];
  for (const cap of state.captures.values()) {
    try {
      transcripts.push(await transcribeCapture(cap, language, windowSamples));
    } catch (err) {
      getLogger().error(
        { userId: cap.info.id, err: err instanceof Error ? err.message : String(err) },
        "transcribe failed",
      );
    }
  }

  transcripts.sort(sortChronologically);

  return {
    recording: true,
    windowSeconds: cappedSeconds,
    transcripts,
  };
};

export type RecorderStatus = {
  recording: boolean;
  channelId?: string;
  startedAt?: string;
  filter?: SpeakerInfo[] | null;
  speakers?: (SpeakerInfo & { audioSeconds: number; firstAudioAt: string | null })[];
};

export const getRecorderStatus = (): RecorderStatus => {
  if (!state) return { recording: false };
  return {
    recording: true,
    channelId: state.channelId,
    startedAt: new Date(state.startedAt).toISOString(),
    filter: state.allowedUserIds ? [...state.captures.values()].map((c) => c.info) : null,
    speakers: [...state.captures.values()].map((c) => ({
      ...c.info,
      audioSeconds: Math.round((c.buffer.sampleCount / SAMPLE_RATE_HZ) * 100) / 100,
      firstAudioAt: c.firstAudioAt !== null ? new Date(c.firstAudioAt).toISOString() : null,
    })),
  };
};

/** Test-only. */
export const _resetForTests = (): void => teardown();
