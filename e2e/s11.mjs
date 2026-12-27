
// closing/reloading right after an edit (inside the save debounce)
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
try {
  for (const mode of ['accept', 'dismiss']) {
    const { board } = await L.api('/boards', { method: 'POST', body: { name: 'unload ' + mode } });
    const p = await L.newPage(b, 'A'); await L.openBoard(p, board.id);
    const msgs = []; p.on('dialog', async d => { msgs.push(d.type()); mode === 'accept' ? await d.accept() : await d.dismiss(); });
    const posts = []; p.on('request', r => { if (r.method() === 'POST') posts.push(Date.now()); });
    await L.drawRect(p, 400, 300, 500, 400);
    const n = (await L.sceneElements(p)).length;
    await p.evaluate(() => location.reload()).catch(() => {});
    await sleep(3000);
    const api = await L.liveElements(board.id);
    console.log(mode, 'scene had', n, 'dialogs', msgs.join(','), 'posts', posts.length, 'server has', api.length, 'status', await L.status(p).catch(() => '?'));
    check('11g ' + mode + ': shape drawn just before reload is not lost', api.length === 1 || (mode === 'dismiss' && msgs.length > 0));
    await p.close();
  }
} finally { L.dump(); await b.close(); }
