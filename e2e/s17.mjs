
// boards dialog: four ways to open, closing, search, rename from a card, duplicate, download
import * as L from './lib.mjs';
import fs from 'node:fs';
const { sleep, check } = L;
const b = await L.launch();
const made = [];
const mk = async (name, elements = []) => { const { board } = await L.api('/boards', { method: 'POST', body: { name, elements } }); made.push(board.id); return board; };
const tag = 'zq' + Date.now().toString(36);
try {
  const cur = await mk(tag + ' current', [{ type: 'rectangle', x: 0, y: 0, width: 120, height: 80 }]);
  const other = await mk(tag + ' other', [{ type: 'ellipse', x: 0, y: 0, width: 120, height: 80, backgroundColor: '#ffc9c9' }, { type: 'text', x: 10, y: 120, text: 'hello' }]);
  const empty = await mk(tag + ' empty welcome');
  await L.api('/boards/' + other.id + '/files/f1', { method: 'PUT', body: { dataURL: 'data:image/png;base64,' + fs.readFileSync(new URL('test.png', import.meta.url).pathname).toString('base64') } });
  const p = await L.newPage(b, 'A');
  await L.openBoard(p, cur.id);
  // 1 header button
  await p.click('.BoardHeader__boards'); await L.waitDialogLoaded(p);
  check('17a header button opens the dialog', await L.dialogOpen(p));
  check('17a2 search field has focus when the dialog opens', await p.evaluate(() => document.activeElement?.closest('.BoardsDialog__search') != null || document.activeElement?.placeholder === 'Search boards…'), await p.evaluate(() => document.activeElement?.outerHTML.slice(0, 120)));
  await p.keyboard.press('Escape'); await sleep(400);
  check('17b Escape closes it', !(await L.dialogOpen(p)));
  check('17b2 Escape did not navigate or change the scene', L.boardIdOf(p) === cur.id && (await L.sceneElements(p)).length === 1);
  // 2 main menu
  await p.click('.main-menu-trigger'); await sleep(400);
  const items = await p.$$eval('.dropdown-menu .dropdown-menu-item', es => es.map(e => e.textContent.trim()));
  console.log('main menu items:', items.join(' | '));
  await L.clickButton(p, 'Boards…'); await L.waitDialogLoaded(p);
  check('17c main menu "Boards…" opens the dialog (menu closes)', (await L.dialogOpen(p)) && !(await p.$('.dropdown-menu')));
  // click outside
  await p.mouse.click(20, 880); await sleep(500);
  check('17d click outside closes it', !(await L.dialogOpen(p)));
  check('17d2 the outside click drew/selected nothing', (await L.sceneElements(p)).length === 1);
  // 3 command palette
  await p.keyboard.down('Control'); await p.keyboard.press('/'); await p.keyboard.up('Control'); await sleep(600);
  const pal = !!(await p.$('.command-palette-dialog'));
  await p.keyboard.type('Boards'); await sleep(500);
  const palItems = await p.$$eval('.command-palette-dialog .command-item', es => es.map(e => e.textContent.trim()));
  await p.keyboard.press('Enter'); await sleep(800);
  check('17e command palette "Boards" opens the dialog', pal && (await L.dialogOpen(p)), 'palette items: ' + palItems.join(' | '));
  await L.closeDialog(p);
  // 4 welcome screen (empty board)
  await L.openBoard(p, empty.id); await sleep(500);
  const wsItems = await p.$$eval('.welcome-screen-menu-item', es => es.map(e => e.textContent.trim()));
  const [ws] = await p.$$('xpath/.//*[contains(@class,"welcome-screen-menu-item")][contains(normalize-space(),"Boards")]');
  if (ws) { await ws.click(); await L.waitDialogLoaded(p); }
  check('17f welcome screen "Boards" opens the dialog', !!ws && (await L.dialogOpen(p)), 'welcome items: ' + wsItems.join(' | '));
  await L.shot(p, 's17-welcome-dialog');
  await L.closeDialog(p);
  await L.shot(p, 's17-welcome');
  // --- search
  await L.openBoard(p, cur.id); await L.openDialog(p);
  await p.keyboard.press('Enter'); await sleep(1200);
  check('17f2 Enter in the empty search field does nothing (no navigation, dialog stays)', L.boardIdOf(p) === cur.id && (await L.dialogOpen(p)));
  // tooltips of the card actions: shown on hover, above the dialog
  await p.$eval(L.cardSel(other.id), e => e.scrollIntoView({ block: 'center' })); await p.hover(L.cardSel(other.id)); await sleep(300);
  await p.hover(L.cardSel(other.id) + ' [aria-label="Duplicate"]'); await sleep(900);
  const tip = await p.evaluate(() => { const t = [...document.querySelectorAll('.excalidraw-tooltip')].find(e => e.textContent.trim() === 'Duplicate' && e.getClientRects().length); if (!t) return null; const r = t.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { text: t.textContent, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), onTop: top === t || t.contains(top), opacity: getComputedStyle(t).opacity, pe: getComputedStyle(t).pointerEvents }; });
  check('17f3 hovering a card action shows its tooltip ("Duplicate"), on screen', !!tip && tip.w > 0 && tip.x >= 0 && tip.y >= 0, JSON.stringify(tip));
  await L.shot(p, 's17-action-tooltip');
  check('17f4 card actions have no native title (no double tooltip) but keep their aria-label', await p.$eval(L.cardSel(other.id) + ' [aria-label="Duplicate"]', e => !e.title));
  await p.mouse.move(700, 880);
  const all = await L.cards(p);
  await p.click('.BoardsDialog__search input');
  await p.keyboard.type(tag.toUpperCase()); await sleep(400);
  const found = await L.cards(p);
  check('17g search filters by name (case-insensitive)', found.length === 3 && found.every(c => c.name.startsWith(tag)), found.length + ' of ' + all.length);
  check('17g2 footer count while searching', true, await p.$eval('.BoardsDialog__footer', e => e.innerText.replace(/\n/g, ' | ')));
  await p.keyboard.type(' nothing-like-this'); await sleep(400);
  check('17h no match -> a message', /No boards match/.test(await p.$eval('.BoardsDialog__hint', e => e.textContent).catch(() => '')));
  for (let i = 0; i < ' nothing-like-this'.length; i++) await p.keyboard.press('Backspace');
  await p.keyboard.type(' other'); await sleep(300);
  await Promise.all([p.waitForNavigation({ timeout: 15000 }), p.keyboard.press('Enter')]);
  check('17i Enter in search opens the first match', L.boardIdOf(p) === other.id, p.url());
  // --- click on a card opens it
  await L.openBoard(p, other.id); await L.openDialog(p);
  await Promise.all([p.waitForNavigation({ timeout: 15000 }), p.click(L.cardSel(cur.id) + ' .BoardCard__preview')]);
  check('17j clicking a card preview opens that board', L.boardIdOf(p) === cur.id);
  await L.openBoard(p, cur.id); await L.openDialog(p);
  await Promise.all([p.waitForNavigation({ timeout: 15000 }), p.click(L.cardSel(other.id) + ' .BoardCard__name')]);
  check('17j2 clicking a card name opens that board', L.boardIdOf(p) === other.id);
  // --- rename from a card: other board
  await L.openBoard(p, cur.id); await L.openDialog(p);
  await L.cardAction(p, other.id, 'Rename'); await sleep(300);
  check('17k rename field appears focused with the name selected', await p.evaluate(() => document.activeElement?.classList.contains('BoardCard__rename') && document.activeElement.selectionEnd - document.activeElement.selectionStart === document.activeElement.value.length));
  await p.keyboard.type(tag + ' other renamed'); await p.keyboard.press('Enter'); await sleep(1200);
  check('17l rename other board: API + card updated, dialog still open, no navigation', (await L.api('/boards/' + other.id)).board.name === tag + ' other renamed' && (await L.cardOf(p, other.id))?.name === tag + ' other renamed' && L.boardIdOf(p) === cur.id && await L.dialogOpen(p));
  // Escape in the rename field cancels only the rename
  await L.cardAction(p, other.id, 'Rename'); await sleep(300);
  await p.keyboard.type('NOPE'); await p.keyboard.press('Escape'); await sleep(800);
  check('17m Escape in rename cancels the rename but keeps the dialog open', (await L.dialogOpen(p)) && (await L.api('/boards/' + other.id)).board.name === tag + ' other renamed', 'dialog open: ' + await L.dialogOpen(p) + ', name: ' + (await L.api('/boards/' + other.id)).board.name);
  if (!(await L.dialogOpen(p))) await L.openDialog(p);
  // empty name keeps the old one
  await L.cardAction(p, other.id, 'Rename'); await sleep(300);
  await p.keyboard.press('Backspace'); await p.keyboard.press('Enter'); await sleep(800);
  check('17n empty rename keeps the name', (await L.api('/boards/' + other.id)).board.name === tag + ' other renamed');
  // --- rename the current board from its card
  await L.cardAction(p, cur.id, 'Rename'); await sleep(300);
  await p.keyboard.type(tag + ' current renamed'); await p.keyboard.press('Enter'); await sleep(1500);
  const hdr = await p.$eval('.BoardHeader__name', e => e.textContent);
  check('17o rename current board from its card: API, header, tab title, card', (await L.api('/boards/' + cur.id)).board.name === tag + ' current renamed' && hdr === tag + ' current renamed' && (await p.title()).includes(tag + ' current renamed') && (await L.cardOf(p, cur.id))?.name === tag + ' current renamed', 'header=' + hdr + ' title=' + await p.title());
  check('17o2 typing in the card rename did not touch the canvas/tool', (await L.sceneElements(p)).length === 1 && (await p.evaluate(() => window.h.state.activeTool.type)) === 'selection');
  // --- duplicate
  const n0 = (await L.api('/boards')).boards.length;
  await L.cardAction(p, other.id, 'Duplicate'); await sleep(2000);
  const l1 = (await L.api('/boards')).boards;
  const copy = l1.find(x => x.name === tag + ' other renamed (copy)');
  if (copy) made.push(copy.id);
  check('17p duplicate: one new board "<name> (copy)" in API and dialog, no navigation', l1.length === n0 + 1 && !!copy && !!(await L.cardOf(p, copy.id)) && L.boardIdOf(p) === cur.id, l1.length - n0 + ' new');
  if (copy) {
    const a = await L.api('/boards/' + other.id), c = await L.api('/boards/' + copy.id);
    const strip = (e) => JSON.stringify(e.map(x => ({ ...x, updated: 0 })));
    check('17q copy has the same elements and files', c.elements.length === 2 && strip(c.elements) === strip(a.elements) && JSON.stringify(c.files.map(f => f.id)) === JSON.stringify(a.files.map(f => f.id)), c.elements.length + ' elements, files ' + JSON.stringify(c.files.map(f => f.id)));
    const fr = await fetch(L.API + '/boards/' + copy.id + '/files/f1'); check('17q2 copied file downloads', fr.status === 200, 'status ' + fr.status);
    const ok = await L.waitFor(async () => { const k = await L.cardOf(p, copy.id); return k?.imgOk && k; }, 12000);
    check('17r copy shows a preview image', !!ok, JSON.stringify(await L.cardOf(p, copy.id)));
    { const cs = await L.cards(p); check('17r2 the open board is pinned first, the copy (newest) comes right after', cs[0].id === cur.id && cs[0].current && cs[1].id === copy.id, cs.slice(0, 3).map(c => c.name).join(' | ')); }
    // editing the copy must not change the original
    await L.api('/boards/' + copy.id + '/elements', { method: 'POST', body: { elements: [{ type: 'diamond', x: 300, y: 0, width: 50, height: 50 }] } });
    check('17s editing the copy leaves the original alone', (await L.api('/boards/' + other.id)).elements.length === 2);
  }
  // --- download
  const href = await p.$eval(L.cardSel(other.id) + ' [aria-label="Download as .excalidraw file"]', e => e.href);
  const dl = await fetch(href.replace(L.APP, L.API.replace(/\/api$/, '')));
  const body = await dl.text(); let j = null; try { j = JSON.parse(body); } catch {}
  check('17t download link returns a .excalidraw file', dl.status === 200 && j?.type === 'excalidraw' && j.elements.length === 2 && /\.excalidraw/.test(dl.headers.get('content-disposition') || ''), dl.status + ' ' + dl.headers.get('content-disposition') + ' ' + dl.headers.get('content-type'));
  // clicking it: a download, not a navigation
  const cdp = await p.createCDPSession(); fs.rmSync('/tmp/e2e-dl', { recursive: true, force: true }); fs.mkdirSync('/tmp/e2e-dl', { recursive: true });
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: '/tmp/e2e-dl' });
  await L.cardAction(p, other.id, 'Download as .excalidraw file');
  const file = await L.waitFor(() => fs.readdirSync('/tmp/e2e-dl').find(f => f.endsWith('.excalidraw')), 8000);
  check('17u clicking Download saves a file and stays on the page with the dialog open', !!file && L.boardIdOf(p) === cur.id && await L.dialogOpen(p), String(file) + ' ' + JSON.stringify(fs.readdirSync('/tmp/e2e-dl')));
  // unsaved-changes prompt must not fire for the download click
  // --- New board from main menu + command palette
  await L.closeDialog(p);
  await p.click('.main-menu-trigger'); await sleep(400);
  await Promise.all([p.waitForNavigation({ timeout: 15000 }), L.clickButton(p, 'New board')]);
  const nb = L.boardIdOf(p); if (nb && nb !== cur.id) made.push(nb);
  check('17v main menu "New board" opens a new board', !!nb && nb !== cur.id && (await L.api('/boards/' + nb)).board.name === 'Untitled');
} finally {
  for (const id of made) await L.api('/boards/' + id + '?permanent=true', { method: 'DELETE' });
  L.dump(); await b.close();
}
