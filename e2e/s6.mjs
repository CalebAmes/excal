
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const libCount = async (p) => p.evaluate(async () => (await window.h.app.library.getLatestLibrary()).length);
const addToLibViaContextMenu = async (p, x, y) => {
  await p.mouse.click(x, y); await sleep(300);
  await p.mouse.click(x, y, { button: 'right' }); await sleep(500);
  const items = await p.$$eval('.context-menu li', ls => ls.map(l => l.textContent.trim()));
  const btn = (await p.$$('xpath/.//ul[contains(@class,"context-menu")]//li[.//div[normalize-space()="Add to library"]]'))[0];
  if (!btn) { console.log('context menu items:', items.join(' | ')); throw new Error('no Add to library'); }
  await btn.click(); await sleep(1500);
};
try {
  const before = await L.api('/library');
  console.log('library before', before.libraryItems.length);
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'lib' } });
  const cA = await b.createBrowserContext(), cB = await b.createBrowserContext();
  const A = await L.newPage(cA, 'A'), B = await L.newPage(cB, 'B');
  const puts = []; A.on('request', r => { if (r.url().includes('/api/library')) puts.push(r.method()); });
  await L.openBoard(A, board.id); await L.openBoard(B, board.id); await sleep(1500);
  await L.drawRect(A, 400, 300, 550, 400);
  await addToLibViaContextMenu(A, 400, 350);
  await sleep(2000);
  const after = await L.api('/library');
  check('6a GET /api/library has the item', after.libraryItems.length === before.libraryItems.length + 1, 'count ' + after.libraryItems.length + ' requests ' + puts.join(','));
  // fresh context
  const cC = await b.createBrowserContext(); const C = await L.newPage(cC, 'C'); await L.openBoard(C, board.id); await sleep(2000);
  check('6b fresh context shows library item', (await libCount(C)) === after.libraryItems.length, 'C has ' + await libCount(C));
  // stale tab B (loaded before A added) adds its own item -> does A's item survive?
  await L.drawRect(B, 700, 500, 800, 600, 'o');
  await addToLibViaContextMenu(B, 700, 550);
  await sleep(2000);
  const after2 = await L.api('/library');
  check('6c library edit in a stale tab keeps the other tab\'s item', after2.libraryItems.length === before.libraryItems.length + 2, 'count ' + after2.libraryItems.length + ' (B sees ' + await libCount(B) + ')');
  console.log('BOARD', board.id);
} finally { L.dump(); await b.close(); }
