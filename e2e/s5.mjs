
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const waitFor = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return Date.now() - t0; await sleep(250); } return -1; };
try {
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'rename me' } });
  const id = board.id;
  const cA = await b.createBrowserContext(), cB = await b.createBrowserContext();
  const A = await L.newPage(cA, 'A'), B = await L.newPage(cB, 'B');
  await L.openBoard(A, id); await L.openBoard(B, id);
  await A.click('.BoardHeader__name');
  await A.waitForSelector('.BoardHeader__input');
  await A.click('.BoardHeader__input', { clickCount: 3 });
  await A.keyboard.type('Roadmap 2027');
  await A.keyboard.press('Enter');
  await sleep(2000);
  const g = await L.api('/boards/' + id);
  check('5a rename saved in API', g.board.name === 'Roadmap 2027', g.board.name);
  check('5b document.title updated', (await A.title()).includes('Roadmap 2027'), await A.title());
  check('5c header shows new name', (await A.$eval('.BoardHeader__name', e => e.textContent)) === 'Roadmap 2027');
  await L.openDialog(A);
  check('5d boards dialog has new name', (await L.cardOf(A, id))?.name === 'Roadmap 2027', JSON.stringify(await L.cardOf(A, id)));
  await L.closeDialog(A);
  // typing in rename doesn't trigger shortcuts: count elements after typing 'r' etc - none expected
  check('5e typing name did not create/alter elements or switch tool', (await A.evaluate(() => window.h.state.activeTool.type)) === 'selection', await A.evaluate(() => window.h.state.activeTool.type));
  // Escape cancels rename
  await A.click('.BoardHeader__name'); await A.waitForSelector('.BoardHeader__input');
  await A.click('.BoardHeader__input', { clickCount: 3 }); await A.keyboard.type('SHOULD NOT SAVE'); await A.keyboard.press('Escape');
  await sleep(2000);
  const g2 = await L.api('/boards/' + id);
  check('5f Escape cancels rename', g2.board.name === 'Roadmap 2027', g2.board.name + ' / header: ' + await A.$eval('.BoardHeader__name', e => e.textContent).catch(()=>'?'));
  // B picks up name?
  await sleep(3000);
  const bName = await B.$eval('.BoardHeader__name', e => e.textContent);
  check('5g other tab header picks up rename (no reload)', bName === g2.board.name, 'B shows ' + bName + ' title ' + await B.title());
  // background colour
  await A.click('.main-menu-trigger'); await sleep(500);
  await A.click('.dropdown-menu .color-picker__button[title="#fffce8"]');
  await sleep(500); await A.keyboard.press('Escape');
  await sleep(2500);
  const g3 = await L.api('/boards/' + id);
  check('5h background saved in API', g3.appState.viewBackgroundColor === '#fffce8', JSON.stringify(g3.appState));
  const t = await waitFor(async () => (await B.evaluate(() => window.h.state.viewBackgroundColor)) === '#fffce8');
  check('5i second tab picks up background', t >= 0, 'after ' + t);
  await A.reload({ waitUntil: 'domcontentloaded' }); await L.openBoard(A, id); await sleep(1000);
  check('5j background after reload', (await A.evaluate(() => window.h.state.viewBackgroundColor)) === '#fffce8');
  // does B, after picking up bg, then save back anything weird? does B's later rename survive etc.
  // B renames while A has stale name: does A's next save revert the name?
  await B.reload({ waitUntil: 'domcontentloaded' }); await L.openBoard(B, id);
  await B.click('.BoardHeader__name'); await B.waitForSelector('.BoardHeader__input');
  await B.click('.BoardHeader__input', { clickCount: 3 }); await B.keyboard.type('Renamed in B'); await B.keyboard.press('Enter');
  await sleep(1500);
  // now change bg in A (A still thinks name is Roadmap 2027)
  await A.click('.main-menu-trigger'); await sleep(500);
  await A.click('.dropdown-menu .color-picker__button[title="#f5faff"]'); await sleep(300); await A.keyboard.press('Escape');
  await L.drawRect(A, 400, 300, 500, 400);
  await sleep(3000);
  const g4 = await L.api('/boards/' + id);
  check('5k A editing after B rename does not revert name', g4.board.name === 'Renamed in B', g4.board.name + ' bg=' + g4.appState.viewBackgroundColor);
  console.log('A header now:', await A.$eval('.BoardHeader__name', e => e.textContent), 'A title', await A.title());
  // API rename while open
  await L.api('/boards/' + id, { method: 'PATCH', body: { name: 'API name' } });
  await sleep(4000);
  console.log('after API rename: A header', await A.$eval('.BoardHeader__name', e => e.textContent));
  await L.drawRect(A, 600, 300, 700, 400);
  await sleep(3000);
  check('5l A editing after API rename does not revert name', (await L.api('/boards/' + id)).board.name === 'API name', (await L.api('/boards/' + id)).board.name);
  // dark theme screenshot and 1024 width
  await A.setViewport({ width: 1024, height: 768 }); await sleep(800);
  await L.shot(A, 's5-1024');
  await A.keyboard.down('Alt'); await A.keyboard.down('Shift'); await A.keyboard.press('KeyD'); await A.keyboard.up('Shift'); await A.keyboard.up('Alt');
  await sleep(800); await L.shot(A, 's5-dark');
  console.log('theme', await A.evaluate(() => window.h.state.theme));
  await L.openDialog(A); await sleep(1500);
  await L.shot(A, 's5-dialog-dark-1024');
  console.log('BOARD', id);
} finally { L.dump(); await b.close(); }
