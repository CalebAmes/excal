
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const imgState = (p) => p.evaluate(() => {
  const els = window.h.elements.filter(e => e.type === 'image' && !e.isDeleted);
  return els.map(e => ({ id: e.id, fileId: e.fileId, status: e.status, hasFile: !!window.h.app.files[e.fileId],
    cache: (() => { const c = window.h.app.imageCache.get(e.fileId); return c ? (c.image instanceof Promise ? 'pending' : (c.image?.naturalWidth ?? 'x')) : null; })() }));
});
const fsm = await import('node:fs');
const PNG = fsm.readFileSync(new URL('test.png', import.meta.url).pathname).toString('base64');
async function dropPng(p, x, y, name, variant=false) {
  await p.evaluate(async (b64, x, y, name, variant) => {
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    if (variant) bin[bin.length - 20] ^= 1; // different bytes -> different file id? (IDAT crc breaks; keep simple)
    const file = new File([bin], name, { type: 'image/png' });
    const dt = new DataTransfer(); dt.items.add(file);
    const target = document.elementFromPoint(x, y);
    for (const type of ['dragenter','dragover','drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
  }, PNG, x, y, name, variant);
}
try {
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'images' } });
  const id = board.id;
  const p = await L.newPage(b, 'A');
  const puts = []; p.on('request', r => { if (r.method() === 'PUT' && r.url().includes('/files/')) puts.push(r.url()); });
  await L.openBoard(p, id);
  await dropPng(p, 500, 400, 'a.png');
  await sleep(4000);
  console.log('img state', JSON.stringify(await imgState(p)), 'status', await L.status(p));
  check('4a PUT /files/ happened', puts.length >= 1, puts.join(' '));
  const d = await L.api('/boards/' + id);
  check('4b API has image element + file', d.elements.some(e => e.type === 'image') && d.files.length === 1, JSON.stringify(d.files) + ' ' + JSON.stringify(d.elements.map(e => [e.type, e.fileId, e.status])));
  await p.reload({ waitUntil: 'domcontentloaded' }); await L.openBoard(p, id); await sleep(3000);
  const s1 = await imgState(p);
  check('4c after reload image loaded', s1.length === 1 && s1[0].hasFile && typeof s1[0].cache === 'number' && s1[0].cache > 0, JSON.stringify(s1));
  await p.screenshot({ path: new URL('s4-reload.png', import.meta.url).pathname });
  const ctx = await b.createBrowserContext(); const q = await L.newPage(ctx, 'fresh');
  await L.openBoard(q, id); await sleep(3000);
  const s2 = await imgState(q);
  check('4d fresh context image loaded', s2.length === 1 && s2[0].hasFile && typeof s2[0].cache === 'number', JSON.stringify(s2));
  await q.screenshot({ path: new URL('s4-fresh.png', import.meta.url).pathname });
  // 4e: image pasted in tab A appears in open tab Q (other context) without reload
  await dropPng(p, 900, 600, 'b.png', true); await sleep(6000);
  const s3 = await imgState(q);
  check('4e second image shows in other open tab', s3.length === 2 && s3.every(x => x.hasFile && typeof x.cache === 'number'), JSON.stringify(s3));
  const files = (await L.api('/boards/' + id + '/files')).files;
  console.log('files on server', JSON.stringify(files));
  // export for scenario 8
  const exp = await L.api('/boards/' + id + '/export');
  const fs = await import('node:fs'); fs.writeFileSync(new URL('export.excalidraw', import.meta.url).pathname, JSON.stringify(exp));
  console.log('export: elements', exp.elements?.length, 'files', Object.keys(exp.files || {}).length);
  console.log('BOARD', id);
} finally { L.dump(); await b.close(); }
