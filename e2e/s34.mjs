// s34  live robustness: a half-open socket (network gone quiet only for the socket), the API restarted under three open tabs
//      (edits made while it is down save once it is back), one tab offline a while, a tab in the background, two tabs of the
//      same browser, many quick reloads (no ghost avatars), a big paste with people present, a script writing over HTTP while
//      people draw. Stops and starts the API on 3201 — RUN ALONE.
import { launch, newPage, api, openBoard, sleep, shot, dump, check, waitFor, recordFrames, makeShare, visit, removeMadeBoards, drawRect, sceneKey, serverKey, converge, waitPeers, peersOf, netProxy, stopApi, startApi, findApi, liveElements, status, waitStatus, liveSocket } from './lib.mjs';
const browser = await launch();
const { board } = await api('/boards', { method: 'POST', body: { name: 's34 robustness' } });
await api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ id: 'base', type: 'rectangle', x: 100, y: 100, width: 100, height: 80 }] } });
const edit = await makeShare(board.id, 'edit');
const px = await netProxy(3291);
const ctxA = await browser.createBrowserContext(), ctxB = await browser.createBrowserContext();
const A = await newPage(ctxA, 'Alice'), B = await newPage(ctxB, 'Bob');
const fB = await recordFrames(B);
const ready = async (p) => { await p.waitForSelector('canvas.interactive', { timeout: 60000 }); await p.waitForFunction(() => window.h && document.querySelector('[data-testid="board-save-status"]'), { timeout: 60000 }); await sleep(500); };
await openBoard(A, board.id);
await B.goto(px.url + '/b/' + board.id, { waitUntil: 'domcontentloaded' }); await ready(B);
const eve = await visit(browser, edit.token, 'Eve'); const E = eve.page;
const tabs = [A, B, E];
check('34a three tabs in the room', !!(await waitPeers(A, 2)) && !!(await waitPeers(B, 2)));
const count = async (id) => (await liveElements(id)).length;
const newest = (p) => p.evaluate(() => window.h.elements.filter(e => !e.isDeleted).map(e => e.id));

// --- a) half-open socket: Bob's socket goes silent, his HTTP still works
px.freeze({ ws: true, http: false });
await sleep(500);
const n0 = await count(board.id);
await drawRect(B, 700, 500, 780, 560);
const tDraw = Date.now();
const savedHalf = await waitFor(async () => (await count(board.id)) === n0 + 1, 40000, 500);
check('34b Bob\'s socket goes silent (half-open), HTTP fine: his new shape still reaches the server within 40 s', !!savedHalf, savedHalf ? (Date.now() - tDraw) + ' ms' : 'not saved after 40 s; Bob status ' + await status(B));
const bobStatusHalf = await status(B);
check('34b2 … and Alice gets it', !!(await waitFor(async () => (await newest(A)).length === n0 + 1, 40000)), 'Bob status: ' + bobStatusHalf);
px.thaw({ deliver: false }); px.killAll();   // the silent socket dies for good; Bob reconnects
check('34b3 once his socket is cut for good, Bob reconnects and everything agrees', !!(await waitPeers(A, 2, 40000)) && (await converge(tabs, board.id, 20000)).ok);

// --- b) API restart under three tabs; edits while it is down
await sleep(500);
const before = await count(board.id);
const pid = await stopApi();
check('34c API stopped', !!pid && !findApi());
await sleep(1500);
await drawRect(A, 300, 500, 360, 560); await drawRect(E, 420, 500, 480, 560); await sleep(300); await drawRect(A, 300, 620, 360, 680);
await sleep(3000);
const stDown = await Promise.all(tabs.map(status));
check('34c2 while it is down the tabs that edited say offline (not saved)', stDown[0] === 'offline' && stDown[2] === 'offline', stDown.join(','));
startApi(); const tUp = Date.now();
await waitFor(async () => { try { return (await fetch('http://localhost:3201/api/boards')).ok; } catch { return false; } }, 15000);
const upAll = await waitFor(async () => (await count(board.id)) === before + 3, 60000, 500);
check('34d API back: the 3 shapes drawn while it was down are saved', !!upAll, upAll ? (Date.now() - tUp) + ' ms after start' : (await count(board.id)) + ' of ' + (before + 3));
const c1 = await converge(tabs, board.id, 40000);
check('34d2 every tab has them too (Bob, who did nothing, catches up)', c1.ok);
check('34d3 the room is back together (everyone sees 2 others)', !!(await waitPeers(A, 2, 40000)) && !!(await waitPeers(B, 2, 10000)) && !!(await waitPeers(E, 2, 10000)));
check('34d4 status saved everywhere', (await Promise.all(tabs.map(p => waitStatus(p, 'saved', 20000)))).every(Boolean));

// --- c) Bob offline for 40 s (socket and HTTP silent), editing; Alice edits meanwhile
px.freeze({ ws: true, http: true });
await drawRect(B, 600, 250, 680, 310); await sleep(300); await drawRect(B, 700, 250, 780, 310);
await drawRect(A, 850, 250, 930, 310);
await sleep(40000);
const bSt = await status(B);
px.thaw({ deliver: false }); px.killAll();
const c2 = await converge(tabs, board.id, 60000);
check('34e Bob 40 s offline while he and Alice both draw: back online, all agree (his 2 + her 1 shapes everywhere)', c2.ok, 'Bob status while offline: ' + bSt);
check('34e2 Bob showed offline while cut off', bSt === 'offline', bSt);

// --- d) Bob's tab in the background: Alice's edits still arrive (pushed), and it is up to date when he comes back
const other = await ctxB.newPage(); await other.goto('about:blank'); await other.bringToFront(); await sleep(300);
const nBg = await count(board.id);
await drawRect(A, 700, 380, 760, 430);
const bgGot = await waitFor(async () => (await newest(B)).length === nBg + 1, 5000, 100);
check('34f a hidden tab still gets pushes', !!bgGot && (await B.evaluate(() => document.visibilityState)) === 'hidden');
await B.bringToFront(); await other.close(); await sleep(500);
check('34f2 after coming back it agrees', (await converge(tabs, board.id)).ok);

// --- e) two tabs of the same browser
const B2 = await newPage(ctxB, 'Bob tab 2'); await B2.goto(px.url + '/b/' + board.id, { waitUntil: 'domcontentloaded' }); await ready(B2);
const pA = await waitFor(async () => { const p = await peersOf(A); return p.length === 3 ? p : null; }, 8000);
check('34g Bob\'s second tab joins as its own person (Alice sees 3)', !!pA, JSON.stringify((await peersOf(A)).map(p => p.name)));
const bobNames = pA ? pA.map(p => p.name) : [];
check('34g2 … both Bob tabs carry his name (two avatars, same name)', new Set(bobNames).size === 2, bobNames.join(', '));
const nB2 = await count(board.id);
await drawRect(B2, 500, 600, 560, 650);
check('34g3 his two tabs see each other\'s edits live', !!(await waitFor(async () => (await newest(B)).length === nB2 + 1, 3000, 100)));
await B2.close();
check('34g4 closing one tab leaves the other in the room', !!(await waitPeers(A, 2, 3000)));

// --- f) many quick reloads: no ghosts
for (let i = 0; i < 8; i++) { await E.reload({ waitUntil: 'domcontentloaded' }); await sleep(250 + i * 50); }
await E.waitForSelector('canvas.interactive'); await E.waitForFunction(() => window.h); await sleep(2500);
const ghost = await peersOf(A);
check('34h Eve reloads 8 times quickly: Alice ends up seeing exactly Bob and Eve (no ghosts)', ghost.length === 2, JSON.stringify(ghost.map(p => p.name)));
const raw = liveSocket('board=' + board.id); const w = await raw.hello('Counter'); raw.close();
check('34h2 the server agrees: 3 peers in the room', w.peers.length === 3, w.peers.map(p => p.name).join(', '));
// many reconnects of a raw socket in a burst (server stays consistent)
const burst = []; for (let i = 0; i < 30; i++) { const s = liveSocket('board=' + board.id); burst.push(s.hello('flap' + i).then(() => s.close())); }
await Promise.all(burst); await sleep(800);
check('34h3 30 sockets joining and leaving at once leave no ghost', (await peersOf(A)).length === 2, JSON.stringify((await peersOf(A)).map(p => p.name)));

// --- g) big paste with people present
const many = []; for (let i = 0; i < 700; i++) many.push({ type: 'rectangle', id: 'p' + i, x: 1200 + (i % 30) * 30, y: 100 + Math.floor(i / 30) * 30, width: 20, height: 20, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1, strokeStyle: 'solid', roughness: 0, opacity: 100, angle: 0, groupIds: [], frameId: null, roundness: null, seed: i + 1, version: 1, versionNonce: i + 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false });
const clip = JSON.stringify({ type: 'excalidraw/clipboard', elements: many, files: {} });
const nPaste = await count(board.id);
await A.mouse.move(700, 450);
await A.evaluate((text) => { const dt = new DataTransfer(); dt.setData('text/plain', text); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, clip);
const tPaste = Date.now();
const pasted = await waitFor(async () => (await count(board.id)) === nPaste + 700, 30000, 300);
check('34i Alice pastes 700 shapes: all saved', !!pasted, pasted ? (Date.now() - tPaste) + ' ms' : (await count(board.id)) - nPaste + ' of 700');
const c3 = await converge(tabs, board.id, 30000);
check('34i2 Bob and Eve have all 700', c3.ok, c3.ok ? '' : c3.tabs.map(t => t.split(' ').length).join(',') + ' vs ' + c3.server.split(' ').length);
// delete them all in one go (Ctrl+A, Delete) while others look
await A.keyboard.down('Control'); await A.keyboard.press('a'); await A.keyboard.up('Control'); await A.keyboard.press('Delete');
const c4 = await converge(tabs, board.id, 30000);
check('34i3 Alice deletes everything at once: empty everywhere', c4.ok && c4.server === '', c4.server.split(' ').length + ' left');
await A.keyboard.down('Control'); await A.keyboard.press('z'); await A.keyboard.up('Control');
const c5 = await converge(tabs, board.id, 30000);
check('34i4 … undo brings it all back everywhere', c5.ok && c5.server.split(' ').length >= 700);

// --- h) a script writes over HTTP while Alice and Bob draw
let scriptN = 0; let stop = false;
const script = (async () => { while (!stop) { await api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ type: 'ellipse', x: 100 + scriptN * 12, y: 800, width: 10, height: 10 }] } }); scriptN++; await sleep(100); } })();
await Promise.all([A, B].map(async (p, k) => { for (let i = 0; i < 8; i++) { await drawRect(p, 320 + i * 60, 300 + k * 120, 360 + i * 60, 340 + k * 120); await sleep(100); } }));
stop = true; await script;
const c6 = await converge(tabs, board.id, 20000);
check('34j script adding ' + scriptN + ' shapes over HTTP while two people draw 16: every tab == server', c6.ok, c6.ok ? '' : c6.tabs.map(t => t.split(' ').length).join(',') + ' vs ' + c6.server.split(' ').length);
const viaSocket = fB.sent.filter(m => m.type === 'save').length;
check('34k Bob saved over the socket (' + viaSocket + ' socket saves)', viaSocket > 0);
await px.close(); await removeMadeBoards(); dump(); await browser.close(); process.exit(0);
