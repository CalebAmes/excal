// share links, the owner's side: Share button, the dialog (make a view and an edit link, copy, turn off with the inline
// question, Cancel), "Share" <-> "Shared", the badge on the card in the boards dialog, main menu and command palette,
// Escape / click outside / focus, a dozen links, 1024 and 900 px, dark theme, a second tab, a board in the trash
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
// where the keyboard focus is: inside the Share dialog or not, and on what
const focusOf = (p) => p.evaluate(() => { const a = document.activeElement; return { inDialog: !!a?.closest('.ShareLinksDialog'), what: a === document.body ? 'body' : a?.getAttribute('aria-label') || (a?.tagName === 'INPUT' ? 'address' : (a?.textContent || '').trim().slice(0, 30) || a?.className || a?.tagName) }; });
// Escape; if the dialog is still there (it should not be), a click outside, so the script can go on
const closeShare = async (p) => { await p.keyboard.press('Escape'); await sleep(400); if (await L.shareDialogOpen(p)) { await p.mouse.click(20, 880); await sleep(400); return false; } return true; };
const theme = async (p, which) => { await p.click('.main-menu-trigger'); await sleep(400); await p.click('.dropdown-menu .RadioGroup__choice[title^="' + which + ' mode"]'); await sleep(400); await p.keyboard.press('Escape'); await sleep(300); };
try {
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'Share me', elements: [{ type: 'rectangle', x: 100, y: 100, width: 200, height: 120, backgroundColor: '#ffc9c9' }] } });
  const other = (await L.api('/boards', { method: 'POST', body: { name: 'Not shared' } })).board;
  await b.defaultBrowserContext().overridePermissions(L.APP, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
  const p = await L.newPage(b, 'O'); const reqs = L.recordApi(p);
  await L.openBoard(p, board.id); await sleep(1500);

  // --- the button
  let btn = await L.shareButton(p);
  check('24a header has a Share button saying "Share", not marked shared', btn && btn.label === 'Share' && btn.shared === 'false', JSON.stringify(btn));
  await p.hover('.BoardHeader__share'); await sleep(900);
  const tip = await p.evaluate(() => document.querySelector('.excalidraw-tooltip')?.textContent || '');
  check('24a2 tooltip on the button', /share/i.test(tip), tip);
  await L.shot(p, 's24-header-not-shared', { clip: { x: 900, y: 0, width: 500, height: 90 } });

  // --- the dialog, empty
  await p.click('.BoardHeader__share'); await L.waitShareLoaded(p);
  const text0 = await p.$eval(L.SHARE, e => e.innerText);
  check('24b dialog: title, explanation, both buttons, "No links yet"', /Share this board/.test(text0) && /without a password/.test(text0) && /New view link/.test(text0) && /New edit link/.test(text0) && /No links yet/.test(text0), text0.replace(/\n+/g, ' | '));
  const focus0 = await focusOf(p);
  check('24b2 focus moved into the dialog', focus0.inDialog, JSON.stringify(focus0));
  check('24b3 …but not onto "New edit link" (Enter or Space right after opening would hand out edit rights)', focus0.what !== 'New edit link', 'focus on: ' + focus0.what);
  await L.shot(p, 's24-dialog-empty');

  // --- view link
  await L.clickButton(p, 'New view link'); await p.waitForSelector('.ShareLinks__row'); await sleep(500);
  let rows = await L.shareRows(p);
  const viewUrl = rows[0]?.url || '';
  check('24c one row, "Can view", address ' + L.APP + '/s/<43 characters>', rows.length === 1 && rows[0].access === 'view' && rows[0].label === 'Can view' && viewUrl.startsWith(L.APP + '/s/') && TOKEN.test(viewUrl.split('/s/')[1]), JSON.stringify(rows));
  btn = await L.shareButton(p);
  check('24c2 button now says "Shared"', btn.label === 'Shared' && btn.shared === 'true', JSON.stringify(btn));
  check('24c3 the address field cannot be typed in', await p.$eval('.ShareLinks__row input', e => e.readOnly));
  // --- edit link
  await L.clickButton(p, 'New edit link'); await p.waitForFunction(() => document.querySelectorAll('.ShareLinks__row').length === 2); await sleep(300);
  rows = await L.shareRows(p);
  const editRow = rows.find(r => r.access === 'edit'); const editUrl = editRow?.url || '';
  check('24d second row "Can edit" with its own address', rows.length === 2 && editRow && editRow.label === 'Can edit' && editUrl !== viewUrl && TOKEN.test(editUrl.split('/s/')[1] || ''), JSON.stringify(rows));
  const srv = await L.listShares(board.id);
  check('24d2 the server lists the same two links', srv.length === 2 && srv.map(s => L.APP + s.path).sort().join() === [viewUrl, editUrl].sort().join(), JSON.stringify(srv.map(s => s.access)));
  check('24d3 board summary: shareCount 2', (await L.api('/boards/' + board.id)).board.shareCount === 2);
  const hv = await fetch(L.API + '/shares/' + viewUrl.split('/s/')[1]).then(r => r.json());
  const he = await fetch(L.API + '/shares/' + editUrl.split('/s/')[1]).then(r => r.json());
  check('24d4 the addresses shown really are a view and an edit link to this board', hv.share?.access === 'view' && he.share?.access === 'edit' && hv.board?.name === 'Share me', JSON.stringify([hv.share, he.share, hv.board?.name]));
  await L.shot(p, 's24-dialog-links');

  // --- copy
  const viewIdx = rows.findIndex(r => r.access === 'view');
  const copyBtns = await p.$$('.ShareLinks__row [aria-label="Copy link"]');
  await copyBtns[viewIdx].click(); await sleep(400);
  const clip = await p.evaluate(() => navigator.clipboard.readText()).catch(e => 'ERR ' + e.message);
  check('24e Copy link puts the address on the clipboard', clip === viewUrl, clip);
  const copied = await p.$$eval('.ShareLinks__row [aria-label="Copy link"]', (bs, i) => bs[i].className, viewIdx);
  check('24e2 the button shows it worked (success state)', /status-success/.test(copied), copied);
  const sel = await p.evaluate(() => { const a = document.activeElement; return a?.tagName === 'INPUT' ? a.value.slice(a.selectionStart, a.selectionEnd) : null; });
  check('24e3 and the address is left selected', sel === viewUrl, String(sel));
  await p.click('.ShareLinks__row[data-access="edit"] input'); await sleep(200);
  const sel2 = await p.evaluate(() => { const a = document.activeElement; return a?.tagName === 'INPUT' ? a.value.slice(a.selectionStart, a.selectionEnd) : null; });
  check('24e4 clicking an address selects all of it', sel2 === editUrl, String(sel2));

  // --- turn off: Cancel keeps, Turn off removes
  await p.click('.ShareLinks__row[data-access="edit"] [aria-label="Turn off this link"]'); await sleep(300);
  rows = await L.shareRows(p);
  const q = await p.$eval('.ShareLinks__confirm', e => e.innerText).catch(() => '');
  check('24f the trash button asks first, in the row', rows.find(r => r.access === 'edit')?.confirming && /Turn this link off for good\?/.test(q) && /Turn off/.test(q) && /Cancel/.test(q), q.replace(/\n+/g, ' | '));
  await L.shot(p, 's24-dialog-confirm');
  const fAsk = await focusOf(p);
  check('24f1 the keyboard focus stays in the dialog when the question appears', fAsk.inDialog, 'focus on: ' + fAsk.what);
  await p.keyboard.press('r'); await sleep(200);
  const tool = await p.evaluate(() => window.h.state.activeTool.type);
  check('24f1b a key typed now does not reach the editor behind the dialog ("r" must not pick the rectangle tool)', tool === 'selection', 'active tool: ' + tool);
  await p.evaluate(() => window.h.setActiveTool?.({ type: 'selection' }) ?? window.h.app.setActiveTool({ type: 'selection' }));
  await L.clickButton(p, 'Cancel'); await sleep(400);
  rows = await L.shareRows(p);
  check('24f2 Cancel keeps the link', rows.length === 2 && !rows.some(r => r.confirming) && (await L.listShares(board.id)).length === 2, JSON.stringify(rows));
  const fCancel = await focusOf(p);
  check('24f2b focus still in the dialog after Cancel', fCancel.inDialog, 'focus on: ' + fCancel.what);
  // Escape while the question shows: must not turn the link off
  await p.click('.ShareLinks__row[data-access="edit"] [aria-label="Turn off this link"]'); await sleep(300);
  await p.keyboard.press('Escape'); await sleep(500);
  const afterEsc = { dialog: await L.shareDialogOpen(p), asking: (await L.shareRows(p).catch(() => [])).some(r => r.confirming), links: (await L.listShares(board.id)).length };
  check('24f3 Escape while it asks: nothing is turned off', afterEsc.links === 2, JSON.stringify(afterEsc));
  check('24f3b …and Escape does something: takes the question back, or closes the dialog', !afterEsc.dialog || !afterEsc.asking, JSON.stringify(afterEsc));
  if (!afterEsc.dialog) await L.openShare(p);
  rows = await L.shareRows(p);
  if (!rows.find(r => r.access === 'edit')?.confirming) { await p.click('.ShareLinks__row[data-access="edit"] [aria-label="Turn off this link"]'); await sleep(300); }
  await L.clickButton(p, 'Turn off'); await p.waitForFunction(() => document.querySelectorAll('.ShareLinks__row').length === 1); await sleep(300);
  rows = await L.shareRows(p);
  const fOff = await focusOf(p);
  check('24g0 focus still in the dialog after Turn off', fOff.inDialog, 'focus on: ' + fOff.what);
  const deadEdit = await fetch(L.API + '/shares/' + editUrl.split('/s/')[1]);
  check('24g Turn off removes the row and the link stops working (404)', rows.length === 1 && rows[0].access === 'view' && deadEdit.status === 404, JSON.stringify(rows) + ' ' + deadEdit.status);
  btn = await L.shareButton(p);
  check('24g2 one link left: still "Shared"', btn.label === 'Shared', JSON.stringify(btn));
  await p.click('.ShareLinks__row [aria-label="Turn off this link"]'); await sleep(300); await L.clickButton(p, 'Turn off');
  await p.waitForFunction(() => !document.querySelector('.ShareLinks__row')); await sleep(400);
  btn = await L.shareButton(p);
  const text1 = await p.$eval(L.SHARE, e => e.innerText);
  check('24h last link off: "No links yet" again and the button is back to "Share"', /No links yet/.test(text1) && btn.label === 'Share' && btn.shared === 'false', JSON.stringify(btn));
  check('24h2 shareCount 0', (await L.api('/boards/' + board.id)).board.shareCount === 0);

  // --- keys pressed in the dialog must not drive the editor behind it: with the shape selected, Delete / arrows / Ctrl+D
  await L.openShare(p); await p.mouse.click(20, 880); await sleep(300);
  await p.keyboard.down('Control'); await p.keyboard.press('a'); await p.keyboard.up('Control'); await sleep(200);
  const xBefore = (await L.sceneElements(p))[0].x;
  await L.openShare(p);
  const selected = await p.evaluate(() => Object.keys(window.h.state.selectedElementIds).length);
  const keysTry = async () => { await p.keyboard.press('Delete'); await p.keyboard.press('Backspace'); await p.keyboard.press('ArrowRight'); await p.keyboard.down('Control'); await p.keyboard.press('d'); await p.keyboard.up('Control'); await sleep(300); };
  await keysTry();                                   // focus where the dialog puts it
  await p.keyboard.press('Tab'); await keysTry();    // focus on "New view link"
  await sleep(1500);
  const el = await L.sceneElements(p), srvEl = await L.liveElements(board.id);
  check('24h3 Delete, Backspace, arrow keys, Ctrl+D in the open dialog leave the selected shape behind it alone (and make no link)', selected === 1 && el.length === 1 && el[0].x === xBefore && srvEl.length === 1 && (await L.listShares(board.id)).length === 0, 'selected ' + selected + ', shapes in tab ' + el.length + ', on server ' + srvEl.length + ', x ' + xBefore + ' -> ' + el[0]?.x + ', links ' + (await L.listShares(board.id)).length);
  // --- closing: Escape, click outside; focus afterwards; the scene untouched
  check('24i Escape closes the dialog (right after turning the last link off)', await closeShare(p));
  await L.openShare(p);
  check('24i1 Escape closes a freshly opened dialog', await closeShare(p));
  const focus1 = await p.evaluate(() => { const a = document.activeElement; return a === document.body ? 'body' : (a?.className || a?.tagName); });
  check('24i2 focus is somewhere useful afterwards (not lost on the page body)', focus1 !== 'body', String(focus1));
  await L.openShare(p); await p.mouse.click(20, 880); await sleep(500);
  check('24i3 a click outside closes it', !(await L.shareDialogOpen(p)));
  check('24i4 none of this drew or changed anything', (await L.sceneElements(p)).length === 1 && (await L.liveElements(board.id)).length === 1);
  // keyboard only: Tab to a button, Enter
  await L.openShare(p);
  for (let i = 0; i < 6; i++) { if (await p.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'New view link')) break; await p.keyboard.press('Tab'); await sleep(80); }
  const onView = await p.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  await p.keyboard.press('Enter'); await sleep(800);
  rows = await L.shareRows(p);
  check('24j keyboard: Tab reaches "New view link", Enter makes one', onView === 'New view link' && rows.length === 1 && rows[0].access === 'view', onView + ' ' + JSON.stringify(rows));
  const order = [];
  for (let i = 0; i < 8; i++) { await p.keyboard.press('Tab'); await sleep(60); order.push(await p.evaluate(() => { const a = document.activeElement; return !a?.closest('.ShareLinksDialog') ? 'OUTSIDE:' + (a?.className || a?.tagName) : a.getAttribute('aria-label') || (a.tagName === 'INPUT' ? 'address' : a.className.split(' ')[0]); })); }
  check('24j2 Tab stays inside the dialog and reaches address, Copy link, Turn off', !order.some(o => o.startsWith('OUTSIDE')) && ['address', 'Copy link', 'Turn off this link'].every(w => order.includes(w)), order.join(' > '));
  // keyboard only, turning off: Enter on the trash button, then Tab must find Turn off / Cancel
  for (let i = 0; i < 8; i++) { if ((await focusOf(p)).what === 'Turn off this link') break; await p.keyboard.press('Tab'); await sleep(60); }
  await p.keyboard.press('Enter'); await sleep(300);
  const seq = [await focusOf(p)]; for (let i = 0; i < 3; i++) { await p.keyboard.press('Tab'); await sleep(60); seq.push(await focusOf(p)); }
  check('24j3 keyboard: Enter on the trash button, then Turn off / Cancel are the next stops (focus does not leave the dialog)', seq.every(f => f.inDialog) && seq.some(f => f.what === 'Cancel') && seq.some(f => f.what === 'Turn off'), seq.map(f => (f.inDialog ? '' : 'OUTSIDE:') + f.what).join(' > '));
  const [cancel] = await p.$$('xpath/.//button[normalize-space()="Cancel"]'); if (cancel) await cancel.click(); await sleep(200);
  await closeShare(p);

  // --- main menu and command palette
  const items = await L.menuItems(p);
  check('24k main menu has "Share…"', items.includes('Share…'), items.join(' | '));
  await L.clickButton(p, 'Share…'); await L.waitShareLoaded(p);
  check('24k2 it opens the dialog (and the menu closes)', (await L.shareDialogOpen(p)) && !(await p.$('.dropdown-menu')));
  await closeShare(p);
  const pal = await L.commandPalette(p, 'Share');
  await p.keyboard.press('Enter'); await sleep(800);
  check('24l command palette "Share board" opens the dialog', pal[0] === 'Share board' && (await L.shareDialogOpen(p)), 'palette: ' + pal.join(' | '));
  const pal2ok = !pal.some(x => /shareable link|live collab/i.test(x));
  check('24l2 no upstream "Shareable link" / "Live collaboration" entries next to it', pal2ok, pal.join(' | '));
  await closeShare(p);

  // --- the boards dialog marks shared boards
  await L.openDialog(p);
  const badge = await p.evaluate((a, o) => ({ shared: document.querySelector('.BoardCard[data-board-id="' + a + '"] .BoardCard__shared')?.textContent ?? null, other: document.querySelector('.BoardCard[data-board-id="' + o + '"] .BoardCard__shared')?.textContent ?? null,
    title: document.querySelector('.BoardCard[data-board-id="' + a + '"] .BoardCard__shared')?.getAttribute('title') ?? document.querySelector('.BoardCard[data-board-id="' + a + '"] .BoardCard__shared')?.getAttribute('aria-label') ?? null }), board.id, other.id);
  check('24m the shared board\'s card has a "shared" mark, the other board\'s has none', badge.shared !== null && badge.other === null, JSON.stringify(badge));
  await p.$eval(L.cardSel(board.id), e => e.scrollIntoView({ block: 'center' })); await sleep(300);
  await L.shot(p, 's24-boards-dialog-shared-card');
  await L.closeDialog(p);

  // --- reload: the state comes from the server
  await p.reload({ waitUntil: 'domcontentloaded' }); await L.editorReady(p); await sleep(800);
  btn = await L.shareButton(p);
  check('24n after a reload the button still says "Shared"', btn.label === 'Shared', JSON.stringify(btn));
  await L.shot(p, 's24-header-shared', { clip: { x: 900, y: 0, width: 500, height: 90 } });

  // --- a dozen links
  for (let i = 0; i < 11; i++) await L.makeShare(board.id, i % 3 ? 'view' : 'edit');
  await L.openShare(p); await sleep(500);
  rows = await L.shareRows(p);
  const geo = await p.evaluate(() => { const list = document.querySelector('.ShareLinks__list');
    const scroller = [list, ...(function* (e) { while ((e = e.parentElement)) yield e; })(list)].find(e => e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(e).overflowY));
    const box = (scroller || document.querySelector('.ShareLinksDialog .Island')).getBoundingClientRect();
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), vh: innerHeight, scroller: scroller ? scroller.className.split(' ')[0] : null }; });
  check('24o twelve links: the dialog stays inside the window and its content scrolls', rows.length === 12 && geo.top >= 0 && geo.bottom <= geo.vh && !!geo.scroller, JSON.stringify(geo));
  console.log('   (what scrolls: ' + (geo.scroller === 'ShareLinks__list' ? 'the list only — title and "New … link" buttons stay put' : 'the whole dialog (' + geo.scroller + ') — title and "New … link" buttons scroll away') + ')');
  await L.shot(p, 's24-dialog-12-links');
  await p.$$eval('.ShareLinks__row', rs => rs[rs.length - 1].scrollIntoView({ block: 'end' })); await sleep(300);
  const last = await p.$$eval('.ShareLinks__row', rs => { const r = rs[rs.length - 1].getBoundingClientRect(); return { top: r.top, bottom: r.bottom, vh: innerHeight }; });
  check('24o2 the last row can be scrolled into view', last.top >= 0 && last.bottom <= last.vh, JSON.stringify(last));
  const newVisible = await p.evaluate(() => { const r = document.querySelector('.ShareLinksDialog [aria-label="New view link"]').getBoundingClientRect(); const e = document.elementFromPoint(r.left + 5, r.top + 5); return r.top >= 0 && !!e?.closest('[aria-label="New view link"]'); });
  console.log('   (with the list scrolled to its end the "New … link" buttons are ' + (newVisible ? 'still visible' : 'scrolled away') + ')');
  await L.shot(p, 's24-dialog-12-links-end');
  // turning off one in the middle removes exactly that one
  const victim = rows[5].url; await p.$$eval('.ShareLinks__row', rs => rs[5].scrollIntoView({ block: 'center' })); await sleep(200);
  await (await p.$$('.ShareLinks__row [aria-label="Turn off this link"]'))[5].click(); await sleep(300); await L.clickButton(p, 'Turn off');
  await p.waitForFunction(() => document.querySelectorAll('.ShareLinks__row').length === 11); await sleep(300);
  rows = await L.shareRows(p);
  check('24o3 turning off the 6th of 12 removes exactly that one', !rows.some(r => r.url === victim) && (await fetch(L.API + '/shares/' + victim.split('/s/')[1])).status === 404 && (await L.listShares(board.id)).length === 11);
  await closeShare(p);

  // --- narrower windows, dark theme
  for (const w of [1024, 900]) {
    await p.setViewport({ width: w, height: 768 }); await sleep(600);
    const g = await p.evaluate(() => { const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), w: Math.round(b.width) }; };
      return { share: r('.BoardHeader__share'), island: r('.BoardHeader__island'), tools: r('.App-toolbar'), lib: r('.sidebar-trigger'), vw: innerWidth, label: getComputedStyle(document.querySelector('.BoardHeader__share-label')).display }; });
    // below 920 px the Share button leaves the header (no room); "Share…" stays in the main menu and the command palette
    const hasBtn = !!g.share && g.share.w > 0;
    const overlap = g.tools && g.island && Math.min(g.island.l, hasBtn ? g.share.l : g.island.l) < g.tools.r && g.tools.b > g.island.t && g.tools.t < g.island.b;
    check('24p ' + w + ' px: ' + (w >= 920 ? 'Share button on screen, ' : 'no Share button in the header (it is in the menu), ') + 'header clear of the toolbar, Library button fully on screen', hasBtn === (w >= 920) && (!hasBtn || g.share.r <= g.vw) && !overlap && g.lib && g.lib.r <= g.vw, JSON.stringify(g));
    await L.shot(p, 's24-header-' + w);
    if (hasBtn) await L.openShare(p); else { await p.click('.main-menu-trigger'); await sleep(400); await L.clickButton(p, 'Share…'); await L.waitShareLoaded(p); }
    await sleep(400);
    const d = await p.evaluate(() => { const is = document.querySelector('.ShareLinksDialog .Modal__content').getBoundingClientRect(); const rows = [...document.querySelectorAll('.ShareLinks__row')].slice(0, 3).map(r => { const i = r.querySelector('input').getBoundingClientRect(), c = r.querySelector('[aria-label="Copy link"]').getBoundingClientRect(), t = r.querySelector('.ShareLinks__revoke').getBoundingClientRect(); return { input: Math.round(i.width), copyR: Math.round(c.right), trashR: Math.round(t.right) }; });
      return { l: Math.round(is.left), r: Math.round(is.right), t: Math.round(is.top), b: Math.round(is.bottom), vw: innerWidth, vh: innerHeight, rows }; });
    check('24p2 ' + w + ' px: dialog inside the window, address field still readable (>= 150 px), buttons inside the dialog', d.l >= 0 && d.r <= d.vw && d.t >= 0 && d.b <= d.vh && d.rows.every(r => r.input >= 150 && r.trashR <= d.r), JSON.stringify(d));
    await L.shot(p, 's24-dialog-' + w);
    await closeShare(p);
  }
  await p.setViewport({ width: 1400, height: 900 }); await sleep(300);
  await theme(p, 'Dark');
  const dark = await p.evaluate(() => document.querySelector('.excalidraw')?.classList.contains('theme--dark'));
  await L.shot(p, 's24-header-shared-dark', { clip: { x: 900, y: 0, width: 500, height: 90 } });
  await L.openShare(p); await sleep(400);
  await p.$$eval('.ShareLinks__row [aria-label="Turn off this link"]', bs => bs[0].click()); await sleep(300);
  const colours = await p.evaluate(() => { const lum = (c) => { const m = c.match(/[\d.]+/g).map(Number); return (0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]); };
    const is = getComputedStyle(document.querySelector('.ShareLinksDialog .Island')); const intro = getComputedStyle(document.querySelector('.ShareLinks__intro')); const inp = getComputedStyle(document.querySelector('.ShareLinks__row input')); const conf = getComputedStyle(document.querySelector('.ShareLinks__confirm'));
    return { islandBg: Math.round(lum(is.backgroundColor)), intro: Math.round(lum(intro.color)), input: Math.round(lum(inp.color)), confirm: Math.round(lum(conf.color)) }; });
  check('24q dark theme: dark dialog, light text (explanation, address, question)', dark && colours.islandBg < 80 && colours.intro > 140 && colours.input > 140 && colours.confirm > 140, JSON.stringify({ dark, ...colours }));
  await L.shot(p, 's24-dialog-dark');
  await L.clickButton(p, 'Cancel'); await closeShare(p);
  await L.openDialog(p); await p.$eval(L.cardSel(board.id), e => e.scrollIntoView({ block: 'center' })); await sleep(300); await L.shot(p, 's24-boards-dialog-shared-card-dark'); await L.closeDialog(p);
  await theme(p, 'Light');

  // --- a second tab on the same board learns about links made or turned off elsewhere
  const p2 = await L.newPage(b, 'O2'); await L.openBoard(p2, other.id); await sleep(800);
  check('24r another board: "Share"', (await L.shareButton(p2)).label === 'Share');
  await L.makeShare(other.id, 'view');
  await p2.bringToFront();
  const live = await L.waitFor(async () => (await L.shareButton(p2)).label === 'Shared', 8000);
  console.log('   (a link made elsewhere — another tab, the API — ' + (live ? 'turns the button to "Shared" by itself' : 'does not show on the button until the dialog is opened or the page reloaded: a known limit') + ')');
  await L.openShare(p2);
  check('24r3 opening the dialog shows it in any case', (await L.shareRows(p2)).length === 1 && (await L.shareButton(p2)).label === 'Shared');
  await closeShare(p2);

  // --- errors: the board is deleted for good while the dialog is open
  const gone = (await L.api('/boards', { method: 'POST', body: { name: 'Going away' } })).board;
  await L.openBoard(p2, gone.id); await L.openShare(p2);
  await L.api('/boards/' + gone.id, { method: 'DELETE' }); await L.api('/boards/' + gone.id + '?permanent=true', { method: 'DELETE' });
  await L.clickButton(p2, 'New view link'); await sleep(1200);
  const err = await p2.$eval('.ShareLinks__error', e => e.textContent).catch(() => null);
  check('24s making a link for a board that no longer exists: a message in the dialog, in plain words (no board id)', !!err && !err.includes(gone.id), String(err));
  await L.shot(p2, 's24-dialog-error');
  await closeShare(p2);

  // --- a board in the trash: its links do not work, so the dialog should not pretend
  const tr = (await L.api('/boards', { method: 'POST', body: { name: 'In the trash' } })).board;
  await L.api('/boards/' + tr.id, { method: 'DELETE' });
  await L.openBoard(p2, tr.id); await sleep(500);
  const trBtn = await L.shareButton(p2);
  if (trBtn) {
    await L.openShare(p2); await L.clickButton(p2, 'New view link'); await sleep(1000);
    const trRows = await L.shareRows(p2); const trText = await p2.$eval(L.SHARE, e => e.innerText);
    const works = trRows[0]?.url ? (await fetch(L.API + '/shares/' + trRows[0].url.split('/s/')[1])).status : null;
    check('24t board in the trash: a link made there does not work (404) — the dialog says so, or does not offer it', works === 404 ? /trash/i.test(trText) : true, 'link answers ' + works + '; dialog: ' + trText.replace(/\n+/g, ' | ').slice(0, 200));
    await L.shot(p2, 's24-dialog-trashed-board');
  } else check('24t board in the trash: no Share button', true);
  await L.api('/boards/' + tr.id + '?permanent=true', { method: 'DELETE' });

  check('24z the owner\'s tab only ever called DELETE /api/shares/<token> on the share routes', reqs.filter(r => r.path.startsWith('/api/shares/')).every(r => r.method === 'DELETE'), JSON.stringify(reqs.filter(r => r.path.startsWith('/api/shares/')).map(r => r.method)));
} finally { L.dump(); await b.close(); await L.removeMadeBoards(); }
