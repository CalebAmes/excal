// s39  live collaboration on a server WITH a password (API_TOKEN) and the BUILT app — as the owner will run it.
// Starts its own server (PROD_PORT, default 3302, fresh database in /tmp, stopped at the end); does not use the test instance.
//   build once:  cd excalidraw-app && VITE_APP_DISABLE_SENTRY=true ../node_modules/.bin/vite build --outDir /tmp/selfhost-build-verify
// Checks: owner sockets need the password (Bearer) or the login cookie, share sockets need only the link; a wrong/made-up
// cookie, the link's token as a password, another site's Origin are refused; in browsers the signed-in owner (two browsers) and a
// view-link visitor see each other live; a signed-out browser gets no live connection to the board.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createHmac } from 'node:crypto';
const PORT = process.env.PROD_PORT || '3302';
const BUILD = process.env.BUILD || '/tmp/selfhost-build-verify';
const HAVE_BUILD = fs.existsSync(BUILD + '/index.html');
const ORIGIN = 'http://localhost:' + PORT;
process.env.APP = ORIGIN; process.env.API = ORIGIN + '/api';
const L = await import('./lib.mjs');
const { sleep, check, liveSocket } = L;
const PASSWORD = 'sekrit-' + Math.random().toString(36).slice(2);
const OWNER = { Authorization: 'Bearer ' + PASSWORD };
const SESSION = createHmac('sha256', PASSWORD).update('excalidraw-selfhost-session-v1').digest('base64url');
if (await fetch(ORIGIN + '/api/health').then(r => r.ok, () => false)) { console.log('something already answers on ' + ORIGIN + ' — stop it or set PROD_PORT'); process.exit(1); }
const dir = fs.mkdtempSync('/tmp/e2e-prod-live-');
const server = spawn('node', ['--disable-warning=ExperimentalWarning', 'src/index.ts'], { cwd: new URL('../server', import.meta.url).pathname, stdio: ['ignore', fs.openSync(dir + '/server.log', 'w'), fs.openSync(dir + '/server.log', 'a')],
  env: { ...process.env, PORT, DB_PATH: dir + '/a.db', API_TOKEN: PASSWORD, ...(HAVE_BUILD ? { STATIC_DIR: BUILD } : {}) } });
const owner = async (path, opts = {}) => { const r = await fetch(ORIGIN + '/api' + path, { ...opts, headers: { 'content-type': 'application/json', ...OWNER }, body: opts.json ? JSON.stringify(opts.json) : undefined }); return r.json(); };
let b = null;
try {
  for (let i = 0; i < 50 && !(await fetch(ORIGIN + '/api/health').then(r => r.ok, () => false)); i++) await sleep(200);
  const A = (await owner('/boards', { method: 'POST', json: { name: 'Live with a password', elements: [{ id: 'r', type: 'rectangle', x: 300, y: 200, width: 200, height: 120 }] } })).board;
  const view = (await owner('/boards/' + A.id + '/shares', { method: 'POST', json: { access: 'view' } })).share;
  const edit = (await owner('/boards/' + A.id + '/shares', { method: 'POST', json: { access: 'edit' } })).share;
  const tryOwner = async (headers, origin) => { const s = liveSocket('board=' + A.id, { headers, origin }); const c = await Promise.race([s.closed, s.opened.then(ok => ok ? 'open' : null)]); const r = c === 'open' ? 'open' : (await s.closed).status; s.close(); return r; };
  const ways = { 'nothing': {}, 'a wrong password': { Authorization: 'Bearer nope' }, 'the edit link token as Bearer': { Authorization: 'Bearer ' + edit.token }, 'the edit token as cookie': { Cookie: 'excalidraw_session=' + edit.token }, 'a made-up cookie': { Cookie: 'excalidraw_session=abc' }, 'the password itself as cookie': { Cookie: 'excalidraw_session=' + PASSWORD } };
  const res = {}; for (const [k, h] of Object.entries(ways)) res[k] = await tryOwner(h);
  check('39a owner socket without the password: refused 401 every way', Object.values(res).every(v => v === 401), JSON.stringify(res));
  check('39b owner socket with Bearer password / with the login cookie: open', (await tryOwner(OWNER)) === 'open' && (await tryOwner({ Cookie: 'excalidraw_session=' + SESSION })) === 'open');
  check('39c … but from another site\'s page, even with the cookie: 403', (await tryOwner({ Cookie: 'excalidraw_session=' + SESSION }, 'https://evil.example')) === 403);
  const vs = liveSocket('share=' + view.token); const vw = await vs.hello('Visitor'); vs.close();
  const es = liveSocket('share=' + edit.token); const ew = await es.hello('Editor');
  es.send({ type: 'save', reqId: 'e', elements: [{ type: 'ellipse', x: 0, y: 0, width: 10, height: 10 }] }); const saved = await es.next('saved'); es.close();
  check('39d share sockets work without the password (view + edit, edit can save)', vw?.access === 'view' && ew?.access === 'edit' && saved?.results?.[0]?.status === 'created');
  if (!HAVE_BUILD) { console.log('no build in ' + BUILD + ': browser part skipped'); }
  else {
    b = await L.launch();
    const signIn = async (tag) => { const ctx = await b.createBrowserContext(); const p = await L.newPage(ctx, tag); const f = await L.recordFrames(p);
      await p.goto(ORIGIN + '/b/' + A.id, { waitUntil: 'domcontentloaded' }); await p.waitForSelector('form[action="/auth/login"]');
      await p.type('#token', PASSWORD); await Promise.all([p.waitForNavigation({ waitUntil: 'domcontentloaded' }), p.click('button[type="submit"]')]);
      await p.waitForSelector('canvas.interactive', { timeout: 60000 }); await p.waitForSelector('[data-testid="board-save-status"]', { timeout: 60000 }); await sleep(1000); return { p, f, ctx }; };
    const O1 = await signIn('Owner 1'), O2 = await signIn('Owner 2');
    const nAv = (p) => p.$$eval('.UserList .UserList__collaborator', es => es.length).catch(() => 0);
    check('39e built app: two signed-in browsers see each other (one avatar each)', !!(await L.waitFor(async () => (await nAv(O1.p)) === 1 && (await nAv(O2.p)) === 1, 10000)));
    const w1 = O1.f.received.find(m => m.type === 'welcome');
    check('39e2 their live socket goes through the same port as the page and says access owner', w1?.access === 'owner' && O1.f.sockets.some(s => s.url.startsWith('ws://localhost:' + PORT + '/api/live?board=')), JSON.stringify(O1.f.sockets.map(s => s.url.replace(A.id, '<id>'))));
    const V = await L.visit(b, view.path, 'Visitor', { wait: false }); const fV = await L.recordFrames(V.page);
    await V.page.reload({ waitUntil: 'domcontentloaded' }); await V.page.waitForSelector('[data-testid="board-view-only"]', { timeout: 60000 }); await sleep(1500);
    check('39f a view visitor (no password) joins: owners see 2 people, the visitor sees 2', !!(await L.waitFor(async () => (await nAv(O1.p)) === 2 && (await nAv(V.page)) === 2, 10000)));
    // owner draws; the visitor sees it (no window.h in the built app: the visitor's frames show it)
    await L.drawRect(O1.p, 600, 500, 700, 580); await sleep(1500);
    check('39f2 the owner draws: it reaches the visitor over the socket', fV.received.some(m => m.type === 'changes' && m.elements?.some(e => e.type === 'rectangle')));
    check('39f3 the visitor\'s page sent no save', !fV.sent.some(m => m.type === 'save'));
    // a signed-out browser trying the board's socket from a page of this site
    const S = await L.newPage(await b.createBrowserContext(), 'Stranger'); await S.goto(ORIGIN + view.path, { waitUntil: 'domcontentloaded' }); await sleep(1500);
    const tryWs = await S.evaluate((id) => new Promise(res => { const ws = new WebSocket('ws://' + location.host + '/api/live?board=' + id); ws.onopen = () => res('open'); ws.onerror = () => res('refused'); setTimeout(() => res('timeout'), 5000); }), A.id);
    check('39g a signed-out browser (on a view link page) cannot open the owner socket of the board', tryWs === 'refused', tryWs);
    await L.shot(O1.p, 's39-built-owner-with-visitor');
  }
} finally {
  if (b) await b.close();
  server.kill('SIGTERM'); await sleep(500);
  console.log('server log: ' + dir + '/server.log');
  L.dump();
}
process.exit(0);
