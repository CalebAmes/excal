// s32  live presence with three browsers (Alice, Bob — two owner browsers — and Vic on a view link): avatars come and go
//      (join, tab closed, reload, network cut), names (random, persisted, "Your name…" live, HTML stays text), cursors
//      (rate, smooth, latency), selections, laser pointer, away / idle, the visitor's own cursor
import { netProxy, APP, launch, newPage, api, openBoard, sleep, shot, dump, check, peersOf, avatars, waitPeers, waitFor, recordFrames, makeShare, visit, removeMadeBoards, drawRect, menuItems, problems } from './lib.mjs';
const browser = await launch();
const { board } = await api('/boards', { method: 'POST', body: { name: 's32 presence' } });
await api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ id: 'rectA', type: 'rectangle', x: 300, y: 300, width: 200, height: 120, backgroundColor: '#a5d8ff', fillStyle: 'solid' }] } });
const view = await makeShare(board.id, 'view');
const ctxA = await browser.createBrowserContext(), ctxB = await browser.createBrowserContext();
const A = await newPage(ctxA, 'Alice'), B = await newPage(ctxB, 'Bob');
const framesB = await recordFrames(B);
// Bob's browser reaches the app through a proxy, so the test can cut his network for real (see 32p)
const px = await netProxy(3290);
const openVia = async (page, id) => { await page.goto(px.url + '/b/' + id, { waitUntil: 'domcontentloaded' }); await page.waitForSelector('canvas.interactive', { timeout: 60000 }); await page.waitForFunction(() => window.h && document.querySelector('[data-testid="board-save-status"]'), { timeout: 60000 }); await sleep(500); };
await openBoard(A, board.id);
check('32a alone: no avatars, no collaborators, no laser tool', (await peersOf(A)).length === 0 && (await avatars(A)).length === 0 && !(await A.$('[title="Laser pointer"]')));
const t0 = Date.now(); await openVia(B, board.id);
const seen = await waitPeers(A, 1, 8000); const joinMs = Date.now() - t0;
check('32b Bob opens the board: Alice sees one avatar', !!seen && (await avatars(A)).length === 1, 'after ' + joinMs + ' ms (incl. page load)');
check('32b2 Bob sees Alice', !!(await waitPeers(B, 1)));
const nameA = await A.evaluate(() => localStorage.getItem('excalidraw-collab')), nameB = await B.evaluate(() => localStorage.getItem('excalidraw-collab'));
const pA = await peersOf(A), pB = await peersOf(B);
check('32c each browser has a random friendly name, the other sees it', /^[A-Z][a-z]+ [A-Z][a-z]+$/.test(JSON.parse(nameA || '{}').username || '') && pA[0].name === JSON.parse(nameB).username && pB[0].name === JSON.parse(nameA).username, pA[0].name + ' / ' + pB[0].name);
check('32c2 laser pointer tool shows once someone else is here', await waitFor(() => A.$('[title="Laser pointer"]').then(Boolean), 3000) !== null);
const vic = await visit(browser, view.token, 'Vic'); const V = vic.page;
check('32d Vic (view link) appears for Alice and Bob; Vic sees both', !!(await waitPeers(A, 2)) && !!(await waitPeers(B, 2)) && !!(await waitPeers(V, 2)));
await shot(A, 's32-three-people');
// cursors
await sleep(500);
await A.evaluate(() => { window.__ptr = []; setInterval(() => { for (const c of window.h.app.state.collaborators.values()) if (c.pointer) { const l = window.__ptr.at(-1); if (!l || l.x !== c.pointer.x || l.y !== c.pointer.y || l.who !== c.username) window.__ptr.push({ t: Date.now(), who: c.username, x: c.pointer.x, y: c.pointer.y, tool: c.pointer.tool, button: c.button }); } }, 4); });
const bName = pA.find(p => p)?.name;
await B.mouse.move(200, 600); await sleep(300);
const sentBefore = framesB.sent.filter(m => m.type === 'pointer').length;
const tMove = Date.now();
for (let i = 0; i <= 60; i++) { await B.mouse.move(200 + i * 10, 600); await sleep(16); }
const moveMs = Date.now() - tMove;
await sleep(400);
const sentPtr = framesB.sent.filter(m => m.type === 'pointer').length - sentBefore;
const trail = await A.evaluate((n) => window.__ptr.filter(p => p.who === n && p.y === 600 - 0 || p.who === n), bName);
const xs = trail.filter(p => p.t >= tMove - 5).map(p => p.x);
const monotone = xs.every((x, i) => i === 0 || x >= xs[i - 1]);
check('32e Bob\'s cursor moves on Alice\'s screen, smoothly (never goes back)', xs.length >= 10 && monotone && Math.abs(xs.at(-1) - xs[0]) > 400, xs.length + ' positions, first ' + xs[0] + ' last ' + xs.at(-1));
check('32e2 pointer rate about 30/s (≤ 35/s, ≥ 15/s)', sentPtr / (moveMs / 1000) <= 35 && sentPtr / (moveMs / 1000) >= 15, (sentPtr / (moveMs / 1000)).toFixed(1) + '/s (' + sentPtr + ' in ' + moveMs + ' ms)');
// latency of one cursor move
const lats = [];
for (let k = 0; k < 8; k++) { await sleep(120); const x = 900 + k * 7; const tt = Date.now(); await B.mouse.move(x, 500);
  const hit = await waitFor(() => A.evaluate((n, tt) => window.__ptr.find(p => p.who === n && p.t >= tt && p.y !== 600), bName, tt), 2000, 5); if (hit) lats.push(hit.t - tt); }
lats.sort((a, b) => a - b);
check('32f cursor latency Bob → Alice: median < 100 ms', lats.length >= 6 && lats[Math.floor(lats.length / 2)] < 100, 'ms: ' + lats.join(', '));
// selection
const scr = await B.evaluate(() => ({ x: window.h.app.state.scrollX, y: window.h.app.state.scrollY }));
await B.mouse.click(400 + scr.x, 360 + scr.y); await sleep(500);
check('32g Bob selects the rectangle: Alice sees it in his selection', !!(await waitFor(async () => (await peersOf(A)).find(p => p.name === bName)?.selected.includes('rectA'), 3000)));
await B.mouse.click(1100, 750); await B.mouse.move(800, 700); await sleep(400);
check('32g2 Bob deselects: gone from his selection on Alice\'s screen', !!(await waitFor(async () => (await peersOf(A)).find(p => p.name === bName)?.selected.length === 0, 3000)));
// laser
await B.keyboard.press('k'); await sleep(200);
await B.mouse.move(600, 200); await B.mouse.down();
for (let i = 0; i < 20; i++) { await B.mouse.move(600 + i * 15, 200 + i * 5); await sleep(20); }
await shot(A, 's32-laser-on-alice');
await B.mouse.up(); await sleep(300);
const lz = await A.evaluate((n) => window.__ptr.filter(p => p.who === n && p.tool === 'laser'), bName);
check('32h laser pointer: Alice gets tool=laser with the button down while Bob drags', lz.some(p => p.button === 'down') && lz.length >= 5, lz.length + ' laser positions');
await B.keyboard.press('Escape'); await B.keyboard.press('v');
// visitor cursor
await V.mouse.move(300, 700); await V.mouse.move(500, 720, { steps: 8 }); await sleep(500);
const vName = (await peersOf(A)).find(p => p.name !== bName)?.name;
check('32i the view visitor\'s cursor shows for Alice', !!(await A.evaluate((n) => window.__ptr.some(p => p.who === n), vName)), vName);
// names: change live, persist, HTML
const menu = await menuItems(B);
check('32j main menu has "Your name…"', menu.some(t => /Your name/.test(t)), menu.join(' | '));
const [item] = await B.$$('xpath/.//*[contains(@class,"dropdown-menu-item")][contains(., "Your name")]'); await item.click();
await B.waitForSelector('.NameDialog input', { timeout: 4000 });
const prefilled = await B.$eval('.NameDialog input', e => ({ v: e.value, focused: document.activeElement === e, selAll: e.selectionStart === 0 && e.selectionEnd === e.value.length }));
check('32j2 dialog: current name, focused and selected', prefilled.v === bName && prefilled.focused && prefilled.selAll, JSON.stringify(prefilled));
await shot(B, 's32-name-dialog');
const evil = '<img src=x onerror="window.__xss=1"><b>B&o</b>';
await B.keyboard.type(evil); await B.keyboard.press('Enter');
check('32k new name reaches Alice live (same text, not HTML)', !!(await waitFor(async () => (await peersOf(A)).some(p => p.name === evil), 3000)) && !!(await waitFor(async () => (await peersOf(V)).some(p => p.name === evil), 3000)));
await A.hover('.UserList .UserList__collaborator'); await sleep(600);
const tip = await A.evaluate(() => ({ tips: [...document.querySelectorAll('.excalidraw-tooltip')].map(t => t.innerHTML), xss: window.__xss, imgs: document.querySelectorAll('.UserList img, .excalidraw-tooltip img').length }));
check('32k2 the name shows as text (tooltip), no HTML injected', !tip.xss && tip.imgs === 0, JSON.stringify(tip).slice(0, 300));
await shot(A, 's32-avatar-tooltip');
await B.reload({ waitUntil: 'domcontentloaded' }); await sleep(1000); await B.waitForSelector('canvas.interactive');
check('32l Bob reloads: keeps his new name; Alice sees him again once (no duplicate avatar)', !!(await waitFor(async () => { const p = await peersOf(A); return p.length === 2 && p.filter(x => x.name === evil).length === 1; }, 10000)));
const counts = [];
// visitors can change their name too
const vMenu = await menuItems(V);
check('32m the visitor has "Your name…" too', vMenu.some(t => /Your name/.test(t)), vMenu.join(' | '));
{ const [vi] = await V.$$('xpath/.//*[contains(@class,"dropdown-menu-item")][contains(., "Your name")]'); if (vi) { await vi.click(); await V.waitForSelector('.NameDialog input', { timeout: 4000 });
  await V.keyboard.down('Control'); await V.keyboard.press('a'); await V.keyboard.up('Control'); await V.keyboard.type('Vic the visitor'); await V.keyboard.press('Enter'); } }
check('32m2 … and renaming there reaches Alice live', !!(await waitFor(async () => (await peersOf(A)).some(p => p.name === 'Vic the visitor'), 3000)));
await V.keyboard.press('Escape');
// away / idle
const other = await ctxB.newPage(); await other.goto('about:blank'); await other.bringToFront(); await sleep(300);
const hidden = await B.evaluate(() => document.visibilityState);
check('32n Bob switches to another tab: Alice sees him "away"', hidden === 'hidden' && !!(await waitFor(async () => (await peersOf(A)).find(p => p.name === evil)?.state === 'away', 4000)), 'Bob visibility ' + hidden);
await shot(A, 's32-bob-away');
const avAway = await avatars(A);
await B.bringToFront(); await B.mouse.move(700, 500); await sleep(600);
check('32n2 back to the tab: active again', (await peersOf(A)).find(p => p.name === evil)?.state === 'active');
await other.close();
// leaving: tab closed, reload, network cut
const tClose = Date.now(); await V.close();
check('32o Vic closes the tab: gone for Alice within 2 s', !!(await waitPeers(A, 1, 2000)), (Date.now() - tClose) + ' ms');
px.freeze({ ws: true, http: true }); // silence, no close: like wifi gone
const tOff = Date.now();
let bobNoticed = null, aliceNoticed = null;
while (Date.now() - tOff < 90000 && !(bobNoticed && aliceNoticed)) { await sleep(1000);
  if (!bobNoticed && (await peersOf(B)).length === 0) bobNoticed = Date.now() - tOff;
  if (!aliceNoticed && (await peersOf(A)).length === 0) aliceNoticed = Date.now() - tOff; }
check('32p0 Bob\'s own tab notices the drop within 70 s (stops showing Alice)', bobNoticed !== null && bobNoticed < 70000, bobNoticed + ' ms; status ' + await B.$eval('[data-testid="board-save-status"]', e => e.dataset.status));
const gone = aliceNoticed !== null; const tGone = aliceNoticed;
check('32p Bob\'s network drops: his avatar leaves Alice\'s screen within 90 s', !!gone, gone ? tGone + ' ms' : 'still there after 90 s');
px.thaw();
const tOn = Date.now();
check('32q network back: they see each other again (reconnect)', !!(await waitPeers(A, 1, 40000)) && !!(await waitPeers(B, 1, 5000)), (Date.now() - tOn) + ' ms');
await shot(B, 's32-bob-after-reconnect');
// idle: Bob stops moving for a minute (tab still in front)
await B.mouse.move(640, 420); const tIdle = Date.now();
const idle = await waitFor(async () => (await peersOf(A)).find(p => p.name === evil)?.state === 'idle', 75000, 1000);
check('32r Bob does nothing for a minute: Alice sees him idle', !!idle, idle ? Math.round((Date.now() - tIdle) / 1000) + ' s' : 'state ' + (await peersOf(A)).find(p => p.name === evil)?.state);
await shot(A, 's32-bob-idle');
await B.mouse.move(700, 450); await sleep(500);
check('32r2 he moves the mouse: active again', (await peersOf(A)).find(p => p.name === evil)?.state === 'active');
await px.close(); await removeMadeBoards(); dump(); await browser.close(); process.exit(0);
