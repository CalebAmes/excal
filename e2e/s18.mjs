
// preview images of boards (thumbnails)
import * as L from './lib.mjs';
import fs from 'node:fs';
const { sleep, check } = L;
const b = await L.launch();
const made = [];
const mk = async (name, elements = [], appState) => { const { board } = await L.api('/boards', { method: 'POST', body: { name, elements, ...(appState ? { appState } : {}) } }); made.push(board.id); return board; };
const summary = async (id) => (await L.api('/boards')).boards.find(x => x.id === id);
const imgInfo = async (p, id) => { const c = await L.cardOf(p, id); return c?.img ? { src: c.img, ok: c.imgOk, w: c.imgW, h: c.imgH } : null; };
try {
  const p = await L.newPage(b, 'A');
  const thumbPuts = []; p.on('request', r => { if (/\/thumbnail/.test(r.url()) && r.method() !== 'GET') thumbPuts.push(Date.now() + ' ' + r.method() + ' ' + r.url().replace(/.*\/api/, '')); });
  // --- 18a: draw, wait, the board gets a thumbnail by itself
  const a = await mk('thumb auto');
  await L.openBoard(p, a.id);
  check('18a0 empty board has no thumbnail', (await summary(a.id)).thumbnailRev === null);
  await L.drawRect(p, 400, 300, 600, 450); const tDraw = Date.now();
  await L.waitStatus(p, 'saved');
  const got = await L.waitFor(async () => { const s = await summary(a.id); return s.thumbnailRev !== null && s; }, 25000, 500);
  check('18a after drawing, the board gets a thumbnail within ~20 s', !!got && got.thumbnailRev === got.rev, got ? 'after ' + (Date.now() - tDraw) + ' ms, thumbnailRev ' + got.thumbnailRev + ' rev ' + got.rev : 'none after 25 s');
  const t = await fetch(L.API + '/boards/' + a.id + '/thumbnail'); const bytes = Buffer.from(await t.arrayBuffer());
  check('18a2 thumbnail is a small webp', t.headers.get('content-type') === 'image/webp' && bytes.length > 200 && bytes.length < 300000 && bytes.slice(8, 12).toString() === 'WEBP', t.headers.get('content-type') + ' ' + bytes.length + ' bytes');
  await L.openDialog(p);
  let i1 = await L.waitFor(async () => { const i = await imgInfo(p, a.id); return i?.ok && i; }, 8000);
  check('18b dialog shows the picture for it (two cells, light | dark: 960x300)', !!i1 && i1.w === 960 && i1.h === 300, JSON.stringify(i1));
  const px1 = i1 ? await L.pixels(p, i1.src, [[0.01, 0.03], [0.51, 0.03]]) : [];
  check('18b2 left cell has the light background, right cell the dark one', px1.length === 2 && Math.min(...px1[0]) > 230 && Math.max(...px1[1]) < 60, JSON.stringify(px1));
  await L.closeDialog(p);
  // --- 18c: edit more, reopen the dialog at once: img src changes and the picture is current
  await L.drawRect(p, 700, 300, 900, 450, 'o');
  await L.openDialog(p);
  const i2 = await L.waitFor(async () => { const i = await imgInfo(p, a.id); return i?.ok && i.src !== i1?.src && i; }, 10000);
  const s2 = await summary(a.id);
  check('18c after another edit, opening the dialog right away shows a new preview (src changed, thumbnailRev = rev)', !!i2 && s2.thumbnailRev === s2.rev && s2.elementCount === 2, JSON.stringify({ before: i1?.src, after: i2?.src, rev: s2.rev, thumbnailRev: s2.thumbnailRev }));
  // one rectangle before, rectangle + ellipse side by side now: the drawing is wider in the cell
  const [b1, b2] = [i1 && await L.inkBox(p, i1.src), i2 && await L.inkBox(p, i2.src)];
  check('18c2 the picture itself changed (drawing is wider now)', !!b1 && !!b2 && (b2.x1 - b2.x0) > (b1.x1 - b1.x0) + 0.15, JSON.stringify([b1, b2]));
  await L.closeDialog(p);
  // --- 18d: delete everything -> "Empty" again
  await p.keyboard.down('Control'); await p.keyboard.press('a'); await p.keyboard.up('Control'); await p.keyboard.press('Delete');
  await sleep(300); await L.openDialog(p);
  const emptied = await L.waitFor(async () => { const c = await L.cardOf(p, a.id); return c?.empty === 'Empty' && !c.img && c; }, 8000);
  check('18d board emptied -> card says "Empty", thumbnail removed', !!emptied && (await summary(a.id)).thumbnailRev === null, JSON.stringify(await L.cardOf(p, a.id)));
  await L.closeDialog(p);
  // --- 18e: boards made/edited only via the API get a preview when the dialog opens
  const api1 = await mk('thumb api-only', [{ type: 'rectangle', x: 0, y: 0, width: 200, height: 100, backgroundColor: '#b2f2bb' }, { type: 'text', x: 20, y: 30, text: 'made by a script' }]);
  const apiImg = await mk('thumb api image');
  const png = 'data:image/png;base64,' + fs.readFileSync(new URL('test.png', import.meta.url).pathname).toString('base64');
  await L.api('/boards/' + apiImg.id + '/files/img1', { method: 'PUT', body: { dataURL: png } });
  await L.api('/boards/' + apiImg.id + '/elements', { method: 'POST', body: { elements: [{ type: 'image', x: 0, y: 0, width: 200, height: 200, fileId: 'img1', status: 'saved' }] } });
  const never = await mk('thumb never opened empty');
  check('18e0 API-made boards start without thumbnail', (await summary(api1.id)).thumbnailRev === null && (await summary(apiImg.id)).thumbnailRev === null);
  await L.openDialog(p);
  const okApi = await L.waitFor(async () => (await imgInfo(p, api1.id))?.ok && (await imgInfo(p, apiImg.id))?.ok, 15000);
  const sA = await summary(api1.id), sI = await summary(apiImg.id);
  check('18e API-only boards get previews when the dialog opens', !!okApi && sA.thumbnailRev === sA.rev && sI.thumbnailRev === sI.rev, JSON.stringify([await imgInfo(p, api1.id), await imgInfo(p, apiImg.id)]));
  check('18e2 drawing previews did not change the boards (rev/updatedAt)', sA.rev === api1.rev && sA.updatedAt === (await L.api('/boards/' + api1.id)).board.updatedAt && sA.updatedAt === api1.updatedAt, api1.updatedAt + ' -> ' + sA.updatedAt);
  check('18f empty board shows "Empty"', (await L.cardOf(p, never.id))?.empty === 'Empty', JSON.stringify(await L.cardOf(p, never.id)));
  // the image board's preview must contain the image, not a placeholder: compare size with a re-render w/o files? just report bytes
  const tb = Buffer.from(await (await fetch(L.API + '/boards/' + apiImg.id + '/thumbnail')).arrayBuffer());
  console.log('image-board thumbnail bytes', tb.length);
  fs.mkdirSync(L.SHOTS, { recursive: true }); fs.writeFileSync(L.SHOTS + '/s18-thumb-image-board.webp', tb);
  await L.shot(p, 's18-dialog-light');
  // --- 18g: API edit while dialog is closed -> stale -> refreshed on next open (src changes)
  const before = await imgInfo(p, api1.id);
  await L.closeDialog(p);
  await L.api('/boards/' + api1.id + '/elements', { method: 'POST', body: { elements: [{ type: 'ellipse', x: 300, y: 0, width: 100, height: 100, backgroundColor: '#ffc9c9' }] } });
  await L.openDialog(p);
  const after = await L.waitFor(async () => { const i = await imgInfo(p, api1.id); return i?.ok && i.src !== before.src && i; }, 12000);
  check('18g API edit -> preview redrawn on next open (src changes)', !!after, JSON.stringify({ before: before?.src, after: (await imgInfo(p, api1.id))?.src }));
  await L.closeDialog(p);
  // --- 18l: a preview stored in the old one-cell shape (earlier versions, or a script) is redrawn when the dialog shows it
  const oldFmt = await mk('thumb old format', [{ type: 'rectangle', x: 0, y: 0, width: 300, height: 120, backgroundColor: '#ffd8a8' }]);
  const putOld = await fetch(L.API + '/boards/' + oldFmt.id + '/thumbnail', { method: 'PUT', headers: { 'content-type': 'image/png' }, body: fs.readFileSync(new URL('test.png', import.meta.url).pathname) });
  const sOld = await summary(oldFmt.id);
  check('18l0 (setup) one-cell preview stored and counted as current', putOld.ok && sOld.thumbnailRev === sOld.rev);
  // --- 18m: a board in the trash without a preview gets one when the trash is shown
  const trashed = await mk('thumb trashed no preview', [{ type: 'ellipse', x: 0, y: 0, width: 200, height: 100, backgroundColor: '#b2f2bb' }]);
  await L.api('/boards/' + trashed.id, { method: 'DELETE' });
  await L.openDialog(p);
  const redrawn = await L.waitFor(async () => { const c = await L.cardOf(p, oldFmt.id); return c?.imgOk && c.imgW === 960 && c.imgH === 300 && c; }, 15000);
  check('18l old one-cell preview is replaced by a two-cell one when the dialog shows it', !!redrawn && (await summary(oldFmt.id)).thumbnailUpdatedAt !== sOld.thumbnailUpdatedAt, JSON.stringify(await L.cardOf(p, oldFmt.id)));
  await L.toggleTrash(p);
  const trashPic = await L.waitFor(async () => { const c = await L.cardOf(p, trashed.id); return c?.imgOk && c.imgW === 960 && c; }, 15000);
  check('18m a trashed board without a preview gets one in the trash view', !!trashPic, JSON.stringify(await L.cardOf(p, trashed.id)));
  await L.toggleTrash(p); await L.closeDialog(p);
  // --- 18h: thumbnail uploads are throttled (not one per save)
  thumbPuts.length = 0;
  const tb0 = Date.now();
  for (let k = 0; k < 6; k++) { await L.drawRect(p, 200 + k * 60, 600, 240 + k * 60, 640); await sleep(2500); }
  await sleep(16000);
  check('18h six edits over 15 s -> at most 3 thumbnail uploads, and the last one is current', thumbPuts.length >= 1 && thumbPuts.length <= 3 && (await summary(a.id)).thumbnailRev === (await summary(a.id)).rev, thumbPuts.map(x => (x.split(' ')[0] - tb0) + 'ms ' + x.split(' ').slice(1).join(' ')).join(' ; '));
  // --- dark theme
  await p.evaluate(() => localStorage.setItem('excalidraw-theme', 'dark'));
  const darkBg = await mk('thumb dark bg board', [{ type: 'rectangle', x: 0, y: 0, width: 200, height: 100, strokeColor: '#1971c2', backgroundColor: '#a5d8ff' }], { viewBackgroundColor: '#fff3bf' });
  await L.openBoard(p, a.id); await sleep(1000);
  await L.openDialog(p); await L.waitFor(async () => (await imgInfo(p, darkBg.id))?.ok, 10000); await sleep(800);
  await L.shot(p, 's18-dialog-dark');
  const dk = await p.evaluate(() => { const c = document.querySelector('.BoardCard__image'); const s = getComputedStyle(c); return { pos: s.backgroundPosition, size: s.backgroundSize, filter: getComputedStyle(c.parentElement).filter, theme: document.querySelector('.excalidraw').className }; });
  check('18i dark theme: cards show the dark cell (right half), no colour filter', /^100%/.test(dk.pos) && /200%/.test(dk.size) && dk.filter === 'none' && /theme--dark/.test(dk.theme), JSON.stringify(dk));
  // a photo must look the same in both cells (not a negative): compare the middle of the picture in each cell
  const ic = await L.cardOf(p, apiImg.id);
  const [pl, pd] = await L.pixels(p, ic.img, [[0.25, 0.5], [0.75, 0.5]]);
  check('18j a picture on a board keeps its colours in the dark cell', pl.every((v, k) => Math.abs(v - pd[k]) < 40), 'light ' + pl + ' dark ' + pd);
  // a board with its own background colour: dark cell is that colour as the dark canvas shows it (not plain white)
  const bc = await L.cardOf(p, darkBg.id); const [bl, bd] = await L.pixels(p, bc.img, [[0.01, 0.03], [0.51, 0.03]]);
  check('18k board background colour: light cell has it (#fff3bf), dark cell is dark', Math.abs(bl[0] - 255) < 6 && Math.abs(bl[2] - 191) < 12 && Math.max(...bd) < 110, 'light ' + bl + ' dark ' + bd);
  await p.evaluate(() => localStorage.setItem('excalidraw-theme', 'light'));
  // thumbnail made in dark mode must still be a light picture (exportWithDarkMode false): make one now while dark
  console.log('thumbnail requests seen:', thumbPuts.length);
} finally {
  for (const id of made) await L.api('/boards/' + id + '?permanent=true', { method: 'DELETE' });
  L.dump(); await b.close();
}
