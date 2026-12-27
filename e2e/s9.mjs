
// trash / restore / delete forever, all from the boards dialog
import * as L from './lib.mjs';
import fs from 'node:fs';
const { sleep, check } = L;
const b = await L.launch();
const trashCount = (p) => p.$eval('.BoardsDialog__trash-toggle', e => e.textContent.trim());
try {
  const name = 'trash-me-' + Date.now();
  const { board } = await L.api('/boards', { method: 'POST', body: { name, elements: [{ type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }] } });
  const { board: home } = await L.api('/boards', { method: 'POST', body: { name: 'trash-home' } });
  await L.api('/boards/' + board.id + '/files/f1', { method: 'PUT', body: { dataURL: 'data:image/png;base64,' + fs.readFileSync(new URL('test.png', import.meta.url).pathname).toString('base64') } });
  const nTrash0 = (await L.api('/boards?trashed=true')).boards.length;
  const p = await L.newPage(b, 'A');
  await L.openBoard(p, home.id); await L.openDialog(p);
  const t0 = await trashCount(p);
  await L.cardAction(p, board.id, 'Move to trash'); await sleep(1200);
  check('9a gone from the dialog', !(await L.cardOf(p, board.id)));
  check('9b API trashedAt set', !!(await L.api('/boards/' + board.id)).board.trashedAt);
  check('9b2 Trash count goes up by one', (await trashCount(p)) === 'Trash (' + (nTrash0 + 1) + ')', t0 + ' -> ' + await trashCount(p));
  check('9b3 still on the same board, dialog still open', L.boardIdOf(p) === home.id && await L.dialogOpen(p));
  await L.toggleTrash(p);
  check('9c appears in Trash', !!(await L.cardOf(p, board.id)), JSON.stringify(await L.cardOf(p, board.id)));
  check('9c2 dialog title says Trash', /Trash/.test(await p.$eval('.BoardsDialog h2', e => e.textContent)));
  await L.shot(p, 's9-trash');
  await L.cardAction(p, board.id, 'Restore'); await sleep(1200);
  check('9d gone from Trash after restore', !(await L.cardOf(p, board.id)));
  await L.toggleTrash(p);
  check('9e back in the boards', !!(await L.cardOf(p, board.id)));
  check('9f API trashedAt null', (await L.api('/boards/' + board.id)).board.trashedAt === null);
  // delete forever: inline confirm; Cancel keeps it
  await L.cardAction(p, board.id, 'Move to trash'); await sleep(1000);
  await L.toggleTrash(p);
  const native = []; p.on('dialog', async d => { native.push(d.message()); await d.dismiss(); });
  await L.cardAction(p, board.id, 'Delete forever'); await sleep(400);
  const confirmText = await p.$eval(L.cardSel(board.id) + ' .BoardCard__confirm', e => e.innerText.replace(/\n/g, ' | ')).catch(() => null);
  check('9g inline confirm appears, nothing deleted yet, no native dialog', /Delete for good\?/.test(confirmText || '') && !(await L.api('/boards/' + board.id)).error && native.length === 0, confirmText);
  await L.shot(p, 's9-confirm');
  await (await p.$$('xpath/.//li[@data-board-id="' + board.id + '"]//button[normalize-space()="Cancel"]'))[0].click(); await sleep(500);
  check('9h Cancel keeps the board', !!(await L.cardOf(p, board.id)) && !(await L.api('/boards/' + board.id)).error);
  await L.cardAction(p, board.id, 'Delete forever'); await sleep(400);
  await (await p.$$('xpath/.//li[@data-board-id="' + board.id + '"]//button[normalize-space()="Delete"]'))[0].click(); await sleep(1200);
  check('9i Delete removes it', !(await L.cardOf(p, board.id)));
  const g = await L.api('/boards/' + board.id);
  check('9j API 404', g?.error?.code === 'not_found', JSON.stringify(g).slice(0, 100));
  const f = await fetch(L.API + '/boards/' + board.id + '/files/f1'); check('9k file gone', f.status === 404, 'status ' + f.status);
  const th = await fetch(L.API + '/boards/' + board.id + '/thumbnail'); check('9l thumbnail gone', th.status === 404, 'status ' + th.status);
  // search inside the trash + empty trash text
  await L.toggleTrash(p);
  // trashing the board you're on -> "/" -> another board
  await L.api('/boards/' + home.id + '/elements', { method: 'POST', body: { elements: [{ type: 'rectangle', x: 0, y: 0, width: 50, height: 50 }] } }).catch(() => {});
  await L.cardAction(p, home.id, 'Move to trash');
  await p.waitForFunction((id) => /^\/b\//.test(location.pathname) && !location.pathname.endsWith(id), { timeout: 20000 }, home.id).catch(() => {});
  await L.editorReady(p).catch(() => {});
  const now = L.boardIdOf(p);
  check('9m trashing the open board lands on another board', !!now && now !== home.id, p.url());
  check('9n that board is not trashed and the editor is up', (await L.api('/boards/' + now)).board.trashedAt === null && !!(await p.$('canvas.interactive')));
  check('9o the trashed board is in the trash', !!(await L.api('/boards/' + home.id)).board.trashedAt);
  await L.api('/boards/' + home.id + '?permanent=true', { method: 'DELETE' });
} finally { L.dump(); await b.close(); }
