# discord-mcp

Voice-focused MCP server for Discord with **DAVE** (E2EE) support.

Lets an MCP-aware AI (Claude Code, etc.) join a Discord voice channel, play audio, transcribe what it hears, and perform basic voice-state administration — all over DAVE-encrypted media when the channel requires it.

Plan: `~/.claude/plans/a-discord-mcp-server-wild-token.md`.

## Status

Scaffold only. The `hello` tool exists for liveness; no Discord wiring yet.

## Requirements

- Node 20+
- `ffmpeg` on PATH (required for playback and recording transcode; `brew install ffmpeg` on macOS). Not needed for the scaffold's `hello` tool.
- A Discord bot token + bot added to the guild with intents: Guilds, GuildVoiceStates, GuildMembers.
- A whisper.cpp model file (e.g. `ggml-base.en.bin`).

## Install / build / run

```sh
npm install
cp .env.example .env  # fill in DISCORD_TOKEN, GUILD_ID, WHISPER_MODEL_PATH
npm run build
npm run start         # runs dist/index.js on stdio
```

For development:

```sh
npm run dev           # tsx watch on src/index.ts
npm run typecheck
npm run test
```

## Wire into Claude Code

Add to your MCP client config (path varies by client):

```json
{
  "mcpServers": {
    "discord-mcp": {
      "command": "node",
      "args": ["/Users/jamesprial/code/discord-mcp/dist/index.js"],
      "env": {
        "DISCORD_TOKEN": "...",
        "GUILD_ID": "...",
        "WHISPER_MODEL_PATH": "/path/to/ggml-base.en.bin"
      }
    }
  }
}
```

Then call the `hello` tool to verify the server is reachable.

## Configuration

| Var | Required | Default | Purpose |
|---|---|---|---|
| `DISCORD_TOKEN` | yes | — | Bot token |
| `GUILD_ID` | yes | — | Single-guild scope |
| `WHISPER_MODEL_PATH` | yes | — | Path to ggml-*.bin |
| `RECORDING_BUFFER_SECONDS` | no | 300 | Per-user ring buffer size |
| `PLAYBACK_FILE_ALLOW_DIR` | no | unset | If set, file: sources must resolve inside |
| `AUDIT_LOG_PATH` | no | unset | NDJSON audit log if set |
| `LOG_LEVEL` | no | info | pino level |
