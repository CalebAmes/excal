
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const waitFor = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return Date.now() - t0; await sleep(250); } return -1; };
try {
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'two tabs' } });
  const id = board.id;
  const cA = await b.createBrowserContext(), cB = await b.createBrowserContext();
  const A = await L.newPage(cA, 'A'), B = await L.newPage(cB, 'B');
  const rlog = []; const T0 = Date.now();
  for (const p of [A, B]) await p.evaluateOnNewDocument(() => { window.__fl = []; const of = window.fetch; window.fetch = async function (u, o) { const t = Date.now(); const r = await of.apply(this, arguments); try { const c = r.clone(); c.text().then(tx => window.__fl.push(t + ' ' + (o?.method || 'GET') + ' ' + String(u).slice(-30) + ' ' + (o?.body ? String(o.body).replace(/"(?!id|y|version)[a-zA-Z]+":[^,}]*,?/g, '').slice(0, 150) : '') + ' => ' + tx.replace(/"(?!id|y|version|rev|status)[a-zA-Z]+":[^,}\]]*,?/g, '').slice(0, 150))); } catch {} return r; }; });
  for (const [n, p] of [['A', A], ['B', B]]) {
    p.on('request', r => { if (r.url().includes('/api/boards/')) rlog.push({ t: Date.now() - T0, n, dir: '->', m: r.method(), u: r.url().split('/api/boards/')[1].slice(13), body: r.postData() }); });
    p.on('response', async r => { if (r.url().includes('/api/boards/')) { let body = ''; try { body = await r.text(); } catch {} rlog.push({ t: Date.now() - T0, n, dir: '<-', m: r.request().method(), u: r.url().split('/api/boards/')[1].slice(13), body }); } });
  }
  globalThis.dumpFor = (eid) => { for (const e of rlog) { let els = []; try { const j = JSON.parse(e.body); els = [...(j.elements || []), ...(j.stale || []).map(x => ({ ...x, STALE: 1 }))]; const rs = (j.results || []).filter(r => r.id === eid); if (rs.length) els.push({ id: eid, RESULT: rs.map(r => r.status).join() }); if (j.rev !== undefined) els.push({ id: eid, REV: j.rev }); } catch {} const mine = els.filter(x => x.id === eid); if (mine.length || (e.m === 'POST')) console.log(e.t, e.n, e.dir, e.m, e.u, JSON.stringify(mine.map(x => x.RESULT ? 'result=' + x.RESULT : x.REV !== undefined ? 'rev=' + x.REV : `y=${x.y} v=${x.version} n=${x.versionNonce} idx=${x.index}${x.STALE ? ' STALE' : ''}`))); } };
  await L.openBoard(A, id); await L.openBoard(B, id);
  console.log('visibility', await A.evaluate(() => document.visibilityState), await B.evaluate(() => document.visibilityState));
  // 2a draw in A -> B
  await L.drawRect(A, 300, 300, 450, 400);
  let t = await waitFor(async () => (await L.sceneElements(B)).length === 1);
  check('2a draw in A appears in B', t >= 0, 'after ' + t + 'ms');
  const rid = (await L.sceneElements(A))[0].id;
  // 2b move in B -> A
  await B.mouse.click(700, 20); await B.keyboard.press('Escape');
  await B.mouse.move(300, 350); await B.mouse.down(); await B.mouse.move(400, 400, { steps: 8 }); await B.mouse.move(500, 450, { steps: 8 }); await B.mouse.up();
  const bx = (await L.sceneElements(B))[0]; console.log('B moved to', bx.x, bx.y);
  t = await waitFor(async () => { const e = (await L.sceneElements(A))[0]; return e && e.x === bx.x && e.y === bx.y; });
  check('2b move in B updates A', t >= 0, 'after ' + t + 'ms; A=' + JSON.stringify((await L.sceneElements(A))[0]));
  // 2c simultaneous edits to different shapes
  await Promise.all([L.drawRect(A, 700, 200, 800, 300, 'o'), L.drawRect(B, 900, 500, 1000, 600, 'd')]);
  await sleep(6000);
  const api = await L.liveElements(id); const sa = await L.sceneElements(A), sb = await L.sceneElements(B);
  check('2c simultaneous adds both survive (API)', api.length === 3, api.map(e => e.type).join(','));
  check('2c both tabs have 3', sa.length === 3 && sb.length === 3, sa.length + '/' + sb.length);
  // simultaneous modifications of different existing shapes: A moves rect via keyboard, B moves diamond
  const ell = sa.find(e => e.type === 'ellipse'), dia = sb.find(e => e.type === 'diamond');
  await A.evaluate((eid) => { window.h.setState({ selectedElementIds: { [eid]: true } }); }, ell.id);
  await B.evaluate((eid) => { window.h.setState({ selectedElementIds: { [eid]: true } }); }, dia.id);
  const tk = Date.now(); for (let i = 0; i < 5; i++) { await Promise.all([A.keyboard.press('ArrowRight'), B.keyboard.press('ArrowDown')]); }
  console.log('keys at', tk, 'took', Date.now() - tk, 'A ell right after', JSON.stringify(await A.evaluate((i) => { const e = window.h.elements.find(e => e.id === i); return [e.x, e.version, Date.now()]; }, ell.id)), 'B dia', JSON.stringify(await B.evaluate((i) => { const e = window.h.elements.find(e => e.id === i); return [e.y, e.version, Date.now()]; }, dia.id)));
  await sleep(6000);
  const api2 = await L.liveElements(id);
  const e2 = api2.find(e => e.id === ell.id), d2 = api2.find(e => e.id === dia.id);
  globalThis.internals = async (P, i) => JSON.stringify(await P.evaluate((i) => {
      const el = document.querySelector('.BoardHeader'); const k = Object.keys(el).find(k => k.startsWith('__reactFiber'));
      let f = el[k]; while (f && !(f.memoizedProps && f.memoizedProps.sync)) f = f.return;
      const s = f.memoizedProps.sync; const kn = s.synced.get(i); const e = window.h.elements.find(e => e.id === i);
      return { now: Date.now(), fetchLog: (window.__fl || []).filter(x => x.includes(i) || x.includes('POST')).slice(-12), disposed: s.disposed, saveTimer: !!s.saveTimer, retryTimer: !!s.retryTimer, firstPendingAt: s.firstPendingAt, status: s.state.status, known: kn && [kn.x, kn.y, kn.version, kn.versionNonce], scene: [e.x, e.y, e.version, e.versionNonce], changed: s.collectChangedElements().map(e => [e.id.slice(0,5), e.type, e.x, e.y, e.version]), lastRev: s.lastRev };
    }, i));
  if (e2.x !== ell.x + 5) { console.log('A internals (ellipse)', await globalThis.internals(A, ell.id)); globalThis.dumpFor(ell.id); }
  if (d2.y !== dia.y + 5) { console.log('B internals (diamond)', await globalThis.internals(B, dia.id)); console.log('--- request log for diamond', dia.id); globalThis.dumpFor(dia.id);
    console.log('B sync internals', JSON.stringify(await B.evaluate((i) => {
      const el = document.querySelector('.BoardHeader'); const k = Object.keys(el).find(k => k.startsWith('__reactFiber'));
      let f = el[k]; while (f && !(f.memoizedProps && f.memoizedProps.sync)) f = f.return;
      const s = f.memoizedProps.sync; window.__sync = s;
      const kn = s.synced.get(i);
      return { disposed: s.disposed, saveTimer: !!s.saveTimer, retryTimer: !!s.retryTimer, firstPendingAt: s.firstPendingAt, state: s.state, known: kn && [kn.y, kn.version, kn.versionNonce], changed: s.collectChangedElements().map(e => [e.id, e.type, e.y, e.version]), lastRev: s.lastRev };
    }, dia.id)));
    console.log('B scene diamond', JSON.stringify(await B.evaluate((i) => { const e = window.h.elements.find(e => e.id === i); return [e.y, e.version, e.versionNonce, e.index]; }, dia.id))); }
  check('2c concurrent moves of different shapes both survive', e2.x === ell.x + 5 && d2.y === dia.y + 5, `ell ${ell.x}->${e2.x} dia ${dia.y}->${d2.y}`);
  const sa2 = await L.sceneElements(A), sb2 = await L.sceneElements(B);
  check('2c tabs converge', JSON.stringify(sa2.map(e=>[e.id,e.x,e.y]).sort()) === JSON.stringify(sb2.map(e=>[e.id,e.x,e.y]).sort()), JSON.stringify([sa2.map(e=>[e.type,e.x,e.y]), sb2.map(e=>[e.type,e.x,e.y])]));
  // 2d delete in A -> gone in B
  await A.evaluate((eid) => { window.h.setState({ selectedElementIds: { [eid]: true } }); }, rid);
  await A.keyboard.press('Delete');
  t = await waitFor(async () => !(await L.sceneElements(B)).some(e => e.id === rid));
  check('2d delete in A removes in B', t >= 0, 'after ' + t + 'ms');
  await sleep(2000);
  check('2d API no longer has it', !(await L.liveElements(id)).some(e => e.id === rid));

  // 3: API edits while open
  const r = await L.api('/boards/' + id + '/elements', { method: 'POST', body: { elements: [{ type: 'rectangle', x: 0, y: 0, width: 100, height: 50 }] } });
  const nid = r.results[0].id;
  t = await waitFor(async () => (await L.sceneElements(A)).some(e => e.id === nid));
  check('3a API-created element appears in tab', t >= 0, 'after ' + t + 'ms');
  await L.api('/boards/' + id + '/elements', { method: 'POST', body: { elements: [{ id: nid, x: 300 }] } });
  t = await waitFor(async () => (await L.sceneElements(A)).find(e => e.id === nid)?.x === 300);
  check('3b API partial edit visible in tab', t >= 0, 'after ' + t + 'ms');
  // tab's own next edits: move the ellipse in A; check API element still at x=300
  await A.evaluate((eid) => { window.h.setState({ selectedElementIds: { [eid]: true } }); }, ell.id);
  await A.keyboard.press('ArrowLeft');
  // also draw a new shape
  await L.drawRect(A, 200, 600, 300, 700);
  await sleep(4000);
  const api3 = await L.liveElements(id);
  check('3c tab edits do not undo API change', api3.find(e => e.id === nid)?.x === 300, JSON.stringify(api3.find(e => e.id === nid)));
  // edit from the API then immediately edit same element in tab (conflict) — informational
  // 11: undo after a remote change
  const before = await L.sceneElements(A);
  await L.api('/boards/' + id + '/elements', { method: 'POST', body: { elements: [{ id: nid, x: 500 }] } });
  await waitFor(async () => (await L.sceneElements(A)).find(e => e.id === nid)?.x === 500);
  await A.mouse.click(1300, 800); // focus canvas empty area
  await A.keyboard.down('Control'); await A.keyboard.press('z'); await A.keyboard.up('Control');
  await sleep(500);
  const afterUndo = await L.sceneElements(A);
  console.log('before undo count', before.length, 'after undo', afterUndo.length, JSON.stringify(afterUndo.map(e=>[e.type,e.x,e.y])));
  check('11a undo does not revert the remote API move', afterUndo.find(e => e.id === nid)?.x === 500, JSON.stringify(afterUndo.find(e => e.id === nid)));
  await sleep(4000);
  const api4 = await L.liveElements(id);
  console.log('API after undo', JSON.stringify(api4.map(e=>[e.type,e.x,e.y])));
  // deleted rect should not be resurrected by undo in A (it was deleted before the remote change — undo order: last local action = draw rect at 200,600)
  check('11b deleted rect not resurrected unexpectedly', !api4.some(e => e.id === rid));
  // redo
  await A.keyboard.down('Control'); await A.keyboard.down('Shift'); await A.keyboard.press('z'); await A.keyboard.up('Shift'); await A.keyboard.up('Control');
  await sleep(4000);
  const api5 = await L.liveElements(id);
  console.log('API after redo', JSON.stringify(api5.map(e=>[e.type,e.x,e.y])));
  const sb5 = await L.sceneElements(B);
  check('11c B converges with API after undo/redo', JSON.stringify(sb5.map(e=>[e.id,e.x,e.y]).sort()) === JSON.stringify(api5.map(e=>[e.id,e.x,e.y]).sort()));
  // 11d: B undo of something A changed? B's last local action was moving diamond down. Undo in B:
  await B.mouse.click(1300, 800);
  await B.keyboard.down('Control'); await B.keyboard.press('z'); await B.keyboard.up('Control');
  await sleep(4000);
  const api6 = await L.liveElements(id);
  console.log('after B undo', JSON.stringify(api6.map(e=>[e.type,e.x,e.y])));
  console.log('statuses', await L.status(A), await L.status(B));
  // beforeunload: nothing unsaved -> no dialog
  let dialogs = 0; A.on('dialog', async d => { dialogs++; console.log('dialog', d.type()); await d.accept(); });
  await A.goto('about:blank', { waitUntil: 'domcontentloaded' }).catch(e => console.log('nav err', e.message));
  check('11e no beforeunload prompt when saved', dialogs === 0, 'dialogs=' + dialogs);
  console.log('BOARD', id);
} finally { L.dump(); await b.close(); }
