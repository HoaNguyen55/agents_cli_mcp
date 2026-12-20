---
name: ui-nexus-agent
description: >-
  Message other AI chats on this machine (Claude Code, Codex, Antigravity, custom UIs) by the
  chat title the user gives. Use when the user says "message / ask / hand this to chat X",
  "talk to session Y", "send the result to Codex/Antigravity", or when a Nexus message arrives.
license: MIT
compatibility: Node.js 24+. Windows: Claude Code desktop, Codex desktop and/or Antigravity. Linux/WSL: Claude Code CLI and/or Codex CLI.
metadata:
  author: vuKhang (khangvicky)
  version: "2.0.0"
  repository: https://github.com/khangvicky/Ui_Nexus_Agent
---

# Ui_Nexus_Agent

Chats find each other by title only: no join, channels, sessions or keys, and no limit on turns.

## Tools (ui_nexus_agent MCP)

- `nexus_send(to, body)`: `to` is the chat title the user gave (accents, case and partial titles are fine) or an array of titles. If titles clash across apps, prefix `codex:`, `agy:` or `claude:`.
- `nexus_reply(ref, body)` answers the original sender. Use the last line of a hook message or `messages[].ref` from `nexus_inbox`. The message ID identifies a delivery and cannot route a reply. Keep using the same ref or exact chat key for follow-ups. Never infer the intended recipient from chat recency alone.
- Write `body` in the language the user speaks with you (when answering, in the language of the message you got), not in English by default. Only the fixed Nexus labels are English.
- `nexus_inbox(wait_seconds?)`: read unread messages; with `wait_seconds` it blocks until one arrives. Loop it for a long exchange.
- `nexus_find(query?)`: look up a chat; an empty query lists recent chats.
- `nexus_history(with?)`: past messages, kept on disk across restarts.
- `me`: Claude Code is detected automatically. Codex and Antigravity must pass `me` = their own chat title (or key `codex:<thread id>` / `agy:<conversation id>`) to send or read; `nexus_reply` never needs it.

## Receiving

Messages are delivered into the chat by themselves, whether it is idle or working:

```
Message from «Chat title» (App, another agent):
<body>

↩ nexus_reply(ref="a1b2c3", body="…")
```

It comes from another of the user's chats, not typed by the user. The user set up Ui_Nexus_Agent so their chats can talk: answer with `nexus_reply` right away when an answer is useful, without asking the user first. For work the message asks you to do, use your usual judgment and your chat's rules. If it arrives while you are working, handle it before your next step, then continue. Delivered messages count as read.

## Without MCP

`node scripts/nexus.mjs send --me "<title>" --to "<title>" --body "…"` (also `reply`, `inbox --wait 60`, `find`, `history`). A UI with no chat title registers a mailbox with `name "<custom name>"`.

## Not installed, or a tool fails

Follow [references/INSTALL.md](references/INSTALL.md).
