// the save indicator must never claim "saved" while an edit is unsaved:
// right after an edit it says saving; with a server that accepts connections
// but never answers (a dead Docker port-forward looks like this) it turns
// offline within the request timeout and stays so. Stops/starts the API on
// 3201 and briefly occupies that port — run alone.
import * as L from './lib.mjs';
import { spawn } from 'node:child_process';
const { sleep, check } = L;
const b = await L.launch();
let hang = null;
try {
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'hang' } });
  const p = await L.newPage(b, 'A'); await L.openBoard(p, board.id); await sleep(2500);
  check('23a idle: saved', (await L.status(p)) === 'saved', String(await L.status(p)));
  await L.drawRect(p, 400, 300, 600, 450); await sleep(120);
  check('23b 120 ms after a draw: saving (not saved)', (await L.status(p)) === 'saving', String(await L.status(p)));
  check('23c then saved', await L.waitStatus(p, 'saved', 10000), String(await L.status(p)));
  console.log('stopping api', await L.stopApi());
  hang = spawn('node', ['-e', "require('net').createServer(s=>{}).listen(" + new URL(L.API).port + ", '127.0.0.1')"], { stdio: 'ignore' });
  await sleep(1000);
  await L.drawRect(p, 700, 300, 900, 450);
  const seen = [];
  for (let t = 0; t < 40; t++) { await sleep(1000); const s = await L.status(p); if (seen[seen.length - 1] !== s) seen.push(s); }
  check('23d with a hanging server: never "saved", ends offline', seen.includes('offline') && !seen.includes('saved') && seen[seen.length - 1] === 'offline', JSON.stringify(seen));
  hang.kill(); hang = null; await sleep(500);
  L.startApi(); await sleep(2500);
  check('23e server back: saved within 40 s', await L.waitStatus(p, 'saved', 40000), String(await L.status(p)));
  const live = await L.liveElements(board.id);
  check('23f both shapes on the server', live.filter(e => e.type === 'rectangle').length === 2, 'rects=' + live.filter(e => e.type === 'rectangle').length);
} finally { if (hang) hang.kill(); if (!L.findApi()) L.startApi(); L.dump(); await b.close(); }
