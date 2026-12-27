
// landing: "/" -> last viewed board / most recent board / a new board; "/new"; API down -> error page with Try again.
// Empties the board list for a moment (moves every board to the trash, puts them back after) and stops/starts the API on 3201 — run alone.
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const fresh = async (tag) => L.newPage(await b.createBrowserContext(), tag);
const listed = async () => (await L.api('/boards')).boards;
const parked = [];
try {
  // --- no boards at all
  for (const x of await listed()) { await L.api('/boards/' + x.id, { method: 'DELETE' }); parked.push(x.id); }
  check('16.0 (setup) no boards listed', (await listed()).length === 0);
  const p = await fresh('empty');
  const id1 = await L.land(p, '/'); await sleep(1500);
  const after = await listed();
  check('16a no boards: "/" creates exactly one board and opens it', after.length === 1 && after[0].id === id1, 'landed ' + id1 + ', boards now: ' + after.map(x => x.id + ':' + x.name).join(','));
  check('16a2 it is called Untitled and is empty; welcome screen shows', after[0]?.name === 'Untitled' && after[0]?.elementCount === 0 && !!(await p.$('.welcome-screen-center')));
  await L.shot(p, 's16-first-board');
  check('16a3 back button does not return to "/" (replace, not push)', await p.evaluate(() => history.length) <= 2, 'history.length=' + await p.evaluate(() => history.length));
  // same browser again -> same board, no new one
  const again = await L.land(p, '/');
  check('16b "/" again -> same board, still one board', again === id1 && (await listed()).length === 1);
  // two fresh browsers at the same moment (each would create)
  // --- /new
  const n1 = await L.land(p, '/new'); const n2 = await L.land(p, '/new');
  const l3 = await listed();
  check('16c "/new" makes a new board each time (exactly one per visit)', n1 !== id1 && n2 !== n1 && l3.length === 3, l3.length + ' boards');
  // --- with boards but no last-board: most recently changed
  await sleep(1100);
  await L.api('/boards/' + id1 + '/elements', { method: 'POST', body: { elements: [{ type: 'rectangle', x: 0, y: 0, width: 50, height: 50 }] } });
  await sleep(300);
  const top = (await listed())[0].id;
  const q = await fresh('nolast');
  const qLanded = await L.land(q, '/');
  check('16d fresh browser, boards exist: "/" opens the most recently changed, creates nothing', qLanded === top && top === id1 && (await listed()).length === 3, 'landed ' + qLanded + ' top ' + top);
  // --- last viewed
  await L.openBoard(q, n1); await sleep(500);
  check('16e viewing a board records it as last', (await q.evaluate(() => localStorage.getItem('excalidraw-selfhost-last-board'))) === n1);
  check('16f "/" after viewing X -> X (not the most recent)', (await L.land(q, '/')) === n1);
  // --- last board trashed -> falls back to most recent
  await L.api('/boards/' + n1, { method: 'DELETE' });
  const fb = await L.land(q, '/');
  check('16g last board trashed: "/" falls back to the most recent board', fb === id1 && (await listed()).length === 2, 'landed ' + fb);
  // --- last board deleted for good
  await L.openBoard(q, n2); await L.api('/boards/' + n2 + '?permanent=true', { method: 'DELETE' }); await sleep(300);
  const fb2 = await L.land(q, '/');
  check('16h last board deleted for good: "/" falls back', fb2 === id1 && (await listed()).length === 1, 'landed ' + fb2);
  // --- a missing board URL must not become "last"
  await q.goto(L.APP + '/b/doesNotExist1', { waitUntil: 'domcontentloaded' }); await sleep(3000);
  check('16i a missing board URL is not remembered as last', (await q.evaluate(() => localStorage.getItem('excalidraw-selfhost-last-board'))) !== 'doesNotExist1', String(await q.evaluate(() => localStorage.getItem('excalidraw-selfhost-last-board'))));
  // --- API down
  console.log('stopping api', await L.stopApi());
  const e = await fresh('down');
  await e.goto(L.APP + '/', { waitUntil: 'domcontentloaded' });
  const errShown = await L.waitFor(async () => (await e.$$('xpath/.//button[normalize-space()="Try again"]')).length > 0, 20000);
  const txt = await e.evaluate(() => document.body.innerText.slice(0, 300));
  check('16j API down: error page with Try again', !!errShown, JSON.stringify(txt));
  await L.shot(e, 's16-api-down');
  await e.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]); await e.evaluate(() => localStorage.setItem('excalidraw-theme', 'dark')); await e.reload({ waitUntil: 'domcontentloaded' }); await sleep(4000); await L.shot(e, 's16-api-down-dark');
  await L.clickButton(e, 'Try again'); await sleep(3000);
  check('16k Try again while still down: still the error page', (await e.$$('xpath/.//button[normalize-space()="Try again"]')).length > 0 && !L.boardIdOf(e));
  L.startApi(); await L.waitFor(async () => (await fetch(L.API + '/boards').catch(() => null))?.ok, 15000);
  const nBefore = (await listed()).length;
  await L.clickButton(e, 'Try again');
  await e.waitForFunction(() => /^\/b\//.test(location.pathname), { timeout: 30000 }).catch(() => {});
  check('16l Try again after the API is back -> a board, nothing created', L.boardIdOf(e) === id1 && (await listed()).length === nBefore, e.url());
  for (const x of await listed()) if (!parked.includes(x.id)) await L.api('/boards/' + x.id + '?permanent=true', { method: 'DELETE' });
  await L.api('/boards/' + n1 + '?permanent=true', { method: 'DELETE' });
} finally {
  if (!L.findApi()) { L.startApi(); await sleep(1500); }
  for (const id of parked) await L.api('/boards/' + id + '/restore', { method: 'POST' });
  console.log('restored', parked.length, 'boards; listed now', (await listed()).length);
  L.dump(); await b.close();
}
