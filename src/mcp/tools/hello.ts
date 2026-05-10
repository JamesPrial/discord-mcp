import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { version } from "../../meta.js";
import { tryTool } from "../try-tool.js";

export const registerHelloTool = (server: McpServer): void => {
  server.registerTool(
    "hello",
    {
      title: "Hello",
      description: "Liveness check. Returns a greeting confirming the server is reachable.",
      inputSchema: {
        name: z.string().optional().describe("Name to greet. Defaults to 'world'."),
      },
    },
    async (args) =>
      tryTool("hello", args, () => ({
        content: [
          {
            type: "text",
            text: `Hello, ${args.name ?? "world"}! discord-mcp v${version} is alive.`,
          },
        ],
      })),
  );
};
