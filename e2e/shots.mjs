
// Screenshots for a look-over (not pass/fail): editor header, boards dialog, trash, error pages — light + dark, 1400 and 1024 wide.
// Makes its own boards and deletes them afterwards. For the mouse (hover) layout run it in a real window:
//   E2E_HEADED=1 xvfb-run -a -s "-screen 0 1600x1200x24" node shots.mjs [/tmp/ux]
import * as L from './lib.mjs';
import fs from 'node:fs';
const { sleep } = L;
const out = process.argv[2] || '/tmp/ux'; fs.mkdirSync(out, { recursive: true });
const b = await L.launch();
const made = [];
const mk = async (name, elements = [], appState) => { const { board } = await L.api('/boards', { method: 'POST', body: { name, elements, ...(appState ? { appState } : {}) } }); made.push(board.id); return board; };
const R = (x, y, w, h, bg, extra = {}) => ({ type: 'rectangle', x, y, width: w, height: h, backgroundColor: bg || 'transparent', ...extra });
try {
  const png = 'data:image/png;base64,' + fs.readFileSync(new URL('test.png', import.meta.url).pathname).toString('base64');
  const flow = await mk('Checkout flow', [R(0, 0, 160, 70, '#a5d8ff'), { type: 'text', x: 30, y: 22, text: 'Cart' }, { type: 'arrow', x: 170, y: 35, points: [[0, 0], [90, 0]] }, R(270, 0, 160, 70, '#b2f2bb'), { type: 'text', x: 300, y: 22, text: 'Payment' }, { type: 'arrow', x: 440, y: 35, points: [[0, 0], [90, 0]] }, { type: 'diamond', x: 540, y: -15, width: 140, height: 100, backgroundColor: '#ffec99' }]);
  const img = await mk('Moodboard with a picture');
  await L.api('/boards/' + img.id + '/files/img1', { method: 'PUT', body: { dataURL: png } });
  await L.api('/boards/' + img.id + '/elements', { method: 'POST', body: { elements: [{ type: 'image', x: 0, y: 0, width: 220, height: 220, fileId: 'img1', status: 'saved' }, { type: 'text', x: 250, y: 80, text: 'inspiration' }] } });
  await mk('A board whose name is really far too long to fit on one line of a card or in the header of the editor', [{ type: 'ellipse', x: 0, y: 0, width: 200, height: 120, backgroundColor: '#ffc9c9' }]);
  await mk('Nothing here yet');
  await mk('Tall one', [R(0, 0, 80, 600, '#d0bfff')]);
  await mk('Wide one', [R(0, 0, 1600, 60, '#99e9f2')]);
  await mk('Yellow paper', [{ type: 'text', x: 0, y: 0, text: 'Agenda\n1. Demo\n2. Questions' }], { viewBackgroundColor: '#fff3bf' });
  await mk('Ünïcödé & <b>markup</b> "quotes"', [R(0, 0, 100, 100)]);
  const tr1 = await mk('Old draft (trashed)', [R(0, 0, 100, 60, '#ffd8a8')]); const tr2 = await mk('Scratch (trashed, empty)');
  const p = await L.newPage(b, 'A');
  console.log('hover layout:', await p.evaluate(() => matchMedia('(hover: hover)').matches ? 'mouse (actions on hover)' : 'touch (actions always shown)'));
  for (const theme of ['light', 'dark']) {
    await p.goto(L.APP + '/robots.txt'); await p.evaluate((t) => localStorage.setItem('excalidraw-theme', t), theme);
    for (const [w, h] of [[1400, 900], [1024, 768]]) {
      const tag = out + '/' + theme + '-' + w + '-';
      await p.setViewport({ width: w, height: h });
      await L.openBoard(p, flow.id); await sleep(1200); await p.mouse.move(w / 2, h - 150);
      await p.screenshot({ captureBeyondViewport: false, path: tag + 'editor.png' });
      await p.screenshot({ captureBeyondViewport: false, path: tag + 'header.png', clip: { x: w - 560, y: 0, width: 560, height: 90 } });
      await L.openDialog(p); await sleep(4000); await p.mouse.move(w / 2, h - 30);
      await p.screenshot({ captureBeyondViewport: false, path: tag + 'dialog.png' });
      const second = (await L.cards(p))[1].id;
      await p.hover(L.cardSel(second)); await sleep(500); await p.screenshot({ captureBeyondViewport: false, path: tag + 'dialog-hover-card.png' });
      await p.hover(L.cardSel(second) + ' [aria-label="Duplicate"]').catch(() => {}); await sleep(900); await p.screenshot({ captureBeyondViewport: false, path: tag + 'dialog-hover-action.png' });
      if (w === 1400) {
        await p.click(L.cardSel(second) + ' [aria-label="Rename"]'); await sleep(400); await p.screenshot({ captureBeyondViewport: false, path: tag + 'dialog-renaming.png' }); await p.keyboard.press('Escape'); await sleep(300);
        await p.click('.BoardsDialog__search input'); await p.keyboard.type('board'); await sleep(400); await p.screenshot({ captureBeyondViewport: false, path: tag + 'dialog-search.png' });
        await p.keyboard.type('zzz'); await sleep(400); await p.screenshot({ captureBeyondViewport: false, path: tag + 'dialog-search-none.png' });
        for (let i = 0; i < 8; i++) await p.keyboard.press('Backspace');
      }
      if (theme === 'light' && w === 1400) { await L.api('/boards/' + tr1.id, { method: 'DELETE' }); await L.api('/boards/' + tr2.id, { method: 'DELETE' }); await L.closeDialog(p).catch(() => p.mouse.click(10, h - 10)); await L.openDialog(p); }
      await L.toggleTrash(p); await sleep(600); await p.mouse.move(w / 2, h - 30); await p.screenshot({ captureBeyondViewport: false, path: tag + 'trash.png' });
      await p.hover(L.cardSel(tr1.id)); await sleep(300); await p.click(L.cardSel(tr1.id) + ' [aria-label="Delete forever"]'); await sleep(400); await p.screenshot({ captureBeyondViewport: false, path: tag + 'trash-confirm.png' });
      await (await p.$$('xpath/.//li[@data-board-id="' + tr1.id + '"]//button[normalize-space()="Cancel"]'))[0].click();
      await p.goto(L.APP + '/b/doesNotExist1', { waitUntil: 'domcontentloaded' }); await sleep(3500); await p.screenshot({ captureBeyondViewport: false, path: tag + 'missing-board.png' });
      // trashed board by URL + rename field
      await L.openBoard(p, tr1.id); await sleep(800); await p.screenshot({ captureBeyondViewport: false, path: tag + 'trashed-board.png' });
      await L.openBoard(p, flow.id); await p.click('.BoardHeader__name').catch(() => {}); await sleep(300); await p.screenshot({ captureBeyondViewport: false, path: tag + 'header-renaming.png', clip: { x: w - 560, y: 0, width: 560, height: 90 } }); await p.keyboard.press('Escape');
      // library sidebar open next to the header
      await p.click('.sidebar-trigger'); await sleep(700); await p.screenshot({ captureBeyondViewport: false, path: tag + 'library-open.png' }); await p.click('.sidebar__close').catch(() => {}); await sleep(300);
    }
  }
  // empty-state: a dialog with a single board can't be shown without emptying the instance; skipped
} finally {
  for (const id of made) await L.api('/boards/' + id + '?permanent=true', { method: 'DELETE' });
  L.dump(); await b.close();
}
