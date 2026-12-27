
import * as L from './lib.mjs';
import fs from 'node:fs';
const { sleep, check } = L;
const b = await L.launch();
try {
  const exp = JSON.parse(fs.readFileSync(new URL('export.excalidraw', import.meta.url).pathname, 'utf8'));
  console.log('export file:', exp.type, exp.elements.length, 'elements', Object.keys(exp.files).length, 'files');
  const p = await L.newPage(b, 'imp');
  await L.land(p, '/'); await L.openDialog(p);
  check('8a0 "Import file" button present', (await p.$$eval('.BoardsDialog button', bs => bs.filter(b => b.textContent.trim() === 'Import file').length)) === 1);
  const input = await p.$('.BoardsDialog input[type=file]');
  const puts = []; p.on('request', r => { if (r.url().includes('/api/boards')) puts.push(r.method() + ' ' + r.url().replace(L.APP, '').slice(0, 80)); });
  await Promise.all([p.waitForNavigation({ timeout: 30000 }), input.uploadFile(new URL('export.excalidraw', import.meta.url).pathname)]);
  const id = p.url().split('/b/')[1];
  check('8a import file opens new board', !!id, p.url());
  console.log('requests', puts.join(' ; '));
  await L.openBoard(p, id); await sleep(3000);
  const d = await L.api('/boards/' + id);
  check('8a2 board named after the file', d.board.name === 'export', d.board.name);
  check('8b same elements', d.elements.length === exp.elements.length && d.elements.every(e => exp.elements.some(x => x.id === e.id)), d.elements.length + ' name=' + d.board.name);
  check('8c images included', d.files.length === Object.keys(exp.files).length, JSON.stringify(d.files.map(f => f.id.slice(0, 8))));
  const st = await p.evaluate(() => window.h.elements.filter(e => e.type === 'image').map(e => ({ s: e.status, f: !!window.h.app.files[e.fileId] })));
  check('8d images render in imported board', st.length === 2 && st.every(x => x.f), JSON.stringify(st));
  // bad file
  await L.openDialog(p); const nBefore = (await L.api('/boards')).boards.length;
  fs.writeFileSync(new URL('bad.excalidraw', import.meta.url).pathname, '{"hello": 1}');
  await (await p.$('.BoardsDialog input[type=file]')).uploadFile(new URL('bad.excalidraw', import.meta.url).pathname); await sleep(1500);
  const err = await L.dialogError(p);
  check('8e invalid file: error text in the dialog, no board created, still on same board', /not an Excalidraw file/.test(err || '') && (await L.api('/boards')).boards.length === nBefore && L.boardIdOf(p) === id, JSON.stringify(err));
  await L.shot(p, 's8-bad-file');
  // a valid import right after clears the error? (just look)
  await L.closeDialog(p);
  console.log('BOARD', id);

  // 8x: drop a .excalidraw onto an existing board with shapes (same path as menu Open)
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'drop-open', elements: [{ type: 'rectangle', x: 0, y: 0, width: 80, height: 80 }, { type: 'ellipse', x: 200, y: 0, width: 80, height: 80 }] } });
  await L.openBoard(p, board.id); await sleep(1000);
  const ctx2 = await b.createBrowserContext(); const other = await L.newPage(ctx2, 'other'); await L.openBoard(other, board.id); await sleep(1000);
  const dlg = []; p.on('dialog', async d => { dlg.push(d.message()); await d.accept(); });
  await p.evaluate(async (txt) => {
    const file = new File([txt], 'x.excalidraw', { type: 'application/json' });
    const dt = new DataTransfer(); dt.items.add(file);
    const t = document.elementFromPoint(700, 500);
    for (const type of ['dragenter','dragover','drop']) t.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: 700, clientY: 500, dataTransfer: dt }));
  }, fs.readFileSync(new URL('export.excalidraw', import.meta.url).pathname, 'utf8'));
  await sleep(1500);
  // overwrite confirm dialog in-app?
  const confirmBtn = await p.$$('xpath/.//button[contains(., "Load from file") or contains(., "Replace")]');
  console.log('in-app confirm buttons', confirmBtn.length, 'native dialogs', dlg);
  if (confirmBtn[0]) { await confirmBtn[0].click(); await sleep(1500); }
  const sc = await L.sceneElements(p);
  console.log('scene after drop-open', JSON.stringify(sc.map(e => e.type)));
  await sleep(4000);
  const d2 = await L.api('/boards/' + board.id);
  console.log('API after drop-open', JSON.stringify(d2.elements.map(e => e.type)), 'files', d2.files.length);
  await p.reload({ waitUntil: 'domcontentloaded' }); await L.openBoard(p, board.id); await sleep(2000);
  const sc2 = await L.sceneElements(p);
  check('8x opening a file into a board: reload shows the same as before reload', JSON.stringify(sc.map(e=>e.id).sort()) === JSON.stringify(sc2.map(e=>e.id).sort()), 'before ' + sc.map(e=>e.type) + ' after ' + sc2.map(e=>e.type));
  const so = await L.sceneElements(other);
  check('8y other open tab also shows only the new shapes', JSON.stringify(so.map(e=>e.id).sort()) === JSON.stringify(sc.map(e=>e.id).sort()), so.map(e=>e.type).join());
  check('8z API has only the new shapes', d2.elements.length === sc.length, d2.elements.map(e=>e.type).join());
  const st2 = await p.evaluate(() => window.h.elements.filter(e => e.type === 'image' && !e.isDeleted).map(e => ({ s: e.status, f: !!window.h.app.files[e.fileId] })));
  console.log('images after reload', JSON.stringify(st2));
} finally { L.dump(); await b.close(); }
