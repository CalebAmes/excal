
// a drawing left in this browser by plain Excalidraw: the boards dialog opens by itself once and offers to import it
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const els = [
  { id: 'loc1', type: 'rectangle', x: 10, y: 10, width: 120, height: 60, angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version: 3, versionNonce: 11, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, index: 'a0' },
  { id: 'loc2', type: 'ellipse', x: 200, y: 10, width: 80, height: 80, angle: 0, strokeColor: '#e03131', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 2, version: 3, versionNonce: 12, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, index: 'a1' },
  { id: 'loc3', type: 'diamond', x: 400, y: 10, width: 80, height: 80, angle: 0, strokeColor: '#e03131', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 3, version: 3, versionNonce: 13, isDeleted: true, boundElements: null, updated: 1, link: null, locked: false, index: 'a2' },
];
const BANNER = '.BoardsDialog__banner';
const banner = (p) => p.$(BANNER);
const bannerText = (p) => p.$eval(BANNER, e => e.textContent).catch(() => null);
async function freshWithLocal(tag) {
  const ctx = await b.createBrowserContext(); const p = await L.newPage(ctx, tag);
  await p.goto(L.APP + '/robots.txt', { waitUntil: 'domcontentloaded' });
  await p.evaluate((e) => { localStorage.setItem('excalidraw', JSON.stringify(e)); localStorage.setItem('excalidraw-state', JSON.stringify({ viewBackgroundColor: '#fdf8f6' })); }, els);
  await L.land(p, '/'); await sleep(1500);
  return { p, ctx };
}
try {
  const { p, ctx } = await freshWithLocal('imp');
  check('7a boards dialog opens by itself with the banner', (await L.dialogOpen(p)) && !!(await bannerText(p)), await bannerText(p));
  check('7a2 banner counts the 2 live shapes', /\(2 shapes\)/.test(await bannerText(p) || ''));
  await L.shot(p, 's7-banner');
  // once per session: close, reload -> not opened again, but the banner is still there when the dialog is opened by hand
  await L.closeDialog(p);
  const landed = L.boardIdOf(p);
  await L.openBoard(p, landed); await sleep(1500);
  check('7b dialog does not open again in the same tab session', !(await L.dialogOpen(p)));
  await L.openDialog(p);
  check('7c banner still offered in the dialog', !!(await banner(p)));
  const before = (await L.api('/boards')).boards.length;
  await Promise.all([p.waitForNavigation({ timeout: 20000 }), L.clickButton(p, 'Import')]);
  const id = L.boardIdOf(p);
  check('7d Import opens a new board', !!id && id !== landed, p.url());
  await L.openBoard(p, id); await sleep(1000);
  const d = await L.api('/boards/' + id);
  check('7e board has the 2 live shapes', d.elements.length === 2 && d.elements.map(e => e.id).sort().join() === 'loc1,loc2', JSON.stringify(d.elements.map(e => [e.id, e.type])) + ' name=' + d.board.name + ' bg=' + d.appState.viewBackgroundColor);
  check('7e2 scene shows 2 shapes', (await L.sceneElements(p)).length === 2);
  check('7e3 exactly one board was created', (await L.api('/boards')).boards.length === before + 1);
  check('7f dialog not open on the imported board', !(await L.dialogOpen(p)));
  await L.openDialog(p);
  check('7g banner gone after import', !(await banner(p)));
  // a new tab of the same browser (new session) must not offer again
  const p2 = await L.newPage(ctx, 'imp2'); await L.land(p2, '/'); await sleep(1500);
  check('7h new tab after import: dialog stays closed', !(await L.dialogOpen(p2)));
  // Not now
  const { p: q, ctx: ctxQ } = await freshWithLocal('notnow');
  check('7i dialog auto-opens (second browser)', await L.dialogOpen(q));
  await L.clickButton(q, 'Not now'); await sleep(500);
  check('7j banner hidden after Not now, dialog stays open', !(await banner(q)) && (await L.dialogOpen(q)));
  await q.keyboard.press('Escape'); await sleep(500);
  check('7j2 Escape closes the dialog after "Not now"', !(await L.dialogOpen(q)));
  if (await L.dialogOpen(q)) { await q.mouse.click(20, 880); await sleep(500); }
  await q.reload({ waitUntil: 'domcontentloaded' }); await L.openBoard(q, L.boardIdOf(q)); await sleep(1000);
  check('7k after reload: dialog closed', !(await L.dialogOpen(q)));
  await L.openDialog(q);
  check('7l banner stays hidden after reload', !(await banner(q)));
  const q2 = await L.newPage(ctxQ, 'notnow2'); await L.land(q2, '/'); await sleep(1500);
  check('7m new tab after Not now: dialog stays closed', !(await L.dialogOpen(q2)));
  check('7n the browser copy is kept', await q.evaluate(() => !!localStorage.getItem('excalidraw')));
  // editing a board must not itself create a "local drawing" to import
  const r = await L.newPage(await b.createBrowserContext(), 'plain'); await L.land(r, '/new');
  await L.drawRect(r, 400, 300, 500, 400); await L.waitStatus(r, 'saved'); await sleep(1500);
  const r2id = await L.land(r, '/'); await sleep(1500);
  check('7o drawing on a board does not trigger the import offer', !(await L.dialogOpen(r)), 'localStorage.excalidraw=' + await r.evaluate(() => (localStorage.getItem('excalidraw') || '').slice(0, 60)));
  await L.api('/boards/' + r2id, { method: 'DELETE' });
} finally { L.dump(); await b.close(); }
