// share links on a server WITH a password (API_TOKEN) and the BUILT app — what the owner will really run.
// Starts its own server (port 3301, fresh database in /tmp, stopped at the end); does not use the test instance.
//   build once:  cd excalidraw-app && VITE_APP_DISABLE_SENTRY=true ../node_modules/.bin/vite build --outDir /tmp/selfhost-build-verify
//   run:         node s29.mjs            (BUILD=dir PROD_PORT=n to change; without a build only the API part runs)
// Checks: without the password only /api/shares/<token>… and the /s/<token> page answer; path tricks; a visitor cannot
// turn links off; in the browser a visitor never meets the sign-in page on a link and always meets it anywhere else.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
const PORT = process.env.PROD_PORT || '3301';
const BUILD = process.env.BUILD || '/tmp/selfhost-build-verify';
const HAVE_BUILD = fs.existsSync(BUILD + '/index.html');
const ORIGIN = 'http://localhost:' + PORT;
process.env.APP = ORIGIN; process.env.API = ORIGIN + '/api';
const L = await import('./lib.mjs');
const { sleep, check } = L;
const PASSWORD = 'sekrit-' + Math.random().toString(36).slice(2);
const OWNER = { Authorization: 'Bearer ' + PASSWORD };
if (await fetch(ORIGIN + '/api/health').then(r => r.ok, () => false)) { console.log('something already answers on ' + ORIGIN + ' — stop it or set PROD_PORT'); process.exit(1); }
const dir = fs.mkdtempSync('/tmp/e2e-prod-');
const server = spawn('node', ['--disable-warning=ExperimentalWarning', 'src/index.ts'], { cwd: new URL('../server', import.meta.url).pathname, stdio: ['ignore', fs.openSync(dir + '/server.log', 'w'), fs.openSync(dir + '/server.log', 'a')],
  env: { ...process.env, PORT, DB_PATH: dir + '/a.db', API_TOKEN: PASSWORD, ...(HAVE_BUILD ? { STATIC_DIR: BUILD } : {}) } });
const req = async (path, opts = {}) => { const r = await fetch(ORIGIN + path, { redirect: 'manual', ...opts, headers: { ...(opts.json !== undefined ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) }, body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body });
  const text = await r.text(); let body = null; try { body = JSON.parse(text); } catch {} return { status: r.status, body, text, headers: r.headers }; };
const owner = (path, opts = {}) => req('/api' + path, { ...opts, headers: { ...OWNER, ...(opts.headers || {}) } });
// a request exactly as written (fetch would tidy up "../" before sending)
const raw = (method, path, headers = {}, body = '') => new Promise((res) => { const s = net.connect(+PORT, '127.0.0.1'); let d = ''; s.on('data', c => d += c); s.on('end', () => res(d)); s.on('error', () => res(d || 'ERR'));
  const hs = { Host: 'localhost:' + PORT, Connection: 'close', ...headers }; if (body) hs['Content-Length'] = Buffer.byteLength(body);
  s.write(method + ' ' + path + ' HTTP/1.1\r\n' + Object.entries(hs).map(([k, v]) => k + ': ' + v + '\r\n').join('') + '\r\n' + body); setTimeout(() => { s.destroy(); res(d + '[timeout]'); }, 4000); });
const statusOf = (r) => +(r.match(/^HTTP\/1\.1 (\d+)/) || [])[1] || 0;
// the built app has no window.h (the test hook of the dev build): "ready" = the canvas and the header are there
const ready = async (page) => { await page.waitForSelector('canvas.interactive', { timeout: 60000 }); await page.waitForSelector('[data-testid="board-view-only"], [data-testid="board-save-status"]', { timeout: 60000 }); await sleep(800); };
const visit = async (browser, path, tag) => { const v = await L.visit(browser, path, tag, { wait: false }); await ready(v.page); return v; };
let b = null;
try {
  for (let i = 0; i < 50 && !(await fetch(ORIGIN + '/api/health').then(r => r.ok, () => false)); i++) await sleep(200);
  const A = (await owner('/boards', { method: 'POST', json: { name: 'Open to visitors', elements: [{ id: 'a-rect', type: 'rectangle', x: 100, y: 100, width: 200, height: 120, backgroundColor: '#ffc9c9' }] } })).body.board;
  const B = (await owner('/boards', { method: 'POST', json: { name: 'Zebra-private-B', elements: [{ id: 'b-rect', type: 'rectangle', x: 0, y: 0, width: 50, height: 50 }] } })).body.board;
  await owner('/library', { method: 'PUT', json: { libraryItems: [{ id: 'lib1', status: 'unpublished', created: 1, name: 'Owner-library-item', elements: [] }] } });
  const mk = async (id, access) => (await owner('/boards/' + id + '/shares', { method: 'POST', json: { access } })).body.share;
  const view = await mk(A.id, 'view'), edit = await mk(A.id, 'edit'), viewB = await mk(B.id, 'view');
  const PNG = Buffer.from(L.fileB64('test.png'), 'base64');

  // --- without the password: nothing of the owner's
  const ownerRoutes = [['GET', '/boards'], ['GET', '/boards?trashed=true'], ['POST', '/boards'], ['GET', '/boards/' + A.id], ['PATCH', '/boards/' + A.id], ['DELETE', '/boards/' + A.id], ['DELETE', '/boards/' + A.id + '?permanent=true'], ['POST', '/boards/' + A.id + '/restore'],
    ['POST', '/boards/' + A.id + '/duplicate'], ['GET', '/boards/' + A.id + '/export'], ['GET', '/boards/' + A.id + '/elements'], ['POST', '/boards/' + A.id + '/elements'], ['DELETE', '/boards/' + A.id + '/elements/a-rect'], ['GET', '/boards/' + A.id + '/files'], ['GET', '/boards/' + A.id + '/files/x'], ['PUT', '/boards/' + A.id + '/files/x'],
    ['GET', '/boards/' + A.id + '/thumbnail'], ['PUT', '/boards/' + A.id + '/thumbnail'], ['DELETE', '/boards/' + A.id + '/thumbnail'], ['GET', '/boards/' + A.id + '/shares'], ['GET', '/boards/' + A.id + '/shares?all=true'], ['POST', '/boards/' + A.id + '/shares'], ['GET', '/library'], ['PUT', '/library'], ['GET', '/openapi.json'], ['GET', '/shares'], ['GET', '/nothing']];
  const creds = { 'no credentials': {}, 'the edit link\'s token as Bearer': { Authorization: 'Bearer ' + edit.token }, 'the edit link\'s token as the login cookie': { Cookie: 'excalidraw_session=' + edit.token }, 'a made-up cookie': { Cookie: 'excalidraw_session=x; token=' + edit.token }, 'an empty Bearer': { Authorization: 'Bearer ' }, 'Basic auth': { Authorization: 'Basic ' + Buffer.from('x:' + edit.token).toString('base64') } };
  for (const [label, headers] of Object.entries(creds)) {
    const bad = []; for (const [m, p] of ownerRoutes) { const r = await req('/api' + p + (label === 'no credentials' ? '' : (p.includes('?') ? '&' : '?') + 'token=' + edit.token + '&access_token=' + edit.token), { method: m, headers, ...(['POST', 'PUT', 'PATCH'].includes(m) ? { json: { name: 'x', access: 'edit', libraryItems: [], elements: [] } } : {}) }); if (r.status !== 401) bad.push(m + ' ' + p + ' → ' + r.status); }
    check('29a ' + label + ': all ' + ownerRoutes.length + ' owner requests (boards, shapes, files, export, duplicate, trash, links, library …) → 401', bad.length === 0, bad.join(' | '));
  }
  const still = await owner('/boards');
  check('29a2 and nothing happened: both boards there, not renamed, not in the trash, library as it was', still.body.boards.length === 2 && still.body.boards.every(x => !x.trashedAt && /Open to visitors|Zebra/.test(x.name)) && (await owner('/library')).body.libraryItems.length === 1 && (await owner('/boards/' + A.id + '/shares')).body.shares.length === 2);
  check('29a3 /api/health answers without the password', (await req('/api/health')).status === 200);

  // --- without the password: the link's own requests work
  const g = await req('/api/shares/' + view.token), ge = await req('/api/shares/' + edit.token + '/elements?since=0');
  const pe = await req('/api/shares/' + edit.token + '/elements', { method: 'POST', json: { elements: [{ id: 'by-visitor', type: 'ellipse', x: 400, y: 100, width: 80, height: 60 }] } });
  const pa = await req('/api/shares/' + edit.token, { method: 'PATCH', json: { appState: { viewBackgroundColor: '#fffce8' } } });
  const pf = await req('/api/shares/' + edit.token + '/files/pic1', { method: 'PUT', body: PNG, headers: { 'content-type': 'image/png' } });
  await req('/api/shares/' + edit.token + '/elements', { method: 'POST', json: { elements: [{ id: 'pic-el', type: 'image', x: 400, y: 200, width: 60, height: 60, fileId: 'pic1', status: 'saved' }] } }); // (a file is served through a link only while a picture on the board uses it)
  const gf = await req('/api/shares/' + view.token + '/files/pic1');
  const pt = await req('/api/shares/' + edit.token + '/thumbnail?rev=3', { method: 'PUT', body: PNG, headers: { 'content-type': 'image/png' } });
  check('29b no password needed for a link\'s own requests: load, changes, save shapes, settings, store and fetch a picture, preview', [g, ge, pe, pa, gf, pt].every(r => r.status === 200) && pf.status === 201 && g.body.board.name === 'Open to visitors', [g, ge, pe, pa, pf, gf, pt].map(r => r.status).join(' '));
  const vw = []; for (const [m, p, o] of [['POST', '/elements', { json: { elements: [] } }], ['PATCH', '', { json: { appState: {} } }], ['PUT', '/files/x', { body: PNG, headers: { 'content-type': 'image/png' } }], ['PUT', '/thumbnail?rev=1', { body: PNG, headers: { 'content-type': 'image/png' } }]]) vw.push((await req('/api/shares/' + view.token + p, { method: m, ...o })).status);
  const rn = await req('/api/shares/' + edit.token, { method: 'PATCH', json: { name: 'Visitor was here' } });
  check('29b2 a view link still cannot write (403 × 4), an edit link still cannot rename (403)', vw.every(s => s === 403) && rn.status === 403 && (await owner('/boards/' + A.id)).body.board.name === 'Open to visitors', vw.join(' ') + ' / ' + rn.status);

  // --- turning a link off is the owner's
  const d = [];
  for (const [label, headers] of Object.entries(creds)) for (const tk of [view.token, edit.token]) d.push((await req('/api/shares/' + tk, { method: 'DELETE', headers })).status);
  d.push((await req('/api/shares/' + view.token, { method: 'POST', headers: { 'X-HTTP-Method-Override': 'DELETE', 'X-Method-Override': 'DELETE' }, json: {} })).status, (await req('/api/shares/' + view.token + '?_method=DELETE', { method: 'POST', json: { _method: 'DELETE' } })).status);
  d.push(statusOf(await raw('DELETE', '/api/shares/' + edit.token + '/../' + view.token)), statusOf(await raw('DELETE', '/api/shares/x/%2e%2e/' + view.token)), statusOf(await raw('delete', '/api/shares/' + view.token)), statusOf(await raw('DELETE', '/api/shares/' + view.token + '/')), statusOf(await raw('DELETE', '//api/shares/' + view.token)));
  const alive = (await req('/api/shares/' + view.token)).status === 200 && (await req('/api/shares/' + edit.token)).status === 200 && (await owner('/boards/' + A.id + '/shares')).body.shares.length === 2;
  check('29c DELETE /api/shares/<token> without the password (any disguise: the link\'s token as Bearer or cookie, method-override headers, ../ in the path, odd case) never turns a link off', alive && !d.includes(200), d.join(' '));
  const extra = await mk(A.id, 'view');
  const od = await req('/api/shares/' + extra.token, { method: 'DELETE', headers: OWNER });
  check('29c2 with the password it does (200, then the link is dead)', od.status === 200 && !!od.body.share.revokedAt && (await req('/api/shares/' + extra.token)).status === 404);

  // --- path tricks, sent raw: a link's token must not open any door but its own
  const V = view.token;
  const tricks = ['/api/shares/../boards', '/api/shares/%2e%2e/boards', '/api/shares/%2E%2E/boards', '/api/shares/.%2e/boards', '/api/shares/' + V + '/../../boards', '/api/shares/' + V + '/elements/../../../boards/' + B.id, '/api/shares/' + V + '/elements/%2e%2e/%2e%2e/%2e%2e/boards/' + B.id,
    '/api/shares/' + V + '/..%2f..%2fboards', '/api/shares/' + V + '%2f..%2f..%2fboards', '/api/shares/' + V + '/..%252f..%252fboards', '/api/shares/' + V + '/..;/..;/boards', '/api/shares/' + V + '/%5c..%5c..%5cboards', '/api/shares/' + V + '\\..\\..\\boards',
    '/api/shares/' + V + '/./../../boards', '/api/shares/' + V + '/../../library', '/api/shares/' + V + '/../../boards/' + B.id + '/export', '/api/shares/' + V + '/../../boards/' + A.id + '/shares', '/api/shares/' + V + '/files/../../../boards', '/api/shares/' + V + '/files/..%2f..%2f..%2fboards',
    '/api/shares/' + V + '/boards', '/api/shares/' + V + '/boards/' + B.id, '/api/shares/' + V + '?id=' + B.id + '&board=' + B.id, '/api/shares/' + V + '/elements?board=' + B.id, '//api/boards', '/api//boards', '/api/./boards', '/./api/boards', '/x/../api/boards', '/api/boards/', '/API/boards', '/api/Boards', '/api/health/../boards', '/api/health%2f..%2fboards', '/api/health/../library',
    'http://localhost:' + PORT + '/api/shares/' + V + '/../../boards', '/s/../api/boards', '/s/' + V + '/../../api/boards', '/s/%2e%2e/api/boards', '/auth/../api/boards', '/assets/../api/boards', '/api/shares/' + V + '/../../../auth/../api/library'];
  const opened = [];
  for (const p of tricks) for (const h of [{}, { Authorization: 'Bearer ' + edit.token }]) { const r = await raw('GET', p, h); const body = r.split('\r\n\r\n').slice(1).join('');
    // (a 404 that repeats the asked-for path back is not a leak: only count an id the request did not itself contain)
    if (/Zebra-private-B|Owner-library-item|"boards":\[|"shares":\[/.test(body) || (body.includes(B.id) && !p.includes(B.id)) || body.includes(viewB.token) || (body.includes(A.id) && !p.includes(A.id)) || (statusOf(r) === 200 && !/^\/api\/shares\/[\w-]+(\?|\/elements\?|$)/.test(p))) opened.push(p.replaceAll(V, '<token>') + ' → ' + statusOf(r) + ' ' + body.slice(0, 80)); }
  check('29d ' + tricks.length + ' path tricks (../, encoded dots and slashes, doubled slashes, backslashes, other prefixes), each also with the link\'s token as Bearer: none returns a board list, another board, the library, the list of links or a board id', opened.length === 0, opened.slice(0, 4).join(' || '));
  const w2 = []; for (const [m, p] of [['POST', '/api/shares/' + edit.token + '/../../boards'], ['PATCH', '/api/shares/' + edit.token + '/../../boards/' + B.id], ['POST', '/api/shares/' + edit.token + '/../../boards/' + A.id + '/duplicate'], ['POST', '/api/shares/' + edit.token + '/../../boards/' + A.id + '/shares'], ['PUT', '/api/shares/' + edit.token + '/../../library'], ['POST', '/api/shares/' + edit.token + '/elements/../../../boards/' + B.id + '/elements'], ['DELETE', '/api/shares/' + edit.token + '/../../boards/' + B.id]])
    w2.push(statusOf(await raw(m, p, { 'Content-Type': 'application/json' }, m === 'DELETE' ? '' : JSON.stringify({ name: 'pwned', access: 'edit', libraryItems: [], elements: [{ type: 'rectangle', x: 1, y: 1, width: 5, height: 5 }] }))));
  const end = await owner('/boards');
  check('29d2 the same with writing requests: all refused, still exactly two boards, B untouched, library untouched', w2.every(s => s === 401 || s === 404 || s === 400) && end.body.boards.length === 2 && (await owner('/boards/' + B.id)).body.elements.length === 1 && (await owner('/library')).body.libraryItems[0].name === 'Owner-library-item' && (await owner('/boards/' + A.id + '/shares')).body.shares.length === 2, w2.join(' '));

  // --- pages
  const root = await req('/'), bpage = await req('/b/' + A.id), spage = await req('/s/' + view.token), sdead = await req('/s/' + 'x'.repeat(43)), login = await req('/auth/login');
  if (HAVE_BUILD) {
    check('29e "/" and "/b/<id>" send a stranger to the sign-in page', root.status === 302 && /^\/auth\/login/.test(root.headers.get('location') || '') && bpage.status === 302 && /^\/auth\/login\?next=%2Fb%2F/.test(bpage.headers.get('location') || ''), root.status + ' ' + root.headers.get('location') + ' | ' + bpage.status + ' ' + bpage.headers.get('location'));
    check('29e2 "/s/<token>" is the app, for anyone, with Referrer-Policy: no-referrer, and is not cached', spage.status === 200 && /text\/html/.test(spage.headers.get('content-type')) && spage.headers.get('referrer-policy') === 'no-referrer' && /no-cache|no-store/.test(spage.headers.get('cache-control') || '') && /<div id="root">/.test(spage.text), spage.status + ' ' + spage.headers.get('referrer-policy') + ' ' + spage.headers.get('cache-control'));
    check('29e3 the page itself is the same for a dead link (the app then says the link does not work) and carries no board data', sdead.status === 200 && sdead.text === spage.text && !spage.text.includes('Open to visitors') && !spage.text.includes(A.id));
    const asset = (spage.text.match(/\/assets\/[^"']+\.js/) || [])[0];
    const ar = asset ? await req(asset) : null;
    check('29e4 the app\'s own files load without signing in (' + asset + ')', !!ar && ar.status === 200 && /javascript/.test(ar.headers.get('content-type')));
    const pr = []; for (const p of ['/s/../b/' + A.id, '/s/' + V + '/../../b/' + A.id, '/s/%2e%2e/b/' + A.id, '/s', '/s/', '/b/' + A.id + '/../../s/x/../../b/' + A.id]) { const r = await raw('GET', p); pr.push(statusOf(r) + (/<div id="root">/.test(r) ? ' APP' : '')); }
    check('29e5 "/s/…" with ../ back to a board page: sign-in (302), not the app', pr.slice(0, 3).every(x => x === '302') && pr[5] === '302', pr.join(' | '));
  } else console.log('   (no build in ' + BUILD + ': page and browser checks skipped — see the top of this file)');
  check('29e6 the sign-in page answers; a wrong password is refused (401) and sets no cookie', login.status === 200 && (await req('/auth/login', { method: 'POST', body: 'token=' + edit.token + '&next=/', headers: { 'content-type': 'application/x-www-form-urlencoded' } }).then(r => r.status === 401 && !r.headers.get('set-cookie'))));

  if (HAVE_BUILD) {
    b = await L.launch();
    // --- a visitor's browser: edit link
    const E = await visit(b, edit.path, 'E'); await sleep(2000);
    const asked = []; E.page.on('dialog', async d => { asked.push(d.type() + ' on ' + new URL(E.page.url()).pathname.replace(edit.token, '<token>').replace(A.id, '<id>')); await d.accept().catch(() => {}); });
    const navs = []; E.page.on('framenavigated', f => { if (f === E.page.mainFrame()) navs.push(new URL(f.url()).pathname); });
    const ui = await E.page.evaluate(() => ({ path: location.pathname, status: document.querySelector('[data-testid="board-save-status"]')?.dataset.status, name: document.querySelector('.BoardHeader__name')?.textContent.trim(), boards: !!document.querySelector('.BoardHeader__boards'), share: !!document.querySelector('.BoardHeader__share'), tools: !!document.querySelector('.App-toolbar') }));
    check('29f built app, no sign-in: the edit link opens the board (name, save icon, tools; no Boards / Share buttons)', ui.path === edit.path && ui.status === 'saved' && ui.name === 'Open to visitors' && ui.tools && !ui.boards && !ui.share, JSON.stringify({ ...ui, path: ui.path.replace(edit.token, '<token>') }));
    await L.drawRect(E.page, 500, 400, 650, 520); await L.waitStatus(E.page, 'saved'); await sleep(500);
    const els = (await owner('/boards/' + A.id)).body.elements;
    check('29f2 drawing there is saved', els.length === 4 && (await L.status(E.page)) === 'saved', els.length + ' shapes, status ' + (await L.status(E.page)));
    await L.shot(E.page, 's29-built-edit-link');
    await sleep(20000); // long enough for the preview picture and a few rounds of looking for changes
    const bad = E.reqs.filter(r => r.status === 401 || !r.path.startsWith('/api/shares/' + edit.token));
    check('29f3 in 20 s the page never asked for anything but /api/shares/<its token>…, and was never answered 401', bad.length === 0 && navs.length === 0 && E.reqs.some(r => r.method === 'PUT' && /thumbnail/.test(r.path) && r.status === 200), JSON.stringify(bad.slice(0, 5).map(r => r.method + ' ' + r.path.replace(edit.token, '<token>') + ' ' + r.status)) + ' navigations: ' + navs.join(','));
    const cookies = await E.ctx.cookies?.() ?? await E.page.cookies();
    check('29f4 the visit left no sign-in cookie', !cookies.some(c => /session/i.test(c.name)), cookies.map(c => c.name).join(','));
    const inPage = await E.page.evaluate(async (bid) => { const out = {}; for (const p of ['/api/boards', '/api/library', '/api/boards/' + bid, '/api/boards/' + bid + '/shares']) out[p.replace(bid, '<id>')] = (await fetch(p, { redirect: 'manual' })).status; return out; }, A.id);
    check('29f5 from inside the visitor\'s page the owner\'s API is closed (401)', Object.values(inPage).every(s => s === 401), JSON.stringify(inPage));
    // …and anywhere else the visitor meets the sign-in page (also once the app is cached by the service worker)
    await sleep(1500);
    const sw = await E.page.evaluate(async () => !!(await navigator.serviceWorker?.getRegistration())).catch(() => false);
    const ends = {};
    // every step with its own time limit, and a note of what the page did: a page that stops answering must not stall the run
    const within = (pr, ms) => Promise.race([pr, new Promise(r => setTimeout(() => r('NO ANSWER'), ms))]);
    const trail = []; const t0 = Date.now(); const note = (x) => trail.push(((Date.now() - t0) / 1000).toFixed(1) + ' ' + x);
    E.page.on('request', r => { const u = new URL(r.url()); if (r.isNavigationRequest() || /^\/(api|auth)\//.test(u.pathname)) note((r.isNavigationRequest() ? 'nav ' : 'req ') + r.method() + ' ' + (u.pathname + u.search).replace(A.id, '<id>').slice(0, 50)); });
    E.page.on('response', r => { const u = new URL(r.url()); if (r.request().isNavigationRequest() || /^\/(api|auth)\//.test(u.pathname)) note('res ' + r.status() + ' ' + u.pathname.replace(A.id, '<id>').slice(0, 40) + (r.fromServiceWorker() ? ' [sw]' : '')); });
    E.page.on('requestfailed', r => note('failed ' + new URL(r.url()).pathname.slice(0, 40) + ' ' + r.failure()?.errorText));
    for (const p of ['/', '/b/' + A.id, '/new', '/s/' + view.token + '/../../b/' + A.id]) { const k = p.replace(A.id, '<id>').replace(view.token, '<token>'); note('--- go to ' + k);
      const went = await within(E.page.goto(ORIGIN + p, { waitUntil: 'domcontentloaded' }).then(() => 'ok', e => 'error: ' + e.message.slice(0, 60)), 20000); await sleep(3500);
      const form = await within(E.page.$('form[action="/auth/login"]').then(x => !!x, () => false), 10000);
      const board = form === 'NO ANSWER' ? 'NO ANSWER' : await within(E.page.evaluate(() => !!document.querySelector('canvas.interactive') || /Open to visitors|Zebra/.test(document.body.innerText)).catch(() => false), 10000);
      ends[k] = { went, at: new URL(E.page.url()).pathname.replace(A.id, '<id>'), form, board };
      if (form === 'NO ANSWER' || board === 'NO ANSWER') { console.log('   the page stopped answering after going to ' + k + '; what it did:\n     ' + trail.slice(-40).join('\n     ')); break; } }
    check('29g the same browser going to "/", "/b/<id>" or "/new" ends on the sign-in page and sees no board (service worker ' + (sw ? 'registered' : 'not registered') + ')', Object.keys(ends).length === 4 && Object.values(ends).every(e => e.at === '/auth/login' && e.form === true && e.board === false), JSON.stringify(ends));
    check('29g1 leaving the shared board with everything saved raises no "Leave site?"', !asked.some(a => /\/s\//.test(a)), asked.join(' | '));
    if (asked.length) console.log('   (pop-ups on the way: ' + asked.join(' | ') + ' — "beforeunload on /b/<id>" is the not-signed-in page asking "Leave site?" while it sends itself to the sign-in page: its library could not load)');
    const after = await owner('/boards');
    check('29g2 and that created no board', after.body.boards.length === 2, String(after.body.boards.length));
    await within(L.shot(E.page, 's29-built-sign-in'), 10000);
    await within(E.ctx.close(), 10000);

    // --- view link, dead link
    const Vv = await visit(b, view.path, 'V'); await sleep(2500);
    check('29h built app: the view link shows "View only", no tools, and sends nothing but GETs to its own address', !!(await Vv.page.$('[data-testid="board-view-only"]')) && !(await Vv.page.$('.App-toolbar')) && L.writes(Vv.reqs).length === 0 && Vv.reqs.every(r => r.path.startsWith('/api/shares/' + view.token) && r.status === 200), JSON.stringify(Vv.reqs.slice(0, 4).map(r => r.method + ' ' + r.status)));
    await L.shot(Vv.page, 's29-built-view-link');
    const metas = await Vv.page.evaluate(() => ({ metas: [...document.querySelectorAll('meta[name="referrer"]')].map(m => m.content), policy: document.referrerPolicy ?? null }));
    console.log('   share page: Referrer-Policy header "no-referrer", meta tags ' + JSON.stringify(metas.metas));
    await Vv.ctx.close();
    const D = await L.visit(b, '/s/' + extra.token, 'D', { wait: false }); await sleep(3000);
    const dm = await L.pageMessage(D.page);
    check('29i built app: a link that was turned off shows "This link doesn\'t work any more." — not the sign-in page', !!dm && /This link doesn't work any more\./.test(dm) && new URL(D.page.url()).pathname === '/s/' + extra.token, String(dm) + ' at ' + new URL(D.page.url()).pathname.replace(extra.token, '<token>'));
    await L.shot(D.page, 's29-built-dead-link');
    await D.ctx.close();

    // --- the owner signs in and shares
    const octx = await b.createBrowserContext(); const o = await L.newPage(octx, 'O');
    await o.goto(ORIGIN + '/b/' + B.id, { waitUntil: 'domcontentloaded' }); await o.waitForSelector('form[action="/auth/login"]');
    await o.type('#token', PASSWORD); await Promise.all([o.waitForNavigation({ waitUntil: 'domcontentloaded' }), o.click('button[type="submit"]')]);
    await ready(o);
    check('29j the owner signs in and lands on the board they asked for', new URL(o.url()).pathname === '/b/' + B.id && (await L.shareButton(o))?.label === 'Shared', o.url().replace(B.id, '<id>') + ' ' + JSON.stringify(await L.shareButton(o)));
    await L.openShare(o); await L.clickButton(o, 'New edit link'); await o.waitForFunction(() => document.querySelectorAll('.ShareLinks__row').length === 2); await sleep(300);
    const rows = await L.shareRows(o); const url = rows.find(r => r.access === 'edit')?.url || '';
    check('29j2 the Share dialog works there; the address shown starts with this server\'s own', url.startsWith(ORIGIN + '/s/') && rows.length === 2, url.slice(0, 40) + '…');
    await L.shot(o, 's29-built-share-dialog');
    const Z = await visit(b, url.replace(ORIGIN, ''), 'Z'); await sleep(1500);
    check('29j3 and that address opens the board for a stranger', (await Z.page.$eval('.BoardHeader__name', e => e.textContent.trim())) === 'Zebra-private-B' && (await L.status(Z.page)) === 'saved');
    await Z.ctx.close();
    // the owner, signed in, opening someone's view link in the same browser: treated as a visitor
    const ov = await L.newPage(octx, 'OV'); const ovReqs = L.recordApi(ov); await ov.goto(ORIGIN + view.path, { waitUntil: 'domcontentloaded' }); await ready(ov); await sleep(2500);
    check('29k the owner opening a view link in their signed-in browser gets the visitor\'s view (View only, no owner requests)', !!(await ov.$('[data-testid="board-view-only"]')) && !(await ov.$('.BoardHeader__boards')) && ovReqs.every(r => r.path.startsWith('/api/shares/')), JSON.stringify(ovReqs.filter(r => !r.path.startsWith('/api/shares/')).map(r => r.path)));
    await octx.close();
  }
} finally { L.dump(); if (b) await b.close(); server.kill('SIGTERM'); await sleep(500); fs.rmSync(dir, { recursive: true, force: true }); }
