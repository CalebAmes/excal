
// missing board page, header layout at 1024/1400, trashed board opened by URL (chip + Restore)
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const overlaps = (p) => p.evaluate(() => {
  const r = (s) => { const e = document.querySelector(s); if (!e || !e.getClientRects().length) return null; const b = e.getBoundingClientRect(); return { s, l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom) }; };
  const boxes = ['.BoardHeader', '.BoardHeader__island', '.BoardHeader__notices', '.App-toolbar', '.sidebar-trigger', '.App-menu_top__left', '.main-menu-trigger', '.sidebar', '.HintViewer'].map(r).filter(Boolean);
  const hit = (a, c) => a.l < c.r && c.l < a.r && a.t < c.b && c.t < a.b;
  const ours = boxes.filter(x => x.s.startsWith('.BoardHeader')), theirs = boxes.filter(x => !x.s.startsWith('.BoardHeader'));
  const bad = [];
  const notes = [];
  // the hint line under the toolbar is faint help text; covering a bit of it is noted, not failed
  for (const a of ours) for (const c of theirs) if (hit(a, c)) (c.s === '.HintViewer' ? notes : bad).push(a.s + ' overlaps ' + c.s);
  for (const x of boxes) if (x.r > innerWidth || x.l < 0) bad.push(x.s + ' is off-screen');
  return { boxes, bad, notes, vw: innerWidth, header: ours.length > 0 };
});
const show = (o) => JSON.stringify(o.boxes.map(x => [x.s, x.l, x.r, x.t, x.b])) + (o.bad.length ? ' PROBLEM: ' + o.bad.join('; ') : '') + (o.notes.length ? ' (note: ' + o.notes.join('; ') + ')' : '');
try {
  const p = await L.newPage(b, 'A');
  await p.goto(L.APP + '/b/doesNotExist1', { waitUntil: 'domcontentloaded' }); await sleep(6000);
  const missing = await p.evaluate(() => document.body.innerText.slice(0, 200));
  console.log('missing board page:', JSON.stringify(missing));
  check('12a missing board: a message and a way on', /n.t (exist|find|found)|not found|deleted/i.test(missing) && (await p.$$('a, button')).length > 0, JSON.stringify(await p.$$eval('a, button', es => es.map(e => e.textContent.trim() + ' -> ' + (e.getAttribute('href') || 'button')))));
  await L.shot(p, 's12-missing');
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'A fairly long board name for header layout checks', elements: [{ type: 'rectangle', x: 0, y: 0, width: 100, height: 100 }] } });
  for (const [w, h] of [[1024, 768], [1180, 800], [1400, 900], [900, 700], [870, 700], [800, 700], [770, 700]]) {
    await p.setViewport({ width: w, height: h });
    await L.openBoard(p, board.id); await sleep(800);
    const o = await overlaps(p);
    check('12b at ' + w + 'px: ' + (w > 860 ? 'header shown, ' : 'header hidden, ') + 'nothing overlapping or off-screen', o.bad.length === 0 && o.header === (w > 860), show(o));
    await L.shot(p, 's12-' + w);
  }
  await p.setViewport({ width: 1400, height: 900 });
  const nameShown = async () => !!(await p.$eval('.BoardHeader__name', e => e.offsetWidth).catch(() => 0));
  await L.openBoard(p, board.id); check('12b2 1400px: name shown', await nameShown());
  await p.setViewport({ width: 990, height: 700 }); await L.openBoard(p, board.id); check('12b3 990px: name hidden, boards button + status icon remain', !(await nameShown()) && !!(await p.$eval('.BoardHeader__boards', e => e.offsetWidth)) && !!(await p.$eval('[data-testid="board-save-status"]', e => e.offsetWidth)));
  // trashed board opened in editor
  await p.setViewport({ width: 1400, height: 900 });
  await L.api('/boards/' + board.id, { method: 'DELETE' });
  await p.reload({ waitUntil: 'domcontentloaded' }); await L.openBoard(p, board.id);
  const txt = await p.$eval('.BoardHeader', e => e.innerText.replace(/\n/g, ' | '));
  check('12c trashed board by URL says it is in the trash + Restore', /in the trash/i.test(txt) && /Restore/.test(txt), txt);
  await L.shot(p, 's12-trashed');
  for (const w of [1400, 1180, 1024, 900]) {
    await p.setViewport({ width: w, height: 768 }); await sleep(600);
    let o = await overlaps(p); check('12d trashed notice at ' + w + 'px: nothing overlapping or off-screen', o.bad.length === 0, show(o)); await L.shot(p, 's12-trashed-' + w);
    // Library sidebar pinned open ("Keep sidebar open"): the header and the notice must move out of its way.
    // (Not pinned, the sidebar floats over the whole top-right corner, Excalidraw's own buttons included.)
    await p.click('.sidebar-trigger'); await sleep(700);
    const pin = await p.$('.sidebar__dock'); 
    if (pin) { await pin.click(); await sleep(700); await p.mouse.move(w / 2, 500); await sleep(300);
      o = await overlaps(p); check('12d2 … and with the Library sidebar pinned open at ' + w + 'px', o.bad.length === 0, show(o)); await L.shot(p, 's12-trashed-library-' + w);
      await (await p.$('.sidebar__dock')).click(); await sleep(300); }
    else console.log('   (no pin button at ' + w + 'px — the sidebar cannot be pinned at this width)');
    await p.click('.sidebar__close, .sidebar button[aria-label="Close"]').catch(() => p.keyboard.press('Escape')); await sleep(400);
  }
  await p.setViewport({ width: 1400, height: 900 }); await sleep(500);
  await L.clickButton(p, 'Restore'); await sleep(1500);
  check('12e Restore in the header restores the board and removes the notice', (await L.api('/boards/' + board.id)).board.trashedAt === null && !/in the trash/i.test(await p.$eval('.BoardHeader', e => e.innerText)));
  await L.api('/boards/' + board.id + '?permanent=true', { method: 'DELETE' });
} finally { L.dump(); await b.close(); }
