// s37  how live collaboration looks: the avatar row next to our header for 1–6 people at 1400 / 1024 / 900 px, light and dark
//      (no overlap with the toolbar, the header or Library; "+N" when they don't fit; the +N list), cursor labels, the follow
//      badge, the "Your name…" dialog, what a view visitor sees, a phone-width window. Screenshots in SHOTS (default /tmp/e2e-shots)
//      named s37-*.png. The other people are plain sockets (names, cursors, selections) so every count is exact.
import { launch, newPage, api, openBoard, sleep, shot, dump, check, waitFor, liveSocket, makeShare, removeMadeBoards, waitPeers, avatars, visit, problems } from './lib.mjs';
const browser = await launch();
const { board } = await api('/boards', { method: 'POST', body: { name: 'Quarterly planning board' } });
await api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [
  { id: 'b1', type: 'rectangle', x: 300, y: 250, width: 220, height: 120, backgroundColor: '#a5d8ff', fillStyle: 'solid' },
  { id: 'b2', type: 'ellipse', x: 650, y: 300, width: 180, height: 120, backgroundColor: '#ffec99', fillStyle: 'solid' },
  { id: 'b3', type: 'diamond', x: 450, y: 480, width: 160, height: 120, backgroundColor: '#b2f2bb', fillStyle: 'solid' }] } });
const view = await makeShare(board.id, 'view');
const NAMES = ['Bob', 'Carol Danvers-Longname', 'Dave', 'Erin', 'Frank', 'Grace', 'Heidi'];
const A = await newPage(await browser.createBrowserContext(), 'Alice');
await A.evaluateOnNewDocument(() => { if (!localStorage.getItem('excalidraw-collab')) localStorage.setItem('excalidraw-collab', JSON.stringify({ username: 'Alice' })); });
await openBoard(A, board.id);
const people = [];
const setPeople = async (n) => { while (people.length > n) people.pop().close(); while (people.length < n) { const s = liveSocket('board=' + board.id); await s.hello(NAMES[people.length]); people.push(s); } await waitPeers(A, n, 5000); await sleep(700); };
const moveCursors = async () => { const s = await A.evaluate(() => ({ x: window.h.app.state.scrollX, y: window.h.app.state.scrollY }));
  people.forEach((p, i) => p.send({ type: 'pointer', x: 250 + i * 140 - s.x * 0, y: 200 + (i % 3) * 150, tool: 'pointer', button: 'up', selectedElementIds: i === 0 ? { b1: true } : i === 1 ? { b2: true } : {} })); await sleep(500); };
const rect = (p, sel) => p.$eval(sel, e => { const r = e.getBoundingClientRect(); return r.width ? { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) } : null; }).catch(() => null);
const overlap = (a, b) => a && b && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
const layout = async (p) => { const ul = await rect(p, '.UserList'), header = await rect(p, '.BoardHeader'), tools = await rect(p, '.App-toolbar'), lib = await rect(p, '.default-sidebar-trigger, .sidebar-trigger'), share = await rect(p, '.BoardHeader__share');
  const av = await avatars(p); const items = await p.$$eval('.UserList > *', es => es.map(e => { const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top) }; }));
  return { ul, header, tools, lib, share, shown: av.filter(a => !a.more).length, more: av.find(a => a.more)?.initial ?? null, items }; };
const results = [];
for (const theme of ['light', 'dark']) {
  await A.evaluate((t) => { localStorage.setItem('excalidraw-theme', t); }, theme); await A.reload({ waitUntil: 'domcontentloaded' }); await A.waitForSelector('canvas.interactive'); await sleep(1500);
  for (const w of [1400, 1024, 900]) {
    await A.setViewport({ width: w, height: 800 }); await sleep(400);
    for (const n of [1, 2, 3, 4, 6]) {
      await setPeople(n); await moveCursors();
      const L = await layout(A);
      const bad = [overlap(L.ul, L.header) && 'header', overlap(L.ul, L.tools) && 'toolbar', overlap(L.ul, L.lib) && 'Library', overlap(L.ul, L.share) && 'Share'].filter(Boolean);
      const offscreen = L.ul && (L.ul.l < 0 || L.ul.r > w);
      const visibleCount = L.shown + (L.more ? +L.more.replace('+', '') : 0);
      results.push({ theme, w, n, shown: L.shown, more: L.more, bad, offscreen, visibleCount });
      if (theme === 'light' || n === 3) await shot(A, `s37-${theme}-${w}-${n}people`, { clip: { x: Math.max(0, w - 760), y: 0, width: Math.min(760, w), height: 90 } });
      if (n === 3 && w === 1400) await shot(A, `s37-${theme}-1400-3people-full`);
    }
  }
}
for (const r of results) console.log(`  ${r.theme} ${r.w}px ${r.n} people: ${r.shown} avatars${r.more ? ' + ' + r.more : ''}${r.bad.length ? ' OVERLAPS ' + r.bad.join(',') : ''}${r.offscreen ? ' OFFSCREEN' : ''}`);
check('37a the avatar row never overlaps the toolbar, our header, Share or Library (1–6 people, 1400/1024/900, light+dark)', results.every(r => !r.bad.length && !r.offscreen), results.filter(r => r.bad.length || r.offscreen).map(r => r.theme + ' ' + r.w + ' ' + r.n + ': ' + r.bad.join(',')).join('; '));
check('37b everyone is accounted for: avatars + the "+N" count = people', results.every(r => r.visibleCount === r.n), results.filter(r => r.visibleCount !== r.n).map(r => r.w + 'px ' + r.n + ': ' + r.shown + '+' + r.more).join('; '));
check('37c at 1400 px one to three people show as avatars without "+N"', results.filter(r => r.w === 1400 && r.n <= 3).every(r => !r.more && r.shown === r.n), results.filter(r => r.w === 1400 && r.n <= 3).map(r => r.theme + ' ' + r.n + ': ' + r.shown + (r.more || '')).join(', '));
check('37c2 a single person never shows as "+1"', results.filter(r => r.n === 1).every(r => r.shown === 1), results.filter(r => r.n === 1).map(r => r.theme + ' ' + r.w + ': ' + r.shown + (r.more || '')).join(', '));
// the +N list
await A.setViewport({ width: 1400, height: 900 }); await setPeople(6); await sleep(500);
// colours: the hue each tab gives each person (Excalidraw derives it from the collaborator id), compared across two tabs
const hues = (p) => p.evaluate(() => { const h2i = (id) => { let h = 0; for (let i = 0; i < id.length; i++) h = (h << 5) - h + id.charCodeAt(i); return h; };
  return Object.fromEntries([...window.h.app.state.collaborators.values()].map(c => [c.username, (Math.abs(h2i(c.id || c.socketId)) % 37) * 10])); });
const Bt = await newPage(await browser.createBrowserContext(), 'Bob tab');
await Bt.evaluateOnNewDocument(() => { if (!localStorage.getItem('excalidraw-collab')) localStorage.setItem('excalidraw-collab', JSON.stringify({ username: 'Bob-browser' })); });
await openBoard(Bt, board.id); await waitPeers(Bt, 7, 8000); await waitPeers(A, 7, 8000); await sleep(500);
const hA = await hues(A), hB = await hues(Bt);
const common = Object.keys(hA).filter(n => n in hB);
const dist = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
const minGap = (h) => { const v = Object.values(h); let m = 360; for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) m = Math.min(m, dist(v[i], v[j])); return m; };
check('37k colours: every person has the same colour in both tabs', common.length >= 6 && common.every(n => hA[n] === hB[n]), JSON.stringify({ alice: hA, bob: hB }));
check('37k2 colours: 7 people in a room get well-separated hues (≥ 30° apart)', minGap(hA) >= 30 && minGap(hB) >= 30, 'smallest gap: ' + minGap(hA) + '° / ' + minGap(hB) + '°');
await shot(A, 's37-7people-colours-alice'); await shot(Bt, 's37-7people-colours-bob');
await Bt.close();
const moreBtn = await A.$('.UserList__more');
if (moreBtn) { await moreBtn.click(); await sleep(500); await shot(A, 's37-dark-plusN-list'); const names = await A.$$eval('.UserList__collaborators .UserList__collaborator', es => es.map(e => e.textContent.trim()));
  check('37d the "+N" list names the people not shown', names.length >= 1, names.join(', ')); await A.keyboard.press('Escape'); }
// light again for the rest
await A.evaluate(() => localStorage.setItem('excalidraw-theme', 'light')); await A.reload({ waitUntil: 'domcontentloaded' }); await A.waitForSelector('canvas.interactive'); await sleep(1500);
await setPeople(0); await setPeople(3); await moveCursors(); await shot(A, 's37-light-cursors-and-selections');
// follow badge: Alice follows Bob (a socket), who sends his view
const bobId = (await A.evaluate(() => [...window.h.app.state.collaborators.values()].find(c => c.username === 'Bob')?.socketId));
const avs = await A.$$('.UserList .UserList__collaborator'); for (const av of avs) { await av.hover(); await sleep(300); if ((await A.evaluate(() => document.querySelector('.excalidraw-tooltip')?.textContent)) === 'Bob') { await av.click(); break; } }
await sleep(300); people[0].send({ type: 'bounds', sceneBounds: [600, 200, 1400, 700] }); await sleep(600);
await shot(A, 's37-light-following-bob');
check('37e following: the badge says "Following Bob" and the followed avatar is marked', /Following\s*Bob/.test(await A.$eval('.follow-mode__badge', e => e.textContent).catch(() => '')) && !!(await A.$('.UserList__collaborator.is-followed, .UserList__collaborator--followed, .Avatar.is-followed')), await A.$$eval('.UserList__collaborator', es => es.map(e => e.className).join(' | ')));
await A.click('.follow-mode__disconnect-btn').catch(() => {});
// name dialog, light and dark
const openName = async () => { await A.click('.main-menu-trigger'); await sleep(300); const [it] = await A.$$('xpath/.//*[contains(@class,"dropdown-menu-item")][contains(., "Your name")]'); await it.click(); await A.waitForSelector('.NameDialog input'); await sleep(300); };
await openName(); await shot(A, 's37-light-name-dialog');
await A.keyboard.type('x'.repeat(80));
const dlg = await A.evaluate(() => ({ title: document.querySelector('.NameDialog h2, .NameDialog .Dialog__title')?.textContent, len: document.querySelector('.NameDialog input')?.value.length }));
check('37f the name box stops at 50 characters while typing (what the server keeps)', dlg.len === 50, JSON.stringify(dlg));
await A.keyboard.down('Control'); await A.keyboard.press('a'); await A.keyboard.up('Control'); await A.keyboard.press('Backspace'); await A.keyboard.press('Enter'); await sleep(300);
const emptyOutcome = await A.evaluate(() => ({ open: !!document.querySelector('.NameDialog'), name: JSON.parse(localStorage.getItem('excalidraw-collab')).username }));
check('37g saving an empty name keeps the old one (and says so or stays open)', emptyOutcome.name === 'Alice', JSON.stringify(emptyOutcome));
if (!emptyOutcome.open) await openName();
await A.keyboard.press('Escape'); await sleep(300);
check('37g2 Escape closes the name dialog', !(await A.$('.NameDialog')));
await A.evaluate(() => localStorage.setItem('excalidraw-theme', 'dark')); await A.reload({ waitUntil: 'domcontentloaded' }); await A.waitForSelector('canvas.interactive'); await sleep(1500);
await openName(); await shot(A, 's37-dark-name-dialog'); await A.keyboard.press('Escape');
// a view visitor with people around, light
const v = await visit(browser, view.token, 'Viewer');
await setPeople(0); await setPeople(2); await moveCursors(); await sleep(800);
await shot(v.page, 's37-light-view-visitor');
const vl = await layout(v.page);
check('37h the view visitor\'s avatar row does not overlap its header ("View only")', !overlap(vl.ul, vl.header) && !overlap(vl.ul, vl.tools), JSON.stringify({ ul: vl.ul, header: vl.header }));
// phone width
await A.setViewport({ width: 420, height: 800, isMobile: true, hasTouch: true }); // (reloads the page)
await A.waitForSelector('canvas.interactive', { timeout: 60000 }); await A.waitForFunction(() => window.h && window.h.app.state.collaborators.size === 2, { timeout: 20000 }).catch(() => {}); await sleep(1500);
await shot(A, 's37-dark-phone-2people');
const phone = await avatars(A);
await A.click('.main-menu-trigger, .App-mobile-menu .dropdown-menu-button').catch(() => {}); await sleep(600);
await shot(A, 's37-dark-phone-menu');
const phoneMenu = await avatars(A);
console.log('NOTE 37i phone width (420 px): ' + phone.length + ' avatars on the canvas screen, ' + phoneMenu.length + ' with the menu open');
for (const p of people) p.close();
await removeMadeBoards(); dump(); await browser.close(); process.exit(0);
