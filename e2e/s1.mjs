
// new board from the boards dialog, draw, save, reload
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
try {
  const p = await L.newPage(b, 'A');
  const first = await L.land(p, '/');
  check('1a "/" lands on a board', !!first, p.url());
  await L.openDialog(p);
  await L.shot(p, 's1-dialog');
  await Promise.all([p.waitForNavigation({ timeout: 30000 }), L.clickButton(p, 'New board')]);
  const url = p.url(); const id = L.boardIdOf(p);
  check('1b New board (dialog) navigates to a new /b/<id>', !!id && id !== first, url);
  await L.openBoard(p, id);
  check('1c new board is called Untitled, title shows it', (await p.$eval('.BoardHeader__name', e => e.textContent)) === 'Untitled' && (await p.title()).includes('Untitled'), await p.title());
  console.log('status initially', await L.status(p));
  await L.recordStatus(p);
  await L.drawRect(p, 400, 300, 600, 450);
  await L.waitFor(async () => (await L.statusLog(p)).length >= 3, 10000);
  const seen = await L.statusLog(p);
  check('1d status goes saved -> saving -> saved around a draw', seen.join() === 'saved,saving,saved', seen.join(','));
  await sleep(1000);
  const els = await L.liveElements(id);
  check('1e API has 1 rectangle', els.length === 1 && els[0].type === 'rectangle', JSON.stringify(els.map(e=>[e.type,e.x,e.y,e.width,e.height])));
  await p.reload({ waitUntil: 'domcontentloaded' });
  await L.openBoard(p, id); await sleep(1000);
  const sc = await L.sceneElements(p);
  check('1f reload shows rectangle', sc.length === 1 && sc[0].type === 'rectangle', JSON.stringify(sc));
  await L.shot(p, 's1-board');
  const list = await L.api('/boards');
  check('1g board listed with 1 shape', list.boards.find(x => x.id === id)?.elementCount === 1);
  await L.openDialog(p);
  const c = await L.cardOf(p, id);
  check('1h dialog shows the board as the open one', !!c && c.current && c.name === 'Untitled', JSON.stringify(c));
  console.log('BOARD', id);
} finally { L.dump(); await b.close(); }
