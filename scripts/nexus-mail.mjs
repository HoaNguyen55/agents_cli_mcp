// Copyright (c) 2026 vuKhang (khangvicky). MIT License.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const DATA = process.env.NEXUS_DATA_DIR || path.join(import.meta.dirname, '..', 'data');
export const APP_LABEL = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', name: 'custom name' };
// Codex/Antigravity get the wake text as a command-line argument (Windows caps the whole line at 32767
// chars, quotes get escaped); Claude gets it through the hook's stderr, which has no such cap.
const CMDLINE_TEXT_LIMIT = 26000;

export const safe = key => key.replace(/[^A-Za-z0-9_.-]/g, '_');
export const box = (key, sub) => path.join(DATA, 'mail', safe(key), sub);
export async function readJson(file, fallback = null) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; }
}
export async function writeAtomic(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, typeof data === 'string' ? data : JSON.stringify(data));
  await fsp.rename(tmp, file);
}
export async function listDir(dir) {
  try { return await fsp.readdir(dir, { withFileTypes: true }); } catch { return []; }
}
export async function listMsgs(dir) {
  return (await listDir(dir)).filter(e => e.isFile() && e.name.endsWith('.json')).map(e => e.name).sort();
}
export const readPid = async file => Number(await fsp.readFile(file, 'utf8').catch(() => ''));
export function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
// Wait until `dir` holds a message, `stop()` says so, or `ms` passes (fs.watch + 1 s poll as a safety net).
export function waitMail(dir, { ms = Infinity, stop = null } = {}) {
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
export async function take(key, names) {
  const read = box(key, 'read');
  await fsp.mkdir(read, { recursive: true });
  const out = [];
  for (const n of names) {
    const msg = await readJson(path.join(box(key, 'inbox'), n));
    if (msg && await fsp.rename(path.join(box(key, 'inbox'), n), path.join(read, n)).then(() => true, () => false)) out.push(msg);
  }
  return out;
}
export async function untake(key, msgs) {
  for (const m of msgs) await fsp.rename(path.join(box(key, 'read'), `${m.id}.json`), path.join(box(key, 'inbox'), `${m.id}.json`)).catch(() => {});
}

export async function readHistory(key, other, limit) {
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
  return out.reverse();
}

export async function readInbox(key, { wait = 0, peek = false, limit = 100 } = {}) {
  const dir = box(key, 'inbox');
  await fsp.mkdir(dir, { recursive: true });
  let names = await listMsgs(dir), taken = [];
  if (!names.length && wait > 0 && peek) {
    names = await waitMail(dir, { ms: Math.min(wait, 3600) * 1000 });
  } else if (!names.length && wait > 0) {
    const pfile = path.join(DATA, 'presence', `${safe(key)}.json`);
    const ms = Math.min(wait, 3600) * 1000;
    await writeAtomic(pfile, { pid: process.pid, until: Date.now() + ms });
    try {
      const got = await waitMail(dir, { ms });
      taken = await take(key, got.slice(0, limit));
    } finally { await fsp.unlink(pfile).catch(() => {}); }
    names = await listMsgs(dir); // and whatever landed while we were leaving
  }
  const batch = names.slice(0, Math.max(0, limit - taken.length));
  const messages = taken.concat(peek ? (await Promise.all(batch.map(n => readJson(path.join(dir, n))))).filter(Boolean) : await take(key, batch));
  try {
    const refs = await replyRefs(key, messages);
    for (const msg of messages) msg.ref = refs.get(msg.from.key).ref;
  } catch (error) {
    if (!peek) await untake(key, messages);
    throw error;
  }
  return { key, count: messages.length, more: names.length - batch.length, messages };
}
export async function isLive(key) {
  const p = await readJson(path.join(DATA, 'presence', `${safe(key)}.json`));
  return Boolean(p && p.until > Date.now() && alive(p.pid));
}

// ------------------------------------------------------------ text + reply
// What the receiving chat sees: who sent it, the message, one reply line.
// nexus_reply(ref) knows both ends, so no ids or `me` to copy.
export async function mailText(key, msgs, { tag = '[Nexus] ', limit = CMDLINE_TEXT_LIMIT } = {}) {
  let budget = limit;
  const blocks = [], refs = await replyRefs(key, msgs);
  for (const m of msgs) {
    let body = m.body;
    if (body.length > budget) {
      const file = path.join(DATA, 'blobs', `${m.id}.txt`);
      await writeAtomic(file, body);
      body = `${body.slice(0, Math.max(500, budget - 300))}\n…(truncated, full text: ${file})`;
    }
    budget = Math.max(0, budget - body.length);
    blocks.push(`${tag}Message from «${m.from.title}» (${APP_LABEL[m.from.app] || m.from.app}, another agent):\n${body}`);
  }
  const lines = [...refs.values()].map(r => `↩ ${refs.size > 1 ? `«${r.title}»: ` : ''}nexus_reply(ref="${r.ref}", body="…")`);
  return [...blocks, lines.join('\n')].join('\n\n');
}
async function replyRefs(key, messages) {
  const refs = new Map();
  for (const { from } of messages) {
    if (refs.has(from.key)) continue;
    refs.set(from.key, { title: from.title, ref: await makeRef(key, from.key) });
  }
  return refs;
}
async function makeRef(me, to) {
  const ref = crypto.createHash('sha1').update(`${me}|${to}`).digest('hex').slice(0, 6);
  const file = path.join(DATA, 'refs', `${ref}.json`);
  if (!fs.existsSync(file)) await writeAtomic(file, { me, to });
  return ref;
}
export async function prepareHookMail(key, msgs, via, tag) {
  let text;
  try {
    text = await mailText(key, msgs, { tag, limit: Infinity });
  } catch (error) {
    await untake(key, msgs);
    throw error;
  }
  const receipt = {
    at: new Date().toISOString(), key, n: msgs.length, ok: true, via,
    ids: msgs.map(m => m.id), lag_ms: Date.now() - Date.parse(msgs[0].at),
  };
  // A diagnostic write must never prevent a hook from returning its mail.
  await fsp.appendFile(path.join(DATA, 'wake.log'), JSON.stringify(receipt) + '\n').catch(() => {});
  return text;
}
