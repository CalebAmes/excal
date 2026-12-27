// a VIEW link in a fresh browser (nothing shared with the owner's): the board shows, the owner's changes arrive by themselves,
// there are no tools, nothing the visitor does changes the board, and the page never sends anything: only GETs to /api/shares/<token>…
import * as L from './lib.mjs';
import fs from 'node:fs';
const { sleep, check } = L;
const b = await L.launch();
try {
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'Looking only', elements: [
    { type: 'rectangle', x: 100, y: 100, width: 200, height: 120, backgroundColor: '#ffc9c9' }, { type: 'text', x: 120, y: 140, text: 'hello visitor' }] } });
  const secret = (await L.api('/boards', { method: 'POST', body: { name: 'Private-zebra-board' } })).board;
  await L.addImage(board.id);
  const share = await L.makeShare(board.id, 'view');
  const T = share.token;
  const rev0 = (await L.api('/boards/' + board.id)).board.rev;
  const { page: v, reqs } = await L.visit(b, share.path, 'V', { legacyFiles: true });
  const dialogs = []; v.on('dialog', async d => { dialogs.push(d.type() + ': ' + d.message()); await d.accept().catch(() => {}); });
  await sleep(2500);

  // --- what the visitor sees
  const head = await v.$eval('.BoardHeader', e => e.innerText.replace(/\s+/g, ' ').trim());
  check('25a header: the board name and "View only"', /Looking only/.test(head) && /View only/.test(head) && !!(await v.$('[data-testid="board-view-only"]')), head);
  check('25a2 tab title is the board name', (await v.title()) === 'Looking only | excal', await v.title());
  check('25a3 the three shapes are there, the picture loaded', (await L.sceneKey(v)) === (await L.serverKey(board.id)) && (await L.imagesLoaded(v)).join() === 'true', await L.sceneKey(v) + ' images ' + (await L.imagesLoaded(v)));
  const ui = await v.evaluate(() => ({ viewMode: window.h.state.viewModeEnabled, toolbar: !!document.querySelector('.App-toolbar'), tools: document.querySelectorAll('[data-testid^="toolbar-"]').length,
    boardsBtn: !!document.querySelector('.BoardHeader__boards'), shareBtn: !!document.querySelector('.BoardHeader__share'), saveIcon: !!document.querySelector('[data-testid="board-save-status"]'),
    library: !!document.querySelector('.sidebar-trigger'), undo: !!document.querySelector('[data-testid="button-undo"]'), nameIsButton: document.querySelector('.BoardHeader__name')?.tagName }));
  check('25b no tools, no undo, no library, no Boards / Share buttons, no save icon; the name is not a button', ui.viewMode === true && !ui.toolbar && ui.tools === 0 && !ui.boardsBtn && !ui.shareBtn && !ui.saveIcon && !ui.library && !ui.undo && ui.nameIsButton !== 'BUTTON', JSON.stringify(ui));
  await L.shot(v, 's25-view-link');
  const items = await L.menuItems(v);
  check('25b2 main menu: no Boards…, Share…, New board, Open, Reset the canvas', !items.some(i => /^(Boards…|Share…|New board|Open|Reset the canvas)/.test(i)), items.join(' | '));
  await L.shot(v, 's25-view-link-menu');
  await v.keyboard.press('Escape'); await sleep(300);

  // --- the owner's changes arrive
  const t0 = Date.now();
  const add = await L.api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: [{ type: 'ellipse', x: 100, y: 300, width: 90, height: 60 }] } });
  const got = await L.waitFor(async () => (await L.sceneElements(v)).some(e => e.id === add.results[0].id), 8000);
  check('25c a shape the owner adds shows up within a few seconds', !!got, (Date.now() - t0) + ' ms');
  await L.api('/boards/' + board.id, { method: 'PATCH', body: { name: 'Looking only (renamed)', appState: { viewBackgroundColor: '#fffce8' } } });
  const got2 = await L.waitFor(async () => /renamed/.test(await v.$eval('.BoardHeader', e => e.innerText)) && (await v.evaluate(() => window.h.state.viewBackgroundColor)) === '#fffce8', 8000);
  check('25c2 so do a new name (header and tab title) and a new background colour', !!got2 && /renamed/.test(await v.title()), await v.title());
  await L.api('/boards/' + board.id + '/elements/' + add.results[0].id, { method: 'DELETE' });
  const got3 = await L.waitFor(async () => !(await L.sceneElements(v)).some(e => e.id === add.results[0].id), 8000);
  check('25c3 and a deletion', !!got3);
  const img2 = await L.addImage(board.id, 'second' + Date.now(), 600, 300);
  const got4 = await L.waitFor(async () => (await L.imagesLoaded(v)).join() === 'true,true', 10000);
  check('25c4 a picture added later loads too (through the link)', !!got4, String(await L.imagesLoaded(v)));

  // --- trying to change things. After each attempt: the tab still shows what the server has.
  const rev1 = (await L.api('/boards/' + board.id)).board.rev;
  const same = async () => (await L.sceneKey(v)) === (await L.serverKey(board.id));
  const changedLocally = [];
  const attempt = async (name, fn) => { try { await fn(); } catch (e) { console.log('   attempt "' + name + '" threw: ' + String(e.message).slice(0, 120)); } await sleep(350);
    if (!(await same())) { changedLocally.push(name); console.log('   ! "' + name + '" changed what the visitor\'s tab shows: ' + JSON.stringify((await L.sceneElements(v)).map(e => e.type)));
      await v.reload({ waitUntil: 'domcontentloaded' }); await L.shareReady(v); await sleep(800); } };
  const mod = async (key, m = 'Control') => { await v.keyboard.down(m); await v.keyboard.press(key); await v.keyboard.up(m); };
  await attempt('draw a rectangle (R, drag)', () => L.drawRect(v, 700, 500, 800, 600));
  await attempt('tool by number (2, drag)', async () => { await v.keyboard.press('2'); await v.mouse.move(700, 500); await v.mouse.down(); await v.mouse.move(820, 620, { steps: 5 }); await v.mouse.up(); });
  await attempt('text tool (T, click, type)', async () => { await v.keyboard.press('t'); await v.mouse.click(800, 200); await v.keyboard.type('hi'); await v.keyboard.press('Escape'); });
  await attempt('double-click the empty canvas and type', async () => { await v.mouse.click(900, 600, { clickCount: 2 }); await v.keyboard.type('typed'); await v.keyboard.press('Escape'); });
  await attempt('double-click the text and type', async () => { const t = await v.evaluate(() => { const e = window.h.elements.find(e => e.type === 'text'); const s = window.h.state; return { x: (e.x + e.width / 2 + s.scrollX) * s.zoom.value, y: (e.y + e.height / 2 + s.scrollY) * s.zoom.value }; }); await v.mouse.click(t.x, t.y, { clickCount: 2 }); await v.keyboard.type('XX'); await v.keyboard.press('Escape'); });
  await attempt('drag a shape', async () => { const t = await v.evaluate(() => { const e = window.h.elements.find(e => e.type === 'rectangle'); const s = window.h.state; return { x: (e.x + 5 + s.scrollX) * s.zoom.value, y: (e.y + e.height / 2 + s.scrollY) * s.zoom.value }; }); await v.mouse.move(t.x, t.y); await v.mouse.down(); await v.mouse.move(t.x + 150, t.y + 80, { steps: 6 }); await v.mouse.up(); });
  await attempt('select all + Delete', async () => { await mod('a'); await v.keyboard.press('Delete'); });
  await attempt('select all + Backspace', async () => { await mod('a'); await v.keyboard.press('Backspace'); });
  await attempt('select all + arrow keys', async () => { await mod('a'); await v.keyboard.press('ArrowRight'); await v.keyboard.press('ArrowDown'); });
  await attempt('select all + duplicate (Ctrl+D)', async () => { await mod('a'); await mod('d'); });
  await attempt('cut (Ctrl+X)', async () => { await mod('a'); await mod('x'); });
  await attempt('paste text (Ctrl+V)', () => L.pasteText(v, 'pasted by the visitor'));
  await attempt('paste shapes (Ctrl+V with Excalidraw clipboard data)', () => L.pasteText(v, JSON.stringify({ type: 'excalidraw/clipboard', elements: [{ id: 'pasted1', type: 'rectangle', x: 0, y: 0, width: 50, height: 50, version: 1, versionNonce: 1, isDeleted: false, strokeColor: '#000', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1, strokeStyle: 'solid', roughness: 1, opacity: 100, angle: 0, seed: 1, groupIds: [], frameId: null, roundness: null, boundElements: null, updated: 1, link: null, locked: false, index: 'a5' }], files: {} })));
  await attempt('undo / redo', async () => { await mod('z'); await mod('y'); });
  await attempt('view mode off (Alt+R)', async () => { await mod('r', 'Alt'); await L.drawRect(v, 700, 500, 800, 600); });
  check('25d Alt+R does not leave view mode', (await v.evaluate(() => window.h.state.viewModeEnabled)) === true && !(await v.$('.App-toolbar')));
  await attempt('zen mode (Alt+Z) then draw', async () => { await mod('z', 'Alt'); await L.drawRect(v, 700, 500, 800, 600); await mod('z', 'Alt'); });
  await attempt('drop a picture', () => L.dropFile(v, 700, 500, 'a.png', 'image/png', L.fileB64('test.png')));
  await attempt('drop an .excalidraw file', async () => { await L.dropFile(v, 700, 500, 'export.excalidraw', 'application/json', L.fileB64('export.excalidraw')); await sleep(1200); });
  await attempt('drop a library file', async () => { await L.dropFile(v, 700, 500, 'x.excalidrawlib', 'application/json', Buffer.from(JSON.stringify({ type: 'excalidrawlib', version: 2, source: 'x', libraryItems: [{ id: 'l1', status: 'unpublished', created: 1, elements: [{ id: 'le1', type: 'rectangle', x: 0, y: 0, width: 50, height: 50, version: 1, versionNonce: 1, isDeleted: false }] }] })).toString('base64')); await sleep(800); await v.keyboard.press('Escape'); });
  await attempt('Open (Ctrl+O) with a file', async () => { const fc = v.waitForFileChooser({ timeout: 2500 }).catch(() => null); await mod('o'); const chooser = await fc; if (chooser) { await chooser.accept([new URL('export.excalidraw', import.meta.url).pathname]); await sleep(1200); } else console.log('   (Ctrl+O opened no file chooser)'); });
  // context menu
  await v.mouse.click(700, 600, { button: 'right' }); await sleep(400);
  const ctxItems = await v.$$eval('.context-menu .context-menu-item, .context-menu li', es => es.map(e => e.textContent.trim()).filter(Boolean));
  check('25e right-click menu offers nothing that changes the board (no Paste, Delete, Select all … Wrap)', !ctxItems.some(i => /^(Paste|Cut|Delete|Duplicate|Group|Send|Bring|Flip|Lock|Add to library|Wrap)/i.test(i)), ctxItems.join(' | ') || '(no menu)');
  await v.keyboard.press('Escape');
  const tr = await v.evaluate(() => { const e = window.h.elements.find(e => e.type === 'rectangle'); const s = window.h.state; return { x: (e.x + 5 + s.scrollX) * s.zoom.value, y: (e.y + e.height / 2 + s.scrollY) * s.zoom.value }; });
  await v.mouse.click(tr.x, tr.y, { button: 'right' }); await sleep(400);
  const ctxItems2 = await v.$$eval('.context-menu .context-menu-item, .context-menu li', es => es.map(e => e.textContent.trim()).filter(Boolean));
  check('25e2 nor on a shape', !ctxItems2.some(i => /^(Paste|Cut|Delete|Duplicate|Group|Send|Bring|Flip|Lock|Add to library|Wrap)/i.test(i)), ctxItems2.join(' | ') || '(no menu)');
  await v.keyboard.press('Escape'); await sleep(200);
  // command palette: everything it offers
  const all = await L.commandPalette(v, '');
  console.log('   command palette offers: ' + all.join(' | '));
  check('25f command palette: no Boards / New board / Share board, nothing that edits (Reset the canvas, Open, Delete, Paste, Undo …)', !all.some(i => /^(Boards|New board|Share board|Reset the canvas|Open|Delete|Paste|Cut|Undo|Redo|Duplicate|Select all|Rectangle|Text|Add to library|Canvas background)/i.test(i)), all.filter(i => /^(Boards|New board|Share board|Reset the canvas|Open|Delete|Paste|Cut|Undo|Redo|Duplicate|Select all|Rectangle|Text|Add to library|Canvas background)/i.test(i)).join(' | ') || 'ok');
  await v.keyboard.press('Escape'); await sleep(300);
  for (const cmd of ['Reset the canvas', 'Select all', 'Delete', 'Rectangle', 'Canvas background']) {
    await attempt('command palette: ' + cmd, async () => { const found = await L.commandPalette(v, cmd); if (found.length && found[0].toLowerCase().startsWith(cmd.toLowerCase())) { await v.keyboard.press('Enter'); await sleep(500);
      const confirm = await v.$$('xpath/.//button[normalize-space()="Confirm"]'); if (confirm[0]) await confirm[0].click(); await sleep(300); if (cmd === 'Select all') await v.keyboard.press('Delete'); if (cmd === 'Rectangle') { await v.mouse.move(700, 500); await v.mouse.down(); await v.mouse.move(800, 600, { steps: 4 }); await v.mouse.up(); } }
      await v.keyboard.press('Escape'); await v.keyboard.press('Escape'); });
  }
  console.log('   attempts that changed the visitor\'s own view (never the server): ' + (changedLocally.join(', ') || 'none'));
  check('25g nothing the visitor tried changed even their own view of the board', changedLocally.length === 0, changedLocally.join(', '));
  await sleep(3500);
  const after = await L.api('/boards/' + board.id);
  check('25h the board on the server is untouched (same rev, same shapes, same name, same background)', after.board.rev === rev1 && after.board.name === 'Looking only (renamed)' && after.appState.viewBackgroundColor === '#fffce8' && after.elements.length === 4, 'rev ' + rev1 + ' -> ' + after.board.rev + ', ' + after.elements.length + ' shapes');

  // --- looking around still works: zoom, pan, and where you were is remembered (in this browser)
  await v.mouse.move(700, 450); await v.keyboard.down('Control'); await v.mouse.wheel({ deltaY: -300 }); await v.keyboard.up('Control'); await sleep(300);
  await v.mouse.wheel({ deltaY: 120 }); await sleep(900);
  const z = await v.evaluate(() => ({ zoom: window.h.state.zoom.value, scrollY: window.h.state.scrollY }));
  check('25i zooming and scrolling work', z.zoom > 1, JSON.stringify(z));
  await v.reload({ waitUntil: 'domcontentloaded' }); await L.shareReady(v); await sleep(800);
  const z2 = await v.evaluate(() => ({ zoom: window.h.state.zoom.value, scrollY: window.h.state.scrollY }));
  check('25i2 and the view is where it was after a reload', Math.abs(z2.zoom - z.zoom) < 0.01 && Math.abs(z2.scrollY - z.scrollY) < 2, JSON.stringify(z2));
  check('25i3 leaving the page never asks "Leave site?"', !dialogs.some(d => /beforeunload/.test(d)), dialogs.join(' | '));

  // --- export still works
  const dl = await L.downloadsOf(v);
  await v.keyboard.down('Control'); await v.keyboard.down('Shift'); await v.keyboard.press('E'); await v.keyboard.up('Shift'); await v.keyboard.up('Control'); await sleep(1500);
  const exp = await v.evaluate(() => ({ dialog: !!document.querySelector('.ImageExportDialog, .ImageExportModal'), preview: !!document.querySelector('.ImageExportModal__preview__canvas canvas, .ImageExportModal__preview canvas, .ImageExportModal__preview__canvas img'), name: document.querySelector('.ImageExportModal input[type="text"], .ImageExportModal .TextInput')?.value ?? null }));
  await L.shot(v, 's25-view-link-export');
  const [png] = await v.$$('xpath/.//button[contains(normalize-space(),"PNG")]'); if (png) await png.click();
  const file = await L.downloaded(dl, '.png');
  check('25j Export image: the dialog shows a preview and PNG downloads a file', exp.dialog && exp.preview && !!file && fs.statSync(dl + '/' + file).size > 1000, JSON.stringify(exp) + ' file ' + file);
  await v.keyboard.press('Escape'); await sleep(300);
  await L.menuItems(v); await L.clickButton(v, 'Save to...'); await sleep(800);
  const disk = await v.$('.Modal button[aria-label="Save to file"]'); if (disk) await disk.click();
  const file2 = await L.downloaded(dl, '.excalidraw');
  let saved = null; try { saved = JSON.parse(fs.readFileSync(dl + '/' + file2, 'utf8')); } catch {}
  check('25j2 Save to… → Save to file downloads the board as a file (4 shapes, both pictures inside)', !!saved && saved.elements.filter(e => !e.isDeleted).length === 4 && Object.keys(saved.files || {}).length === 2, file2 + ' ' + (saved ? saved.elements.length + ' shapes, ' + Object.keys(saved.files || {}).length + ' files' : ''));
  const leaks = saved ? JSON.stringify(saved).includes(T) || JSON.stringify(saved).includes(board.id) : false;
  check('25j3 the downloaded file holds neither the link\'s token nor the board id', !leaks);
  await v.keyboard.press('Escape'); await v.keyboard.press('Escape'); await sleep(300);

  // --- what the page sent, all along
  const w = L.writes(reqs);
  check('25k not one request that writes (POST/PUT/PATCH/DELETE) left the page', w.length === 0, JSON.stringify(w));
  const strangers = reqs.filter(r => !r.path.startsWith('/api/shares/' + T));
  check('25k2 every /api request went to /api/shares/<this token>… — none to /api/boards, /api/library or anything else', strangers.length === 0, JSON.stringify(strangers.slice(0, 8)));
  const kinds = [...new Set(reqs.map(r => r.method + ' ' + r.path.replace(T, '<token>').replace(/since=\d+/, 'since=N').replace(/files\/[^/?]+/, 'files/<id>') + ' ' + r.status))];
  console.log('   requests seen: ' + kinds.join(' | '));
  check('25k3 and all of them were answered 200', reqs.every(r => r.status === 200 || r.status === null), kinds.join(' | '));
  const store = await v.evaluate(async () => ({ local: Object.entries(localStorage).map(([k, v]) => k + '=' + v).join('\n'), session: Object.entries(sessionStorage).map(([k, v]) => k + '=' + v).join('\n'), cookies: document.cookie,
    idb: (await indexedDB.databases?.() || []).map(d => d.name).join(','), keys: Object.keys(localStorage) }));
  check('25l the browser keeps no copy of the full token (localStorage, sessionStorage, cookies, IndexedDB names) nor any board id', ![store.local, store.session, store.cookies, store.idb].some(s => s.includes(T) || s.includes(board.id) || s.includes(secret.id)), store.keys.join(', '));
  check('25l2 …and does not remember it as "the board to open at /"', !store.keys.includes('excalidraw-selfhost-last-board'), store.keys.join(', '));
  const html = await v.content();
  check('25m nothing on the page names the board id or another board', !html.includes(board.id) && !html.includes('Private-zebra-board'));

  // --- the owner looking at their own view link in their own browser: nothing of the visitor's view sticks to their boards
  const own = await L.newPage(b, 'own'); await L.openBoard(own, board.id); await sleep(600);
  const lastBefore = await own.evaluate(() => localStorage.getItem('excalidraw-selfhost-last-board'));
  await own.goto(L.APP + share.path, { waitUntil: 'domcontentloaded' }); await L.shareReady(own); await sleep(1200);
  const asVisitor = { viewOnly: !!(await own.$('[data-testid="board-view-only"]')), boards: !!(await own.$('.BoardHeader__boards')), last: await own.evaluate(() => localStorage.getItem('excalidraw-selfhost-last-board')) };
  await L.openBoard(own, board.id); await sleep(600);
  const asOwner = await own.evaluate(() => ({ viewMode: window.h.state.viewModeEnabled, toolbar: !!document.querySelector('.App-toolbar'), boards: !!document.querySelector('.BoardHeader__boards'), share: !!document.querySelector('.BoardHeader__share') }));
  check('25m2 the owner opening their own view link (same browser) sees the visitor\'s view; back on /b/<id> everything is as before (tools, Boards, Share; "/" still points at their board)', asVisitor.viewOnly && !asVisitor.boards && asVisitor.last === lastBefore && lastBefore === board.id && !asOwner.viewMode && asOwner.toolbar && asOwner.boards && asOwner.share, JSON.stringify({ asVisitor, asOwner }));
  await own.close();

  // --- phone width: no header there, so is there any sign this is view-only?
  const { page: ph } = await L.visit(b, share.path, 'phone', { viewport: { width: 420, height: 800 } }); await sleep(1500);
  const phone = await ph.evaluate(() => ({ viewMode: window.h.state.viewModeEnabled, header: !!document.querySelector('.BoardHeader')?.clientWidth, tools: document.querySelectorAll('[data-testid^="toolbar-"]').length, text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 200), title: document.title }));
  check('25n phone width: still view mode, no tools', phone.viewMode === true && phone.tools === 0, JSON.stringify(phone));
  console.log('   (phone width shows ' + (phone.header ? 'the header' : 'no header: the board name is only in the tab title, and nothing says "View only"') + ')');
  await L.shot(ph, 's25-view-link-phone');
  await L.api('/boards/' + secret.id + '?permanent=true', { method: 'DELETE' });
} finally { L.dump(); await b.close(); await L.removeMadeBoards(); }
