# Installing Ui_Nexus_Agent (for agents)

Read this only to install, repair or remove Ui_Nexus_Agent. Run every command from the repository root.

## 1. Before installing

- `node --version` must print v24 or newer. If Node is missing or older, ask the user before installing it (for example `winget install OpenJS.NodeJS`).
- The repository must live in a permanent folder: the apps run the scripts from there. Never install from Temp, Downloads or an archive you will delete. If the user named no folder, ask, or suggest `%USERPROFILE%\Tools\Ui_Nexus_Agent` (`~/Tools/Ui_Nexus_Agent` on Linux/WSL).
- The installer writes to `~/.claude`, `~/.claude.json`, `~/.codex` and `~/.gemini`. If your sandbox blocks writes there, ask the user to approve the command.

## 2. Install

```
node scripts/install.mjs
```

It sets up every app it finds (Claude Code, Codex, Antigravity), backs up each config file once as `<file>.bak-ui_nexus_agent`, and is safe to run again.

## 3. Steps only the user can do

Tell the user exactly this:
1. Restart Claude Code, Codex and Antigravity, and open new chats.
2. In Codex: Settings > Hooks > "Trust all" for the 4 Ui_Nexus_Agent hooks (Codex CLI: choose "Trust all" when the TUI asks to trust them).

## 4. Verify

```
node scripts/install.mjs --check
```

Every line must show ✓. Each ✗ line prints a `fix:` line under it. Apply the fix, then run `--check` again. Items that only the user can fix (Codex hook trust, restarting an app) go back to the user. Do not edit app config files by hand.

Then confirm that chats are visible:

```
node scripts/nexus.mjs find
```

## 5. If something still fails

- `data/agy-deliver.log`: Antigravity delivery. A `start` line with `"env_ok":true` means it runs inside Antigravity.
- Check `data/wake.log` for Claude and Codex hook receipts by message ID and for queued Codex or Antigravity deliveries.
- A message that cannot be delivered stays in the recipient's inbox and is never lost.

Report the exact `--check` output to the user.

## Remove

```
node scripts/install.mjs --uninstall
```

It removes only what the installer added. The repository folder and its `data/` stay; delete them yourself only if the user asks.
