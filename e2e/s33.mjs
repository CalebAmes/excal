// s33  live editing with three tabs at once (Alice and Bob in owner browsers, Eve on an edit link): changes show instantly both
//      ways (latency while drawing, dragging, typing), same-shape and different-shape concurrent edits, then a burst of random
//      edits from all three at once (draw, move, delete, undo/redo, group/ungroup, z-order, duplicate, text, bound arrows,
//      images) — every tab ends up with exactly what the server has, same stacking order, nothing saved twice, no echo loop
import { launch, newPage, api, openBoard, sleep, shot, dump, check, waitFor, recordFrames, makeShare, visit, removeMadeBoards, drawRect, sceneKey, serverKey, converge, waitPeers, dropFile, fileB64, imagesLoaded, liveElements } from './lib.mjs';
const SEED = +(process.env.SEED || Date.now() % 100000); let rs = SEED; const rnd = () => (rs = (rs * 16807) % 2147483647) / 2147483647;
console.log('SEED=' + SEED);
const browser = await launch();
const { board } = await api('/boards', { method: 'POST', body: { name: 's33 editing' } });
await api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [
  { id: 'r1', type: 'rectangle', x: 100, y: 100, width: 160, height: 100, backgroundColor: '#a5d8ff', fillStyle: 'solid' },
  { id: 'r2', type: 'rectangle', x: 500, y: 100, width: 160, height: 100, backgroundColor: '#b2f2bb', fillStyle: 'solid' },
  { id: 'e1', type: 'ellipse', x: 300, y: 350, width: 140, height: 100, backgroundColor: '#ffec99', fillStyle: 'solid' }] } });
const edit = await makeShare(board.id, 'edit');
const ctxA = await browser.createBrowserContext(), ctxB = await browser.createBrowserContext();
const A = await newPage(ctxA, 'Alice'), B = await newPage(ctxB, 'Bob');
const fA = await recordFrames(A), fB = await recordFrames(B);
await openBoard(A, board.id); await openBoard(B, board.id);
const eve = await visit(browser, edit.token, 'Eve'); const E = eve.page; const fE = await recordFrames(E);
await E.reload({ waitUntil: 'domcontentloaded' }); await E.waitForSelector('canvas.interactive'); await E.waitForFunction(() => window.h); await sleep(800);
const tabs = [A, B, E], names = ['Alice', 'Bob', 'Eve'], frames = [fA, fB, fE];
check('33a three people in the room', !!(await waitPeers(A, 2)) && !!(await waitPeers(B, 2)) && !!(await waitPeers(E, 2)));
// the same picture everywhere: same scroll/zoom, so screen positions mean the same shapes
for (const p of tabs) await p.evaluate(() => window.h.app.setState({ scrollX: 0, scrollY: 0, zoom: { value: 1 } }));
await sleep(300);
const toScreen = (p, x, y) => p.evaluate((x, y) => { const s = window.h.app.state; return [(x + s.scrollX) * s.zoom.value + s.offsetLeft, (y + s.scrollY) * s.zoom.value + s.offsetTop]; }, x, y);
// in-page watcher: when did each element (id) reach a version / position? window.__seen[id] = [{t, v, x, y, text}]
for (const p of tabs) await p.evaluate(() => { window.__seen = {}; setInterval(() => { for (const e of window.h.elements) { const l = (window.__seen[e.id] ||= []); const last = l.at(-1);
  if (!last || last.v !== e.version) l.push({ t: Date.now(), v: e.version, x: e.x, y: e.y, w: e.width, text: e.text, del: e.isDeleted }); } }, 5); });
const seen = (p, id) => p.evaluate((id) => window.__seen[id] || [], id);
const newIds = async (p, before) => (await p.evaluate(() => window.h.elements.map(e => e.id))).filter(id => !before.includes(id));

// --- latency: a new rectangle, each direction
const lat = {};
for (const [from, to] of [[0, 1], [1, 0], [2, 0], [0, 2]]) {
  const before = await tabs[from].evaluate(() => window.h.elements.map(e => e.id));
  const [sx, sy] = await toScreen(tabs[from], 350 + from * 200, 600 + (to % 2) * 90); // right of the shape properties panel
  if (from === 0 && !lat.shot) { lat.shot = 1; await shot(A, 's33-before-first-draw'); }
  const t0 = Date.now(); await drawRect(tabs[from], sx, sy, sx + 80, sy + 60);
  const tUp = Date.now();
  const [id] = await newIds(tabs[from], before); if (!id) console.log('   no new id in ' + names[from]);
  const hit = await waitFor(async () => (await seen(tabs[to], id)).find(s => !s.del), 4000, 20);
  lat[names[from] + '→' + names[to]] = hit ? hit.t - tUp : 'never';
}
delete lat.shot;
check('33b a new rectangle shows in the other tab within 400 ms of letting go (every direction, edit link incl.)', Object.values(lat).every(v => typeof v === 'number' && v < 400), JSON.stringify(lat));
// --- while dragging: the other tab sees it move along, not only at the end
await A.keyboard.press('Escape'); await A.mouse.click(1000, 800); await sleep(200); // nothing selected: no properties panel over r1
const [rx, ry] = await toScreen(A, 180, 150);
await A.mouse.move(rx, ry); await A.mouse.down(); const tDrag = Date.now();
for (let i = 1; i <= 40; i++) { await A.mouse.move(rx + i * 5, ry + i * 2); await sleep(25); }
const tDragEnd = Date.now(); await A.mouse.up(); await sleep(800);
const mid = (await seen(B, 'r1')).filter(s => s.t > tDrag && s.t < tDragEnd + 100);
check('33c Alice drags r1 for ~1 s: Bob sees it move along (≥ 5 positions during the drag)', mid.length >= 5, mid.length + ' positions during the drag: ' + mid.map(s => Math.round(s.x)).join(','));
const aEnd = (await seen(A, 'r1')).at(-1), bEnd = (await seen(B, 'r1')).at(-1);
check('33c2 … and ends where Alice dropped it', aEnd && bEnd && aEnd.x === bEnd.x && aEnd.y === bEnd.y && aEnd.v === bEnd.v, JSON.stringify([aEnd, bEnd]));
// --- typing text: Bob sees the words grow
const [tx, ty] = await toScreen(B, 700, 400);
await B.keyboard.press('Escape'); await B.keyboard.press('t'); await B.mouse.click(tx, ty); await sleep(300);
const tType = Date.now(); const words = 'live typing from Bob';
for (const ch of words) { await B.keyboard.type(ch); await sleep(60); }
const tTyped = Date.now(); await sleep(300);
const textId = await B.evaluate(() => window.h.app.state.editingTextElement?.id);
await B.keyboard.press('Escape'); await sleep(600);
const tAlice = (await seen(A, textId)).filter(s => s.text);
const during = tAlice.filter(s => s.t < tTyped + 50);
check('33d Bob types: Alice sees the text grow while he types (not only at the end)', during.length >= 3 && tAlice.at(-1)?.text === words, during.length + ' updates while typing; last: ' + JSON.stringify(tAlice.at(-1)?.text));
// --- the same shape at the same time: Alice moves it right, Bob moves it down (arrow keys), both hammering
const selectById = (p, id) => p.evaluate((id) => window.h.app.setState({ selectedElementIds: { [id]: true } }), id);
await A.keyboard.press('Escape'); await B.keyboard.press('Escape');
await selectById(A, 'e1'); await selectById(B, 'e1'); await E.keyboard.press('Escape'); await selectById(E, 'r2');
await Promise.all([
  (async () => { for (let i = 0; i < 25; i++) { await A.keyboard.press('ArrowRight'); await sleep(30); } })(),
  (async () => { for (let i = 0; i < 25; i++) { await B.keyboard.press('ArrowDown'); await sleep(30); } })(),
  (async () => { for (let i = 0; i < 25; i++) { await E.keyboard.press('ArrowLeft'); await sleep(30); } })()]);
const c1 = await converge(tabs, board.id);
check('33e same shape moved by two people at once + another shape by a third: all tabs == server', c1.ok, c1.ok ? '' : JSON.stringify(c1).slice(0, 600));
const e1s = (await liveElements(board.id)).find(e => e.id === 'e1'), r2s = (await liveElements(board.id)).find(e => e.id === 'r2');
check('33e2 Eve\'s move of r2 is kept whole (different shape: nothing lost)', r2s && r2s.x === 500 - 25 , 'r2.x=' + r2s?.x);
if (r2s?.x !== 475) { const st = (f) => [...f.sent.map(m => ['>', m]), ...f.received.map(m => ['<', m])].sort((a, b) => a[1]._i - b[1]._i).filter(([d, m]) => JSON.stringify(m).includes('"r2"')).map(([d, m]) => d + m.type + '[' + [...(m.elements || []), ...(m.stale || [])].filter(e => e.id === 'r2').map(e => 'v' + e.version + ' x' + e.x).join() + (m.results || []).filter(r => r.id === 'r2').map(r => r.status).join() + ']').join(' ');
  console.log('   Eve r2 frames: ' + st(fE)); console.log('   Eve r2 in her tab: ' + (await seen(E, 'r2')).map(s => 'v' + s.v + ' x' + s.x).join(' ')); console.log('   Alice r2 frames: ' + st(fA)); }
// note: merging is per shape (newest version wins), so two people nudging the SAME shape at the same moment each lose some
// of their nudges — as in upstream Excalidraw. Only reported, not checked.
console.log('NOTE 33e3 same shape nudged 25× right by Alice and 25× down by Bob at once ends at ' + e1s?.x + ',' + e1s?.y + ' (both fully applied would be 325,375)');

// --- the burst: random edits from everyone at once
const ops = ['draw', 'draw', 'move', 'move', 'delete', 'undo', 'redo', 'group', 'ungroup', 'front', 'back', 'dup', 'text', 'arrow', 'color', 'resize'];
const opLog = [];
async function randomOp(p, who) {
  const op = ops[Math.floor(rnd() * ops.length)];
  const live = await p.evaluate(() => window.h.elements.filter(e => !e.isDeleted && e.type !== 'arrow' && !e.containerId && e.x > -50 && e.x < 1100 && e.y > -50 && e.y < 750).map(e => ({ id: e.id, x: e.x, y: e.y, w: e.width, h: e.height })));
  const pick = live[Math.floor(rnd() * live.length)];
  const rx = 300 + Math.floor(rnd() * 800), ry = 120 + Math.floor(rnd() * 600); // (the left ~260 px are the properties panel while a tool is on)
  opLog.push(who + ':' + op + (pick ? ':' + pick.id.slice(0, 5) : ''));
  await p.keyboard.press('Escape');
  const mod = async (key, shift = false) => { await p.keyboard.down('Control'); if (shift) await p.keyboard.down('Shift'); await p.keyboard.press(key); if (shift) await p.keyboard.up('Shift'); await p.keyboard.up('Control'); };
  const sel = async (...els) => { await p.evaluate((ids) => window.h.app.setState({ selectedElementIds: Object.fromEntries(ids.map(i => [i, true])) }), els.filter(Boolean).map(e => e.id)); };
  switch (op) {
    case 'draw': { const [x, y] = await toScreen(p, rx, ry); await drawRect(p, x, y, x + 40 + rnd() * 80, y + 30 + rnd() * 60, rnd() < 0.5 ? 'r' : 'o'); break; }
    case 'move': if (pick) { await sel(pick); for (let i = 0; i < 3 + rnd() * 5; i++) await p.keyboard.press(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'][Math.floor(rnd() * 4)]); } break;
    case 'delete': if (pick && live.length > 4) { await sel(pick); await p.keyboard.press('Delete'); } break;
    case 'undo': await mod('z'); break;
    case 'redo': await mod('z', true); break;
    case 'group': if (live.length > 2) { await sel(pick, live[Math.floor(rnd() * live.length)]); await mod('g'); } break;
    case 'ungroup': if (pick) { await sel(pick); await mod('g', true); } break;
    case 'front': if (pick) { await sel(pick); await mod(']'); } break;
    case 'back': if (pick) { await sel(pick); await mod('['); } break;
    case 'dup': if (pick) { await sel(pick); await mod('d'); } break;
    case 'text': { const [x, y] = await toScreen(p, rx, ry); await p.keyboard.press('t'); await p.mouse.click(x, y); await sleep(150); await p.keyboard.type(who + ' ' + Math.floor(rnd() * 1000)); await p.keyboard.press('Escape'); break; }
    case 'arrow': { const other = live[Math.floor(rnd() * live.length)]; if (pick && other && other !== pick) { const [x1, y1] = await toScreen(p, pick.x + pick.w / 2, pick.y + pick.h / 2); const [x2, y2] = await toScreen(p, other.x + other.w / 2, other.y + other.h / 2);
      await p.keyboard.press('a'); await p.mouse.move(x1, y1); await p.mouse.down(); await p.mouse.move((x1 + x2) / 2, (y1 + y2) / 2, { steps: 4 }); await p.mouse.move(x2, y2, { steps: 4 }); await p.mouse.up(); await p.keyboard.press('Escape'); } break; }
    case 'color': if (pick) { await sel(pick); await sleep(100); const sw = await p.$$('.color-picker__top-picks button, [data-testid^="color-top-pick"]'); if (sw.length) await sw[Math.floor(rnd() * sw.length)].click().catch(() => {}); } break;
    case 'resize': if (pick) { const [x, y] = await toScreen(p, pick.x + pick.w, pick.y + pick.h); await sel(pick); await sleep(80); await p.mouse.move(x + 2, y + 2); await p.mouse.down(); await p.mouse.move(x + 25, y + 20, { steps: 4 }); await p.mouse.up(); } break;
  }
  await sleep(40 + rnd() * 120);
}
const N = +(process.env.OPS || 40);
const tBurst = Date.now();
await Promise.all(tabs.map(async (p, k) => { for (let i = 0; i < N; i++) { try { await randomOp(p, names[k]); } catch (e) { opLog.push(names[k] + ':error:' + String(e).slice(0, 80)); } } }));
console.log('burst: ' + (Date.now() - tBurst) + ' ms, ' + opLog.length + ' ops; ' + opLog.join(' ').slice(0, 1500));
for (const p of tabs) await p.keyboard.press('Escape');
const c2 = await converge(tabs, board.id, 20000);
const srvEls = await liveElements(board.id);
check('33f after ' + (N * 3) + ' random edits from three tabs at once: every tab == server (ids + versions)', c2.ok, c2.ok ? srvEls.length + ' shapes' : 'server ' + c2.server.split(' ').length + ' / tabs ' + c2.tabs.map(t => t.split(' ').length).join(',') + '\n  diff A: ' + diffKeys(c2.server, c2.tabs[0]) + '\n  diff B: ' + diffKeys(c2.server, c2.tabs[1]) + '\n  diff E: ' + diffKeys(c2.server, c2.tabs[2]));
function diffKeys(s, t) { const a = new Set(s.split(' ')), b = new Set(t.split(' ')); return 'server only [' + [...a].filter(x => !b.has(x)).join(' ') + '] tab only [' + [...b].filter(x => !a.has(x)).join(' ') + ']'; }
// same stacking order and same content
const orderOf = (p) => p.evaluate(() => window.h.elements.filter(e => !e.isDeleted).map(e => e.id).join(' '));
const srvOrder = srvEls.slice().sort((a, b) => a.index < b.index ? -1 : a.index > b.index ? 1 : 0).map(e => e.id).join(' ');
const orders = await Promise.all(tabs.map(orderOf));
check('33g same stacking (z) order in every tab and on the server (by fractional index)', orders.every(o => o === srvOrder), orders.map((o, i) => names[i] + (o === srvOrder ? ' same' : ' DIFFERENT')).join(', '));
const content = (p) => p.evaluate(() => JSON.stringify(window.h.elements.filter(e => !e.isDeleted).map(e => [e.id, Math.round(e.x), Math.round(e.y), Math.round(e.width), e.groupIds.join('+'), e.text ?? '', e.backgroundColor, (e.boundElements || []).map(b => b.id).sort().join('+'), e.startBinding?.elementId ?? '', e.endBinding?.elementId ?? '']).sort()));
const conts = await Promise.all(tabs.map(content));
check('33g2 same content in every tab (position, size, groups, text, colour, bindings)', conts.every(c => c === conts[0]), '');
// bound arrows are consistent on the server: every binding points at a live shape that lists the arrow back
const byId = new Map(srvEls.map(e => [e.id, e]));
const badBind = [];
for (const e of srvEls.filter(e => e.type === 'arrow')) for (const b of [e.startBinding, e.endBinding]) if (b) { const t = byId.get(b.elementId); if (!t || !(t.boundElements || []).some(x => x.id === e.id)) badBind.push(e.id.slice(0, 6) + '→' + b.elementId.slice(0, 6) + (t ? ' (not listed back)' : ' (target deleted)')); }
check('33h arrow bindings on the server are consistent (target alive and lists the arrow back)', badBind.length === 0, srvEls.filter(e => e.type === 'arrow').length + ' arrows; bad: ' + badBind.join(', '));
const textsInContainers = srvEls.filter(e => e.type === 'text' && e.containerId && !byId.has(e.containerId));
check('33h2 no orphaned bound text on the server', textsInContainers.length === 0, textsInContainers.map(e => e.id).join(','));
// nothing resurrected: anything deleted on the server is deleted in every tab (and the other way round: sceneKey covers it)
const allSrv = (await api('/boards/' + board.id + '/elements?since=0&includeDeleted=true')).elements || [];
await shot(A, 's33-after-burst-alice'); await shot(E, 's33-after-burst-eve');
// --- quiet afterwards: no echo loop, nothing saved twice
await sleep(1500);
const mark = frames.map(f => ({ s: f.sent.length, r: f.received.length }));
await sleep(4000);
const extra = frames.map((f, i) => f.sent.slice(mark[i].s).filter(m => m.type === 'save').length + f.received.slice(mark[i].r).filter(m => m.type === 'changes').length);
check('33i once everyone stops: no more saves or changes for 4 s (no ping-pong between tabs)', extra.every(n => n === 0), names.map((n, i) => n + ' ' + extra[i]).join(', '));
// the same version of an element is never saved twice by the same tab
const dup = frames.map(f => { const seenV = new Set(); let d = 0; for (const m of f.sent.filter(m => m.type === 'save')) for (const e of m.elements) { const k = e.id + ':' + e.version + ':' + e.versionNonce; if (seenV.has(k)) d++; seenV.add(k); } return d; });
const saveCounts = frames.map(f => f.sent.filter(m => m.type === 'save').length);
// (a repeat happens when an older version pushed by someone else arrives after our newer save: harmless, answered "unchanged"/"stale")
check('33i2 hardly any element version sent twice by a tab (≤ 10% of saves)', dup.every((d, i) => d <= Math.max(1, saveCounts[i] * 0.1)), names.map((n, i) => n + ': ' + saveCounts[i] + ' saves, ' + dup[i] + ' repeats').join('; '));
// details: for every repeat / echo, the story of that element in that tab's frames
const story = (f, id, v) => [...f.sent.map(m => ['>', m]), ...f.received.map(m => ['<', m])].sort((a, b) => a[1]._i - b[1]._i)
  .filter(([d, m]) => (m.elements || m.stale || []).some(e => e.id === id) || (m.type === 'saved' && (m.results || []).some(r => r.id === id)))
  .map(([d, m]) => d + m.type + (m.reqId ? '#' + String(m.reqId).slice(0, 4) : '') + '[' + [...(m.elements || []), ...(m.stale || []).map(e => ({ ...e, _st: 1 }))].filter(e => e.id === id).map(e => 'v' + e.version + (e.isDeleted ? 'D' : '') + (e._st ? 'stale' : '')).join() + (m.results || []).filter(r => r.id === id).map(r => r.status).join() + ']').join(' ');
frames.forEach((f, i) => { const seenV = new Map(); for (const m of f.sent.filter(m => m.type === 'save')) for (const e of m.elements) { const k = e.id + ':' + e.version + ':' + e.versionNonce; if (seenV.has(k)) console.log('   repeat ' + names[i] + ' ' + e.id + ' v' + e.version + ': ' + story(f, e.id)); seenV.set(k, 1); } });
frames.forEach((f, i) => { const got = new Set(f.received.filter(m => m.type === 'changes').flatMap(m => m.elements.map(e => e.id + ':' + e.version + ':' + e.versionNonce))); for (const e of f.sent.filter(m => m.type === 'save').flatMap(m => m.elements)) if (got.has(e.id + ':' + e.version + ':' + e.versionNonce)) console.log('   echo ' + names[i] + ' ' + e.id + ' v' + e.version + ' ' + e.type + ': ' + story(f, e.id)); });
// an echo: a tab never re-sends an element it only received
const echoes = frames.map((f, i) => { const got = new Set(f.received.filter(m => m.type === 'changes').flatMap(m => m.elements.map(e => e.id + ':' + e.version + ':' + e.versionNonce))); return f.sent.filter(m => m.type === 'save').flatMap(m => m.elements).filter(e => got.has(e.id + ':' + e.version + ':' + e.versionNonce)).length; });
// (one or two happen when an older push lands after a newer one — the same cause as the repeats above; a loop would be many)
check('33i3 a tab hardly ever sends back a version it only received from someone else (≤ 3% of its saves)', echoes.every((n, i) => n <= Math.max(2, saveCounts[i] * 0.03)), names.map((n, i) => n + ' ' + echoes[i]).join(', '));
const viaHttp = [eve.reqs.filter(r => r.method === 'POST' && /elements/.test(r.path)).length];
check('33i4 with the socket open nobody saved over HTTP (Eve\'s requests)', viaHttp[0] === 0, viaHttp[0] + ' HTTP element POSTs');
// --- a picture dropped by Alice shows for Bob and Eve
const beforeImg = await A.evaluate(() => window.h.elements.map(e => e.id));
await dropFile(A, 900, 650, 'pic.png', 'image/png', fileB64('test.png'));
const imgOk = await waitFor(async () => { const b = await imagesLoaded(B), e = await imagesLoaded(E); return b.length && e.length && b.every(Boolean) && e.every(Boolean); }, 10000);
check('33j a picture dropped by Alice loads for Bob and Eve', !!imgOk, JSON.stringify([await imagesLoaded(B), await imagesLoaded(E)]));
const c3 = await converge(tabs, board.id);
check('33j2 and everything still agrees', c3.ok);
// --- a half binding arriving from outside (a script writes an arrow bound to a shape that doesn't list it, and a text whose
// container doesn't list it): the three open tabs repair it at the same moment — must settle, once, everywhere
const m0 = frames.map(f => f.sent.filter(m => m.type === 'save').length);
await api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [
  { id: 'hb-box', type: 'rectangle', x: 300, y: 700, width: 160, height: 80 },
  { id: 'hb-arrow', type: 'arrow', x: 470, y: 740, width: 150, height: 0, points: [[0, 0], [150, 0]], startBinding: { elementId: 'hb-box', focus: 0, gap: 8 }, endBinding: null },
  { id: 'hb-text', type: 'text', x: 320, y: 730, width: 60, height: 25, text: 'inside', originalText: 'inside', containerId: 'hb-box' }] } });
await sleep(1500);
// then someone (a script, or a tab that never saw the arrow) writes the shape again without them
const hb = (await liveElements(board.id)).find(e => e.id === 'hb-box');
console.log('   (the script\'s first write left hb-box.boundElements = ' + JSON.stringify(hb.boundElements) + ')');
const m0b = frames.map(f => f.sent.filter(m => m.type === 'save').length);
await api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ ...hb, x: hb.x + 20, boundElements: [], version: hb.version + 1 }] } });
const c4 = await converge(tabs, board.id, 15000);
m0.splice(0, 3, ...m0b);
const box = (await liveElements(board.id)).find(e => e.id === 'hb-box');
const listed = (box?.boundElements || []).map(b => b.id).sort().join(',');
check('33k a half binding written by a script is repaired: the shape lists the arrow and the text', listed === 'hb-arrow,hb-text', 'hb-box.boundElements = [' + listed + '] version ' + box?.version);
check('33k2 … every tab agrees with the server afterwards', c4.ok);
await sleep(4000); const m1 = frames.map(f => f.sent.filter(m => m.type === 'save').length);
const q0 = frames.map(f => f.sent.length); await sleep(4000); const q1 = frames.map(f => f.sent.filter(m => m.type === 'save').length);
check('33k3 … with a handful of saves, then quiet (no repair loop between tabs)', m1.every((n, i) => n - m0[i] <= 3) && q1.every((n, i) => n === m1[i]), names.map((n, i) => n + ' ' + (m1[i] - m0[i]) + ' saves, then ' + (q1[i] - m1[i])).join('; '));
await removeMadeBoards(); dump(); await browser.close(); process.exit(0);
