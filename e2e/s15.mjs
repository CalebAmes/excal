
// text: typed in the app reaches the server; remote update while editing text in another shape
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
try {
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'text', elements: [{ id: 'box', type: 'rectangle', x: 600, y: 100, width: 100, height: 100 }] } });
  const p = await L.newPage(b, 'A'); await L.openBoard(p, board.id);
  await p.mouse.click(1250, 150); await p.keyboard.press('Escape');
  await p.keyboard.press('t'); await p.mouse.click(300, 400); await sleep(300);
  await p.keyboard.type('hello wor');
  // remote edit arrives while typing
  await L.api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ id: 'box', x: 800 }] } });
  await sleep(3000);
  await p.keyboard.type('ld');
  await p.keyboard.press('Escape'); await sleep(3000);
  const api = await L.liveElements(board.id);
  const t = api.find(e => e.type === 'text');
  check('15a typed text saved', t?.text === 'hello world', JSON.stringify(t && t.text));
  check('15b remote edit during typing applied and kept', api.find(e => e.id === 'box')?.x === 800 && (await L.sceneElements(p)).find(e => e.id === 'box')?.x === 800);
  // double-click text to edit, change
  await p.evaluate((id) => window.h.setState({ selectedElementIds: { [id]: true } }), t.id); await p.keyboard.press('Enter'); await sleep(500);
  await p.keyboard.down('Control'); await p.keyboard.press('a'); await p.keyboard.up('Control');
  await p.keyboard.type('changed'); await p.keyboard.press('Escape'); await sleep(3000);
  check('15c edited text saved', (await L.liveElements(board.id)).find(e => e.id === t.id)?.text === 'changed');
  // label inside the API box via API -> shows in tab
  await L.api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ type: 'text', containerId: 'box', text: 'label' }] } });
  await sleep(3500);
  const lbl = await p.evaluate(() => window.h.elements.filter(e => e.containerId === 'box' && !e.isDeleted).map(e => [e.text, Math.round(e.x), Math.round(e.y), e.width > 0]));
  check('15d API-added label appears in tab', lbl.length === 1 && lbl[0][0] === 'label', JSON.stringify(lbl));
  await sleep(3000);
  const apiL = (await L.liveElements(board.id)).filter(e => e.containerId === 'box');
  console.log('label on server after tab re-measured:', JSON.stringify(apiL.map(e => [e.text, e.x, e.y, e.width, e.height, e.version])));
} finally { L.dump(); await b.close(); }
