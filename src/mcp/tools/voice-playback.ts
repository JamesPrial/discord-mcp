import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { getPlaybackStatus, playSource, skipCurrent, stopPlayback } from "../../voice/playback.js";
import { tryTool } from "../try-tool.js";

export const registerVoicePlaybackTools = (server: McpServer): void => {
  server.registerTool(
    "voice_play",
    {
      title: "Play audio",
      description:
        "Enqueue an audio source to play in the active voice channel. Accepts a local file path or an http(s):// URL. Sources are transcoded to Opus via ffmpeg. Items play in FIFO order. Requires an active voice connection (call voice_join first).",
      inputSchema: {
        source: z
          .string()
          .min(1)
          .describe(
            "Local file path or http(s):// URL to an audio file (any ffmpeg-readable format: mp3, wav, m4a, ogg, opus, etc.).",
          ),
        label: z
          .string()
          .optional()
          .describe("Optional human-readable label for the queue item."),
      },
    },
    async (args) =>
      tryTool("voice_play", args, () => {
        const result = playSource(args.source, args.label);
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      }),
  );

  server.registerTool(
    "voice_stop_playback",
    {
      title: "Stop playback",
      description: "Stop the current item and clear the playback queue.",
      inputSchema: {},
    },
    async (args) =>
      tryTool("voice_stop_playback", args, () => {
        const result = stopPlayback();
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      }),
  );

  server.registerTool(
    "voice_skip",
    {
      title: "Skip current playback",
      description: "Stop the currently playing item and advance to the next queued item, if any.",
      inputSchema: {},
    },
    async (args) =>
      tryTool("voice_skip", args, () => {
        const result = skipCurrent();
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      }),
  );

  server.registerTool(
    "voice_playback_status",
    {
      title: "Playback status",
      description: "Report current item and queue. Returns empty when nothing is queued or playing.",
      inputSchema: {},
    },
    async (args) =>
      tryTool("voice_playback_status", args, () => ({
        content: [{ type: "text", text: JSON.stringify(getPlaybackStatus(), null, 2) }],
      })),
  );
};
