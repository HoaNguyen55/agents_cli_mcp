// Copyright (c) 2026 vuKhang (khangvicky). MIT License.
// Isolated self-test: fake chat stores + fake Antigravity binary, never touches real chats.
//   node tests/selftest.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, '..', 'scripts', 'nexus.mjs');
const MCP = path.join(here, '..', 'scripts', 'nexus-mcp.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-test-'));
const agyDir = path.join(tmp, 'annotations');
fs.mkdirSync(agyDir);
const agyId = '11111111-2222-3333-4444-555555555555';
fs.writeFileSync(path.join(agyDir, `${agyId}.pbtxt`), 'title: "Phân tích dữ liệu"\n');
fs.writeFileSync(path.join(tmp, 'codex.jsonl'), JSON.stringify({ id: 'aaaaaaaa-0000-0000-0000-000000000001', thread_name: 'Kiểm tra bảo mật', updated_at: new Date().toISOString() }) + '\n');
fs.mkdirSync(path.join(tmp, 'data'));
fs.writeFileSync(path.join(tmp, 'data', 'agentapi'), `require('fs').appendFileSync(${JSON.stringify(path.join(tmp, 'woken.log'))}, JSON.stringify(process.argv.slice(2))+'\\n'); console.log('{}');`);
fs.mkdirSync(path.join(tmp, 'claude', 'claude-code-sessions', 'a'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'claude', 'claude-code-sessions', 'a', 'local_c1.json'), JSON.stringify({ sessionId: 'local_c1', cliSessionId: 'sid-c1', title: 'Phiên Claude thử', lastActivityAt: Date.now() }));
// Claude Code CLI store (Linux/WSL): this test process plays the running claude, plus a dead and an SDK session.
const cliDir = path.join(tmp, 'sessions');
fs.mkdirSync(cliDir);
const cliSession = (pid, sessionId, name, extra = {}) => fs.writeFileSync(path.join(cliDir, `${pid}.json`), JSON.stringify({ pid, sessionId, name, entrypoint: 'cli', updatedAt: Date.now(), ...extra }));
cliSession(process.pid, 'cli-live', 'Phiên CLI');
cliSession(999999999, 'cli-dead', 'Phiên CLI', { updatedAt: Date.now() + 1000 });
cliSession(999999998, 'cli-sdk', 'Observer SDK', { entrypoint: 'sdk-cli' });
cliSession(999999997, 'cli-live', 'Phiên cũ', { updatedAt: Date.now() - 1000 }); // stale file left by a resumed session
cliSession(process.ppid, 'cli-reused', 'PID tái sử dụng', { procStart: '1' }); // a live pid, but not the process that wrote the file
const env = { ...process.env, NEXUS_CLAUDE_SESSIONS: cliDir, NEXUS_DATA_DIR: path.join(tmp, 'data'), NEXUS_AGY_DIR: agyDir, NEXUS_CODEX_INDEX: path.join(tmp, 'codex.jsonl'),
  NEXUS_CLAUDE_DIRS: path.join(tmp, 'claude'), NEXUS_AGY_EXE: process.execPath };

const run = (args, opts = {}) => new Promise(res => {
  const c = spawn(process.execPath, [CLI, ...args], { env, cwd: tmp, ...opts });
  let o = ''; c.stdout.on('data', d => { o += d; }); c.on('close', code => { try { res(JSON.parse(o)); } catch { res({ raw: o, code }); } });
});
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failed++; };

await run(['name', 'Trợ lý A']);
await run(['name', 'Giao diện B']);

// 1. name lookup across apps, diacritics-insensitive
const f1 = await run(['find', 'phan tich du lieu']);
check(f1.match?.key === `agy:${agyId}`, `find an Antigravity chat by title without accents → ${f1.match?.key}`);
const f2 = await run(['find', 'codex: kiểm tra bảo mật']);
check(f2.match?.key?.startsWith('codex:'), `find a Codex chat by title → ${f2.match?.key}`);

// 2. live latency: B waits, A sends
const waiter = run(['inbox', '--me', 'Giao diện B', '--wait', '20']);
// wait until the waiter has announced itself, not a fixed delay (node startup varies, e.g. on WSL)
const presence = path.join(tmp, 'data', 'presence');
const announced = () => fs.existsSync(presence) && fs.readdirSync(presence).some(n => n.endsWith('.json'));
for (let i = 0; i < 100 && !announced(); i++) await new Promise(r => setTimeout(r, 50));
const t0 = Date.now();
const s = await run(['send', '--me', 'Trợ lý A', '--to', 'giao dien b', '--body', 'xin chào']);
const got = await waiter;
const latency = Date.now() - t0;
check(s.sent?.[0]?.delivery === 'live' && got.messages?.[0]?.body === 'xin chào', `instant while waiting: ${latency} ms (including node startup to send)`);
const inboxRef = got.messages?.[0]?.ref;
const answer = inboxRef && await run(['reply', '--ref', inboxRef, '--body', 'đã nhận qua hộp thư']);
const returned = await run(['inbox', '--me', 'Trợ lý A']);
check(answer?.sent?.[0]?.key === 'name:tro-ly-a' && returned.messages?.[0]?.from.key === 'name:giao-dien-b',
  'a live inbox supplies a working reply ref for the original chat');

// 3. burst: 4 senders × 100 messages, nothing lost, nothing duplicated
const bursts = [];
for (let p = 0; p < 4; p++) bursts.push((async () => {
  for (let i = 0; i < 100; i += 25) await Promise.all(Array.from({ length: 25 }, (_, j) => run(['send', '--me', 'Trợ lý A', '--to', 'Giao diện B', '--body', `p${p}-${i + j}`, '--no-wake'])));
})());
const tb = Date.now();
await Promise.all(bursts);
const burstMs = Date.now() - tb;
const box = await run(['inbox', '--me', 'Giao diện B']);
const bodies = new Set(box.messages?.map(m => m.body));
check(box.count === 100 && box.more === 300 && bodies.size === 100, `burst of 400 messages in ${burstMs} ms, first read got ${box.count}`);
let total = box.count;
for (;;) { const b = await run(['inbox', '--me', 'Giao diện B']); if (!b.count) break; total += b.count; }
check(total === 400, `nothing lost: received ${total}/400`);

// 4. waking an idle Antigravity chat: the sidecar deliverer (fake binary + fake env), burst coalesced
const queued = await run(['send', '--me', 'Trợ lý A', '--to', 'Phân tích dữ liệu', '--body', 'việc 0']);
check(queued.sent?.[0]?.delivery === 'inbox' && queued.sent[0].hint, 'Antigravity closed: message waits, with a clear hint');
const deliverer = spawn(process.execPath, [CLI, 'agy-deliver'], { env: { ...env, ANTIGRAVITY_LS_ADDRESS: 'x', ANTIGRAVITY_CSRF_TOKEN: 'x' }, cwd: path.join(tmp, 'data'), stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));
for (let i = 1; i < 3; i++) await run(['send', '--me', 'Trợ lý A', '--to', 'Phân tích dữ liệu', '--body', `việc ${i}`]);
await new Promise(r => setTimeout(r, 2500));
const woken = fs.existsSync(path.join(tmp, 'woken.log')) ? fs.readFileSync(path.join(tmp, 'woken.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
const allText = woken.map(w => w[2]).join('\n');
check(woken.length >= 1 && woken.length <= 3 && woken.every(w => w[0] === 'send-message' && w[1] === agyId) && [0, 1, 2].every(i => allText.includes(`việc ${i}`)),
  `idle chat woken: ${woken.length} wake(s) for 3 messages`);
// a newer sidecar (Antigravity restarted) takes over and the old one leaves by itself
let oldExited = false;
deliverer.on('exit', () => { oldExited = true; });
const deliverer2 = spawn(process.execPath, [CLI, 'agy-deliver'], { env: { ...env, ANTIGRAVITY_LS_ADDRESS: 'y', ANTIGRAVITY_CSRF_TOKEN: 'y' }, cwd: path.join(tmp, 'data'), stdio: 'ignore' });
await new Promise(r => setTimeout(r, 4500));
check(oldExited && deliverer2.exitCode === null, 'Antigravity restarted: the new sidecar takes over, the old one exits');
deliverer.kill(); deliverer2.kill();
const after = await run(['inbox', '--me', `agy:${agyId}`]);
check(after.count === 0, 'woken delivery is not repeated in the inbox');

// 4b. waking an idle Claude chat: asyncRewake hook exits 2 with the mail on stderr
const hookT0 = Date.now();
const hook = new Promise(res => {
  const c = spawn(process.execPath, [CLI, 'claude-watch'], { env, cwd: tmp });
  let err = ''; c.stderr.on('data', d => { err += d; });
  c.on('close', code => res({ code, err, ms: Date.now() - hookT0 }));
  c.stdin.end(JSON.stringify({ session_id: 'sid-c1', hook_event_name: 'Stop' }));
});
await new Promise(r => setTimeout(r, 1200));
const toClaude = await run(['send', '--me', 'Trợ lý A', '--to', 'Phiên Claude thử', '--body', 'dậy đi Claude']);
const woke = await hook;
check(toClaude.sent?.[0]?.delivery === 'wake' && woke.code === 2 && woke.err.includes('dậy đi Claude') && /nexus_reply\(ref="[0-9a-f]{6}"/.test(woke.err),
  `Claude wakes: hook exits 2 with the message (${woke.ms} ms including startup)`);
const again = await run(['inbox', '--me', 'Phiên Claude thử']);
check(again.count === 0, 'message that woke Claude is not repeated');
const wakeLog = fs.readFileSync(path.join(tmp, 'data', 'wake.log'), 'utf8');
const receipt = wakeLog.trim().split('\n').map(line => JSON.parse(line)).find(entry => entry.via === 'claude-watch');
check(receipt?.key === toClaude.sent[0].key && receipt.ids.includes(toClaude.sent[0].id) && !wakeLog.includes('dậy đi Claude'),
  'Claude hook receipt identifies the message without logging its body');
const ref = (woke.err.match(/ref="([0-9a-f]{6})"/) || [])[1];
const rep = await run(['reply', '--ref', ref, '--body', 'đã dậy']);
const ab = await run(['inbox', '--me', 'Trợ lý A']);
check(rep.sent?.[0]?.key === 'name:tro-ly-a' && ab.messages?.some(m => m.body === 'đã dậy' && m.from.title === 'Phiên Claude thử'), `nexus_reply needs only the ref (${ref}) and reaches the sender`);
console.log('--- message as Claude sees it:\n' + woke.err + '\n---');

// 4c. a busy Codex gets mail inside its turn through hooks, not a queued turn
const cid = 'aaaaaaaa-0000-0000-0000-000000000001';
const hookRun = (ev) => new Promise(res => {
  const c = spawn(process.execPath, [CLI, 'codex-hook'], { env, cwd: tmp });
  let o = ''; c.stdout.on('data', d => { o += d; });
  c.on('close', () => { try { res(JSON.parse(o)); } catch { res(o ? { raw: o } : null); } });
  c.stdin.end(JSON.stringify({ session_id: cid, hook_event_name: ev, turn_id: 't1' }));
});
check(await hookRun('UserPromptSubmit') === null, 'Codex turn starts: hook marks it busy, silent with no mail');
const waiting = path.join(presence, `codex_${cid}.json`);
fs.writeFileSync(waiting, JSON.stringify({ pid: process.pid, until: Date.now() + 60000 }));
const directed = await run(['send', '--me', 'Trợ lý A', '--to', `codex:${cid}`, '--body', 'đang chờ']);
check(directed.sent[0].delivery === 'live' && await hookRun('PostToolUse') === null, 'Codex hook leaves mail for an active inbox reader');
fs.unlinkSync(waiting);
const preview = await run(['inbox', '--me', `codex:${cid}`, '--peek']);
const read = await run(['inbox', '--me', `codex:${cid}`]);
check(preview.messages[0]?.ref && preview.messages[0].ref === read.messages[0]?.ref && read.messages[0].id === directed.sent[0].id,
  'peek and read preserve both the reply ref and message ID');
await run(['send', '--me', 'Trợ lý A', '--to', 'Kiểm tra bảo mật', '--body', 'tin gấp giữa lượt']);
await new Promise(r => setTimeout(r, 600));
const mid = await hookRun('PostToolUse');
check(/tin gấp giữa lượt/.test(mid?.hookSpecificOutput?.additionalContext || '') && mid.hookSpecificOutput.hookEventName === 'PostToolUse',
  'busy Codex: message joins the running turn at the next tool call');
await run(['send', '--me', 'Trợ lý A', '--to', 'Kiểm tra bảo mật', '--body', 'tin lúc sắp xong', '--no-wake']);
const end = await hookRun('Stop');
check(end?.decision === 'block' && /tin lúc sắp xong/.test(end.reason), 'Codex turn ends: leftover mail becomes the follow-up prompt, not a queued turn');
check(await hookRun('Stop') === null, 'no mail left: Codex stops normally');
check((await run(['inbox', '--me', `codex:${cid}`])).count === 0, 'hook delivery is not repeated');

// 5. history survives (files on disk)
const h = await run(['history', '--me', 'Trợ lý A', '--with', 'Giao diện B', '--limit', '3']);
check(h.messages?.length === 3 && h.messages.every(m => m.dir === 'sent'), 'history survives on disk');

// 6. MCP handshake + tool call
const mcp = spawn(process.execPath, [MCP], { env: { ...env, NEXUS_APP: 'codex' }, cwd: tmp });
const replies = [];
let buf = '';
mcp.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { replies.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
const rpc = m => mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
rpc({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
rpc({ method: 'notifications/initialized' });
rpc({ id: 2, method: 'tools/list' });
rpc({ id: 3, method: 'tools/call', params: { name: 'nexus_send', arguments: { me: 'Trợ lý A', to: 'Giao diện B', body: 'qua MCP' } } });
rpc({ id: 4, method: 'tools/call', params: { name: 'nexus_send', arguments: { to: 'Giao diện B', body: 'thiếu me' } } });
await new Promise(r => setTimeout(r, 1500));
mcp.stdin.end();
const r = Object.fromEntries(replies.map(x => [x.id, x]));
check(r[2]?.result?.tools?.length === 5, `MCP lists ${r[2]?.result?.tools?.length} tools`);
check(r[2]?.result?.tools?.every(t => t.annotations?.destructiveHint === false && t.annotations.openWorldHint === false), 'MCP tools are marked local and non-destructive (no approval prompt in Codex)');
check(JSON.parse(r[3]?.result?.content?.[0]?.text || '{}').sent?.[0]?.key === 'name:giao-dien-b', 'MCP sends a message');
check(r[4]?.result?.isError === true, 'MCP gives a clear error when Codex/Antigravity omit me');

// 7. Linux: Claude Code CLI sessions are found by name, and an MCP server under this "claude" knows its sender.
if (process.platform !== 'win32') {
  const fc = await run(['find', 'Phiên CLI']);
  check(fc.match?.key === 'claude:cli-live', `CLI session found by name, live one first → ${fc.match?.key}`);
  check((await run(['find', 'Observer SDK'])).match === null, 'SDK sessions are not listed');
  check((await run(['find', 'Phiên cũ'])).match === null, 'a resumed session is listed once, under its live title');
  check((await run(['find', 'PID tái sử dụng'])).match?.key === 'claude:cli-reused' && (await run(['find'])).every?.(c => c.key !== 'claude:cli-reused'), 'a reused pid does not make a dead session look live');
  check((await run(['find', 'tái sử'])).match?.key === 'claude:cli-reused', 'a single partial match is found even when its chat is closed');
  const m2 = spawn(process.execPath, [MCP], { env: { ...env, NEXUS_APP: 'claude' }, cwd: tmp });
  let b2 = ''; m2.stdout.on('data', d => { b2 += d; });
  m2.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'nexus_send', arguments: { to: 'Giao diện B', body: 'từ CLI' } } }) + '\n');
  await new Promise(r => setTimeout(r, 1500));
  m2.stdin.end();
  const r9 = JSON.parse(JSON.parse(b2.split('\n')[0] || '{}').result?.content?.[0]?.text || '{}');
  check(r9.from === 'Phiên CLI (Claude)', `MCP detects its Claude CLI session without me → ${r9.from}`);
}

await new Promise(r => setTimeout(r, 500));
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch { /* temp cleanup only */ }
console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exitCode = failed ? 1 : 0;
