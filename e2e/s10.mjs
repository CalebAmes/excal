
// offline: the API on 3201 is stopped while a board is open, then started again. Run alone.
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const findApi = L.findApi, startApi = L.startApi;
try {
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'offline' } });
  const p = await L.newPage(b, 'A'); await L.openBoard(p, board.id);
  // a narrow window has no header: there the same news comes as a toast
  const n = await L.newPage(await b.createBrowserContext(), 'narrow'); await n.setViewport({ width: 800, height: 700 }); await L.openBoard(n, board.id);
  const toasts = (pg) => pg.$$eval('.Toast', ts => ts.map(t => t.textContent.trim()));
  console.log('killing api pid', await L.stopApi());
  await L.drawRect(p, 400, 300, 550, 400);
  const sawOffline = await L.waitStatus(p, 'offline', 10000);
  check('10a status shows offline', sawOffline, 'status=' + await L.status(p) + ' label=' + await p.$eval('[data-testid="board-save-status"]', e => e.getAttribute('aria-label')));
  const chip = await p.$eval('.BoardHeader__notice--danger', e => e.textContent.trim()).catch(() => null);
  check('10a2 red "Offline…" notice shown', /^Offline/.test(chip || ''), String(chip));
  await L.shot(p, 's10-offline'); await L.shot(p, 's10-offline-header', { clip: { x: 800, y: 0, width: 600, height: 80 } });
  // boards dialog while offline: says it could not load
  await p.click('.BoardHeader__boards'); await sleep(2500);
  console.log('dialog while offline:', JSON.stringify(await p.$eval('.BoardsDialog', e => e.innerText.slice(0, 300)).catch(() => null)));
  const offTxt = await p.$eval('.BoardsDialog', e => e.innerText).catch(() => '');
  check('10a3 dialog while offline: an error with "Try again", no "Loading…" and no "No boards yet."', !!(await L.dialogError(p)) && /Try again/.test(offTxt) && !/No boards yet|Loading/.test(offTxt), String(await L.dialogError(p)));
  await L.shot(p, 's10-offline-dialog');
  await p.keyboard.press('Escape'); await sleep(300);
  await n.bringToFront(); await n.keyboard.press('d'); await n.mouse.move(300, 300); await n.mouse.down(); await n.mouse.move(380, 380, { steps: 5 }); await n.mouse.up(); await n.keyboard.press('Escape');
  const tOff = await L.waitFor(async () => (await toasts(n)).find(t => /^Offline/.test(t)), 12000);
  check('10a4 narrow window (800px, no header): a toast says Offline', !!tOff, JSON.stringify(await toasts(n)));
  await L.shot(n, 's10-offline-narrow'); await sleep(6000);
  check('10a5 … and it stays until closed', (await toasts(n)).some(t => /^Offline/.test(t)), JSON.stringify(await toasts(n)));
  await p.bringToFront();
  await L.drawRect(p, 600, 300, 700, 400, 'o');
  await sleep(3000);
  console.log('status still', await L.status(p));
  // beforeunload should prompt now
  let dialogs = 0; p.on('dialog', async d => { dialogs++; await d.dismiss(); });
  await p.evaluate(() => location.reload()).catch(() => {}); await sleep(1500);
  check('11f beforeunload prompt when unsaved (offline)', dialogs >= 1, 'dialogs=' + dialogs);
  const t0 = Date.now();
  startApi(); await sleep(1500);
  const ok = await L.waitStatus(p, 'saved', 40000);
  check('10b saved after API returns (no reload)', ok, 'after ' + (Date.now() - t0) + 'ms status=' + await L.status(p));
  check('10b2 chip gone again', !(await p.$('.BoardHeader__notice--danger')));
  const tOn = await L.waitFor(async () => (await toasts(n)).find(t => /Back online/.test(t)), 40000);
  check('10b3 narrow window: toast says Back online', !!tOn, JSON.stringify(await toasts(n)));
  await sleep(1500);
  const d = await L.api('/boards/' + board.id);
  check('10c all three shapes on server (two from the wide tab, one from the narrow one)', d.elements.length === 3, d.elements.map(e => e.type).join());
  // 11g: draw and navigate away immediately (within debounce) -> prompt or keepalive save
  await L.drawRect(p, 200, 500, 300, 600, 'd');
  dialogs = 0;
  console.log('scene before immediate reload', JSON.stringify((await L.sceneElements(p)).map(e => e.type)));
  await p.evaluate(() => location.reload()).catch(() => {}); await sleep(1500);
  console.log('dialogs on immediate reload after draw:', dialogs);
  await sleep(1500);
  const d2 = await L.api('/boards/' + board.id);
  console.log('after immediate reload, server has', d2.elements.map(e => e.type).join());
} finally { if (!findApi()) startApi(); L.dump(); await b.close(); }
