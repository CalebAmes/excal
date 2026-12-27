
// header: inline rename (Enter / Escape / blur / empty / very long), tooltips, mobile width
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const made = [];
const name = (p) => p.$eval('.BoardHeader__name', e => e.textContent).catch(() => null);
const startRename = async (p) => { await p.click('.BoardHeader__name'); await p.waitForSelector('.BoardHeader__input'); };
try {
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'hdr', elements: [{ type: 'rectangle', x: 0, y: 0, width: 100, height: 100 }] } }); made.push(board.id);
  const id = board.id; const apiName = async () => (await L.api('/boards/' + id)).board.name;
  const p = await L.newPage(b, 'A'); await L.openBoard(p, id);
  const rev0 = (await L.api('/boards/' + id)).board.rev;
  await startRename(p);
  check('19a input focused, whole name selected', await p.evaluate(() => { const e = document.activeElement; return e.classList.contains('BoardHeader__input') && e.selectionStart === 0 && e.selectionEnd === e.value.length; }));
  await p.keyboard.type('Enter name'); await p.keyboard.press('Enter'); await sleep(1500);
  check('19b Enter saves', (await apiName()) === 'Enter name' && (await name(p)) === 'Enter name' && (await p.title()).startsWith('Enter name'));
  await startRename(p); await p.keyboard.type('Escaped'); await p.keyboard.press('Escape'); await sleep(1200);
  check('19c Escape cancels', (await apiName()) === 'Enter name' && (await name(p)) === 'Enter name');
  await startRename(p); await p.keyboard.type('Blur name'); await p.mouse.click(700, 500); await sleep(1500);
  check('19d clicking the canvas (blur) saves', (await apiName()) === 'Blur name' && (await name(p)) === 'Blur name');
  check('19d2 that click / the typing did not add shapes', (await L.sceneElements(p)).length === 1);
  await startRename(p); await p.keyboard.press('Backspace'); await p.keyboard.press('Enter'); await sleep(1500);
  check('19e empty name is not saved; header shows the old name', (await apiName()) === 'Blur name' && (await name(p)) === 'Blur name', 'api=' + await apiName() + ' header=' + JSON.stringify(await name(p)));
  await startRename(p); await p.keyboard.type('   spaced   '); await p.keyboard.press('Enter'); await sleep(1500);
  check('19f name is trimmed', (await apiName()) === 'spaced' && (await name(p)) === 'spaced', JSON.stringify(await apiName()) + ' header ' + JSON.stringify(await name(p)));
  // unchanged name -> no write
  const revA = (await L.api('/boards/' + id)).board.rev;
  await startRename(p); await p.keyboard.press('Enter'); await sleep(1500);
  check('19g Enter without a change writes nothing', (await L.api('/boards/' + id)).board.rev === revA);
  // long name: ellipsis, nothing overlapping
  await startRename(p); await p.keyboard.type('W'.repeat(120)); await p.keyboard.press('Enter'); await sleep(1500);
  const box = await p.evaluate(() => { const h = document.querySelector('.BoardHeader').getBoundingClientRect(), t = document.querySelector('.App-toolbar').getBoundingClientRect(), n = document.querySelector('.BoardHeader__name'); return { hl: h.left, tr: t.right, clipped: n.scrollWidth > n.clientWidth, vw: innerWidth, hr: h.right }; });
  check('19h 120-char name is cut off with an ellipsis and stays clear of the toolbar', box.clipped && box.hl > box.tr && box.hr <= box.vw, JSON.stringify(box));
  await L.shot(p, 's19-long-name', { clip: { x: 700, y: 0, width: 700, height: 80 } });
  // undo after renaming must not be affected; Ctrl+Z inside the input must not undo the scene
  await startRename(p); await p.keyboard.type('zz'); await p.keyboard.down('Control'); await p.keyboard.press('z'); await p.keyboard.up('Control'); await p.keyboard.press('Escape'); await sleep(500);
  check('19i Ctrl+Z while typing a name does not undo on the canvas', (await L.sceneElements(p)).length === 1);
  // tooltips / labels
  const labels = await p.evaluate(() => ({ boards: document.querySelector('.BoardHeader__boards').getAttribute('aria-label'), status: document.querySelector('[data-testid="board-save-status"]').getAttribute('aria-label') }));
  check('19j buttons are labelled for screen readers', labels.boards === 'Boards' && /saved/i.test(labels.status), JSON.stringify(labels));
  await p.hover('[data-testid="board-save-status"]'); await sleep(800);
  const tip = await p.evaluate(() => [...document.querySelectorAll('.excalidraw-tooltip')].map(e => e.textContent).filter(Boolean).join('|'));
  check('19k hovering the status icon shows a tooltip in words', /All changes saved/.test(tip), JSON.stringify(tip));
  await L.shot(p, 's19-status-tooltip', { clip: { x: 900, y: 0, width: 500, height: 120 } });
  // header in light, then dark
  await p.mouse.move(600, 600); await sleep(300);
  await startRename(p); await L.shot(p, 's19-renaming', { clip: { x: 700, y: 0, width: 700, height: 80 } }); await p.keyboard.type('Roadmap'); await p.keyboard.press('Enter'); await sleep(800);
  await L.shot(p, 's19-header-light', { clip: { x: 700, y: 0, width: 700, height: 80 } });
  await p.evaluate(() => localStorage.setItem('excalidraw-theme', 'dark')); await L.openBoard(p, id); await sleep(800);
  await L.shot(p, 's19-header-dark', { clip: { x: 700, y: 0, width: 700, height: 80 } }); await L.shot(p, 's19-board-dark');
  await p.evaluate(() => localStorage.setItem('excalidraw-theme', 'light'));
  // --- mobile width
  const m = await L.newPage(b, 'M'); await m.setViewport({ width: 600, height: 800, isMobile: true, hasTouch: true });
  await L.openBoard(m, id); await sleep(800);
  check('19m mobile (600px): header is not shown', !(await m.$('.BoardHeader')));
  await L.shot(m, 's19-mobile');
  await m.click('.main-menu-trigger').catch(async () => { await (await m.$('[data-testid="main-menu-trigger"]')).click(); }); await sleep(600);
  const items = await m.$$eval('.dropdown-menu-item', es => es.map(e => e.textContent.trim()));
  await L.shot(m, 's19-mobile-menu');
  const has = items.some(t => t.startsWith('Boards'));
  check('19n mobile: main menu has "Boards…" and "New board"', has && items.includes('New board'), items.join(' | '));
  if (has) { await L.clickButton(m, 'Boards…'); await L.waitDialogLoaded(m); await sleep(800); await L.shot(m, 's19-mobile-dialog');
    const geo = await m.evaluate(() => { const d = document.querySelector('.BoardsDialog .Modal__content') || document.querySelector('.BoardsDialog'); const r = d.getBoundingClientRect(); return { w: r.width, vw: innerWidth, docW: document.documentElement.scrollWidth, cards: document.querySelectorAll('.BoardCard').length, actionsVisible: getComputedStyle(document.querySelector('.BoardCard__actions')).opacity }; });
    check('19o mobile: dialog fits the screen, card actions visible without hover', geo.docW <= geo.vw && geo.actionsVisible === '1', JSON.stringify(geo));
    // can it be closed on mobile?
    const closeBtn = await m.$('.BoardsDialog .Dialog__close, .BoardsDialog button[aria-label="Close"], .BoardsDialog .Modal__close');
    check('19p mobile: dialog has a close button', !!closeBtn);
    if (closeBtn) { await closeBtn.click(); await sleep(500); check('19q mobile: close button closes', !(await L.dialogOpen(m))); }
  }
  // mobile: how do you see the name / save state? (report only)
  console.log('mobile: save status element present:', !!(await m.$('[data-testid="board-save-status"]')), '; title:', await m.title());
  // 730-ish boundary
  await p.bringToFront();
  for (const w of [731, 760, 870, 990]) { await p.setViewport({ width: w, height: 800 }); await sleep(700); const o = await p.evaluate(() => { const h = document.querySelector('.BoardHeader')?.getBoundingClientRect(), t = document.querySelector('.App-toolbar')?.getBoundingClientRect(); return h && t ? { headerLeft: Math.round(h.left), headerRight: Math.round(h.right), toolbarRight: Math.round(t.right), toolbarLeft: Math.round(t.left), sameRow: h.top < t.bottom && t.top < h.bottom, vw: innerWidth } : { header: !!h, toolbar: !!t }; }); check('19r width ' + w + ': header does not overlap the toolbar', !('headerLeft' in o) || !o.sameRow || o.headerLeft >= o.toolbarRight, JSON.stringify(o)); await L.shot(p, 's19-w' + w); }
} finally {
  for (const id of made) await L.api('/boards/' + id + '?permanent=true', { method: 'DELETE' });
  L.dump(); await b.close();
}
