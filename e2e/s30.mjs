// deleting while visitors watch. Through a link the server tells visitors THAT a shape was deleted, not what it was (an
// empty "skeleton"), so nothing deleted can be read through a link. This checks the app lives with that: the owner deletes
// shapes / text / a picture / an arrow while a view and an edit visitor have the board open → gone for both, no errors;
// the edit visitor's later work neither brings them back nor damages them; the owner's undo brings them back whole for all.
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const mod = async (p, key) => { await p.keyboard.down('Control'); await p.keyboard.press(key); await p.keyboard.up('Control'); };
const live = (p) => p.evaluate(() => window.h.elements.filter(e => !e.isDeleted).map(e => ({ id: e.id, type: e.type, text: e.text, x: Math.round(e.x), w: Math.round(e.width), fileId: e.fileId, points: e.points?.length })).sort((a, b) => a.id < b.id ? -1 : 1));
const key = (els) => els.map(e => e.id + ':' + (e.text ?? '') + ':' + e.w + ':' + (e.fileId ?? '') + ':' + (e.points ?? '')).join(' | ');
const srvKey = async (id) => key((await L.liveElements(id)).map(e => ({ id: e.id, text: e.text, w: Math.round(e.width), fileId: e.fileId, points: e.points?.length })).sort((a, b) => a.id < b.id ? -1 : 1));
const errorsOf = (tags) => L.problems.filter(p => tags.some(t => p.startsWith('[' + t + ']')) && /pageerror|console\.error/.test(p) && !/Failed to load resource/.test(p));
try {
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'Deleting with visitors', elements: [
    { id: 'box', type: 'rectangle', x: 100, y: 100, width: 200, height: 120, backgroundColor: '#ffc9c9' },
    { id: 'note', type: 'text', x: 120, y: 260, text: 'Quarterly numbers: 42' },
    { id: 'wire', type: 'arrow', x: 320, y: 160, points: [[0, 0], [120, 40], [200, 0]] },
    { id: 'blob', type: 'ellipse', x: 560, y: 100, width: 140, height: 100, backgroundColor: '#b2f2bb' }] } });
  const img = await L.addImage(board.id, 'pic1', 100, 340);
  const vs = await L.makeShare(board.id, 'view'), es = await L.makeShare(board.id, 'edit');
  const o = await L.newPage(b, 'O'); await L.openBoard(o, board.id);
  const V = await L.visit(b, vs.path, 'V'), E = await L.visit(b, es.path, 'E');
  const posts = []; E.page.on('request', r => { if (r.method() === 'POST' && /\/elements$/.test(new URL(r.url()).pathname)) { try { posts.push(JSON.parse(r.postData()).elements); } catch {} } });
  // what the server tells the visitors' tabs in its "changes since" replies
  const told = []; for (const [who, pg] of [['view', V.page], ['edit', E.page]]) pg.on('response', async r => { if (/\/elements(\?|$)/.test(r.url())) { const t = await r.text().catch(() => ''); told.push({ who, at: Date.now(), text: t }); } });
  // … and over the live socket (pushed changes, replies to saves); the edit visitor's saves go there too while it is open.
  // (frames are only seen for sockets opened after this, hence the reloads)
  for (const [who, pg] of [['view', V.page], ['edit', E.page]]) { const cdp = await pg.createCDPSession(); await cdp.send('Network.enable');
    cdp.on('Network.webSocketFrameReceived', ev => { const t = ev.response.payloadData; if (/^\{"type":"(changes|saved)"/.test(t)) told.push({ who, at: Date.now(), text: t }); });
    if (who === 'edit') cdp.on('Network.webSocketFrameSent', ev => { try { const m = JSON.parse(ev.response.payloadData); if (m.type === 'save') posts.push(m.elements); } catch {} });
    await pg.reload({ waitUntil: 'domcontentloaded' }); await L.shareReady(pg); }
  await sleep(2500);
  const full = await srvKey(board.id);
  check('30a owner, view visitor and edit visitor all show the five shapes (text, arrow, picture loaded)', key(await live(o)) === full && key(await live(V.page)) === full && key(await live(E.page)) === full && (await L.imagesLoaded(V.page)).join() === 'true' && (await L.imagesLoaded(E.page)).join() === 'true', full);

  // the edit visitor touches two shapes first, so they are in that tab's own undo history
  await E.page.bringToFront();
  const at = (p, id, fx = 0.5, fy = 0.5) => p.evaluate((id, fx, fy) => { const e = window.h.elements.find(e => e.id === id); const s = window.h.state; return { x: (e.x + e.width * fx + s.scrollX) * s.zoom.value, y: (e.y + e.height * fy + s.scrollY) * s.zoom.value }; }, id, fx, fy);
  const bp = await at(E.page, 'blob', 0.5, 0.5); await E.page.mouse.move(bp.x, bp.y); await E.page.mouse.down(); await E.page.mouse.move(bp.x + 60, bp.y + 40, { steps: 5 }); await E.page.mouse.up(); await L.waitStatus(E.page, 'saved'); await sleep(300);
  const blobX = (await L.liveElements(board.id)).find(e => e.id === 'blob').x;
  check('30a2 (the edit visitor moved the ellipse: saved)', blobX > 600, 'x ' + blobX);
  await sleep(3000);

  // --- the owner deletes everything, in their tab
  const tDel = Date.now();
  await o.bringToFront(); await o.mouse.click(1250, 700); await mod(o, 'a'); await o.keyboard.press('Delete'); await L.waitStatus(o, 'saved'); await sleep(300);
  check('30b the owner selects all and deletes: the board is empty on the server', (await L.liveElements(board.id)).length === 0);
  await V.page.bringToFront(); const goneV = await L.waitFor(async () => (await live(V.page)).length === 0, 8000);
  await E.page.bringToFront(); const goneE = await L.waitFor(async () => (await live(E.page)).length === 0, 8000);
  check('30b2 the shapes disappear for the view visitor and for the edit visitor within a few seconds', !!goneV && !!goneE, 'view: ' + key(await live(V.page)) + ' / edit: ' + key(await live(E.page)));
  const kept = await E.page.evaluate(() => window.h.elements.filter(e => e.isDeleted).map(e => ({ id: e.id, text: e.text, w: e.width, fileId: e.fileId })));
  console.log('   (what the edit visitor\'s tab now holds of the deleted shapes: ' + JSON.stringify(kept) + ')');
  check('30b3 the visitor\'s tab marks its own copies deleted (all five), keeping what it already had — for its own undo history', kept.length === 5 && kept.find(k => k.id === 'note')?.text === 'Quarterly numbers: 42', JSON.stringify(kept.map(k => k.id)));
  const said = told.filter(t => t.at >= tDel && /"isDeleted":true/.test(t.text));
  check('30b3b while what the server SENT them about the deletion carries no content (no words, no file id)', said.length >= 2 && !said.some(t => /Quarterly numbers|pic1/.test(t.text)), said.length + ' replies with deletions; with content: ' + said.filter(t => /Quarterly numbers|pic1/.test(t.text)).map(t => t.who).join(','));
  check('30b4 no errors in the visitors\' tabs', errorsOf(['V', 'E']).length === 0, errorsOf(['V', 'E']).join(' | '));

  // --- the edit visitor goes on working: draws, selects all, moves, undoes its own earlier move
  const n0 = posts.length;
  await L.drawRect(E.page, 700, 500, 820, 600); await L.waitStatus(E.page, 'saved');
  await mod(E.page, 'a'); await E.page.keyboard.press('ArrowRight'); await E.page.keyboard.press('ArrowDown'); await L.waitStatus(E.page, 'saved'); await sleep(500);
  const mine = (await L.liveElements(board.id));
  check('30c the edit visitor draws and moves things afterwards: only the new shape is on the board — nothing deleted came back', mine.length === 1 && mine[0].type === 'rectangle' && !['box', 'note', 'wire', 'blob', img.id].includes(mine[0].id), mine.map(e => e.id).join(','));
  const sentOld = posts.slice(n0).flat().filter(e => ['box', 'note', 'wire', 'blob', img.id].includes(e.id));
  check('30c2 and its saves did not mention the deleted shapes at all', sentOld.length === 0, JSON.stringify(sentOld.map(e => ({ id: e.id, isDeleted: e.isDeleted, version: e.version }))));
  // undo in the visitor's tab: first its own arrow-key moves and the new rectangle, then the move of the ellipse the owner has since deleted
  for (let i = 0; i < 6; i++) { await mod(E.page, 'z'); await sleep(150); }
  await sleep(400); await L.waitStatus(E.page, 'saved'); await sleep(800);
  const afterUndo = await L.liveElements(board.id);
  const sentOld2 = posts.slice(n0).flat().filter(e => ['box', 'note', 'wire', 'blob', img.id].includes(e.id));
  check('30c3 the visitor undoing its own earlier edits (one of them on a shape the owner has since deleted) brings nothing deleted back', !afterUndo.some(e => ['box', 'note', 'wire', 'blob', img.id].includes(e.id)), afterUndo.map(e => e.id).join(',') + '; sent about deleted shapes: ' + JSON.stringify(sentOld2.map(e => ({ id: e.id, isDeleted: e.isDeleted, version: e.version, w: e.width }))));
  const tomb = (await L.api('/boards/' + board.id + '?includeDeleted=true')).elements.filter(e => e.isDeleted);
  const blobT = tomb.find(e => e.id === 'blob'), noteT = tomb.find(e => e.id === 'note');
  check('30c4 and does not wipe what the server keeps of them for the owner (the deleted text still has its words, the ellipse its size)', noteT?.text === 'Quarterly numbers: 42' && blobT?.width === 140, 'note: ' + JSON.stringify(noteT?.text) + ', ellipse width: ' + blobT?.width + ' v' + blobT?.version);
  for (let i = 0; i < 6; i++) { await mod(E.page, 'y'); await sleep(150); } await sleep(400); await L.waitStatus(E.page, 'saved'); await sleep(500);

  // --- the owner changes their mind: undo
  await o.bringToFront(); await sleep(3000); await mod(o, 'z'); await sleep(300); await L.waitStatus(o, 'saved'); await sleep(500);
  const back = (await L.liveElements(board.id)).filter(e => ['box', 'note', 'wire', 'blob', img.id].includes(e.id));
  const note = back.find(e => e.id === 'note'), wire = back.find(e => e.id === 'wire'), pic = back.find(e => e.id === img.id), blob = back.find(e => e.id === 'blob'), box = back.find(e => e.id === 'box');
  check('30d the owner\'s undo puts all five back on the server, whole: the text, the arrow\'s 3 points, the picture\'s file, sizes', back.length === 5 && note?.text === 'Quarterly numbers: 42' && wire?.points?.length === 3 && pic?.fileId === 'pic1' && blob?.width === 140 && box?.width === 200, JSON.stringify(back.map(e => ({ id: e.id, text: e.text, w: e.width, pts: e.points?.length, fileId: e.fileId }))));
  const want = await srvKey(board.id);
  await V.page.bringToFront(); const backV = await L.waitFor(async () => key(await live(V.page)) === want, 8000);
  await E.page.bringToFront(); const backE = await L.waitFor(async () => key(await live(E.page)) === want, 8000);
  check('30d2 and both visitors get them back, whole', !!backV && !!backE, 'want ' + want + ' / view ' + key(await live(V.page)) + ' / edit ' + key(await live(E.page)));
  check('30d3 the picture shows again for both', !!(await L.waitFor(async () => (await L.imagesLoaded(V.page)).join() === 'true' && (await L.imagesLoaded(E.page)).join() === 'true', 8000)), (await L.imagesLoaded(V.page)) + ' / ' + (await L.imagesLoaded(E.page)));
  await L.shot(E.page, 's30-edit-visitor-after-owner-undo');
  // the edit visitor edits a restored shape: its content survives
  const np = await at(E.page, 'box', 0.02, 0.5); await E.page.mouse.move(np.x, np.y); await E.page.mouse.down(); await E.page.mouse.move(np.x - 50, np.y + 30, { steps: 5 }); await E.page.mouse.up(); await L.waitStatus(E.page, 'saved'); await sleep(500);
  const box2 = (await L.liveElements(board.id)).find(e => e.id === 'box');
  check('30d4 the edit visitor moves a restored shape: saved with its colour and size intact', box2 && box2.x < 100 && box2.width === 200 && box2.backgroundColor === '#ffc9c9', JSON.stringify(box2 && { x: box2.x, w: box2.width, bg: box2.backgroundColor }));

  // --- deleted at the very moment the visitor edits it (the visitor's save comes back "stale")
  const cur = (await L.liveElements(board.id)).find(e => e.id === 'note');
  await L.api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ ...cur, isDeleted: true, version: cur.version + 5, versionNonce: 1 }] } });
  await E.page.evaluate(() => { const e = window.h.elements.find(e => e.id === 'note'); window.h.app.scene.mutateElement ? window.h.app.scene.mutateElement(e, { x: e.x + 33 }) : window.h.app.mutateElement(e, { x: e.x + 33 }); }).catch(async () => {
    const tp = await at(E.page, 'note', 0.5, 0.5); await E.page.mouse.move(tp.x, tp.y); await E.page.mouse.down(); await E.page.mouse.move(tp.x + 33, tp.y, { steps: 3 }); await E.page.mouse.up(); });
  await sleep(400); await L.waitStatus(E.page, 'saved', 8000); await sleep(3500);
  const noteLive = (await L.liveElements(board.id)).some(e => e.id === 'note');
  const noteT2 = (await L.api('/boards/' + board.id + '?includeDeleted=true')).elements.find(e => e.id === 'note');
  check('30e a text deleted by the owner just as the visitor moves it: stays deleted, disappears for the visitor, and the server still has its words for the owner', !noteLive && !(await live(E.page)).some(e => e.id === 'note') && noteT2?.isDeleted && noteT2.text === 'Quarterly numbers: 42', 'live on server: ' + noteLive + ', in visitor tab: ' + (await live(E.page)).some(e => e.id === 'note') + ', kept text: ' + JSON.stringify(noteT2?.text));

  // --- the other way round: the edit visitor deletes, the owner sees it go; the visitor's undo brings it back whole
  const wp = await at(E.page, 'blob', 0.5, 0.5); await E.page.mouse.click(wp.x, wp.y); await E.page.keyboard.press('Delete'); await L.waitStatus(E.page, 'saved'); await sleep(300);
  await o.bringToFront(); const goneO = await L.waitFor(async () => !(await live(o)).some(e => e.id === 'blob'), 8000);
  await E.page.bringToFront(); await mod(E.page, 'z'); await sleep(300); await L.waitStatus(E.page, 'saved'); await sleep(300);
  const blob2 = (await L.liveElements(board.id)).find(e => e.id === 'blob');
  await o.bringToFront(); const backO = await L.waitFor(async () => (await live(o)).some(e => e.id === 'blob' && e.w === 140), 8000);
  check('30f the edit visitor deletes a shape → gone for the owner; the visitor\'s undo → back for the owner, whole', !!goneO && !!backO && blob2?.width === 140 && blob2.backgroundColor === '#b2f2bb', JSON.stringify(blob2 && { w: blob2.width, bg: blob2.backgroundColor }));

  // --- reload of a visitor: only what is live
  await V.page.bringToFront(); await V.page.reload({ waitUntil: 'domcontentloaded' }); await L.shareReady(V.page); await sleep(1500);
  const all = await V.page.evaluate(() => window.h.elements.map(e => e.id + (e.isDeleted ? '(deleted)' : '')));
  check('30g a visitor who reloads gets the live shapes only', key(await live(V.page)) === await srvKey(board.id) && !all.some(x => /deleted/.test(x)), all.join(','));
  check('30h no errors in any tab during all this', errorsOf(['V', 'E', 'O']).length === 0, errorsOf(['V', 'E', 'O']).join(' | '));
  check('30i the view visitor never sent a thing', L.writes(V.reqs).length === 0);
} finally { L.dump(); await b.close(); await L.removeMadeBoards(); }
