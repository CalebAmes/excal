
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const ver = async (p, id) => p.evaluate((id) => { const e = window.h.elements.find(e => e.id === id); return e && [e.x, e.y, e.version, e.versionNonce]; }, id);
try {
  for (let round = 0; round < (+process.env.ROUNDS || 3); round++) {
    const { board } = await L.api('/boards', { method: 'POST', body: { name: 'concurrent', elements: [
      { id: 'ell', type: 'ellipse', x: 700, y: 200, width: 100, height: 100 }, { id: 'dia', type: 'diamond', x: 900, y: 500, width: 100, height: 100 }] } });
    const id = board.id;
    const cA = await b.createBrowserContext(), cB = await b.createBrowserContext();
    const A = await L.newPage(cA, 'A'), B = await L.newPage(cB, 'B');
    const log = []; for (const [n, p] of [['A', A], ['B', B]]) p.on('request', r => { if (r.url().includes('/elements')) log.push(Date.now() % 100000 + ' ' + n + ' ' + r.method() + ' ' + r.url().split('/elements')[1] + ' ' + (r.postData() || '').replace(/"(?!id|x|y|version|isDeleted)[a-zA-Z]+":[^,}]*,?/g, '').slice(0, 200)); });
    for (const [n, p] of [['A', A], ['B', B]]) p.on('response', async r => { if (r.url().includes('/elements')) { try { log.push(Date.now() % 100000 + ' ' + n + ' <- ' + (await r.text()).replace(/"(?!id|x|y|version|rev|status)[a-zA-Z]+":[^,}\]]*,?/g, '').slice(0, 250)); } catch {} } });
    await L.openBoard(A, id); await L.openBoard(B, id);
    await A.evaluate(() => window.h.setState({ selectedElementIds: { ell: true } }));
    await B.evaluate(() => window.h.setState({ selectedElementIds: { dia: true } }));
    for (let i = 0; i < 5; i++) await Promise.all([A.keyboard.press('ArrowRight'), B.keyboard.press('ArrowDown')]);
    await sleep(7000);
    const api = await L.liveElements(id);
    const sd = api.find(e => e.id === 'dia'), se = api.find(e => e.id === 'ell');
    const res = { server: { ell: [se.x, se.version], dia: [sd.y, sd.version] }, A: { ell: await ver(A, 'ell'), dia: await ver(A, 'dia') }, B: { ell: await ver(B, 'ell'), dia: await ver(B, 'dia') }, statusA: await L.status(A), statusB: await L.status(B) };
    const ok = se.x === 705 && sd.y === 505;
    check('round ' + round + ' concurrent moves survive', ok, JSON.stringify(res));
    if (!ok) console.log(log.join('\n'));
    await cA.close(); await cB.close();
  }
} finally { L.dump(); await b.close(); }
