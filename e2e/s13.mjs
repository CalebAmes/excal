
// API-created elements that Excalidraw considers "invisible" while a tab is open
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
try {
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'invisible', elements: [{ type: 'rectangle', x: 0, y: 0, width: 100, height: 100 }] } });
  const p = await L.newPage(b, 'A'); await L.openBoard(p, board.id);
  // the API refuses empty text outright (Excalidraw would delete it on load)
  const bad = await L.api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ id: 'emptytext', type: 'text', x: 300, y: 300, text: '' }] } });
  check('13a API refuses to create empty text (400, says why)', bad?.error?.code === 'bad_request' && /text must not be empty/.test(bad.error.message), JSON.stringify(bad).slice(0, 160));
  const r = await L.api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [
    { id: 'sometext', type: 'text', x: 300, y: 300, text: 'first' },
    { id: 'zerorect', type: 'rectangle', x: 300, y: 300, width: 0, height: 0 },
    { id: 'normal', type: 'ellipse', x: 500, y: 300, width: 50, height: 50 } ] } });
  console.log('api results', JSON.stringify(r.results));
  await sleep(4000);
  console.log('tab has zerorect?', JSON.stringify(await p.evaluate(() => window.h.elements.filter(e => e.id === 'zerorect').map(e => [e.id, e.isDeleted, e.version]))));
  p.on('request', r => { if (r.method() === 'POST' && (r.postData() || '').includes('zerorect')) console.log('tab POST with zerorect:', r.postData().slice(0, 400)); });
  // trigger a save from the tab
  await L.drawRect(p, 600, 500, 700, 600);
  await sleep(4000);
  const d = await L.api('/boards/' + board.id);
  console.log('API live ids', d.elements.map(e => e.id + ':' + e.type).join(', '));
  check('13b tab did not delete the API-created zero-size rect (nor the others)', ['zerorect', 'sometext', 'normal'].every(id => d.elements.some(e => e.id === id)));
  // script then changes the text; emptying it is refused
  const r2 = await L.api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ id: 'sometext', text: 'filled later' }] } });
  console.log('fill result', JSON.stringify(r2).slice(0, 200));
  await sleep(4000);
  const sc = await p.evaluate(() => window.h.elements.filter(e => !e.isDeleted).map(e => e.id + ':' + e.type + (e.text !== undefined ? '=' + e.text : '')));
  console.log('tab scene', sc.join(', '));
  check('13c text changed through the API shows in the tab', sc.some(s => s.startsWith('sometext') && s.includes('filled later')));
  const bad2 = await L.api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ id: 'sometext', text: '   ' }] } });
  check('13c2 API refuses to blank a text', bad2?.error?.code === 'bad_request', JSON.stringify(bad2).slice(0, 160));
  // reload with existing invisible element on server and immediately edit
  await L.api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ id: 'zero2', type: 'rectangle', x: 10, y: 10, width: 0, height: 0 }] } });
  await p.reload({ waitUntil: 'domcontentloaded' }); await L.openBoard(p, board.id);
  await L.drawRect(p, 200, 500, 300, 600);
  await sleep(4000);
  const d2 = await L.api('/boards/' + board.id);
  check('13d reload + edit does not delete server element that Excalidraw drops on load', d2.elements.some(e => e.id === 'zero2'), d2.elements.map(e => e.id).join());
} finally { L.dump(); await b.close(); }
