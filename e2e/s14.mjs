
// regression: edit a shape this tab created, after it was saved
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
try {
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'move own' } });
  const p = await L.newPage(b, 'A'); await L.openBoard(p, board.id);
  await L.drawRect(p, 400, 300, 600, 450);
  await sleep(3000);
  console.log('API after draw', JSON.stringify((await L.liveElements(board.id)).map(e => [e.x, e.y, e.version])));
  await p.mouse.move(400, 370); await p.mouse.down(); await p.mouse.move(500, 400, { steps: 8 }); await p.mouse.move(600, 500, { steps: 8 }); await p.mouse.up();
  await sleep(4000);
  const sc = await L.sceneElements(p); const api = await L.liveElements(board.id);
  check('14a drag of own saved shape reaches server', api[0].x === sc[0].x && api[0].y === sc[0].y, 'scene ' + JSON.stringify(sc.map(e => [e.x, e.y, e.version])) + ' api ' + JSON.stringify(api.map(e => [e.x, e.y, e.version])) + ' status ' + await L.status(p));
  // arrow keys on the (still selected) shape
  await p.evaluate(() => window.h.setState({ selectedElementIds: { [window.h.elements[0].id]: true } }));
  for (let i = 0; i < 3; i++) await p.keyboard.press('ArrowRight');
  await sleep(4000);
  const sc2 = await L.sceneElements(p); const api2 = await L.liveElements(board.id);
  check('14b arrow-key move of own saved shape reaches server', api2[0].x === sc2[0].x, 'scene ' + JSON.stringify(sc2.map(e => [e.x, e.y, e.version])) + ' api ' + JSON.stringify(api2.map(e => [e.x, e.y, e.version])) + ' status ' + await L.status(p));
  // second round of drag after arrow
  await p.mouse.move(sc2[0].x + 1, sc2[0].y + 40); await p.mouse.down(); await p.mouse.move(sc2[0].x - 50, sc2[0].y, { steps: 8 }); await p.mouse.up();
  await sleep(4000);
  const sc3 = await L.sceneElements(p); const api3 = await L.liveElements(board.id);
  check('14c drag after arrow reaches server', api3[0].x === sc3[0].x && api3[0].y === sc3[0].y, 'scene ' + JSON.stringify(sc3.map(e => [e.x, e.y, e.version])) + ' api ' + JSON.stringify(api3.map(e => [e.x, e.y, e.version])));
  await p.reload({ waitUntil: 'domcontentloaded' }); await L.openBoard(p, board.id);
  console.log('after reload', JSON.stringify((await L.sceneElements(p)).map(e => [e.x, e.y])));
} finally { L.dump(); await b.close(); }
