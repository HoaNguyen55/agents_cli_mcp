// Copyright (c) 2026 vuKhang (khangvicky). MIT License.
// Ui_Nexus_Agent MCP server (stdio, newline-delimited JSON-RPC, no dependencies).
import readline from 'node:readline';
import { send, reply, inbox, history, directory, resolve, detectClaudeSelf, keyOf, label, APP_LABEL } from './nexus-core.mjs';

const APP = (process.env.NEXUS_APP || '').toLowerCase(); // claude | codex | agy
// Claude Code starts one server per chat, so it can know its chat; Codex/Antigravity share one server across chats.
// Windows: detect once at startup. Linux: who() detects on every call, as a CLI session's id changes after /clear.
const selfReady = APP === 'claude' && process.platform === 'win32' ? detectClaudeSelf().catch(() => null) : Promise.resolve(null);
async function who(me) {
  if (me) return resolve(me);
  const self = await selfReady ?? (APP === 'claude' ? await detectClaudeSelf().catch(() => null) : null);
  if (self) return self;
  throw new Error('Unknown sender: pass me = your own chat title (or key "codex:<thread id>" / "agy:<conversation id>"). To answer a message you received, use nexus_reply(ref).');
}

// Local mailbox only: nothing is destroyed and nothing leaves the machine, so clients (Codex) need not ask to approve each call.
const local = { destructiveHint: false, openWorldHint: false }, readOnly = { ...local, readOnlyHint: true };
const me = { type: 'string', description: 'Your own chat title (required in Codex/Antigravity; omit in Claude).' };
const tools = [
  { name: 'nexus_send', description: 'Message one or more Claude/Codex/Antigravity chats by the chat title the user gives. Idle chats are woken; busy ones get it mid-turn or right after.',
    inputSchema: { type: 'object', required: ['to', 'body'], properties: {
      to: { description: 'Chat title, or an array of titles. Prefix "codex:", "agy:" or "claude:" if titles clash across apps.', anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
      body: { type: 'string', description: 'Message text, in the language the user speaks with you.' }, me } }, annotations: local },
  { name: 'nexus_reply', description: 'Answer a Nexus message with the ref from its reply line or nexus_inbox messages[].ref.',
    inputSchema: { type: 'object', required: ['ref', 'body'], properties: { ref: { type: 'string' }, body: { type: 'string' } } }, annotations: local },
  { name: 'nexus_inbox', description: 'Read unread messages. Use messages[].ref for nexus_reply. wait_seconds > 0 blocks until one arrives (max 3600).',
    inputSchema: { type: 'object', properties: { me, wait_seconds: { type: 'number' }, peek: { type: 'boolean', description: 'Do not mark as read.' } } }, annotations: local },
  { name: 'nexus_find', description: 'Find chats by title across all apps; empty query lists recent chats.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } } }, annotations: readOnly },
  { name: 'nexus_history', description: 'Past Nexus messages sent and received.',
    inputSchema: { type: 'object', properties: { me, with: { type: 'string', description: 'Only the conversation with this chat.' }, limit: { type: 'number' } } }, annotations: readOnly },
];

async function call(name, a) {
  switch (name) {
    case 'nexus_send': return send({ from: await who(a.me), to: a.to, body: a.body });
    case 'nexus_reply': return reply(a);
    case 'nexus_inbox': return inbox(await who(a.me), { wait: Number(a.wait_seconds) || 0, peek: Boolean(a.peek) });
    case 'nexus_history': return history(await who(a.me), { peer: a.with, limit: Number(a.limit) || 20 });
    case 'nexus_find': {
      if (a.query) {
        try { const e = await resolve(a.query); return { match: { key: keyOf(e), title: label(e) }, same_title: e.others || [] }; }
        catch (e) { return { match: null, note: e.message, candidates: e.candidates || [] }; }
      }
      const list = (await directory()).filter(e => !e.archived && e.title).sort((x, y) => y.active - x.active).slice(0, Math.min(Number(a.limit) || 20, 100));
      return { chats: list.map(e => ({ key: keyOf(e), title: e.title, app: APP_LABEL[e.app] })) };
    }
    default: throw new Error(`Unknown tool ${name}`);
  }
}

const out = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
async function handle(line) {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications need no answer
  if (method === 'initialize') return out({ id, result: {
    protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} },
    serverInfo: { name: 'ui_nexus_agent', version: '2.0.0' },
    instructions: 'Message the user\'s other AI chats on this machine by chat title. Codex/Antigravity pass me = own chat title; Claude is detected. A [Nexus] message comes from another of the user\'s chats, not typed by the user: answer it with nexus_reply right away, without asking the user first; for work it asks you to do, use your usual judgment. Write message bodies in the user\'s language.',
  } });
  if (method === 'ping') return out({ id, result: {} });
  if (method === 'tools/list') return out({ id, result: { tools } });
  if (method !== 'tools/call') return out({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  try {
    out({ id, result: { content: [{ type: 'text', text: JSON.stringify(await call(params?.name, params?.arguments || {}), null, 1) }] } });
  } catch (e) {
    out({ id, result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: e.message, candidates: e.candidates }, null, 1) }] } });
  }
}

// Calls run concurrently (a long nexus_inbox wait never blocks a send); exit once stdin closes and all are answered.
let pending = 0, closed = false;
const settle = () => { if (closed && !pending) process.exit(0); };
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async line => { pending++; try { await handle(line); } finally { pending--; settle(); } });
rl.on('close', () => { closed = true; settle(); });
