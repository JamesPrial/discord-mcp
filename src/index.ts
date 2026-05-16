import "dotenv/config";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { loadConfig } from "./config.js";
import { connectClient, disconnectClient } from "./discord/client.js";
import { startHttpTransport } from "./mcp/transport.js";
import { registerChannelTools } from "./mcp/tools/channels.js";
import { registerGuildTools } from "./mcp/tools/guild.js";
import { registerHelloTool } from "./mcp/tools/hello.js";
import { registerHelperTools } from "./mcp/tools/helpers.js";
import { registerMessageTools } from "./mcp/tools/messages.js";
import { registerReactionTools } from "./mcp/tools/reactions.js";
import { registerUserTools } from "./mcp/tools/users.js";
import { registerVoiceConnectionTools } from "./mcp/tools/voice-connection.js";
import { registerVoicePlaybackTools } from "./mcp/tools/voice-playback.js";
import { registerVoiceRecordingTools } from "./mcp/tools/voice-recording.js";
import { leaveChannel } from "./voice/connection.js";
import { unloadModel } from "./voice/transcribe.js";
import { name, version } from "./meta.js";
import { ToolError } from "./util/errors.js";
import { getLogger } from "./util/logger.js";

const fail = (message: string): never => {
  process.stderr.write(`[${name}] ${message}\n`);
  process.exit(1);
};

const bootstrap = async (): Promise<void> => {
  let cfg: ReturnType<typeof loadConfig>;
  try {
    cfg = loadConfig();
  } catch (err) {
    if (err instanceof ToolError && err.code === "config_invalid") {
      fail(err.message);
    }
    fail(`startup failed: ${err instanceof Error ? err.message : String(err)}`);
    return; // unreachable: fail() exits, but TS can't always narrow that here
  }

  const log = getLogger();

  try {
    await connectClient();
  } catch (err) {
    fail(`discord login failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  const server = new McpServer({ name, version });
  registerHelloTool(server);
  registerHelperTools(server);
  registerMessageTools(server);
  registerReactionTools(server);
  registerChannelTools(server);
  registerUserTools(server);
  registerGuildTools(server);
  registerVoiceConnectionTools(server);
  registerVoicePlaybackTools(server);
  registerVoiceRecordingTools(server);

  let httpServer: import("node:http").Server | undefined;

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, "shutting down");
    try {
      leaveChannel();
    } catch (err) {
      log.warn({ err: err instanceof Error ? err.message : String(err) }, "voice leave error");
    }
    try {
      await unloadModel();
    } catch (err) {
      log.warn({ err: err instanceof Error ? err.message : String(err) }, "whisper unload error");
    }
    try {
      await server.close();
    } catch (err) {
      log.warn({ err: err instanceof Error ? err.message : String(err) }, "server close error");
    }
    if (httpServer) {
      try {
        await new Promise<void>((resolve, reject) => {
          httpServer!.close((err) => (err ? reject(err) : resolve()));
        });
      } catch (err) {
        log.warn(
          { err: err instanceof Error ? err.message : String(err) },
          "http server close error",
        );
      }
    }
    try {
      await disconnectClient();
    } catch (err) {
      log.warn({ err: err instanceof Error ? err.message : String(err) }, "discord disconnect error");
    }
    process.exit(0);
  };

  process.on("SIGINT", (s) => void shutdown(s));
  process.on("SIGTERM", (s) => void shutdown(s));

  if (cfg.TRANSPORT === "http") {
    const authRequired = Boolean(cfg.AUTH_TOKEN);
    if (!authRequired) {
      log.warn(
        { transport: "http", host: cfg.HOST, port: cfg.PORT },
        "AUTH_TOKEN not set — http transport accepting unauthenticated requests",
      );
    }
    const handle = await startHttpTransport(cfg, server);
    httpServer = handle.server;
    log.info(
      { transport: "http", host: cfg.HOST, port: cfg.PORT, authRequired },
      "ready on http",
    );
  } else {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    log.info({ transport: "stdio", version }, "ready on stdio");
  }
};

await bootstrap();
