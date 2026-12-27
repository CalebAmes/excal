// share links over time: a link turned off while a visitor has the board open (view; edit, idle and in the middle of drawing),
// reload afterwards, the other links of the board, board to the trash and back, deleted for good, duplicate (the copy has no
// links), an expiry date set in the database; every kind of dead link answers alike
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const NOTICE = "This link doesn't work any more.";
// on an edit link the notice also says that saving has stopped
const NOTICE_EDIT = "This link doesn't work any more — changes are no longer saved.";
const notice = (p) => p.$eval('.BoardHeader__notice--danger', e => e.textContent.trim()).catch(() => null);
const dead = async (token) => { const r = await fetch(L.API + '/shares/' + token); return { status: r.status, body: await r.text(), type: r.headers.get('content-type'), cache: r.headers.get('cache-control') }; };
// requests to /api made from now on
const since = (reqs) => { const n = reqs.length; return () => reqs.slice(n); };
try {
  const { board } = await L.api('/boards', { method: 'POST', body: { name: 'Link lifecycle', elements: [{ type: 'rectangle', x: 100, y: 100, width: 200, height: 120 }] } });
  const v1 = await L.makeShare(board.id, 'view'), v2 = await L.makeShare(board.id, 'view'), e1 = await L.makeShare(board.id, 'edit'), e2 = await L.makeShare(board.id, 'edit'), e3 = await L.makeShare(board.id, 'edit');
  const unknown = await dead('A'.repeat(43));
  check('27a a token that never existed: 404, "This link doesn\'t work (any more)"', unknown.status === 404 && /This link doesn't work/.test(unknown.body), unknown.status + ' ' + unknown.body);

  // --- view link turned off while open
  const V = await L.visit(b, v1.path, 'V'); await sleep(3000);
  await L.revokeShare(v1.token);
  const t0 = Date.now();
  const n1 = await L.waitFor(async () => (await notice(V.page)) === NOTICE, 10000);
  check('27b view link turned off while open: a red notice "' + NOTICE + '" within a few seconds', !!n1, (Date.now() - t0) + ' ms; notice: ' + (await notice(V.page)));
  await L.shot(V.page, 's27-view-link-turned-off');
  check('27b2 what was on screen stays (the visitor can still look at and export what they had)', (await L.sceneElements(V.page)).length === 1 && !!(await V.page.$('canvas.interactive')));
  let later = since(V.reqs); await sleep(8000);
  await V.page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('online')); }); await sleep(3000);
  check('27b3 and the page stops asking the server (no request in the next 11 s, also not on focus / back online)', later().length === 0, JSON.stringify(later().map(r => r.method + ' ' + r.status)));
  const four = V.reqs.filter(r => r.status === 404).length;
  // (with the live socket the page learns it from a "gone" message, so usually no request is refused at all)
  check('27b4 at most one request was answered 404 in all', four <= 1, four + ' × 404');
  later = since(V.reqs);
  await V.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(2500);
  const msg = await L.pageMessage(V.page);
  check('27c reload: a page saying "' + NOTICE + '" and whom to ask; no editor, no link to the owner\'s boards', !!msg && msg.includes(NOTICE) && /Ask the person who shared it/.test(msg) && !(await V.page.$('a[href="/"]')), String(msg));
  await sleep(4000);
  check('27c2 the dead-link page asked once and left it at that', later().filter(r => r.path.startsWith('/api')).length === 1, JSON.stringify(later().map(r => r.method + ' ' + r.path.replace(v1.token, '<token>') + ' ' + r.status)));
  check('27c3 its tab title does not pretend to be a board', !/Link lifecycle/.test(await V.page.title()), await V.page.title());
  await L.shot(V.page, 's27-dead-link-page');
  await V.page.evaluate(() => localStorage.setItem('excalidraw-theme', 'dark')); await V.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(2000);
  const darkBg = await V.page.evaluate(() => { const lum = (c) => { const m = c.match(/[\d.]+/g).map(Number); return m.length > 3 && m[3] === 0 ? null : 0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]; };
    let e = document.querySelector('.selfhost-full-page h1'); const text = Math.round(lum(getComputedStyle(e).color)); let bg = null; while (e && bg === null) { bg = lum(getComputedStyle(e).backgroundColor); e = e.parentElement; } return { bg: bg === null ? 255 : Math.round(bg), text }; });
  check('27c4 with the dark theme chosen in the app the dead-link page is dark too', darkBg.bg < 80 && darkBg.text > 150, 'background brightness ' + darkBg.bg + ' (0 black … 255 white), text ' + darkBg.text);
  await L.shot(V.page, 's27-dead-link-page-dark');

  // --- the board's other links are not touched
  const v2ok = await fetch(L.API + '/shares/' + v2.token), e1ok = await fetch(L.API + '/shares/' + e1.token);
  check('27d turning one link off leaves the board\'s other links working', v2ok.status === 200 && e1ok.status === 200 && (await L.api('/boards/' + board.id)).board.shareCount === 4, v2ok.status + ' ' + e1ok.status);

  // --- edit link turned off while the visitor sits idle
  const E = await L.visit(b, e1.path, 'E'); await sleep(2500);
  await L.revokeShare(e1.token);
  const n2 = await L.waitFor(async () => (await notice(E.page)) === NOTICE_EDIT, 10000);
  check('27e edit link turned off while open (idle): the same notice, save icon shows a problem', !!n2 && (await L.status(E.page)) === 'error', 'notice: ' + (await notice(E.page)) + ' status ' + (await L.status(E.page)));
  await L.shot(E.page, 's27-edit-link-turned-off');
  later = since(E.reqs);
  await L.drawRect(E.page, 500, 300, 650, 420); await sleep(3000); await L.drawRect(E.page, 700, 300, 850, 420); await sleep(6000);
  check('27e2 drawing after that sends nothing more (no endless 404s)', later().length === 0, JSON.stringify(later().map(r => r.method + ' ' + r.status)));
  check('27e3 and the notice stays while they draw', (await notice(E.page)) === NOTICE_EDIT && (await L.status(E.page)) === 'error');
  check('27e4 nothing of it reached the board', (await L.liveElements(board.id)).length === 1);
  const prompts = []; E.page.on('dialog', async d => { prompts.push(d.type()); await d.accept().catch(() => {}); });
  await E.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(2500);
  console.log('   (leaving with drawings that could not be saved: ' + (prompts.includes('beforeunload') ? 'the browser asks "Leave site?" first' : 'no prompt') + ')');
  check('27e5 reload: the dead-link page', ((await L.pageMessage(E.page)) || '').includes(NOTICE), String(await L.pageMessage(E.page)));

  // --- edit link turned off in the middle of drawing (an unsaved shape on screen)
  const E2 = await L.visit(b, e2.path, 'E2'); await sleep(2000);
  await L.drawRect(E2.page, 500, 300, 650, 420); await L.waitStatus(E2.page, 'saved');
  check('27f (edit link works: one shape saved)', (await L.liveElements(board.id)).length === 2);
  await E2.page.keyboard.press('r'); await E2.page.mouse.move(700, 500); await E2.page.mouse.down(); await E2.page.mouse.move(760, 560, { steps: 3 });
  await L.revokeShare(e2.token);
  await E2.page.mouse.move(860, 640, { steps: 3 }); await E2.page.mouse.up();
  const n3 = await L.waitFor(async () => (await notice(E2.page)) === NOTICE_EDIT, 10000);
  check('27f2 turned off mid-drawing: the notice appears, the save icon does not claim "saved"', !!n3 && (await L.status(E2.page)) === 'error', 'notice: ' + (await notice(E2.page)) + ' status ' + (await L.status(E2.page)));
  later = since(E2.reqs); await sleep(9000);
  check('27f3 no retry loop afterwards (nothing more about shapes is asked or sent)', later().filter(r => !/thumbnail/.test(r.path)).length === 0, JSON.stringify(later().map(r => r.method + ' ' + r.status)));
  check('27f3b and no preview picture is sent to the dead link either', later().filter(r => /thumbnail/.test(r.path)).length === 0, JSON.stringify(later().map(r => r.method + ' ' + r.path.replace(e2.token, '<token>') + ' ' + r.status)));
  check('27f4 the unsaved shape is still on the visitor\'s screen, and not on the board', (await L.sceneElements(E2.page)).length === 3 && (await L.liveElements(board.id)).length === 2);
  const refused = E2.reqs.filter(r => r.status === 404);
  check('27f5 at most two requests were refused in all (the save, and one look for changes; none when the live socket said so first)', refused.length <= 2, refused.map(r => r.method).join(','));

  // --- trash and restore
  const V2 = await L.visit(b, v2.path, 'V2'); await sleep(2500);
  await L.api('/boards/' + board.id, { method: 'DELETE' });
  const trashed = await dead(v2.token), trashedE = await dead(e3.token);
  check('27g board in the trash: its links answer exactly like a link that never existed', trashed.status === 404 && trashed.body === unknown.body && trashedE.body === unknown.body, trashed.status + ' ' + trashed.body);
  const n4 = await L.waitFor(async () => (await notice(V2.page)) === NOTICE, 10000);
  check('27g2 a visitor with the board open gets the notice', !!n4, String(await notice(V2.page)));
  const wr = await fetch(L.API + '/shares/' + e3.token + '/elements', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ elements: [{ type: 'rectangle', x: 1, y: 1, width: 5, height: 5 }] }) });
  check('27g3 an edit link cannot write to a board in the trash (404)', wr.status === 404 && (await L.api('/boards/' + board.id)).elements.length === 2, String(wr.status));
  await L.api('/boards/' + board.id + '/restore', { method: 'POST' });
  const back = await fetch(L.API + '/shares/' + v2.token);
  check('27h restored: the links work again (and the ones turned off stay off)', back.status === 200 && (await dead(v1.token)).status === 404 && (await dead(e1.token)).status === 404 && (await L.api('/boards/' + board.id)).board.shareCount === 2, back.status + ' shareCount ' + (await L.api('/boards/' + board.id)).board.shareCount);
  await sleep(6000);
  const stale = await notice(V2.page);
  console.log('   (the visitor\'s tab that saw the board go: ' + (stale ? 'still shows the notice after the restore — a reload is needed' : 'recovered by itself') + ')');
  await V2.page.reload({ waitUntil: 'domcontentloaded' }); await L.shareReady(V2.page);
  check('27h2 after a reload the visitor has the board again', (await L.sceneElements(V2.page)).length === 2 && !(await notice(V2.page)));

  // --- duplicate: the copy starts with no links
  const dup = (await L.api('/boards/' + board.id + '/duplicate', { method: 'POST', body: {} })).board;
  check('27i duplicate: the copy has shareCount 0 and no links (the original keeps its 2)', dup.shareCount === 0 && (await L.listShares(dup.id)).length === 0 && (await L.listShares(board.id)).length === 2, 'copy shareCount ' + dup.shareCount);
  const o = await L.newPage(b, 'O'); await L.openBoard(o, dup.id); await sleep(800);
  const btn = await L.shareButton(o);
  await L.openDialog(o);
  const badges = await o.evaluate((a, c) => ({ original: !!document.querySelector('.BoardCard[data-board-id="' + a + '"] .BoardCard__shared'), copy: !!document.querySelector('.BoardCard[data-board-id="' + c + '"] .BoardCard__shared') }), board.id, dup.id);
  check('27i2 in the app: the copy says "Share" and its card has no shared mark; the original\'s card has', btn.label === 'Share' && badges.original && !badges.copy, JSON.stringify({ btn, badges }));
  await L.closeDialog(o);
  await L.api('/boards/' + dup.id, { method: 'PATCH', body: { name: 'Copy, changed' } });
  const viaLink = await fetch(L.API + '/shares/' + v2.token).then(r => r.json());
  check('27i3 the original\'s link still shows the original, not the copy', viaLink.board.name === 'Link lifecycle');

  // --- an expiry date (no way to set one through the API yet; the server says it honours one): set it in the test database
  let sqlite = null; try { sqlite = await import('node:sqlite'); } catch {}
  const DB = process.env.DB_PATH || '/tmp/verify-db/excalidraw.db';
  if (sqlite && new URL(L.API).port === '3201') {
    const db = new sqlite.DatabaseSync(DB); db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('UPDATE share_links SET expires_at = ? WHERE token = ?').run(new Date(Date.now() - 60000).toISOString(), e3.token);
    const exp = await dead(e3.token);
    check('27j a link past its expiry date answers like any dead link, and no longer counts as shared', exp.status === 404 && exp.body === unknown.body && (await L.api('/boards/' + board.id)).board.shareCount === 1 && (await L.listShares(board.id)).length === 1, exp.status + ' shareCount ' + (await L.api('/boards/' + board.id)).board.shareCount);
    db.prepare('UPDATE share_links SET expires_at = ? WHERE token = ?').run(new Date(Date.now() + 3600000).toISOString(), e3.token);
    check('27j2 one with an expiry date in the future works', (await dead(e3.token)).status === 200);
    db.close();
  } else console.log('   (expiry check skipped: needs node:sqlite and the test database)');

  // --- every kind of dead link looks the same from outside
  const revoked = await dead(v1.token);
  await L.api('/boards/' + dup.id + '/shares', { method: 'POST', body: { access: 'view' } });
  const dupShare = (await L.listShares(dup.id))[0];
  await L.api('/boards/' + dup.id, { method: 'DELETE' }); await L.api('/boards/' + dup.id + '?permanent=true', { method: 'DELETE' });
  const deleted = await dead(dupShare.token);
  const kinds = { unknown, revoked, trashed, deleted };
  check('27k unknown / turned off / in the trash / board deleted: same status, same body, same headers', Object.values(kinds).every(k => k.status === 404 && k.body === unknown.body && k.type === unknown.type && k.cache === unknown.cache), JSON.stringify(Object.fromEntries(Object.entries(kinds).map(([k, x]) => [k, x.status + ' ' + x.cache]))));
  check('27k2 the link of a board deleted for good cannot be turned off or listed any more (it is gone with the board)', (await L.revokeShare(dupShare.token)).error?.code === 'not_found');
  for (const path of ['/elements', '/elements?since=0', '/files/x', '']) {
    const a = await fetch(L.API + '/shares/' + v1.token + path), u = await fetch(L.API + '/shares/' + 'B'.repeat(43) + path);
    const at = await a.text(), ut = await u.text();
    if (a.status !== 404 || at !== ut) check('27k3 GET …' + path + ': turned off and unknown answer alike', false, a.status + ' ' + at + ' vs ' + u.status + ' ' + ut);
  }
  for (const [m, path, body] of [['POST', '/elements', '{"elements":[]}'], ['PATCH', '', '{"appState":{}}'], ['PUT', '/files/x', '{}'], ['PUT', '/thumbnail', 'x']]) {
    const opt = { method: m, headers: { 'content-type': 'application/json' }, body };
    const a = await fetch(L.API + '/shares/' + e1.token + path, opt), u = await fetch(L.API + '/shares/' + 'B'.repeat(43) + path, opt), w = await fetch(L.API + '/shares/' + v1.token + path, opt);
    const at = await a.text(), ut = await u.text(), wt = await w.text();
    check('27k4 ' + m + ' …' + (path || '(settings)') + ' on a dead link: 404 like an unknown one — also for a turned-off VIEW link (not 403, which would tell it once existed)', a.status === 404 && at === ut && w.status === 404 && wt === ut, a.status + ' / ' + u.status + ' / view: ' + w.status + ' ' + wt.slice(0, 80));
  }
  // timing: a dead link must not take tellingly longer or shorter than an unknown one
  const time = async (token) => { const ts = []; for (let i = 0; i < 60; i++) { const t = performance.now(); await (await fetch(L.API + '/shares/' + token)).arrayBuffer(); ts.push(performance.now() - t); } ts.sort((a, b) => a - b); return ts[30]; };
  await time('C'.repeat(43));
  const tm = { unknown: await time('C'.repeat(43)), revoked: await time(v1.token), unknown2: await time('D'.repeat(43)), revoked2: await time(e1.token) };
  const spread = Math.max(...Object.values(tm)) - Math.min(...Object.values(tm));
  check('27l median answer time of unknown vs turned-off links within 1 ms of each other', spread < 1, JSON.stringify(Object.fromEntries(Object.entries(tm).map(([k, v]) => [k, v.toFixed(2) + ' ms']))));

  // --- a new link after turning one off is a different one
  const again = await L.makeShare(board.id, 'view');
  check('27m a new link is a new address; the old one stays dead', again.token !== v1.token && (await dead(v1.token)).status === 404 && (await dead(again.token)).status === 200);
  // --- the list for the owner, with ?all=true, still shows what was turned off (and when)
  const all = (await L.api('/boards/' + board.id + '/shares?all=true')).shares;
  check('27n GET …/shares?all=true lists turned-off links with revokedAt', all.length === 6 && all.filter(s => s.revokedAt).length === 3, all.length + ' links, ' + all.filter(s => s.revokedAt).length + ' revoked');
} finally { L.dump(); await b.close(); await L.removeMadeBoards(); }
