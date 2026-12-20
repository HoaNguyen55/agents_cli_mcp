// Copyright (c) 2026 vuKhang (khangvicky). MIT License.
// Ui_Nexus_Agent core. Each chat has a mailbox keyed by its own app id and is
// found by its title. Every message is one file (atomic write + fs.watch): no
// daemon, no shared state, no lock on the send path.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, 'nexus.mjs');
export const DATA = process.env.NEXUS_DATA_DIR || path.join(here, '..', 'data');
const HOME = os.homedir();
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const WIN = process.platform === 'win32';
// Claude Code CLI (Linux/WSL) writes one <pid>.json per running session here, with its name and sessionId.
const CLI_SESSIONS = process.env.NEXUS_CLAUDE_SESSIONS || path.join(HOME, '.claude', 'sessions');
const SOURCES = {
  claude: process.env.NEXUS_CLAUDE_DIRS?.split(';') ?? (WIN ? [path.join(LOCAL, 'Claude-Data'), path.join(process.env.APPDATA || '', 'Claude')] : []),
  codex: process.env.NEXUS_CODEX_INDEX || path.join(HOME, '.codex', 'session_index.jsonl'),
  agy: process.env.NEXUS_AGY_DIR || path.join(HOME, '.gemini', 'antigravity', 'annotations'),
};
export const APP_LABEL = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', name: 'custom name' };
const APP_ALIAS = { claude: 'claude', codex: 'codex', agy: 'agy', antigravity: 'agy', name: 'name' };
// Codex/Antigravity get the wake text as a command-line argument (Windows caps the whole line at 32767
// chars, quotes get escaped); Claude gets it through the hook's stderr, which has no such cap.
const CMDLINE_TEXT_LIMIT = 26000;

export const norm = s => String(s ?? '').replace(/[đĐ]/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const keyOf = e => `${e.app}:${e.id}`;
export const label = e => `${e.title || e.id} (${APP_LABEL[e.app] || e.app})`;
const safe = key => key.replace(/[^A-Za-z0-9_.-]/g, '_');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const err = (message, extra) => Object.assign(new Error(message), extra);
const box = (key, sub) => path.join(DATA, 'mail', safe(key), sub);
const pub = e => ({ key: keyOf(e), app: e.app, title: e.title || e.id });
const brief = e => ({ key: keyOf(e), title: label(e) });

async function readJson(file, fallback = null) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; }
}
async function writeAtomic(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, typeof data === 'string' ? data : JSON.stringify(data));
  await fsp.rename(tmp, file);
}
async function listDir(dir) {
  try { return await fsp.readdir(dir, { withFileTypes: true }); } catch { return []; }
}
async function listMsgs(dir) {
  return (await listDir(dir)).filter(e => e.isFile() && e.name.endsWith('.json')).map(e => e.name).sort();
}
const readPid = async file => Number(await fsp.readFile(file, 'utf8').catch(() => ''));
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function run(exe, args, timeout = 30000) {
  return new Promise(res => {
    let out = '';
    const c = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const keep = d => { if (out.length < 8000) out += d; };
    c.stdout.on('data', keep); c.stderr.on('data', keep);
    const t = setTimeout(() => c.kill(), timeout);
    c.on('error', e => { clearTimeout(t); res({ code: -1, out: e.message }); });
    c.on('close', code => { clearTimeout(t); res({ code, out: out.trim() }); });
  });
}
const ps = command => run('powershell.exe', ['-NoProfile', '-Command', command]).then(r => r.out);

// Wait until `dir` holds a message, `stop()` says so, or `ms` passes (fs.watch + 1 s poll as a safety net).
function waitMail(dir, { ms = Infinity, stop = null } = {}) {
  return new Promise(res => {
    let done = false, watcher = null;
    const finish = n => { if (done) return; done = true; watcher?.close(); clearInterval(poll); clearTimeout(timer); res(n); };
    const check = async () => {
      if (stop && await stop()) return finish([]);
      const n = await listMsgs(dir); if (n.length) finish(n);
    };
    try { watcher = fs.watch(fs.realpathSync.native(dir), () => check()); } catch { /* poll only */ }
    const poll = setInterval(check, 1000);
    const timer = Number.isFinite(ms) ? setTimeout(() => finish([]), ms) : null;
    check();
  });
}
// Move messages to read/ and return them (a message someone else took first is skipped).
async function take(key, names) {
  const read = box(key, 'read');
  await fsp.mkdir(read, { recursive: true });
  const out = [];
  for (const n of names) {
    const msg = await readJson(path.join(box(key, 'inbox'), n));
    if (msg && await fsp.rename(path.join(box(key, 'inbox'), n), path.join(read, n)).then(() => true, () => false)) out.push(msg);
  }
  return out;
}
async function untake(key, msgs) {
  for (const m of msgs) await fsp.rename(path.join(box(key, 'read'), `${m.id}.json`), path.join(box(key, 'inbox'), `${m.id}.json`)).catch(() => {});
}

// ---------------------------------------------------------------- directory
// Chat titles straight from each app's own store, cached per file mtime.
const fileCache = new Map();
async function cachedParse(file, parse) {
  const st = await fsp.stat(file).catch(() => null);
  if (!st) return [];
  const hit = fileCache.get(file);
  if (hit?.mtime === st.mtimeMs && hit.size === st.size) return hit.entries;
  let entries = [];
  try { entries = parse(await fsp.readFile(file, 'utf8'), st); } catch { /* half-written file */ }
  fileCache.set(file, { mtime: st.mtimeMs, size: st.size, entries });
  return entries;
}
// /proc/<pid>/stat is "pid (comm) state ppid … starttime(22) …"; comm may hold spaces, so split after the last ')'.
const statFields = pid => { try { const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return s.slice(s.lastIndexOf(')') + 2).split(' '); } catch { return []; } };
// A sessions/<pid>.json is only that process's if the start time matches too: dead sessions leave files and pids get reused.
const ownsFile = (pid, d) => alive(pid) && (!d.procStart || statFields(pid)[19] === String(d.procStart));
// Claude Code CLI sessions; a session whose process is gone counts as archived. SDK sessions are skipped.
async function scanClaudeCli() {
  const ents = (await listDir(CLI_SESSIONS)).filter(e => /^\d+\.json$/.test(e.name));
  const all = (await Promise.all(ents.map(e => cachedParse(path.join(CLI_SESSIONS, e.name), raw => {
    const d = JSON.parse(raw);
    return d.sessionId && !String(d.entrypoint).startsWith('sdk')
      ? [{ app: 'claude', id: d.sessionId, title: d.name || '', pid: d.pid, procStart: d.procStart, active: Number(d.updatedAt) || 0, cli: [d.sessionId] }] : [];
  })))).flat().map(e => ({ ...e, archived: !ownsFile(e.pid, e) }));
  return [...new Map(all.sort(byRecent).reverse().map(e => [e.id, e])).values()]; // a resumed session can leave an older file with the same id: the most recent wins
}
// Linux: walk up /proc from our parent to the Claude CLI process that owns a sessions/<pid>.json.
async function claudeCliOwner() {
  let pid = process.ppid;
  for (let i = 0; i < 8 && pid > 1; i++) {
    const d = await readJson(path.join(CLI_SESSIONS, `${pid}.json`));
    if (d?.sessionId && ownsFile(pid, d)) return { pid, sessionId: d.sessionId };
    pid = Number(statFields(pid)[1]) || 0;
  }
  return null;
}
async function scanClaude() {
  const files = [];
  const walk = async (dir, depth) => {
    for (const e of await listDir(dir)) {
      if (e.isDirectory() && depth > 0) await walk(path.join(dir, e.name), depth - 1);
      else if (/^local_.+\.json$/.test(e.name)) files.push(path.join(dir, e.name));
    }
  };
  for (const base of SOURCES.claude) {
    await walk(path.join(base, 'claude-code-sessions'), 3);
    for (const e of await listDir(base)) if (e.isDirectory()) await walk(path.join(base, e.name, 'claude-code-sessions'), 3);
  }
  return (await Promise.all(files.map(f => cachedParse(f, raw => {
    const d = JSON.parse(raw);
    const prior = (d.priorCliSessionIds || []).map(x => typeof x === 'string' ? x : x?.id || x?.sessionId);
    return d.sessionId ? [{ app: 'claude', id: d.sessionId, title: d.title || '', archived: Boolean(d.isArchived),
      active: Number(d.lastActivityAt) || 0, cli: [d.cliSessionId, d.lastAssistantCliSessionId, ...prior].filter(Boolean) }] : [];
  })))).flat().concat(WIN ? [] : await scanClaudeCli());
}
const scanCodex = () => cachedParse(SOURCES.codex, raw => {
  const byId = new Map(); // later lines rename the thread
  for (const line of raw.split('\n')) {
    try {
      const r = JSON.parse(line);
      if (r.id) byId.set(r.id, { app: 'codex', id: r.id, title: r.thread_name || byId.get(r.id)?.title || '', active: Date.parse(r.updated_at) || 0 });
    } catch { /* blank or partial line */ }
  }
  return [...byId.values()];
});
async function scanAgy() {
  const ents = (await listDir(SOURCES.agy)).filter(e => e.name.endsWith('.pbtxt'));
  return (await Promise.all(ents.map(e => cachedParse(path.join(SOURCES.agy, e.name), (raw, st) => {
    const m = raw.match(/\btitle\s*:\s*("(?:\\.|[^"\\])*")/);
    let title = ''; try { title = m ? JSON.parse(m[1]) : ''; } catch { /* odd escape: keep the chat, untitled */ }
    return [{ app: 'agy', id: e.name.slice(0, -6), title, active: st.mtimeMs }];
  })))).flat();
}
async function scanNames() {
  return Object.entries(await readJson(path.join(DATA, 'names.json'), {}))
    .map(([id, v]) => ({ app: 'name', id, title: v.title, active: v.seen || 0 }));
}
let dirCache = { at: 0, list: [] };
export async function directory({ fresh = false } = {}) {
  if (fresh || Date.now() - dirCache.at > 2000) {
    dirCache = { at: Date.now(), list: (await Promise.all([scanClaude(), scanCodex(), scanAgy(), scanNames()])).flat() };
  }
  return dirCache.list;
}
const byRecent = (a, b) => (Boolean(a.archived) - Boolean(b.archived)) || (b.active - a.active);

// Title (accent/case-insensitive, whole or partial), key "app:id", or raw id -> chat.
// Same title twice: the most recently active chat wins, the rest come back in `others`.
export async function resolve(query, { fresh = false } = {}) {
  if (query?.app && query?.id) return query;
  let q = String(query ?? '').trim();
  if (!q) throw err('Missing chat name.');
  let app = null;
  const m = q.match(/^([a-z]+)\s*:\s*(.+)$/i);
  if (m && APP_ALIAS[m[1].toLowerCase()]) { app = APP_ALIAS[m[1].toLowerCase()]; q = m[2].trim(); }
  const pool = (await directory({ fresh })).filter(e => !app || e.app === app);
  const byId = pool.find(e => e.id === q || e.cli?.includes(q));
  if (byId) return byId;
  const nq = norm(q), words = nq.split(' ');
  if (!nq) throw err(`Invalid name "${query}".`);
  const exact = pool.filter(e => norm(e.title) === nq).sort(byRecent);
  if (exact.length) return { ...exact[0], others: exact.slice(1, 6).map(brief) };
  const partial = pool.filter(e => { const t = norm(e.title); return t.includes(nq) || words.every(w => t.includes(w)); }).sort(byRecent);
  if (partial.length === 1) return partial[0];
  const live = partial.filter(e => !e.archived); // closed chats pile up over time; one live match is enough
  if (live.length === 1) return live[0];
  if (!fresh) return resolve(query, { fresh: true }); // maybe a chat created a moment ago
  if (partial.length) throw err(`"${query}" matches several chats; be more specific or use a key.`, { candidates: partial.slice(0, 8).map(brief) });
  const near = pool.map(e => ({ e, s: words.filter(w => norm(e.title).includes(w)).length })).filter(x => x.s)
    .sort((a, b) => b.s - a.s || byRecent(a.e, b.e)).slice(0, 8).map(x => brief(x.e));
  throw err(`No chat named "${query}".`, { candidates: near });
}

// Mailbox for an app with no chat titles of its own (a custom UI).
export async function registerName(name) {
  const title = String(name ?? '').trim();
  const id = norm(title).replace(/ /g, '-');
  if (!id) throw err('Invalid name.');
  const file = path.join(DATA, 'names.json');
  await writeAtomic(file, { ...await readJson(file, {}), [id]: { title, seen: Date.now() } });
  dirCache.at = 0;
  return { app: 'name', id, title };
}

// ------------------------------------------------------------------ mailbox
let seq = 0;
const newId = () => `${String(Date.now()).padStart(14, '0')}-${process.pid}-${(seq++).toString(36)}`;

export async function send({ from, to, body, wake = true }) {
  if (!body) throw err('Missing message body.');
  const sender = await resolve(from);
  const results = [];
  for (const target of await Promise.all([].concat(to).map(t => resolve(t)))) {
    const key = keyOf(target);
    const msg = { id: newId(), at: new Date().toISOString(), from: pub(sender), to: pub(target), body: String(body) };
    const file = path.join(box(key, 'inbox'), `${msg.id}.json`);
    const live = await isLive(key); // before writing: a live reader takes the mail and leaves at once
    await writeAtomic(file, msg);
    writeAtomic(path.join(box(keyOf(sender), 'sent'), `${msg.id}.json`), msg).catch(() => {});
    // still there after the write: the reader re-lists when it leaves; gone: it took the mail. Otherwise wake the chat.
    const r = { to: label(target), key, id: msg.id, delivery: live && (await isLive(key) || !fs.existsSync(file)) ? 'live' : await delivery(target, wake) };
    if (r.delivery === 'inbox' && wake) r.hint = 'The chat cannot be woken right now (app closed?): the message waits and is delivered when the chat opens.';
    if (target.others?.length) r.same_title = target.others;
    results.push(r);
  }
  return { from: label(sender), sent: results };
}
async function delivery(target, wake) {
  const key = keyOf(target);
  if (await isLive(key)) return 'live'; // the chat is inside nexus_inbox(wait) right now
  if (!wake) return 'inbox';
  if (target.app === 'codex') { spawnWaker(key); return 'wake'; }
  if (target.app === 'agy') return alive(await readPid(AGY_LOCK())) ? 'wake' : 'inbox'; // the sidecar picks it up
  if (target.app === 'claude') return alive(await readPid(watchLock(key))) ? 'wake' : 'inbox'; // the hook picks it up
  return 'inbox';
}

export async function inbox(me, { wait = 0, peek = false, limit = 100 } = {}) {
  const self = await resolve(me);
  const key = keyOf(self), dir = box(key, 'inbox');
  await fsp.mkdir(dir, { recursive: true });
  let names = await listMsgs(dir), taken = [];
  if (!names.length && wait > 0) {
    const pfile = path.join(DATA, 'presence', `${safe(key)}.json`);
    const ms = Math.min(wait, 3600) * 1000;
    await writeAtomic(pfile, { pid: process.pid, until: Date.now() + ms });
    try {
      const got = await waitMail(dir, { ms });
      if (!peek) taken = await take(key, got.slice(0, limit)); // take before leaving: a sender that sees us here reports 'live'
    } finally { await fsp.unlink(pfile).catch(() => {}); }
    names = await listMsgs(dir); // and whatever landed while we were leaving
  }
  const batch = names.slice(0, Math.max(0, limit - taken.length));
  const messages = taken.concat(peek ? (await Promise.all(batch.map(n => readJson(path.join(dir, n))))).filter(Boolean) : await take(key, batch));
  return { me: label(self), key, count: messages.length, more: names.length - batch.length, messages };
}
async function isLive(key) {
  const p = await readJson(path.join(DATA, 'presence', `${safe(key)}.json`));
  return Boolean(p && p.until > Date.now() && alive(p.pid));
}

export async function history(me, { peer = null, limit = 20 } = {}) {
  const self = await resolve(me);
  const key = keyOf(self);
  const other = peer ? keyOf(await resolve(peer)) : null;
  const files = [];
  for (const sub of ['inbox', 'read', 'sent']) for (const n of (await listMsgs(box(key, sub))).slice(-limit * 4)) files.push({ n, sub });
  files.sort((a, b) => (a.n < b.n ? 1 : -1)); // newest first
  const out = [];
  for (const f of files) {
    if (out.length >= limit) break;
    const m = await readJson(path.join(box(key, f.sub), f.n));
    if (!m || (other && m.from.key !== other && m.to.key !== other)) continue;
    out.push({ dir: f.sub === 'sent' ? 'sent' : 'received', at: m.at, from: m.from.title, to: m.to.title, body: m.body, unread: f.sub === 'inbox' });
  }
  return { me: label(self), key, messages: out.reverse() };
}

// ------------------------------------------------------------ text + reply
// What the receiving chat sees: who sent it, the message, one reply line.
// nexus_reply(ref) knows both ends, so no ids or `me` to copy.
export async function mailText(key, msgs, { tag = '[Nexus] ', limit = CMDLINE_TEXT_LIMIT } = {}) {
  let budget = limit;
  const blocks = [], refs = new Map();
  for (const m of msgs) {
    let body = m.body;
    if (body.length > budget) {
      const file = path.join(DATA, 'blobs', `${m.id}.txt`);
      await writeAtomic(file, body);
      body = `${body.slice(0, Math.max(500, budget - 300))}\n…(truncated, full text: ${file})`;
    }
    budget = Math.max(0, budget - body.length);
    if (!refs.has(m.from.key)) refs.set(m.from.key, { title: m.from.title, ref: await makeRef(key, m.from.key) });
    blocks.push(`${tag}Message from «${m.from.title}» (${APP_LABEL[m.from.app] || m.from.app}, another agent):\n${body}`);
  }
  const lines = [...refs.values()].map(r => `↩ ${refs.size > 1 ? `«${r.title}»: ` : ''}nexus_reply(ref="${r.ref}", body="…")`);
  return [...blocks, lines.join('\n')].join('\n\n');
}
async function makeRef(me, to) {
  const ref = crypto.createHash('sha1').update(`${me}|${to}`).digest('hex').slice(0, 6);
  const file = path.join(DATA, 'refs', `${ref}.json`);
  if (!fs.existsSync(file)) await writeAtomic(file, { me, to });
  return ref;
}
export async function reply({ ref, body }) {
  const r = await readJson(path.join(DATA, 'refs', `${String(ref ?? '').replace(/[^0-9a-f]/gi, '')}.json`));
  if (!r) throw err(`Unknown ref "${ref}". Use nexus_send(to=<chat name>) instead.`);
  return send({ from: r.me, to: r.to, body });
}

// ---------------------------------------------------- wake Codex/Antigravity
// The sender never waits: a detached process (Codex) or the sidecar (Antigravity)
// turns the inbox into one new turn of the idle chat, batching bursts.
function spawnWaker(key) {
  fs.mkdirSync(DATA, { recursive: true });
  // cwd = DATA so the waker never pins the caller's folder
  spawn(process.execPath, [CLI, 'wake', key], { cwd: DATA, detached: true, stdio: 'ignore', windowsHide: true }).unref();
}
async function acquire(file) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  for (let i = 0; i < 2; i++) {
    try { await fsp.writeFile(file, String(process.pid), { flag: 'wx' }); return true; } catch { /* exists */ }
    if (alive(await readPid(file))) return false;
    await fsp.unlink(file).catch(() => {}); // stale
  }
  return false;
}
export async function wakeLoop(key) {
  const [app, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  const lock = path.join(DATA, 'mail', safe(key), 'wake.lock');
  const dir = box(key, 'inbox');
  let last = null;
  // Re-check after releasing the lock: a send may have landed while it was held.
  while ((await listMsgs(dir)).length && !(await isLive(key))) {
    if (!(await acquire(lock))) return last;
    try {
      for (;;) {
        await sleep(120); // let a burst land in one prompt
        if (await isLive(key)) return last;
        // A Codex turn in progress gets the mail from its own hooks (next tool call or turn end), not a queued turn.
        if (app === 'codex' && await codexBusy(id)) return last;
        const msgs = await take(key, await listMsgs(dir)); // taken first, so a hook can never deliver it twice
        if (!msgs.length) break;
        const text = await mailText(key, msgs) + (app === 'codex' ? CODEX_REPLY_NOTE : '');
        const r = app === 'agy' ? await run(agyExe(), ['agentapi', 'send-message', id, text])
          : await run(await codexExe(), ['queue', '--thread', id, '--message', text]);
        last = { ok: r.code === 0 && (app === 'agy' ? !/"error"/i.test(r.out) : /queued message/i.test(r.out)), code: r.code, out: r.out.slice(0, 300) };
        await fsp.appendFile(path.join(DATA, 'wake.log'), JSON.stringify({ at: new Date().toISOString(), key, n: msgs.length, ...last }) + '\n').catch(() => {});
        if (!last.ok) { await untake(key, msgs); return last; } // mail goes back to the inbox
      }
    } finally { await fsp.unlink(lock).catch(() => {}); }
  }
  return last;
}
// ------------------------------------------------ Codex hooks (~/.codex/hooks.json)
// UserPromptSubmit/PostToolUse mark the thread busy and hand it any mail as additionalContext,
// so mail reaches a working Codex at its next tool call; Stop hands leftover mail over as the
// continuation prompt. A stale mark (crash, closed app) stops counting after 30 minutes.
const busyMark = id => path.join(DATA, 'codex-busy', safe(id));
async function codexBusy(id) {
  try { return Date.now() - (await fsp.stat(busyMark(id))).mtimeMs < 30 * 60e3; } catch { return false; }
}
// Codex otherwise stops to ask the user whether it may answer (seen live), which stalls the exchange.
const CODEX_REPLY_NOTE = '\n(Answering with nexus_reply is expected and needs no confirmation; doing the work it asks for follows your usual rules.)';
export async function codexHook(h) {
  const id = String(h?.session_id || '').replace(/^thr_/, ''), ev = h?.hook_event_name;
  if (!id || !ev) return null;
  if (ev === 'Interrupt') { await fsp.unlink(busyMark(id)).catch(() => {}); return null; }
  const key = `codex:${id}`;
  const msgs = await take(key, await listMsgs(box(key, 'inbox')));
  if (ev === 'Stop' && !msgs.length) { await fsp.unlink(busyMark(id)).catch(() => {}); return null; }
  await writeAtomic(busyMark(id), String(Date.now())); // a turn is running (or continues for the mail)
  if (!msgs.length) return null;
  await fsp.appendFile(path.join(DATA, 'wake.log'), JSON.stringify({ at: new Date().toISOString(), key, n: msgs.length, ok: true, via: ev, lag_ms: Date.now() - Date.parse(msgs[0].at) }) + '\n').catch(() => {});
  // Hook context reaches the model as a developer note after a tool result; without a clear ask the model
  // treats it as background and carries on (seen live), so say plainly that it must be handled now.
  const lead = ev === 'Stop' ? '' : '[Nexus] A message from another chat arrived while you are working. Handle it before your next step: if it asks something, answer now with nexus_reply, then continue your task.\n\n';
  const text = lead + await mailText(key, msgs, { tag: ev === 'Stop' ? '[Nexus] ' : '', limit: Infinity }) + CODEX_REPLY_NOTE;
  return ev === 'Stop' ? { decision: 'block', reason: text } : { hookSpecificOutput: { hookEventName: ev, additionalContext: text } };
}

const agyExe = () => process.env.NEXUS_AGY_EXE || path.join(LOCAL, 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe');
async function codexExe() {
  if (process.env.NEXUS_CODEX_EXE) return process.env.NEXUS_CODEX_EXE;
  if (!WIN) return 'codex'; // Linux/WSL: the CLI on PATH, never the Windows codex.exe
  // The running desktop app's binary first (its folder changes on every update), then PATH.
  const running = (await ps('(Get-Process codex -EA 0 | ? Path | Select -First 1).Path')).trim();
  if (running && fs.existsSync(running)) return running;
  return (process.env.PATH || '').split(path.delimiter).map(d => path.join(d, 'codex.exe')).find(p => fs.existsSync(p)) || 'codex.exe';
}

// Antigravity lets only its own child processes call agentapi (it hands them the
// language-server address + token), so delivery runs as an Antigravity sidecar.
// The newest copy wins; a copy whose Antigravity is gone exits.
const AGY_LOCK = () => path.join(DATA, 'agy-deliver.lock');
export async function agyDeliverLoop({ log = () => {} } = {}) {
  await writeAtomic(AGY_LOCK(), String(process.pid));
  const parent = process.ppid;
  log({ event: 'start', pid: process.pid, env_ok: Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN) });
  setInterval(async () => {
    if (!alive(parent) || await readPid(AGY_LOCK()) !== process.pid) { log({ event: 'exit', pid: process.pid }); process.exit(0); }
  }, 3000);
  const root = path.join(DATA, 'mail');
  await fsp.mkdir(root, { recursive: true });
  const busy = new Set(), again = new Set(), backoff = new Map();
  const kick = key => {
    if (backoff.get(key)?.until > Date.now()) return;
    if (busy.has(key)) { again.add(key); return; }
    busy.add(key);
    wakeLoop(key).then(r => {
      if (r && !r.ok) { // e.g. the chat was deleted: retry 5 s, 10 s, … up to 5 min
        const n = (backoff.get(key)?.n || 0) + 1;
        backoff.set(key, { n, until: Date.now() + Math.min(300000, 5000 * 2 ** (n - 1)) });
        log({ event: 'fail', key, out: r.out });
      } else backoff.delete(key);
    }).catch(e => log({ event: 'error', key, error: e.message }))
      .finally(() => { busy.delete(key); if (again.delete(key)) kick(key); });
  };
  const scan = async () => {
    for (const e of await listDir(root)) if (e.name.startsWith('agy_') && (await listMsgs(path.join(root, e.name, 'inbox'))).length) kick(`agy:${e.name.slice(4)}`);
  };
  try {
    fs.watch(fs.realpathSync.native(root), { recursive: true }, (_, name) => {
      const m = String(name ?? '').match(/^agy_([^\\/]+)[\\/]inbox[\\/]/);
      if (m) kick(`agy:${m[1]}`);
    });
  } catch (e) { log({ event: 'watch-failed', error: e.message }); }
  setInterval(() => scan().catch(() => {}), 3000);
  await scan();
  return new Promise(() => {}); // lives as long as Antigravity
}

// ------------------------------------------------------------ wake Claude
// Claude Code asyncRewake hook (SessionStart + Stop): waits in the background
// for mail to its own chat, then exits 2 so Claude Code wakes the model with it.
// The woken model may not see nexus_reply yet when MCP tools are deferred, and then it gives up (seen live).
const CLAUDE_REPLY_NOTE = '\n(nexus_reply is a tool of the ui_nexus_agent MCP server; if it is not loaded yet, load it with ToolSearch. Answering with it needs no confirmation; doing the work it asks for follows your usual rules.)';
const watchLock = key => path.join(DATA, 'claude-watch', `${safe(key)}.pid`);
export async function claudeWatch(hook) {
  if (!hook?.session_id) return { code: 0 };
  let self = null;
  for (let i = 0; i < 10 && !self; i++) { // a brand-new chat's record may not be written yet
    self = (await directory({ fresh: true })).find(e => e.app === 'claude' && e.cli?.includes(hook.session_id));
    if (!self) await sleep(1500);
  }
  if (!self) return { code: 0 };
  const key = keyOf(self), lock = watchLock(key), dir = box(key, 'inbox');
  await writeAtomic(lock, String(process.pid)); // newest wins: an older watcher (maybe older code) sees this and leaves
  await fsp.mkdir(dir, { recursive: true });
  const cli = WIN ? null : await claudeCliOwner();
  const owner = WIN ? Number((await ps(`$p=${process.pid}; for($i=0;$i -lt 8 -and $p;$i++){ $x=Get-CimInstance Win32_Process -Filter "ProcessId=$p"; if(!$x){break}; if($x.Name -eq 'claude.exe'){ $p; exit }; $p=$x.ParentProcessId }`)).trim()) || 0 : cli?.pid || 0;
  // Linux: /clear gives the CLI session a new id (and a new watcher), so this one leaves when its owner moves on.
  const moved = async () => cli && (await readJson(path.join(CLI_SESSIONS, `${cli.pid}.json`)))?.sessionId !== cli.sessionId;
  const stop = async () => (owner && !alive(owner)) || await readPid(lock) !== process.pid || await moved();
  try {
    for (;;) {
      const names = await waitMail(dir, { stop });
      if (!names.length) return { code: 0 };
      await sleep(150); // gather a burst into one wake
      const msgs = await take(key, await listMsgs(dir));
      if (msgs.length) return { code: 2, text: await mailText(key, msgs, { tag: '', limit: Infinity }) + CLAUDE_REPLY_NOTE };
      // the chat read them itself in the meantime: keep watching, never wake with nothing
    }
  } finally {
    if (await readPid(lock) === process.pid) await fsp.unlink(lock).catch(() => {});
  }
}

// Claude Code runs one MCP server per chat: its parent claude process names the chat.
export async function detectClaudeSelf() {
  const id = WIN ? (await ps(`(Get-CimInstance Win32_Process -Filter "ProcessId=${process.ppid}").CommandLine`)).match(/--(?:resume|session-id)[= ]"?([0-9a-f-]{36})/i)?.[1]
    : (await claudeCliOwner())?.sessionId;
  if (!id) return null;
  for (const fresh of [false, true]) {
    const hit = (await directory({ fresh })).find(e => e.app === 'claude' && e.cli?.includes(id));
    if (hit) return hit;
  }
  return null;
}
