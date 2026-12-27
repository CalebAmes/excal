// s36  share links live, in real browsers: a view visitor sees the owner's changes and cursor at once and can never write (no
//      save on the socket, nothing lands); an edit visitor collaborates both ways; deleted content never reaches the visitors'
//      sockets (raw frames read through CDP); the edit link turned off while open: that visitor gets the notice and leaves the
//      room, everyone else stays; the board put in the trash / deleted for good while everyone looks: all are told
import { liveSocket, launch, newPage, api, openBoard, sleep, shot, dump, check, waitFor, recordFrames, makeShare, revokeShare, visit, removeMadeBoards, drawRect, waitPeers, peersOf, converge, liveElements, status, sceneKey, serverKey } from './lib.mjs';
const browser = await launch();
const notice = (p) => p.$eval('.BoardHeader__notice--danger', e => e.textContent.trim()).catch(() => null);
const { board } = await api('/boards', { method: 'POST', body: { name: 's36 live links' } });
await api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [
  { id: 'keep', type: 'rectangle', x: 400, y: 200, width: 160, height: 100 },
  { id: 'old-secret', type: 'text', x: 400, y: 400, width: 300, height: 25, text: 'OLDSECRET deleted before anyone came', originalText: 'OLDSECRET deleted before anyone came' }] } });
const os = (await liveElements(board.id)).find(e => e.id === 'old-secret');
await api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ ...os, isDeleted: true, version: os.version + 1 }] } });
const view = await makeShare(board.id, 'view'), edit = await makeShare(board.id, 'edit');
const A = await newPage(await browser.createBrowserContext(), 'Owner'); const fA = await recordFrames(A); await openBoard(A, board.id);
const mk = async (token, tag) => { const ctx = await browser.createBrowserContext(); const page = await newPage(ctx, tag); const f = await recordFrames(page);
  const reqs = []; page.on('request', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/api')) reqs.push({ method: r.method(), path: u.pathname }); });
  await page.goto(new URL('/s/' + token, 'http://localhost:3200').href, { waitUntil: 'domcontentloaded' }); await page.waitForSelector('canvas.interactive'); await page.waitForFunction(() => window.h); await sleep(800); return { page, f, reqs }; };
const { page: V, f: fV, reqs: rV } = await mk(view.token, 'Viewer'), { page: E, f: fE, reqs: rE } = await mk(edit.token, 'Editor');
check('36a owner, view visitor and edit visitor all see each other', !!(await waitPeers(A, 2)) && !!(await waitPeers(V, 2)) && !!(await waitPeers(E, 2)));
const wV = fV.received.find(m => m.type === 'welcome'), wE = fE.received.find(m => m.type === 'welcome');
check('36a2 their sockets say access view / edit', wV?.access === 'view' && wE?.access === 'edit');
check('36a3 the visitors\' frames never carried the old deleted text, nor the board id', !fV.raw.concat(fE.raw).some(r => r.includes('OLDSECRET') || r.includes(board.id)));
// owner draws and types: visitor sees it at once
for (const p of [A, V, E]) await p.evaluate(() => { window.__seen = {}; setInterval(() => { for (const e of window.h.elements) if (!window.__seen[e.id + e.version]) window.__seen[e.id + e.version] = Date.now(); }, 5); });
const ids = (p) => p.evaluate(() => window.h.elements.filter(e => !e.isDeleted).map(e => e.id));
const before = await ids(A);
await drawRect(A, 700, 500, 800, 580); const tUp = Date.now();
const nid = (await ids(A)).find(i => !before.includes(i));
const vSaw = await waitFor(async () => (await ids(V)).includes(nid), 3000, 10);
check('36b the owner draws: the view visitor sees it within 300 ms', !!vSaw && Date.now() - tUp < 300, (Date.now() - tUp) + ' ms');
await A.mouse.move(650, 650); await A.mouse.move(700, 660, { steps: 6 }); await sleep(400);
check('36b2 and sees the owner\'s cursor', (await peersOf(V)).some(p => p.pointer));
// a view-link holder floods huge pointer frames: the owner's tab stays responsive
{ // the flooder runs in a process of its own (sending 240 MB/s would otherwise slow this script, not the tab)
  const { spawn } = await import('node:child_process');
  const code = `const L = await import(${JSON.stringify(new URL('./lib.mjs', import.meta.url).href)}); const M = L.liveSocket('share=${view.token}'); await M.hello('<b>Flooder</b>');
    const huge = {}; for (let i = 0; i < 20000; i++) huge['id' + i + '_' + 'x'.repeat(200)] = true;
    const big = JSON.stringify({ type: 'pointer', x: 1, y: 1, tool: 'pointer', button: 'up', selectedElementIds: huge });
    const small = {}; for (let i = 0; i < 900; i++) small['e' + i] = true;
    const mid = JSON.stringify({ type: 'pointer', x: 2, y: 2, tool: 'pointer', button: 'up', selectedElementIds: small });
    setInterval(() => { for (let k = 0; k < 6; k++) { M.ws.send(big); M.ws.send(mid); M.send({ type: 'name', name: 'N' + Math.random() }); } }, 100);
    setTimeout(() => process.exit(0), 6000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' });
  await sleep(1500);
  const lats = []; for (let i = 0; i < 4; i++) { await sleep(800); const t = Date.now(); await Promise.race([A.evaluate(() => 1), sleep(10000)]); lats.push(Date.now() - t); }
  await new Promise(r => child.on('exit', r)); await sleep(500);
  check('36b3 a view-link socket flooding 4 MB pointers + names: the owner\'s tab stays responsive (< 500 ms)', Math.max(...lats) < 500, 'ms: ' + lats.join(', '));
  await waitPeers(A, 2, 5000); }
// the view visitor tries to change things
const r0 = (await api('/boards/' + board.id)).board.rev;
await V.keyboard.down('Control'); await V.keyboard.press('a'); await V.keyboard.up('Control'); await V.keyboard.press('Delete');
await drawRect(V, 300, 600, 400, 700); await V.keyboard.press('r'); await V.mouse.click(600, 300);
await V.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/plain', JSON.stringify({ type: 'excalidraw/clipboard', elements: [{ type: 'rectangle', id: 'pasted', x: 1, y: 1, width: 50, height: 50, version: 1, versionNonce: 1, seed: 1, isDeleted: false, groupIds: [], boundElements: null, strokeColor: '#000', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1, strokeStyle: 'solid', roughness: 1, opacity: 100, angle: 0, frameId: null, roundness: null, updated: 1, link: null, locked: false }], files: {} })); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); });
// and forces a save through the page's own live connection: open one more socket from the page with the same link
const forced = await V.evaluate(async (token) => new Promise(res => { const ws = new WebSocket('ws://' + location.host + '/api/live?share=' + token);
  ws.onopen = () => { ws.send(JSON.stringify({ type: 'hello', name: 'forger', clientId: 'f1' })); ws.send(JSON.stringify({ type: 'save', reqId: 'x', elements: [{ id: 'forged', type: 'rectangle', x: 0, y: 0, width: 9, height: 9 }] })); };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === 'error' || m.type === 'saved') { ws.close(); res(m); } }; setTimeout(() => res(null), 4000); }), view.token);
await sleep(1500);
check('36c the view visitor: select-all+Delete, drawing, paste change nothing; the page sends no save on its socket', fV.sent.filter(m => m.type === 'save' && m.reqId !== 'x').length === 0 && rV.filter(r => r.method !== 'GET').length === 0);
check('36c2 a save forced onto a view socket from the page → error forbidden', forced?.type === 'error' && forced.code === 'forbidden', JSON.stringify(forced));
check('36c3 nothing landed (same rev; no forged/pasted shape)', (await api('/boards/' + board.id)).board.rev === r0 && !(await liveElements(board.id)).some(e => e.id === 'forged' || e.id === 'pasted'));
check('36c4 the view visitor\'s screen still shows the board as it is', (await sceneKey(V)) === (await serverKey(board.id)));
// edit visitor works both ways
const bE = await ids(E); await drawRect(E, 900, 250, 1000, 330);
const eid = (await ids(E)).find(i => !bE.includes(i));
check('36d the edit visitor draws: owner and view visitor get it', !!(await waitFor(async () => (await ids(A)).includes(eid) && (await ids(V)).includes(eid), 3000, 20)));
check('36d2 over the socket (no HTTP element POSTs from the edit visitor)', fE.sent.some(m => m.type === 'save') && rE.filter(r => r.method === 'POST').length === 0);
// deleting while visitors watch: the text appears for them (it is live content), then deleted → they get only a skeleton
await api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ id: 'live-secret', type: 'text', x: 700, y: 200, width: 300, height: 25, text: 'NEWSECRET', originalText: 'NEWSECRET' }] } });
await waitFor(async () => (await ids(V)).includes('live-secret') && (await ids(A)).includes('live-secret') && (await ids(E)).includes('live-secret'), 5000);
await sleep(300);
const mark = [fV.raw.length, fE.raw.length];
await A.evaluate(() => window.h.app.setState({ selectedElementIds: { 'live-secret': true } })); await A.keyboard.press('Delete');
await waitFor(async () => !(await ids(V)).includes('live-secret') && !(await ids(E)).includes('live-secret'), 3000);
const afterDel = fV.raw.slice(mark[0]).concat(fE.raw.slice(mark[1]));
check('36e the owner deletes a text in the browser: gone for both visitors, and the frames they got after it never name the text', !(await ids(V)).includes('live-secret') && !afterDel.some(r => r.includes('NEWSECRET')) && afterDel.some(r => r.includes('live-secret')), afterDel.filter(r => r.includes('live-secret')).map(r => r.slice(0, 200)).join(' | '));
await A.keyboard.down('Control'); await A.keyboard.press('z'); await A.keyboard.up('Control');
check('36e2 the owner undoes it: back for the visitors, text whole', !!(await waitFor(() => V.evaluate(() => window.h.elements.find(e => e.id === 'live-secret' && !e.isDeleted)?.text === 'NEWSECRET'), 3000)));
// edit visitor deletes: the owner gets the full tombstone, the view visitor only a skeleton
const mk2 = fV.raw.length;
await E.evaluate(() => window.h.app.setState({ selectedElementIds: { 'live-secret': true } })); await E.keyboard.press('Delete');
await waitFor(async () => !(await ids(V)).includes('live-secret'), 3000);
check('36e3 the edit visitor deletes it: the view visitor\'s frames carry no text', !fV.raw.slice(mk2).some(r => r.includes('NEWSECRET')));
// turn the edit link off while open
const tRev = Date.now(); await revokeShare(edit.token);
const gotNotice = await waitFor(async () => /doesn't work any more/.test(await notice(E) || ''), 5000, 50);
check('36f edit link turned off: that visitor gets the red notice within a second', !!gotNotice && Date.now() - tRev < 1500, (Date.now() - tRev) + ' ms: ' + await notice(E));
check('36f2 … its socket got gone (link-revoked) and closed', fE.received.some(m => m.type === 'gone' && m.reason === 'link-revoked'));
check('36f3 the owner and the view visitor stay, and no longer see the editor', !!(await waitPeers(A, 1, 3000)) && !!(await waitPeers(V, 1, 3000)) && !(await notice(V)) && (await status(A)) === 'saved');
check('36f4 the dead editor\'s tab shows nobody any more', (await peersOf(E)).length === 0);
await shot(E, 's36-edit-link-turned-off');
const nReq = rE.length; await drawRect(E, 500, 650, 600, 720); await sleep(3000);
check('36f5 drawing on the dead edit link sends nothing (no socket reconnects, no requests)', rE.length === nReq && fE.sockets.filter(s => /api\/live/.test(s.url)).length === 1, (rE.length - nReq) + ' requests, sockets: ' + JSON.stringify(fE.sockets.map(s => ({ t: s.t - tRev, closed: fE.closed.find(c => c.id === s.id)?.t - tRev }))));
// the board goes to the trash while the owner and the view visitor look
await api('/boards/' + board.id, { method: 'DELETE' }); const tTrash = Date.now();
const anyNotice = (p) => p.$$eval('.BoardHeader__notice', es => es.map(e => e.textContent.trim()).join(' | ') || null).catch(() => null);
const ownerMsg = await waitFor(() => anyNotice(A), 5000, 50), viewMsg = await waitFor(() => notice(V), 5000, 50);
check('36g trashed: owner and view visitor are told at once', !!ownerMsg && !!viewMsg && Date.now() - tTrash < 2000, 'owner: "' + ownerMsg + '" viewer: "' + viewMsg + '"');
check('36g2 (UX) the owner\'s notice says it is in the TRASH (restorable), not that it no longer exists', /trash/i.test(ownerMsg || ''), ownerMsg);
await shot(A, 's36-owner-board-trashed-elsewhere'); await shot(V, 's36-viewer-board-trashed');
await sleep(6000);
const ownerLater = await anyNotice(A);
check('36g2b … and still says so 6 s later (the HTTP poll of a board in the trash does not turn it into "no longer exists")', /trash/i.test(ownerLater || '') && !/no longer exists/.test(ownerLater || ''), ownerLater + '; status ' + await status(A));
const nT = (await liveElements(board.id)).length; await drawRect(A, 900, 600, 980, 660);
const savedInTrash = await waitFor(async () => (await liveElements(board.id)).length === nT + 1, 8000);
check('36g2c the owner can keep drawing on a board in the trash and it saves (as the notice implies)', !!savedInTrash, 'status ' + await status(A) + '; notice ' + await anyNotice(A));
await sleep(3000); const socketsAfter = (f) => f.sockets.filter(s => s.t > tTrash && /api\/live/.test(s.url)).length;
check('36g3 their sockets got gone (trashed), nobody reconnects', fA.received.some(m => m.type === 'gone' && m.reason === 'trashed') && fV.received.some(m => m.type === 'gone') && socketsAfter(fA) === 0 && socketsAfter(fV) === 0, 'new sockets after: owner ' + socketsAfter(fA) + ', viewer ' + socketsAfter(fV) + '; all: ' + JSON.stringify(fA.sockets.map(s => s.t - tTrash)));
// restore and reload; then delete for good
await api('/boards/' + board.id + '/restore', { method: 'POST' });
await A.reload({ waitUntil: 'domcontentloaded' }); await A.waitForSelector('canvas.interactive'); await sleep(1500);
await V.reload({ waitUntil: 'domcontentloaded' }); await V.waitForSelector('canvas.interactive'); await sleep(1500);
check('36h restored + reloaded: together again', !!(await waitPeers(A, 1, 5000)) && !!(await waitPeers(V, 1, 5000)));
await api('/boards/' + board.id, { method: 'DELETE' }); await api('/boards/' + board.id + '?permanent=true', { method: 'DELETE' });
check('36h2 trashed then deleted for good: both told', !!(await waitFor(async () => /no longer exists/.test(await anyNotice(A) || ''), 8000)) && !!(await waitFor(() => notice(V), 5000)), await anyNotice(A) + ' / ' + await notice(V));
dump(); await browser.close(); process.exit(0);
