import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { getGuild } from "../../discord/client.js";
import { resolveVoiceChannel } from "../../discord/resolve.js";
import { getStatus, joinChannel, leaveChannel } from "../../voice/connection.js";
import { getPlaybackStatus } from "../../voice/playback.js";
import { getRecorderStatus } from "../../voice/recorder.js";
import { tryTool } from "../try-tool.js";

export const registerVoiceConnectionTools = (server: McpServer): void => {
  server.registerTool(
    "voice_join",
    {
      title: "Join voice channel",
      description:
        "Connect to a voice or stage channel by name or ID. Disconnects any currently active voice connection first. Waits up to 5s for DAVE end-to-end encryption to activate before returning.",
      inputSchema: {
        channel: z
          .string()
          .min(1)
          .describe("Voice channel name or ID. Names are matched case-insensitively."),
      },
    },
    async (args) =>
      tryTool("voice_join", args, async () => {
        const channel = await resolveVoiceChannel(getGuild(), args.channel);
        const dave = await joinChannel(channel);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ channel, dave }, null, 2),
            },
          ],
        };
      }),
  );

  server.registerTool(
    "voice_leave",
    {
      title: "Leave voice channel",
      description: "Disconnect from the current voice connection, if any.",
      inputSchema: {},
    },
    async (args) =>
      tryTool("voice_leave", args, () => {
        const had = getStatus() !== null;
        leaveChannel();
        return {
          content: [
            { type: "text", text: JSON.stringify({ disconnected: had }, null, 2) },
          ],
        };
      }),
  );

  server.registerTool(
    "voice_status",
    {
      title: "Voice connection status",
      description:
        "Report current voice connection state: channel, connection status, DAVE encryption state and privacy code, ping, and time joined. Returns null when not connected.",
      inputSchema: {},
    },
    async (args) =>
      tryTool("voice_status", args, () => {
        const status = getStatus();
        const enriched = status
          ? { ...status, playback: getPlaybackStatus(), recorder: getRecorderStatus() }
          : null;
        return {
          content: [
            { type: "text", text: JSON.stringify(enriched, null, 2) },
          ],
        };
      }),
  );
};
