// s38  a tab left in the background for a long time (MINUTES, default 7) on a quiet board: it stays in the room without
//      flapping (no leave/join every minute because of throttled timers), and on return it is up to date at once.
//      Slow: about MINUTES + 1 minutes.
import puppeteer from 'puppeteer-core';
import { CHROME, HEADED, newPage, api, openBoard, sleep, shot, dump, check, waitFor, recordFrames, removeMadeBoards, waitPeers, peersOf, liveSocket, converge } from './lib.mjs';
const MIN = +(process.env.MINUTES || 7);
// puppeteer normally switches off Chrome's throttling of background tabs; here it stays on, as in a person's browser
const browser = await puppeteer.launch({ executablePath: CHROME, headless: HEADED ? false : 'new', defaultViewport: { width: 1400, height: 900 },
  args: ['--no-sandbox', '--window-size=1400,900', '--no-first-run', '--no-default-browser-check'],
  ignoreDefaultArgs: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
const { board } = await api('/boards', { method: 'POST', body: { name: 's38 background' } });
const ctxB = await browser.createBrowserContext();
const B = await newPage(ctxB, 'Bob'); const fB = await recordFrames(B); await openBoard(B, board.id);
// Alice is a plain socket that just watches who comes and goes
const A = liveSocket('board=' + board.id); const w = await A.hello('Alice watcher');
const events = []; A.ws.on('message', d => { const m = JSON.parse(String(d)); if (m.type === 'peer-left' || m.type === 'peer-joined') events.push({ t: Date.now(), type: m.type }); });
const keep = setInterval(() => A.send({ type: 'ping' }), 20000);
check('38a Bob is in the room', w.peers.length === 1);
await B.evaluate(() => { window.__ticks = []; const tick = () => { window.__ticks.push(Date.now()); setTimeout(tick, 1000); }; tick(); });
const other = await ctxB.newPage(); await other.goto('about:blank'); await other.bringToFront();
const t0 = Date.now();
console.log('Bob hidden: ' + await B.evaluate(() => document.visibilityState) + '; waiting ' + MIN + ' min');
await sleep(MIN * 60000);
const gaps = await B.evaluate(() => { const t = window.__ticks; let max = 0; for (let i = 1; i < t.length; i++) max = Math.max(max, t[i] - t[i - 1]); return { max, n: t.length }; });
console.log('NOTE 38 timers in the hidden tab: longest gap between 1 s ticks ' + Math.round(gaps.max / 1000) + ' s (' + (gaps.max > 30000 ? 'Chrome throttled them hard, as it does after 5 min hidden' : 'not throttled hard in this browser — the long-hidden case is not really exercised') + ')');
const live = fB.sockets.filter(s => /api\/live/.test(s.url));
check('38b after ' + MIN + ' min in the background Bob never left the room (no leave/join)', events.length === 0, events.map(e => Math.round((e.t - t0) / 1000) + 's ' + e.type).join(', '));
check('38b2 … and his tab opened no new live socket', live.length === 1, live.length + ' sockets, at ' + live.map(s => Math.round((s.t - t0) / 1000) + 's').join(', '));
// something changes while he is away, then he comes back
await api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ type: 'rectangle', x: 500, y: 300, width: 100, height: 80 }] } });
await sleep(1500);
await B.bringToFront(); await other.close();
const c = await converge([B], board.id, 5000);
check('38c back in front: the change made meanwhile is there within 5 s', c.ok);
clearInterval(keep); A.close(); await removeMadeBoards(); dump(); await browser.close(); process.exit(0);
