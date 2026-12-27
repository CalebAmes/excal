
// just looking at a board must not change it (no write, same rev and "edited" time) — for boards made through the API, by "New board", and old ones
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const made = [];
try {
  const p = await L.newPage(b, 'A');
  const writes = []; p.on('request', r => { if (r.method() !== 'GET' && /\/api\/boards\/[^/]+($|\?|\/elements)/.test(r.url())) writes.push(r.method() + ' ' + r.url().replace(/.*\/api/, '') + ' ' + (r.postData() || '').slice(0, 160)); });
  for (const [what, body] of [['API-made board with shapes', { name: 's22 shapes', elements: [{ type: 'rectangle', x: 0, y: 0, width: 160, height: 70, backgroundColor: '#a5d8ff' }, { type: 'text', x: 30, y: 22, text: 'Cart' }, { type: 'arrow', x: 170, y: 35, points: [[0, 0], [90, 0]] }] }], ['empty board', { name: 's22 empty' }], ['board with its own settings', { name: 's22 settings', elements: [{ type: 'ellipse', x: 0, y: 0, width: 50, height: 50 }], appState: { viewBackgroundColor: '#fff3bf' } }]]) {
    const { board } = await L.api('/boards', { method: 'POST', body }); made.push(board.id); await sleep(1100);
    writes.length = 0;
    await L.openBoard(p, board.id); await sleep(6000);
    // look around: pan, zoom, select, open and close the boards dialog — still no edit
    await p.keyboard.down('Control'); await p.keyboard.press('='); await p.keyboard.up('Control'); await p.mouse.click(700, 650); await L.openDialog(p); await L.closeDialog(p); await sleep(3000);
    const after = (await L.api('/boards/' + board.id)).board;
    check('22 opening and looking at an ' + what + ' does not change it', after.rev === board.rev && after.updatedAt === board.updatedAt && writes.length === 0, 'rev ' + board.rev + ' -> ' + after.rev + (writes.length ? '; writes: ' + writes.join(' ; ') : ''));
    if (what.includes('settings')) check('22b its background colour is shown', (await p.evaluate(() => window.h.state.viewBackgroundColor)) === '#fff3bf');
  }
  // a second visit must not write either, and a real edit still saves
  writes.length = 0; await L.openBoard(p, made[0]); await sleep(4000);
  check('22c second visit writes nothing', writes.length === 0, writes.join(' ; '));
  await L.drawRect(p, 500, 500, 600, 600); await L.waitStatus(p, 'saved'); await sleep(1500);
  check('22d a real edit still saves', (await L.liveElements(made[0])).length === 4);
  // background colour change still saves after the fix
  await p.click('.main-menu-trigger'); await sleep(500); await p.click('.dropdown-menu .color-picker__button[title="#fffce8"]'); await sleep(500); await p.keyboard.press('Escape'); await sleep(2500);
  check('22e changing the background still saves', (await L.api('/boards/' + made[0])).appState.viewBackgroundColor === '#fffce8', JSON.stringify((await L.api('/boards/' + made[0])).appState));
} finally {
  for (const id of made) await L.api('/boards/' + id + '?permanent=true', { method: 'DELETE' });
  L.dump(); await b.close();
}
