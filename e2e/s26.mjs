// an EDIT link in a fresh browser, next to the owner's own tab: drawing, moving, deleting, text and pictures are saved and
// show live on the other side (both ways), the background colour saves, the visitor cannot rename, sees nothing of the
// owner's (boards, Share, library), leaving the page prompts only while something is unsaved, and the preview picture is stored
import * as L from './lib.mjs';
import fs from 'node:fs';
const { sleep, check } = L;
const b = await L.launch();
const libCount = (p) => p.evaluate(async () => (await window.h.app.library.getLatestLibrary()).length);
const at = (p, id, fx = 0.5, fy = 0.5) => p.evaluate((id, fx, fy) => { const e = window.h.elements.find(e => e.id === id); const s = window.h.state; return { x: (e.x + e.width * fx + s.scrollX) * s.zoom.value, y: (e.y + e.height * fy + s.scrollY) * s.zoom.value }; }, id, fx, fy);
try {
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'Draw together', elements: [{ id: 'seed-rect', type: 'rectangle', x: 100, y: 100, width: 200, height: 120, backgroundColor: '#ffc9c9' }] } });
  const share = await L.makeShare(board.id, 'edit'); const T = share.token;
  const libBefore = (await L.api('/library')).libraryItems.length;
  const o = await L.newPage(b, 'O'); await L.openBoard(o, board.id);
  const { page: e, reqs } = await L.visit(b, share.path, 'E', { legacyFiles: true });
  const prompts = []; e.on('dialog', async d => { prompts.push(d.type()); await d.accept().catch(() => {}); });
  await sleep(1500);

  // --- what the visitor sees
  const head = await e.$eval('.BoardHeader', h => h.innerText.replace(/\s+/g, ' ').trim());
  const ui = await e.evaluate(() => ({ viewMode: window.h.state.viewModeEnabled, toolbar: !!document.querySelector('.App-toolbar'), boardsBtn: !!document.querySelector('.BoardHeader__boards'), shareBtn: !!document.querySelector('.BoardHeader__share'),
    viewOnly: !!document.querySelector('[data-testid="board-view-only"]'), status: document.querySelector('[data-testid="board-save-status"]')?.dataset.status, nameTag: document.querySelector('.BoardHeader__name')?.tagName, library: !!document.querySelector('.sidebar-trigger') }));
  check('26a header: the name and the save icon ("saved"); tools and Library there; no Boards / Share buttons, no "View only"', head === 'Draw together' && ui.status === 'saved' && ui.toolbar && ui.library && !ui.viewMode && !ui.boardsBtn && !ui.shareBtn && !ui.viewOnly, head + ' ' + JSON.stringify(ui));
  await L.shot(e, 's26-edit-link');
  const items = await L.menuItems(e);
  check('26a2 main menu: no Boards…, Share…, New board (Open and Reset the canvas stay: they edit this board)', !items.some(i => /^(Boards…|Share…|New board)/.test(i)) && items.some(i => /^Open/.test(i)), items.join(' | '));
  await e.keyboard.press('Escape'); await sleep(200);
  const pal = await L.commandPalette(e, '');
  check('26a3 command palette: no Boards, New board, Share board', !pal.some(i => /^(Boards|New board|Share board)$/.test(i)) && pal.length > 10, pal.filter(i => /board|share/i.test(i)).join(' | ') || 'none of ' + pal.length);
  await e.keyboard.press('Escape'); await sleep(300);

  // --- cannot rename
  await e.click('.BoardHeader__name'); await sleep(400);
  check('26b clicking the name does not open a rename box', ui.nameTag !== 'BUTTON' && !(await e.$('.BoardHeader__input')));
  await e.keyboard.press('Escape');

  // --- draw: saved, and the owner's tab sees it
  await L.recordStatus(e);
  await L.drawRect(e, 500, 300, 650, 420);
  check('26c drawing: the save icon goes saving → saved', await L.waitStatus(e, 'saved', 8000) && (await L.statusLog(e)).includes('saving'), JSON.stringify(await L.statusLog(e)));
  const post = reqs.find(r => r.method === 'POST');
  // with the live socket open the save goes over it (same route on the server); over HTTP it must be the share route
  const offRoute = reqs.filter(r => r.method !== 'GET' && !r.path.startsWith('/api/shares/' + T + '/'));
  check('26c2 sent through the link: over the live socket, or as POST /api/shares/<token>/elements → 200; nothing to other routes', offRoute.length === 0 && (!post || (post.path === '/api/shares/' + T + '/elements' && post.status === 200)), post ? JSON.stringify({ ...post, path: post.path.replace(T, '<token>') }) : 'over the socket');
  check('26c3 the server has both shapes', (await L.liveElements(board.id)).length === 2);
  const seen = await L.waitFor(async () => (await L.sceneKey(o)) === (await L.serverKey(board.id)) && (await L.sceneElements(o)).length === 2, 8000);
  check('26c4 the owner\'s open tab shows it within a few seconds', !!seen);
  // --- the owner draws: the visitor sees it
  await o.bringToFront(); await L.drawRect(o, 800, 300, 900, 380, 'o'); await L.waitStatus(o, 'saved');
  await e.bringToFront();
  const seen2 = await L.waitFor(async () => (await L.sceneElements(e)).some(x => x.type === 'ellipse'), 8000);
  check('26d a shape the owner draws shows up for the visitor', !!seen2);
  // --- both at once, different shapes
  const mine = (await L.sceneElements(e)).find(x => x.type === 'rectangle' && x.id !== 'seed-rect').id;
  const y0 = (await L.sceneElements(e)).find(x => x.id === mine).y;
  const p1 = await at(e, mine, 0.02, 0.5);
  await e.mouse.move(p1.x, p1.y); await e.mouse.down(); await e.mouse.move(p1.x + 60, p1.y + 150, { steps: 6 }); await e.mouse.up();
  await L.api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ id: 'seed-rect', backgroundColor: '#b2f2bb' }] } });
  await L.waitStatus(e, 'saved'); await sleep(3500);
  const both = await L.liveElements(board.id);
  const moved = both.find(x => x.id === mine), seed = both.find(x => x.id === 'seed-rect');
  check('26e visitor moves one shape while the owner recolours another: both changes kept, on the server and in both tabs', moved.y > y0 + 100 && seed.backgroundColor === '#b2f2bb' && (await L.sceneKey(e)) === (await L.serverKey(board.id)) && !!(await L.waitFor(async () => (await L.sceneKey(o)) === (await L.serverKey(board.id)), 6000)), 'moved.y ' + y0 + ' -> ' + moved.y + ' seed ' + seed.backgroundColor);
  // --- text
  await e.keyboard.press('t'); await e.mouse.click(300, 600); await e.keyboard.type('from the visitor'); await e.keyboard.press('Escape'); await L.waitStatus(e, 'saved'); await sleep(300);
  check('26f text typed by the visitor is saved', (await L.liveElements(board.id)).some(x => x.type === 'text' && x.text === 'from the visitor'));
  // --- delete + undo
  const p2 = await at(e, mine, 0.02, 0.5); await e.mouse.click(p2.x, p2.y); await e.keyboard.press('Delete'); await L.waitStatus(e, 'saved'); await sleep(300);
  const afterDel = (await L.liveElements(board.id)).some(x => x.id === mine);
  await e.keyboard.down('Control'); await e.keyboard.press('z'); await e.keyboard.up('Control'); await sleep(300); await L.waitStatus(e, 'saved'); await sleep(300);
  check('26g delete is saved, and so is undoing it', !afterDel && (await L.liveElements(board.id)).some(x => x.id === mine));
  // --- picture, both directions
  await L.dropFile(e, 1000, 600, 'a.png', 'image/png', L.fileB64('test.png')); await sleep(1500); await L.waitStatus(e, 'saved', 10000); await sleep(500);
  const put = reqs.find(r => r.method === 'PUT' && r.path.includes('/files/'));
  const srvImg = await L.api('/boards/' + board.id);
  check('26h a dropped picture: PUT /api/shares/<token>/files/<id> accepted, element and file on the server', put && put.path.startsWith('/api/shares/' + T + '/files/') && [200, 201].includes(put.status) && srvImg.files.length === 1 && srvImg.elements.some(x => x.type === 'image' && x.status === 'saved'), JSON.stringify(put && { m: put.method, s: put.status }) + ' files ' + srvImg.files.length);
  check('26h2 the owner\'s tab loads the picture', !!(await L.waitFor(async () => (await L.imagesLoaded(o)).join() === 'true', 10000)), String(await L.imagesLoaded(o)));
  await L.addImage(board.id, 'owner-img', 100, 500);
  check('26h3 a picture the owner adds loads for the visitor', !!(await L.waitFor(async () => (await L.imagesLoaded(e)).join() === 'true,true', 10000)), String(await L.imagesLoaded(e)));
  check('26h4 …fetched through the link (GET /api/shares/<token>/files/owner-img → 200)', reqs.some(r => r.method === 'GET' && r.path === '/api/shares/' + T + '/files/owner-img' && r.status === 200));

  // --- background colour
  await e.click('.main-menu-trigger'); await sleep(500);
  await e.click('.dropdown-menu .color-picker__button[title="#fffce8"]'); await sleep(400); await e.keyboard.press('Escape'); await L.waitStatus(e, 'saved'); await sleep(500);
  const patch = reqs.find(r => r.method === 'PATCH');
  check('26i background colour: PATCH /api/shares/<token> → 200, stored', patch && patch.path === '/api/shares/' + T && patch.status === 200 && (await L.api('/boards/' + board.id)).appState.viewBackgroundColor === '#fffce8', JSON.stringify(patch && { m: patch.method, s: patch.status }));
  check('26i2 and the owner\'s tab takes it over', !!(await L.waitFor(async () => (await o.evaluate(() => window.h.state.viewBackgroundColor)) === '#fffce8', 8000)));

  // --- the file name in the export dialogs must not rename the board
  const patchesBefore = reqs.filter(r => r.method === 'PATCH').length;
  await e.keyboard.down('Control'); await e.keyboard.down('Shift'); await e.keyboard.press('E'); await e.keyboard.up('Shift'); await e.keyboard.up('Control'); await sleep(1200);
  const nameBox = await e.$('.ImageExportModal .TextInput');
  check('26j the export dialog offers the board name as file name (browsers without a save window: Firefox, Safari)', nameBox && (await e.$eval('.ImageExportModal .TextInput', i => i.value)) === 'Draw together', nameBox ? await e.$eval('.ImageExportModal .TextInput', i => i.value) : 'no field');
  if (nameBox) { await nameBox.click({ clickCount: 3 }); await e.keyboard.type('Hijacked name'); await e.keyboard.press('Tab'); await sleep(600); }
  await e.keyboard.press('Escape'); await sleep(3000);
  const nm = { server: (await L.api('/boards/' + board.id)).board.name, header: await e.$eval('.BoardHeader__name', h => h.textContent.trim()), title: await e.title(), appName: await e.evaluate(() => window.h.state.name),
    patchWithName: reqs.filter(r => r.method === 'PATCH').length - patchesBefore, status: await L.status(e), unsaved: null };
  check('26j2 typing another file name there renames nothing: server, header and tab title keep "Draw together"', nm.server === 'Draw together' && nm.header === 'Draw together' && /^Draw together/.test(nm.title), JSON.stringify(nm));
  check('26j3 and leaves nothing "unsaved" behind (icon says saved)', nm.status === 'saved', nm.status);
  await e.click('.main-menu-trigger'); await sleep(400); await L.clickButton(e, 'Save to...'); await sleep(800);
  const nameBox2 = await e.$('.ProjectName .TextInput');
  if (nameBox2) { await nameBox2.click({ clickCount: 3 }); await e.keyboard.type('Hijack two'); await e.keyboard.press('Tab'); await sleep(600); }
  await e.keyboard.press('Escape'); await e.keyboard.press('Escape'); await sleep(3000);
  const nm2 = { field: !!nameBox2, server: (await L.api('/boards/' + board.id)).board.name, header: await e.$eval('.BoardHeader__name', h => h.textContent.trim()), title: await e.title(), appName: await e.evaluate(() => window.h.state.name), status: await L.status(e) };
  check('26j3b the same for the file name under "Save to…"', nm2.field && nm2.server === 'Draw together' && nm2.header === 'Draw together' && /^Draw together/.test(nm2.title) && nm2.status === 'saved', JSON.stringify(nm2));
  await L.drawRect(e, 1100, 150, 1180, 220); await L.waitStatus(e, 'saved'); await sleep(3000);
  check('26j4 still so after the next edit (and the owner\'s header too)', (await L.api('/boards/' + board.id)).board.name === 'Draw together' && (await o.$eval('.BoardHeader__name', h => h.textContent.trim())) === 'Draw together', (await L.api('/boards/' + board.id)).board.name);
  // the owner renames: the visitor's header follows
  await L.api('/boards/' + board.id, { method: 'PATCH', body: { name: 'Draw together v2' } });
  check('26j5 a rename by the owner reaches the visitor\'s header', !!(await L.waitFor(async () => (await e.$eval('.BoardHeader__name', h => h.textContent.trim())) === 'Draw together v2', 8000)), await e.$eval('.BoardHeader__name', h => h.textContent.trim()));

  // --- library: the visitor's own, in their browser
  const seedPos = await at(e, 'seed-rect', 0.02, 0.5);
  await e.mouse.click(seedPos.x, seedPos.y); await sleep(300); await e.mouse.click(seedPos.x, seedPos.y, { button: 'right' }); await sleep(500);
  const addBtn = (await e.$$('xpath/.//ul[contains(@class,"context-menu")]//li[.//div[normalize-space()="Add to library"]]'))[0];
  if (addBtn) { await addBtn.click(); await sleep(2000); } await e.keyboard.press('Escape');
  const libReqs = reqs.filter(r => r.path.startsWith('/api/library'));
  check('26k "Add to library" keeps the item in the visitor\'s browser: no /api/library request, the owner\'s library unchanged', !!addBtn && (await libCount(e)) === 1 && libReqs.length === 0 && (await L.api('/library')).libraryItems.length === libBefore, 'visitor has ' + (await libCount(e)) + ', requests ' + libReqs.length + ', server ' + (await L.api('/library')).libraryItems.length + ' (was ' + libBefore + ')');
  if (!(await e.$('[data-testid="sidebar-close"]'))) await e.click('.sidebar-trigger'); await sleep(800); await L.shot(e, 's26-edit-link-library'); await e.click('[data-testid="sidebar-close"]'); await sleep(300);

  // --- preview picture
  const thumb = await L.waitFor(() => reqs.find(r => r.method === 'PUT' && r.path.startsWith('/api/shares/' + T + '/thumbnail') && r.status !== null), 25000, 500);
  const sum = (await L.api('/boards/' + board.id)).board;
  check('26l the preview picture is stored through the link (PUT /api/shares/<token>/thumbnail → 200)', thumb && thumb.status === 200 && sum.thumbnailRev !== null, JSON.stringify(thumb && { s: thumb.status, path: thumb.path.replace(T, '<token>') }) + ' thumbnailRev ' + sum.thumbnailRev + ' rev ' + sum.rev);

  // --- leaving the page
  await L.waitStatus(e, 'saved'); await sleep(800);
  await e.reload({ waitUntil: 'domcontentloaded' }); await L.shareReady(e); await sleep(800);
  check('26m reload with everything saved: no "Leave site?" prompt, the board is as the server has it', prompts.length === 0 && (await L.sceneKey(e)) === (await L.serverKey(board.id)), JSON.stringify(prompts));
  const n0 = (await L.liveElements(board.id)).length;
  await L.drawRect(e, 400, 700, 480, 780);
  const drawn = (await L.sceneElements(e)).length;
  await e.evaluate(() => location.reload()).catch(() => {}); await sleep(1500); await L.shareReady(e); await sleep(1500);
  // (with someone else on the board the save leaves within ~60 ms, so by the reload there is often nothing left to ask about)
  check('26m2 reload the instant after drawing: the shape is saved anyway (the browser may ask first)', drawn === n0 + 1 && (await L.liveElements(board.id)).length === n0 + 1, JSON.stringify(prompts) + ' drew ' + (drawn - n0) + '; shapes ' + n0 + ' -> ' + (await L.liveElements(board.id)).length);

  // --- what was sent and what the browser keeps
  const strangers = reqs.filter(r => !r.path.startsWith('/api/shares/' + T));
  check('26n every /api request went to /api/shares/<this token>… (nothing to /api/boards or /api/library)', strangers.length === 0, JSON.stringify(strangers.slice(0, 8)));
  const bad = reqs.filter(r => r.status !== null && r.status >= 400);
  check('26n2 none was refused', bad.length === 0, JSON.stringify(bad.map(r => r.method + ' ' + r.path.replace(T, '<token>') + ' ' + r.status)));
  const store = await e.evaluate(async () => ({ local: Object.entries(localStorage).map(([k, v]) => k + '=' + v).join('\n'), session: Object.entries(sessionStorage).map(([k, v]) => k + '=' + v).join('\n'), cookies: document.cookie, idb: (await indexedDB.databases?.() || []).map(d => d.name).join(','), keys: Object.keys(localStorage) }));
  check('26o the browser keeps no full token and no board id (localStorage, sessionStorage, cookies, IndexedDB names); "/" is not pointed at this board', ![store.local, store.session, store.cookies, store.idb].some(s => s.includes(T) || s.includes(board.id)) && !store.keys.includes('excalidraw-selfhost-last-board'), store.keys.join(', '));
  // the drawing must not be copied into plain Excalidraw's own browser storage either
  check('26o2 the shapes are not copied into the browser\'s own "excalidraw" storage', !/from the visitor/.test(store.local), store.keys.join(', '));

  // --- 1024 px
  await e.setViewport({ width: 1024, height: 768 }); await sleep(600);
  const g = await e.evaluate(() => { const r = (s) => { const x = document.querySelector(s)?.getBoundingClientRect(); return x ? { l: Math.round(x.left), r: Math.round(x.right) } : null; }; return { island: r('.BoardHeader__island'), tools: r('.App-toolbar'), lib: r('.sidebar-trigger'), vw: innerWidth }; });
  check('26p 1024 px: header between the toolbar and Library, nothing overlapping', !!g.island && !!g.tools && !!g.lib && g.island.l >= g.tools.r && g.island.r <= g.lib.l, JSON.stringify(g));
  await L.shot(e, 's26-edit-link-1024');
  await e.setViewport({ width: 1400, height: 900 });

  // --- empty shared board: the welcome screen has no Boards entry
  const eb = (await L.api('/boards', { method: 'POST', body: { name: 'Empty shared' } })).board;
  const es = await L.makeShare(eb.id, 'edit'); const vs = await L.makeShare(eb.id, 'view');
  const { page: w } = await L.visit(b, es.path, 'W'); await sleep(800);
  const ws = await w.evaluate(() => ({ items: [...document.querySelectorAll('.welcome-screen-menu-item')].map(x => x.textContent.trim()), heading: document.querySelector('.welcome-screen-center__heading')?.textContent.trim() }));
  check('26q empty board, edit link: welcome screen without "Boards", says it is shared and saved for everyone', !ws.items.some(i => /Boards/.test(i)) && /shared board/i.test(ws.heading || ''), JSON.stringify(ws));
  await L.shot(w, 's26-edit-link-welcome');
  const { page: w2 } = await L.visit(b, vs.path, 'W2'); await sleep(800);
  const ws2 = await w2.evaluate(() => ({ items: [...document.querySelectorAll('.welcome-screen-menu-item')].map(x => x.textContent.trim()), heading: document.querySelector('.welcome-screen-center__heading')?.textContent.trim(), hints: [...document.querySelectorAll('.welcome-screen-decor-hint')].map(x => x.textContent.trim()) }));
  check('26q2 empty board, view link: no "Boards", no "Open", no "Pick a tool" hint', !ws2.items.some(i => /Boards|Open/.test(i)) && !ws2.hints.some(h => /Pick a tool/i.test(h)), JSON.stringify(ws2));
  await L.shot(w2, 's26-view-link-welcome');
  await L.api('/boards/' + eb.id + '?permanent=true', { method: 'DELETE' });

  // --- the visitor may empty the board (that is what "can edit" means) — and the owner sees it
  await e.click('.main-menu-trigger'); await sleep(400); await L.clickButton(e, 'Reset the canvas'); await sleep(500);
  const [confirm] = await e.$$('xpath/.//button[normalize-space()="Confirm"]'); if (confirm) await confirm.click();
  await sleep(800); await L.waitStatus(e, 'saved'); await sleep(500);
  const srvEnd = await L.api('/boards/' + board.id);
  check('26r "Reset the canvas" by the visitor empties the board for everyone (and, as Reset always does, puts the background back to white); the name stays', srvEnd.elements.length === 0 && srvEnd.board.name === 'Draw together v2' && !!(await L.waitFor(async () => (await L.sceneElements(o)).length === 0, 8000)), srvEnd.elements.length + ' shapes left, name ' + srvEnd.board.name + ', bg ' + srvEnd.appState.viewBackgroundColor);
} finally { L.dump(); await b.close(); await L.removeMadeBoards(); }
