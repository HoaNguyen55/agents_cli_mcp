#!/usr/bin/env node
// Copyright (c) 2026 vuKhang (khangvicky). MIT License.
// Ui_Nexus_Agent CLI, for apps and agents without MCP.
//   node nexus.mjs send    --me <name> --to <name> [--to …] (--body "…" | --body-file f) [--no-wake]
//   node nexus.mjs reply   --ref <ref> (--body "…" | --body-file f)
//   node nexus.mjs inbox   --me <name> [--wait <seconds>] [--peek]
//   node nexus.mjs find    [name]
//   node nexus.mjs history --me <name> [--with <name>] [--limit n]
//   node nexus.mjs name    <custom name>    mailbox for a UI that has no chat title
// Internal: wake <key> (Codex), agy-deliver (Antigravity sidecar), claude-watch (Claude hook), codex-hook (Codex hooks).
import fs from 'node:fs';
import * as nx from './nexus-core.mjs';

const [cmd, ...argv] = process.argv.slice(2);
const opt = { to: [], _: [] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) opt._.push(a);
  else if (a === '--peek' || a === '--no-wake') opt[a.slice(2)] = true;
  else if (a === '--to') opt.to.push(argv[++i]);
  else opt[a.slice(2)] = argv[++i];
}
const me = opt.me || process.env.NEXUS_ME;
const body = () => (opt['body-file'] ? fs.readFileSync(opt['body-file'], 'utf8') : opt.body);
const print = r => process.stdout.write(JSON.stringify(r, null, 1) + '\n');

try {
  switch (cmd) {
    case 'send': print(await nx.send({ from: me, to: opt.to, body: body(), wake: !opt['no-wake'] })); break;
    case 'reply': print(await nx.reply({ ref: opt.ref, body: body() })); break;
    case 'inbox': print(await nx.inbox(me, { wait: Number(opt.wait) || 0, peek: Boolean(opt.peek) })); break;
    case 'history': print(await nx.history(me, { peer: opt.with, limit: Number(opt.limit) || 20 })); break;
    case 'name': { const e = await nx.registerName(opt._.join(' ')); print({ me: nx.label(e), key: nx.keyOf(e) }); break; }
    case 'find':
      if (opt._.length) {
        try { const e = await nx.resolve(opt._.join(' ')); print({ match: { key: nx.keyOf(e), title: nx.label(e) }, same_title: e.others || [] }); }
        catch (e) { print({ match: null, note: e.message, candidates: e.candidates || [] }); }
      } else {
        const list = (await nx.directory()).filter(e => !e.archived && e.title).sort((x, y) => y.active - x.active).slice(0, 30);
        print(list.map(e => ({ key: nx.keyOf(e), title: e.title, app: nx.APP_LABEL[e.app] })));
      }
      break;
    case 'wake': await nx.wakeLoop(opt._[0]); break;
    case 'agy-deliver': { // never dies on an error: Antigravity would only restart it
      const log = o => fs.appendFile(`${nx.DATA}/agy-deliver.log`, JSON.stringify({ at: new Date().toISOString(), ...o }) + '\n', () => {});
      process.on('uncaughtException', e => log({ event: 'uncaught', error: e.message }));
      process.on('unhandledRejection', e => log({ event: 'unhandled', error: String(e?.message || e) }));
      await nx.agyDeliverLoop({ log });
      break;
    }
    case 'claude-watch': { // exit 2 + stderr = wake this Claude chat with the mail
      let raw = '';
      for await (const c of process.stdin) raw += c;
      let hook = null; try { hook = JSON.parse(raw); } catch { /* no hook input */ }
      const r = await nx.claudeWatch(hook);
      if (r.code === 2) process.stderr.write(r.text);
      process.exitCode = r.code; // let stderr flush before exiting
      break;
    }
    case 'codex-hook': { // Codex hooks: JSON on stdout puts mail into the running turn
      let raw = '';
      for await (const c of process.stdin) raw += c;
      let hook = null; try { hook = JSON.parse(raw); } catch { /* no hook input */ }
      const r = await nx.codexHook(hook);
      if (r) process.stdout.write(JSON.stringify(r));
      break;
    }
    default:
      process.stdout.write(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 10).join('\n') + '\n');
      process.exitCode = cmd ? 1 : 0;
  }
} catch (e) {
  print({ error: e.message, candidates: e.candidates });
  process.exitCode = 1;
}
