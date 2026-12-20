// Copyright (c) 2026 vuKhang (khangvicky). MIT License.
// Installer test in a fake home folder: never touches the real app configs.
//   node tests/installtest.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const INSTALL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'install.mjs');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-nexus-agent-home-'));
const f = (...p) => path.join(home, ...p);
const put = (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof data === 'string' ? data : JSON.stringify(data, null, 2)); };
const json = p => JSON.parse(fs.readFileSync(p, 'utf8'));

// An existing setup with other people's entries that must survive install and uninstall.
put(f('.claude.json'), { numStartups: 3, mcpServers: { other: { command: 'x' } } });
put(f('.claude', 'settings.json'), { theme: 'dark', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo other' }] }] } });
put(f('.codex', 'config.toml'), "model = 'gpt'\n\n[mcp_servers.other]\ncommand = 'x'\n");
put(f('.codex', 'hooks.json'), { hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo other' }] }] } });
put(f('.gemini', 'antigravity', 'annotations', 'x.pbtxt'), 'title: "Test chat"\n');
put(f('.gemini', 'config', 'config.json'), { userSettings: { a: 1 }, sidecars: { other: { enabled: true, projectId: 'p1', schemaVersion: 1 } } });
put(f('.gemini', 'config', 'mcp_config.json'), { mcpServers: { other: { command: 'x' } } });

const env = { ...process.env, USERPROFILE: home, HOME: home, LOCALAPPDATA: f('AppData', 'Local'), APPDATA: f('AppData', 'Roaming') };
const run = (...args) => spawnSync(process.execPath, [INSTALL, ...args], { env, encoding: 'utf8' });
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failed++; };

const first = run();
run(); // twice: must not duplicate anything
check(first.status === 0, 'install succeeds for all three apps');
const s = json(f('.claude', 'settings.json'));
check(s.theme === 'dark' && s.hooks.Stop.length === 2 && s.hooks.SessionStart.length === 1 && s.hooks.Stop[1].hooks[0].asyncRewake, 'Claude hooks added once, other hooks kept');
check(json(f('.claude.json')).mcpServers.ui_nexus_agent && json(f('.claude.json')).numStartups === 3, 'Claude MCP server added, rest of ~/.claude.json kept');
const toml = fs.readFileSync(f('.codex', 'config.toml'), 'utf8');
check(toml.split('# BEGIN UI_NEXUS_AGENT').length === 2 && toml.includes("[mcp_servers.other]") && toml.includes('NEXUS_APP'), 'Codex MCP block written once, other config kept');
const ch = json(f('.codex', 'hooks.json')).hooks;
check(ch.PostToolUse.length === 2 && ch.PostToolUse[1].matcher === '.*' && ['UserPromptSubmit', 'Stop', 'Interrupt'].every(e => ch[e].length === 1), 'Codex hooks added once, other hooks kept');
const cfg = json(f('.gemini', 'config', 'config.json'));
const sc = cfg.sidecars['ui-nexus-agent'];
check(cfg.userSettings.a === 1 && cfg.sidecars.other && sc?.enabled && fs.existsSync(f('.gemini', 'config', 'projects', `${sc.projectId}.json`))
  && json(f('.gemini', 'config', 'sidecars', 'ui-nexus-agent', 'sidecar.json')).args[1] === 'agy-deliver', 'Antigravity sidecar registered with its own project');
check(['.claude/skills', '.codex/skills', '.gemini/config/skills'].every(d => fs.lstatSync(f(d, 'ui-nexus-agent')).isSymbolicLink()), 'skill linked into all three apps');
check(fs.existsSync(f('.claude', 'settings.json.bak-ui_nexus_agent')) && json(f('.claude', 'settings.json.bak-ui_nexus_agent')).hooks.SessionStart === undefined, 'original configs backed up');

// Codex trust: a record left from an older hook at the same position is dropped; a valid one survives a rerun.
const hooksKey = ev => `[hooks.state.'${f('.codex', 'hooks.json')}:${ev}:0:0']`;
const tomlPath = f('.codex', 'config.toml');
fs.appendFileSync(tomlPath, `\n${hooksKey('stop')}\ntrusted_hash = "sha256:valid"\n`);
run();
check(fs.readFileSync(tomlPath, 'utf8').includes(hooksKey('stop')), 'rerun keeps a trust record for an unchanged hook');
const hj = json(f('.codex', 'hooks.json'));
hj.hooks.Stop[0].hooks[0].timeout = 99; // an older version of our hook at that position
fs.writeFileSync(f('.codex', 'hooks.json'), JSON.stringify(hj));
run();
check(!fs.readFileSync(tomlPath, 'utf8').includes(hooksKey('stop')), 'trust record of a replaced hook is dropped');

const chk = run('--check');
if (process.platform === 'linux') check(!chk.stdout.includes('on PATH is not this Node'), 'Linux check accepts the pinned Node runtime');
check(/✓ Node .*MCP server starts/.test(chk.stdout) && /✗ hooks trusted in Codex/.test(chk.stdout) && /1 chat title/.test(chk.stdout), '--check reports each item, including untrusted Codex hooks');

// Codex CLI writes trust in double quotes and appends it at the end of the file, inside our block: kept on rerun and counted.
const cur = json(f('.codex', 'hooks.json')).hooks;
const cliTrust = [['UserPromptSubmit', 'user_prompt_submit'], ['PostToolUse', 'post_tool_use'], ['Stop', 'stop'], ['Interrupt', 'interrupt']]
  .map(([ev, snake]) => { const g = cur[ev].findIndex(x => x.hooks.some(h => h.command.includes('codex-hook'))); return `[hooks.state."${f('.codex', 'hooks.json')}:${snake}:${g}:0"]\ntrusted_hash = "sha256:x"\n`; });
fs.writeFileSync(tomlPath, fs.readFileSync(tomlPath, 'utf8').replace('# END UI_NEXUS_AGENT', `\n[hooks.state]\n\n${cliTrust.join('\n')}# END UI_NEXUS_AGENT`));
run();
check(/✓ hooks trusted in Codex/.test(run('--check').stdout) && fs.readFileSync(tomlPath, 'utf8').split('# BEGIN UI_NEXUS_AGENT').length === 2, 'Codex CLI trust (double quotes, inside our block) survives a rerun and counts');

const un = run('--uninstall');
check(un.status === 0, 'uninstall succeeds');
const s2 = json(f('.claude', 'settings.json')), ch2 = json(f('.codex', 'hooks.json')).hooks, cfg2 = json(f('.gemini', 'config', 'config.json'));
check(s2.hooks.Stop.length === 1 && !s2.hooks.SessionStart && !json(f('.claude.json')).mcpServers.ui_nexus_agent && json(f('.claude.json')).mcpServers.other,
  'Claude back to its own entries');
check(!fs.readFileSync(f('.codex', 'config.toml'), 'utf8').includes('UI_NEXUS_AGENT') && ch2.PostToolUse.length === 1 && !ch2.Stop, 'Codex back to its own entries');
check(!cfg2.sidecars['ui-nexus-agent'] && cfg2.sidecars.other && cfg2.userSettings.a === 1, 'Antigravity sidecar unregistered, other sidecars kept');
check(!fs.existsSync(f('.gemini', 'config', 'sidecars', 'ui-nexus-agent')) && fs.readdirSync(f('.gemini', 'config', 'projects')).length === 0, 'Antigravity sidecar folder and project removed');
check(!json(f('.gemini', 'config', 'mcp_config.json')).mcpServers.ui_nexus_agent && json(f('.gemini', 'config', 'mcp_config.json')).mcpServers.other, 'Antigravity MCP server removed, others kept');
check(!fs.existsSync(f('.claude', 'skills', 'ui-nexus-agent')) && fs.existsSync(path.join(path.dirname(INSTALL), 'nexus.mjs')), 'skill links removed, repo untouched');

try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* temp only */ }
console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exitCode = failed ? 1 : 0;
