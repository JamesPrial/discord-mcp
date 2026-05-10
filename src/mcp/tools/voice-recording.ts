import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  getRecorderStatus,
  startRecording,
  stopAndTranscribe,
  transcribeRecent,
} from "../../voice/recorder.js";
import { tryTool } from "../try-tool.js";

export const registerVoiceRecordingTools = (server: McpServer): void => {
  server.registerTool(
    "voice_record_start",
    {
      title: "Start recording",
      description:
        "Begin capturing audio from the active voice channel into per-speaker ring buffers. Whisper.cpp transcription is on-demand via voice_record_stop_and_transcribe or voice_transcribe_recent. Requires an active voice connection.",
      inputSchema: {
        users: z
          .array(z.string().min(1))
          .optional()
          .describe(
            "Optional list of user IDs, usernames, or display names. When set, only capture audio from these users (anyone else is ignored). When omitted, capture every speaker.",
          ),
      },
    },
    async (args) =>
      tryTool("voice_record_start", args, async () => {
        const result = await startRecording(args.users);
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      }),
  );

  server.registerTool(
    "voice_record_stop_and_transcribe",
    {
      title: "Stop recording and transcribe",
      description:
        "Stop the active recording, transcribe each speaker's buffered audio via whisper.cpp, and return per-speaker transcripts sorted by when each speaker first produced audio. Clears all buffers.",
      inputSchema: {
        language: z
          .string()
          .min(2)
          .max(5)
          .optional()
          .describe("BCP-47-ish language code (e.g. 'en', 'es', 'ja'). Defaults to 'en'."),
      },
    },
    async (args) =>
      tryTool("voice_record_stop_and_transcribe", args, async () => {
        const result = await stopAndTranscribe(args.language);
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      }),
  );

  server.registerTool(
    "voice_transcribe_recent",
    {
      title: "Transcribe recent audio",
      description:
        "Transcribe the most recent N seconds of audio per speaker from the recording buffers. Recording continues; buffers are not cleared. Capped to RECORDING_BUFFER_SECONDS (default 300).",
      inputSchema: {
        seconds: z
          .number()
          .positive()
          .describe("How many seconds of recent audio to transcribe per speaker."),
        language: z
          .string()
          .min(2)
          .max(5)
          .optional()
          .describe("BCP-47-ish language code. Defaults to 'en'."),
      },
    },
    async (args) =>
      tryTool("voice_transcribe_recent", args, async () => {
        const result = await transcribeRecent(args.seconds, args.language);
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      }),
  );

  server.registerTool(
    "voice_recorder_status",
    {
      title: "Recorder status",
      description:
        "Report whether recording is active, who's being captured, and how much audio each speaker has buffered.",
      inputSchema: {},
    },
    async (args) =>
      tryTool("voice_recorder_status", args, () => ({
        content: [{ type: "text", text: JSON.stringify(getRecorderStatus(), null, 2) }],
      })),
  );
};
