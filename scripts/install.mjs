#!/usr/bin/env node
// Ui_Nexus_Agent installer. Copyright (c) 2026 vuKhang (khangvicky). MIT License.
//   node scripts/install.mjs              install for every app found (Claude Code, Codex, Antigravity)
//   node scripts/install.mjs --check      verify the install, app by app
//   node scripts/install.mjs --uninstall  remove everything this installer added
// Every config file is backed up once (<file>.bak-ui_nexus_agent) before its first change.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..').replace(/\\/g, '/');
const HOME = os.homedir();
const NODE = process.execPath.replace(/\\/g, '/');
const MCP = `${ROOT}/scripts/nexus-mcp.mjs`, CLI = `${ROOT}/scripts/nexus.mjs`;
const NAME = 'ui_nexus_agent', SKILL = 'ui-nexus-agent', SIDECAR = 'ui-nexus-agent';
const P = {
  claudeDir: path.join(HOME, '.claude'), claudeJson: path.join(HOME, '.claude.json'),
  claudeSettings: path.join(HOME, '.claude', 'settings.json'), claudeSkills: path.join(HOME, '.claude', 'skills'),
  codexDir: path.join(HOME, '.codex'), codexToml: path.join(HOME, '.codex', 'config.toml'),
  codexHooks: path.join(HOME, '.codex', 'hooks.json'), codexSkills: path.join(HOME, '.codex', 'skills'),
  agyDir: path.join(HOME, '.gemini', 'antigravity'), agyMcp: path.join(HOME, '.gemini', 'config', 'mcp_config.json'),
  agyConfig: path.join(HOME, '.gemini', 'config', 'config.json'), agyProjects: path.join(HOME, '.gemini', 'config', 'projects'),
  agySidecar: path.join(HOME, '.gemini', 'config', 'sidecars', SIDECAR), agySkills: path.join(HOME, '.gemini', 'config', 'skills'),
};
const CODEX_EVENTS = [['UserPromptSubmit', 'user_prompt_submit'], ['PostToolUse', 'post_tool_use'], ['Stop', 'stop'], ['Interrupt', 'interrupt']];
const BEGIN = '# BEGIN UI_NEXUS_AGENT', END = '# END UI_NEXUS_AGENT';

// Keep Linux hooks pinned to the installer runtime, independent of the app's PATH.
const onPath = process.platform === 'win32' && spawnSync('where', ['node'], { encoding: 'utf8' }).stdout?.split(/\r?\n/)[0]?.trim().replace(/\\/g, '/');
const HOOK_NODE = onPath && onPath.toLowerCase() === NODE.toLowerCase() ? 'node' : `"${NODE}"`;
const claudeCmd = `${HOOK_NODE} "${CLI}" claude-watch`, codexCmd = `${HOOK_NODE} "${CLI}" codex-hook`;
const RUN = 'run node scripts/install.mjs, then restart the app';
const ours = cmd => typeof cmd === 'string' && cmd.replace(/\\/g, '/').toLowerCase().includes(CLI.toLowerCase());

const exists = p => fs.existsSync(p);
const readJson = (f, fb = {}) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (exists(f)) throw new Error(`${f} is not valid JSON: ${e.message}`); return fb; } };
function backup(f) { if (exists(f) && !exists(`${f}.bak-ui_nexus_agent`)) fs.copyFileSync(f, `${f}.bak-ui_nexus_agent`); }
function writeFile(f, text, own = false) { // own: a file only this installer writes, no backup
  if (!own) backup(f);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.ui_nexus_agent-tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, f);
}
const writeJson = (f, o, own) => writeFile(f, JSON.stringify(o, null, 2) + '\n', own);
function editJson(f, fn) { const o = readJson(f); fn(o); writeJson(f, o); }

// Skill folders are junctions to this repo, so every app reads the same SKILL.md.
function link(dir) {
  const at = path.join(dir, SKILL);
  let st = null; try { st = fs.lstatSync(at); } catch { /* none */ }
  if (st && !st.isSymbolicLink()) throw new Error(`${at} exists and is not a link; move it away first.`);
  if (st) fs.unlinkSync(at); // removes the link only, never its target
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(ROOT, at, 'junction');
}
function unlink(dir) {
  const at = path.join(dir, SKILL);
  try { if (fs.lstatSync(at).isSymbolicLink()) fs.unlinkSync(at); } catch { /* none */ }
}
const linkTarget = dir => { try { return fs.realpathSync(path.join(dir, SKILL)).replace(/\\/g, '/').toLowerCase(); } catch { return null; } };

const mcpEntry = app => ({ type: 'stdio', command: NODE, args: [MCP], env: { NEXUS_APP: app } });
function hookList(list = [], cmd, extra, add) { // drop our old entries, optionally add the current one
  const kept = list.map(g => ({ ...g, hooks: (g.hooks || []).filter(h => !ours(h.command)) })).filter(g => g.hooks.length);
  if (add) kept.push({ ...extra.group, hooks: [{ type: 'command', command: cmd, ...extra.hook }] });
  return kept;
}

// ------------------------------------------------------------------- apps
const apps = {
  claude: {
    label: 'Claude Code', present: () => exists(P.claudeDir) || exists(P.claudeJson),
    install() {
      editJson(P.claudeJson, o => { o.mcpServers = { ...o.mcpServers, [NAME]: mcpEntry('claude') }; });
      editJson(P.claudeSettings, o => {
        o.hooks ||= {};
        const hook = { asyncRewake: true, timeout: 86400, rewakeMessage: '[Nexus]', rewakeSummary: 'Nexus: new message' };
        for (const ev of ['SessionStart', 'Stop']) o.hooks[ev] = hookList(o.hooks[ev], claudeCmd, { group: {}, hook }, true);
      });
      link(P.claudeSkills);
    },
    uninstall() {
      if (exists(P.claudeJson)) editJson(P.claudeJson, o => { if (o.mcpServers) delete o.mcpServers[NAME]; });
      if (exists(P.claudeSettings)) editJson(P.claudeSettings, o => {
        for (const ev of ['SessionStart', 'Stop']) if (o.hooks?.[ev]) { o.hooks[ev] = hookList(o.hooks[ev]); if (!o.hooks[ev].length) delete o.hooks[ev]; }
      });
      unlink(P.claudeSkills);
    },
    check() {
      const s = readJson(P.claudeSettings), m = readJson(P.claudeJson).mcpServers?.[NAME];
      return [
        ['MCP server in ~/.claude.json', m?.args?.[0] === MCP, RUN],
        ['SessionStart + Stop hooks (wake idle chats)', ['SessionStart', 'Stop'].every(ev => (s.hooks?.[ev] || []).some(g => g.hooks?.some(h => ours(h.command) && h.asyncRewake))), RUN],
        ['skill link', linkTarget(P.claudeSkills) === ROOT.toLowerCase(), RUN],
      ];
    },
  },
  codex: {
    label: 'Codex', present: () => exists(P.codexDir),
    install() {
      const block = [BEGIN, `[mcp_servers.${NAME}]`, `command = ${JSON.stringify(NODE)}`, `args = [${JSON.stringify(MCP)}]`,
        'startup_timeout_sec = 10', 'tool_timeout_sec = 3700', '', `[mcp_servers.${NAME}.env]`, "NEXUS_APP = 'codex'", END].join('\n');
      const before = hookDefs(readJson(P.codexHooks).hooks);
      editJson(P.codexHooks, o => {
        o.hooks ||= {};
        for (const [ev] of CODEX_EVENTS) {
          const hook = { timeout: ev === 'Interrupt' ? 3 : 15, ...(ev === 'UserPromptSubmit' || ev === 'PostToolUse' ? { additionalContextLimit: 20000 } : {}) };
          o.hooks[ev] = hookList(o.hooks[ev], codexCmd, { group: ev === 'PostToolUse' ? { matcher: '.*' } : {}, hook }, true);
        }
      });
      // Codex keeps a trust record per hook position. Where our hook now differs from what was there,
      // drop that record, so Codex asks the user to trust it again and --check does not report stale trust.
      const after = hookDefs(readJson(P.codexHooks).hooks);
      const changed = [...after].filter(([k, def]) => before.get(k) !== def).map(([k]) => k);
      const toml = exists(P.codexToml) ? fs.readFileSync(P.codexToml, 'utf8') : '';
      writeFile(P.codexToml, stripTrust(stripBlock(toml), changed).replace(/\s*$/, '\n\n') + block + '\n');
      link(P.codexSkills);
    },
    uninstall() {
      if (exists(P.codexToml)) writeFile(P.codexToml, stripBlock(fs.readFileSync(P.codexToml, 'utf8')));
      if (exists(P.codexHooks)) editJson(P.codexHooks, o => {
        for (const [ev] of CODEX_EVENTS) if (o.hooks?.[ev]) { o.hooks[ev] = hookList(o.hooks[ev]); if (!o.hooks[ev].length) delete o.hooks[ev]; }
      });
      unlink(P.codexSkills);
    },
    check() {
      const toml = exists(P.codexToml) ? fs.readFileSync(P.codexToml, 'utf8') : '';
      const hooks = readJson(P.codexHooks).hooks || {};
      const where = ev => (hooks[ev] || []).findIndex(g => g.hooks?.some(h => ours(h.command)));
      // Codex records a hook the user trusted as a [hooks.state.'<hooks.json>:<event>:<group>:<hook>'] table with a trusted_hash.
      const lines = toml.split(/\r?\n/).map(l => l.trim());
      const trusted = CODEX_EVENTS.every(([ev, snake]) => {
        const g = where(ev);
        if (g < 0) return false;
        const heads = trustHeads(`${P.codexHooks}:${snake}:${g}:${hooks[ev][g].hooks.findIndex(x => ours(x.command))}`);
        return lines.some((l, i) => heads.includes(l) && lines[i + 1]?.startsWith('trusted_hash'));
      });
      return [
        ['MCP server in ~/.codex/config.toml', toml.includes(BEGIN) && toml.includes(JSON.stringify(MCP)), RUN],
        ['4 hooks in ~/.codex/hooks.json (mail reaches a busy chat)', CODEX_EVENTS.every(([ev]) => where(ev) >= 0), RUN],
        ['hooks trusted in Codex', trusted, 'the user opens Codex > Settings > Hooks and clicks "Trust all" (an agent cannot do this); until then mail to a busy Codex chat waits for the turn to end'],
        ['skill link', linkTarget(P.codexSkills) === ROOT.toLowerCase(), RUN],
      ];
    },
  },
  agy: {
    label: 'Antigravity', present: () => exists(P.agyDir),
    install() {
      editJson(P.agyMcp, o => { o.mcpServers = { ...o.mcpServers, [NAME]: { command: NODE, args: [MCP], env: { NEXUS_APP: 'agy' } } }; });
      // Antigravity lets only its own children call agentapi, so delivery runs as a registered sidecar with its own project.
      const cfg = readJson(P.agyConfig);
      const projectId = cfg.sidecars?.[SIDECAR]?.projectId || crypto.randomUUID();
      writeJson(path.join(P.agyProjects, `${projectId}.json`), {
        id: projectId, name: SIDECAR, projectResources: {}, permissionGrants: { permissionGrants: {}, v2Migrated: true }, settings: {}, sidecar: { sidecarId: SIDECAR },
      }, true);
      writeJson(path.join(P.agySidecar, 'sidecar.json'), {
        command: NODE, args: [CLI, 'agy-deliver'], restart_policy: 'on-failure',
        display_name: 'Ui_Nexus_Agent delivery', description: 'Delivers Ui_Nexus_Agent messages into Antigravity chats.',
      }, true);
      editJson(P.agyConfig, o => { o.sidecars = { ...o.sidecars, [SIDECAR]: { enabled: true, projectId, schemaVersion: 1 } }; });
      link(P.agySkills);
    },
    uninstall() {
      if (exists(P.agyMcp)) editJson(P.agyMcp, o => { if (o.mcpServers) delete o.mcpServers[NAME]; });
      if (exists(P.agyConfig)) editJson(P.agyConfig, o => {
        const id = o.sidecars?.[SIDECAR]?.projectId;
        if (id) fs.rmSync(path.join(P.agyProjects, `${id}.json`), { force: true });
        if (o.sidecars) delete o.sidecars[SIDECAR];
      });
      fs.rmSync(path.join(P.agySidecar, 'sidecar.json'), { force: true });
      try { fs.rmdirSync(P.agySidecar); } catch { /* not empty or absent */ }
      unlink(P.agySkills);
    },
    check() {
      const cfg = readJson(P.agyConfig).sidecars?.[SIDECAR];
      const sc = readJson(path.join(P.agySidecar, 'sidecar.json'));
      const log = path.join(ROOT, 'data', 'agy-deliver.log');
      // Only a start logged after the sidecar was (re)registered counts, not one from an older setup.
      const since = (() => { try { return fs.statSync(path.join(P.agySidecar, 'sidecar.json')).mtimeMs; } catch { return Infinity; } })();
      const started = exists(log) && fs.readFileSync(log, 'utf8').split('\n').slice(-200).some(l => {
        try { const e = JSON.parse(l); return e.event === 'start' && e.env_ok && Date.parse(e.at) > since; } catch { return false; }
      });
      return [
        ['MCP server in ~/.gemini/config/mcp_config.json', readJson(P.agyMcp).mcpServers?.[NAME]?.args?.[0] === MCP, RUN],
        ['delivery sidecar registered', Boolean(cfg?.enabled && exists(path.join(P.agyProjects, `${cfg.projectId}.json`)) && sc.args?.[0] === CLI), RUN],
        ['sidecar has started inside Antigravity', started, 'restart Antigravity and wait 30 s; if it stays ✗, read data/agy-deliver.log'],
        ['skill link', linkTarget(P.agySkills) === ROOT.toLowerCase(), RUN],
      ];
    },
  },
};
// Codex trust keys look like `<hooks.json path>:<event_snake>:<group>:<hook>`; map each to its hook definition.
function hookDefs(hooks = {}) {
  const out = new Map();
  for (const [ev, snake] of CODEX_EVENTS) (hooks[ev] || []).forEach((g, gi) => (g.hooks || []).forEach((h, hi) =>
    out.set(`${P.codexHooks}:${snake}:${gi}:${hi}`, JSON.stringify({ matcher: g.matcher, ...h }))));
  return out;
}
// Codex desktop writes the key in single quotes, Codex CLI in double quotes.
const trustHeads = k => [`[hooks.state.'${k}']`, `[hooks.state."${k}"]`];
function stripTrust(toml, keys) {
  if (!keys.length) return toml;
  const lines = toml.split(/\r?\n/), out = [];
  for (let i = 0; i < lines.length; i++) {
    if (keys.some(k => trustHeads(k).includes(lines[i].trim()))) {
      while (i + 1 < lines.length && lines[i + 1].trim() && !lines[i + 1].trim().startsWith('[')) i++;
      continue;
    }
    out.push(lines[i]);
  }
  return out.join('\n');
}
function stripBlock(toml) {
  const a = toml.indexOf(BEGIN), b = toml.indexOf(END);
  if (a < 0 || b < a) return toml;
  // Codex appends its own tables (hook trust) at the end of the file, which can be inside our block: keep them.
  const inner = toml.slice(a + BEGIN.length, b), i = inner.search(new RegExp(`^\\[(?!mcp_servers\\.${NAME}[.\\]])`, 'm'));
  const kept = i < 0 ? '' : inner.slice(i).trim() + '\n';
  return (toml.slice(0, a).replace(/\s*$/, '\n') + kept + toml.slice(b + END.length).replace(/^\s*/, '')).replace(/^\n+$/, '');
}

// The MCP server must start and list its tools.
function mcpHandshake() {
  return new Promise(res => {
    const c = spawn(NODE, [MCP], { env: { ...process.env, NEXUS_APP: 'codex' } });
    let buf = '';
    const t = setTimeout(() => { c.kill(); res(false); }, 8000);
    c.stdout.on('data', d => {
      buf += d;
      const list = buf.split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).find(m => m?.id === 2);
      if (list) { clearTimeout(t); c.stdin.end(); res(list.result?.tools?.some(x => x.name === 'nexus_send') === true); }
    });
    c.on('error', () => res(false));
    c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check', version: '1' } } }) + '\n');
    c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  });
}

// --------------------------------------------------------------------- main
const mode = process.argv.includes('--uninstall') ? 'uninstall' : process.argv.includes('--check') ? 'check' : 'install';
const major = Number(process.versions.node.split('.')[0]);
if (!['win32', 'linux'].includes(process.platform)) console.log('! Ui_Nexus_Agent is built for Windows and Linux/WSL; other systems are untested.');
if (major < 24) { console.log(`✗ Node ${process.versions.node}: Ui_Nexus_Agent needs Node 24 or newer.`); process.exit(1); }
const found = Object.entries(apps).filter(([, a]) => a.present());
if (!found.length && mode !== 'uninstall') { console.log('No Claude Code, Codex or Antigravity data found in your home folder. Open one of the apps once, then run again.'); process.exit(1); }

let bad = 0;
if (mode === 'check') {
  const ok = await mcpHandshake();
  console.log(`${ok ? '✓' : '✗'} Node ${process.versions.node}, MCP server starts and lists its tools`);
  if (!ok) { bad++; console.log('    fix: run node scripts/nexus-mcp.mjs and read the error'); }
  if (process.platform === 'win32' && HOOK_NODE !== 'node') console.log(`! "node" on PATH is not this Node; hooks call ${NODE} directly.`);
  const { directory } = await import('./nexus-core.mjs');
  const chats = await directory({ fresh: true });
  for (const [id, a] of found) {
    const n = chats.filter(e => e.app === id && e.title).length;
    console.log(`\n${a.label}: ${n} chat title(s) found`);
    for (const [what, pass, fix] of a.check()) {
      console.log(`  ${pass ? '✓' : '✗'} ${what}`);
      if (!pass) { bad++; console.log(`      fix: ${fix}`); }
    }
  }
  console.log(bad ? `\n${bad} item(s) need attention.` : '\nAll good.');
} else {
  for (const [, a] of mode === 'install' ? found : Object.entries(apps)) {
    try { a[mode](); console.log(`✓ ${a.label}: ${mode === 'install' ? 'installed' : 'removed'}`); }
    catch (e) { bad++; console.log(`✗ ${a.label}: ${e.message}`); }
  }
  if (mode === 'install') {
    console.log('\nNext:');
    console.log('  1. Restart the apps (and open new Claude chats) so they load the ui_nexus_agent MCP server.');
    if (apps.codex.present()) console.log('  2. Codex: Settings > Hooks > "Trust all" for the 4 Ui_Nexus_Agent hooks (lets mail reach a busy chat).');
    console.log('  3. Run: node scripts/install.mjs --check');
  }
}
process.exitCode = bad ? 1 : 0;
