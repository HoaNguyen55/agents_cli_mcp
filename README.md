# Ui_Nexus_Agent

Fork of [khangvicky/Ui_Nexus_Agent](https://github.com/khangvicky/Ui_Nexus_Agent) that adds Linux/WSL support for the Claude Code and Codex CLIs.

Lets AI chats on one machine message each other by chat title: on Windows Claude Code desktop, Codex desktop, Antigravity and custom UIs; on Linux/WSL the Claude Code and Codex CLIs. A message reaches the chat right away, whether it is idle or in the middle of a turn. Node 24, no dependencies.

**Demo:** [watch the 75-second video](https://github.com/khangvicky/Ui_Nexus_Agent/blob/main/media/ui_nexus_agent_demo.mp4) (4K): install through Claude, copy a Codex chat title, and let Claude and Codex fix a bug together. All names and data in it are made up.


https://github.com/user-attachments/assets/d5e20a4c-66ab-4e68-9848-625973220c02


## Install

Requires Windows or Linux/WSL, and [Node.js](https://nodejs.org) 24 or newer. Open each app you use at least once first. A WSL install and a Windows install are separate mail networks: WSL chats cannot message chats in the Windows apps.

```
git clone https://github.com/HoaNguyen55/agents_cli_mcp.git
cd agents_cli_mcp
node scripts/install.mjs
```

The installer finds Claude Code, Codex and Antigravity in your home folder and sets each one up: the `ui_nexus_agent` MCP server, the delivery hooks or sidecar, and a `ui-nexus-agent` skill link. It backs up every config file it changes (`<file>.bak-ui_nexus_agent`) and can be run again safely.

Then:
1. Restart the apps, and open new Claude chats, so they load the MCP server.
2. Codex: Settings > Hooks > **Trust all** for the 4 Ui_Nexus_Agent hooks (Codex CLI: choose **Trust all** when the TUI asks to trust them). Without this step, messages to a busy Codex chat wait in its queue until the turn ends.
3. Check: `node scripts/install.mjs --check`. Every line should show ✓.

Remove: `node scripts/install.mjs --uninstall`. Keep the cloned folder where it is: the apps run the scripts from there.

**Installing through an agent:** ask Claude Code, Codex or Antigravity to "clone https://github.com/HoaNguyen55/agents_cli_mcp into a permanent folder and install it by following its AGENTS.md". The agent runbook is [references/INSTALL.md](references/INSTALL.md).

## Use

Tell any chat: "send this to the chat called *Release notes*" or "ask the Codex chat *API review* what it found". Agents read `SKILL.md` and use the tools `nexus_send`, `nexus_reply`, `nexus_inbox`, `nexus_find` and `nexus_history`.

## How delivery works

| Target | Idle chat | Busy chat |
|---|---|---|
| Claude Code | `asyncRewake` hook (`claude-watch`) wakes it | delivered when the current turn ends |
| Codex | `codex queue` starts a turn | Codex hooks (`codex-hook`) add it to the running turn after the next tool call, or as the follow-up prompt when the turn ends |
| Antigravity | the `agy-deliver` sidecar runs `agentapi send-message` | same |
| Waiting in `nexus_inbox(wait)` | instant | instant |

Antigravity only lets its own child processes call `agentapi`, so delivery runs as an Antigravity sidecar. The newest sidecar takes over and older ones exit by themselves.

Chat titles are read straight from each app's own store: Claude `claude-code-sessions` (CLI on Linux: `~/.claude/sessions`), Codex `session_index.jsonl`, Antigravity `annotations`. Each message is one file under `data/mail/<key>/{inbox,read,sent}`, written atomically and watched with `fs.watch`.

These delivery paths rely on recent app features (`codex queue`, Codex hooks, Antigravity sidecars and `agentapi`, Claude `asyncRewake` hooks). An app update can change them; run `--check` after updating an app.

## Troubleshooting

- Look up the message ID in `data/wake.log` to check whether the Claude or Codex hook picked it up. Hook receipts include the session key, message IDs and delay in milliseconds. A sender's `wake` status indicates an attempted wake. Only a reply confirms that the agent responded.
- For a message read with `nexus_inbox`, pass its `ref` field to `nexus_reply`. This keeps the conversation tied to the original chat even if another chat has a similar title.
- `data/agy-deliver.log`: the Antigravity sidecar. A `start` line with `"env_ok":true` means it runs inside Antigravity.
- A message that cannot be delivered yet stays in the recipient's inbox and is never lost; the recipient can read it with `nexus_inbox`.

## Files

- `SKILL.md`: what agents read when they use the tools (standard [Agent Skills](https://agentskills.io) format; the installer links it as `ui-nexus-agent`).
- `references/INSTALL.md`, `AGENTS.md`: install and repair runbook for agents, read only when needed.
- `scripts/install.mjs`: installer, `--check` (every ✗ line prints a fix), `--uninstall`.
- `scripts/nexus-core.mjs` handles chat discovery and delivery for each app.
- `scripts/nexus-mail.mjs` handles mailbox storage, reply references and hook receipts.
- `scripts/nexus-mcp.mjs`: MCP server (5 tools).
- `scripts/nexus.mjs`: CLI and the hook and sidecar entry points.
- `tests/`: isolated tests with fake chat stores and a fake home folder, never touching real chats or configs: `npm test`.

## Author

vuKhang ([khangvicky](https://github.com/khangvicky)).

## License

MIT, see `LICENSE`. Keep the copyright notice when you copy or modify this code.
