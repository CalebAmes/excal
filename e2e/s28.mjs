// share links, what a token can and cannot reach (test instance, no server password): tokens are long and random; a view
// token cannot write by any request; an edit token cannot rename or touch another board; no reply to a visitor names the
// board id, another board or another link; files; and the token does not travel to other sites (Referer) from a shared board
import * as L from './lib.mjs';
import http from 'node:http';
const { sleep, check } = L;
const b = await L.launch();
const PNG = 'data:image/png;base64,' + L.fileB64('test.png');
const seen = []; // every reply to a visitor's request: looked through for leaks at the end
const sh = async (token, path = '', opts = {}) => { const go = () => fetch(L.API + '/shares/' + token + path, { ...opts, headers: { ...(opts.json !== undefined ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) }, body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body });
  const r = await go().catch(async () => { await sleep(300); return go(); }); // (a connection the server closed after refusing a big upload: ask again)
  const text = opts.binary ? '(bytes)' : await r.text(); const headers = JSON.stringify([...r.headers]); seen.push({ what: (opts.method || 'GET') + ' …' + path, status: r.status, text, headers });
  let body = null; try { body = JSON.parse(text); } catch {} return { status: r.status, body, text, headers: r.headers }; };
// a tiny site on another origin that notes the Referer of whatever asks it
const refs = []; const site = http.createServer((q, s) => { refs.push({ url: q.url, referer: q.headers.referer ?? null }); s.setHeader('access-control-allow-origin', '*'); s.setHeader('content-type', 'text/html'); s.end('<title>outside</title>outside'); });
await new Promise(r => site.listen(0, '127.0.0.1', r)); const OUT = 'http://127.0.0.1:' + site.address().port;
try {
  const A = (await L.api('/boards', { method: 'POST', body: { name: 'Scope A', elements: [{ id: 'a-rect', type: 'rectangle', x: 100, y: 100, width: 200, height: 120 }] } })).board;
  const B = (await L.api('/boards', { method: 'POST', body: { name: 'Zebra-private-B', elements: [{ id: 'b-rect', type: 'rectangle', x: 0, y: 0, width: 50, height: 50 }] } })).board;
  await L.api('/boards/' + B.id + '/files/secretfile', { method: 'PUT', body: { mimeType: 'image/png', dataURL: PNG } });
  await L.api('/boards/' + A.id + '/files/afile', { method: 'PUT', body: { mimeType: 'image/png', dataURL: PNG } });
  await L.api('/boards/' + A.id + '/elements', { method: 'POST', body: { elements: [{ id: 'a-img', type: 'image', x: 400, y: 300, width: 60, height: 60, fileId: 'afile', status: 'saved' }] } }); // (a file is served through a link only while a picture on the board uses it)
  await L.api('/boards/' + B.id + '/elements', { method: 'POST', body: { elements: [{ id: 'b-img', type: 'image', x: 400, y: 300, width: 60, height: 60, fileId: 'secretfile', status: 'saved' }] } });
  const view = await L.makeShare(A.id, 'view'), edit = await L.makeShare(A.id, 'edit'), viewB = await L.makeShare(B.id, 'view');

  // --- tokens
  const many = []; for (let i = 0; i < 40; i++) many.push((await L.makeShare(B.id, i % 2 ? 'view' : 'edit')).token);
  const chars = new Set(many.join(''));
  check('28a tokens: 43 URL-safe characters (256 random bits), all different, drawing on the whole alphabet', many.every(t => /^[A-Za-z0-9_-]{43}$/.test(t)) && new Set(many).size === 40 && chars.size > 55 && new Set(many.map(t => t.slice(0, 4))).size === 40, many[0] + ' … ' + chars.size + ' different characters');
  for (const t of many) await L.revokeShare(t);
  check('28a2 the board\'s id is no key: /api/shares/<board id> is a dead link', (await sh(A.id)).status === 404 && (await sh(B.id, '/elements')).status === 404);

  // --- a view token cannot write, by any request
  // (the preview fields are left out of the comparison: another tab's boards dialog may store a preview for this board meanwhile; 28b4 checks the preview)
  const snap = async () => { const x = await L.api('/boards/' + A.id); const t = { rev: x.board.thumbnailRev, at: x.board.thumbnailUpdatedAt }; delete x.board.thumbnailRev; delete x.board.thumbnailUpdatedAt; return { json: JSON.stringify(x), t }; };
  const before = (await snap()).json; const nBoards0 = (await L.api('/boards?trashed=true')).boards.length + (await L.api('/boards')).boards.filter(x => x.name.startsWith('Scope A')).length;
  const tries = [
    ['POST', '/elements', { json: { elements: [{ type: 'rectangle', x: 1, y: 1, width: 9, height: 9 }] } }],
    ['POST', '/elements', { json: { elements: [{ id: 'a-rect', isDeleted: true }] } }],
    ['POST', '/elements', { json: { elements: [] } }],
    ['PATCH', '', { json: { appState: { viewBackgroundColor: '#000000' } } }],
    ['PATCH', '', { json: { name: 'hacked' } }],
    ['PATCH', '', { json: {} }],
    ['PUT', '/files/newfile', { json: { mimeType: 'image/png', dataURL: PNG } }],
    ['PUT', '/files/afile', { body: Buffer.from(L.fileB64('test.png'), 'base64'), headers: { 'content-type': 'image/png' } }],
    ['PUT', '/thumbnail?rev=1', { body: Buffer.from(L.fileB64('test.png'), 'base64'), headers: { 'content-type': 'image/png' } }],
    ['PUT', '/thumbnail', { body: 'x', headers: { 'content-type': 'text/plain' } }],
    ['POST', '/elements', { body: '{not json', headers: { 'content-type': 'application/json' } }],
  ];
  const out = []; for (const [m, p, o] of tries) { const r = await sh(view.token, p, { method: m, ...o }); out.push(m + ' …' + p + ' → ' + r.status + ' ' + (r.body?.error?.code || '')); }
  check('28b view token: every writing request (elements, settings, name, files, preview; valid or not) is refused with 403 "forbidden"', out.every(o => / → 403 forbidden$/.test(o)), out.filter(o => !/ → 403 forbidden$/.test(o)).join(' | ') || 'all ' + out.length + ' refused');
  check('28b2 …and the board is byte for byte what it was (rev, shapes, settings, files)', (await snap()).json === before);
  const t1 = (await snap()).t; await sh(view.token, '/thumbnail?rev=1', { method: 'PUT', body: Buffer.from(L.fileB64('test.png'), 'base64'), headers: { 'content-type': 'image/png' } }); const t2 = (await snap()).t;
  check('28b4 nor its preview picture', JSON.stringify(t1) === JSON.stringify(t2), JSON.stringify([t1, t2]));
  for (const [m, p] of [['DELETE', '/elements/a-rect'], ['DELETE', '/thumbnail'], ['DELETE', '/files/afile'], ['POST', '/restore'], ['POST', '/duplicate'], ['GET', '/export'], ['GET', '/shares'], ['POST', '/shares'], ['GET', '/files'], ['GET', '/thumbnail']]) {
    for (const tk of [view.token, edit.token]) { const r = await sh(tk, p, { method: m, ...(m === 'POST' ? { json: { access: 'edit' } } : {}) }); if (r.status !== 404) check('28b3 ' + m + ' /api/shares/<token>' + p + ' does not exist', false, String(r.status)); }
  }
  check('28b3 the owner\'s other verbs have no twin under /api/shares/<token>/… (delete a shape, preview, restore, duplicate, export, links, file list): all 404, board unchanged', (await snap()).json === before && (await L.api('/boards?trashed=true')).boards.length + (await L.api('/boards')).boards.filter(x => x.name.startsWith('Scope A')).length === nBoards0);

  // --- an edit token: this board's shapes, settings, files and preview — nothing else
  const r1 = await sh(edit.token, '', { method: 'PATCH', json: { name: 'Renamed by visitor' } });
  const r2 = await sh(edit.token, '', { method: 'PATCH', json: { appState: { viewBackgroundColor: '#123456' }, name: 'Renamed by visitor' } });
  let a = await L.api('/boards/' + A.id);
  check('28c edit token cannot rename: PATCH with a name → 403, and nothing of that request is applied (not the colour sent along either)', r1.status === 403 && r2.status === 403 && a.board.name === 'Scope A' && a.appState.viewBackgroundColor !== '#123456', r1.status + ' ' + r2.status + ' name ' + a.board.name + ' bg ' + a.appState.viewBackgroundColor);
  const r3 = await sh(edit.token, '', { method: 'PATCH', json: { appState: { viewBackgroundColor: '#abcdef' }, trashedAt: '2020-01-01T00:00:00.000Z', id: B.id, shareCount: 0, rev: 999, createdAt: 'x' } });
  a = await L.api('/boards/' + A.id);
  check('28c2 PATCH settings works; extra fields (trashedAt, id, rev …) change nothing', r3.status === 200 && a.appState.viewBackgroundColor === '#abcdef' && a.board.trashedAt === null && a.board.id === A.id && a.board.rev < 100 && a.board.shareCount === 2, r3.status + ' ' + JSON.stringify(a.board));
  check('28c3 its reply names no id: ' + JSON.stringify(Object.keys(r3.body?.board || {})), r3.body && !('id' in r3.body.board) && !('shareCount' in r3.body.board) && !('trashedAt' in r3.body.board));
  const r4 = await sh(edit.token, '', { method: 'PATCH', json: {} }), r5 = await sh(edit.token, '', { method: 'PATCH', json: { appState: 'x' } }), r5b = await sh(edit.token, '', { method: 'PATCH', json: { appState: { name: 'Sneaky', viewBackgroundColor: '#abcdef' } } });
  a = await L.api('/boards/' + A.id);
  check('28c4 odd PATCH bodies ({}; appState not an object; a "name" hidden inside appState) never rename and never break (no 5xx)', [r4, r5, r5b].every(r => r.status < 500) && a.board.name === 'Scope A', [r4, r5, r5b].map(r => r.status + ' ' + (r.body?.error?.message || 'ok')).join(' | ') + ' name: ' + a.board.name + ' appState: ' + JSON.stringify(a.appState));
  const bBefore = JSON.stringify(await L.api('/boards/' + B.id));
  const r6 = await sh(edit.token, '/elements', { method: 'POST', json: { elements: [{ id: 'b-rect', isDeleted: true }, { id: 'b-rect2', type: 'rectangle', x: 1, y: 1, width: 5, height: 5, boardId: B.id, board_id: B.id }], boardId: B.id, id: B.id } });
  a = await L.api('/boards/' + A.id);
  check('28d edit token on board A naming board B\'s shape id and "boardId": B is untouched; the shapes land on A or are refused', JSON.stringify(await L.api('/boards/' + B.id)) === bBefore && r6.status < 500, r6.status + ' ' + JSON.stringify(r6.body?.results || r6.body?.error) + '; A now has ' + a.elements.map(e => e.id).join(','));
  // --- files
  const f1 = await sh(view.token, '/files/secretfile', { binary: true }), f2 = await sh(edit.token, '/files/secretfile', { binary: true }), f3 = await sh(view.token, '/files/afile', { binary: true });
  check('28e a file of board B is not served through a link to board A (404); A\'s own file is', f1.status === 404 && f2.status === 404 && f3.status === 200 && f3.headers.get('content-type') === 'image/png', f1.status + ' ' + f2.status + ' ' + f3.status);
  check('28e2 files come with nosniff and a sandboxing Content-Security-Policy (a crafted SVG cannot run script on this site)', f3.headers.get('x-content-type-options') === 'nosniff' && /sandbox/.test(f3.headers.get('content-security-policy') || ''), f3.headers.get('content-security-policy'));
  const up = [];
  for (const [id, o] of [['evil.html', { body: '<script>alert(1)</script>', headers: { 'content-type': 'text/html' } }], ['evil2', { json: { mimeType: 'text/html', dataURL: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==' } }], ['evil3', { json: { mimeType: 'image/png', dataURL: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==' } }], ['..%2F..%2Fx', { json: { mimeType: 'image/png', dataURL: PNG } }], ['a%2Fb', { json: { mimeType: 'image/png', dataURL: PNG } }], ['x'.repeat(300), { json: { mimeType: 'image/png', dataURL: PNG } }]]) {
    const r = await sh(edit.token, '/files/' + id, { method: 'PUT', ...o }); let served = null;
    if (r.status < 300) { await sh(edit.token, '/elements', { method: 'POST', json: { elements: [{ id: 'el-' + id, type: 'image', x: 0, y: 0, width: 10, height: 10, fileId: id, status: 'saved' }] } }); const g = await fetch(L.API + '/shares/' + edit.token + '/files/' + id); served = g.headers.get('content-type'); await sh(edit.token, '/elements', { method: 'POST', json: { elements: [{ id: 'el-' + id, isDeleted: true }] } }); }
    up.push({ id: id.slice(0, 14), status: r.status, served }); }
  check('28e3 an edit token cannot store a web page as a "picture" or use odd file ids (refused, or at least never served as text/html)', up.every(u => u.status >= 400 || (u.served && !/html|javascript|xml(?!.*svg)/.test(u.served) )) && up.slice(3).every(u => u.status >= 400), JSON.stringify(up));
  // (sent on a connection of its own: the server drops the connection of a refused big upload, and a later request on it would fail)
  const big = await new Promise((res) => { const u = new URL(L.API + '/shares/' + edit.token + '/thumbnail?rev=1'); const body = Buffer.alloc(2 * 1024 * 1024 + 10, 1);
    const q = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'PUT', agent: false, headers: { 'content-type': 'image/png', 'content-length': body.length, connection: 'close' } }, (r) => { let t = ''; r.on('data', c => t += c); r.on('end', () => { seen.push({ what: 'PUT …/thumbnail (2 MB)', status: r.statusCode, text: t, headers: JSON.stringify(r.headers) }); res({ status: r.statusCode }); }); });
    q.on('error', () => res({ status: 0 })); q.end(body); });
  const badT = await sh(edit.token, '/thumbnail?rev=1', { method: 'PUT', body: '<svg onload=alert(1)>', headers: { 'content-type': 'image/svg+xml' } });
  check('28e4 preview through an edit link: over 2 MB → 413, not a PNG/WebP/JPEG → 400', big.status === 413 && badT.status === 400, big.status + ' ' + badT.status);

  // --- what the owner deleted before sharing stays deleted for visitors: text, pictures, and no bringing back by id
  const G = (await L.api('/boards', { method: 'POST', body: { name: 'Had a secret', elements: [{ id: 'gone-text', type: 'text', x: 10, y: 10, text: 'SECRET-PASSWORD-123' }, { id: 'stays', type: 'rectangle', x: 10, y: 80, width: 50, height: 50 }] } })).board;
  await L.api('/boards/' + G.id + '/files/gonepic', { method: 'PUT', body: { mimeType: 'image/png', dataURL: PNG } });
  await L.api('/boards/' + G.id + '/elements', { method: 'POST', body: { elements: [{ id: 'gone-img', type: 'image', x: 100, y: 10, width: 40, height: 40, fileId: 'gonepic', status: 'saved' }] } });
  await L.api('/boards/' + G.id + '/elements/gone-text', { method: 'DELETE' }); await L.api('/boards/' + G.id + '/elements/gone-img', { method: 'DELETE' });
  const gv = await L.makeShare(G.id, 'view'), ge = await L.makeShare(G.id, 'edit');
  const feeds = []; for (const q of ['', '/elements', '/elements?since=0', '/elements?since=1', '/elements?since=3', '?includeDeleted=true', '/elements?includeDeleted=true&since=0']) { const r = await sh(gv.token, q); if (/SECRET-PASSWORD-123/.test(r.text)) feeds.push('GET …' + q); }
  check('28e5 a text deleted before the link was made cannot be read through it (not in the load, not in the "changes since" feed)', feeds.length === 0, 'readable via: ' + feeds.join(', '));
  const feed0 = (await sh(gv.token, '/elements?since=0')).body.elements || [];
  const tt = feed0.find(e => e.id === 'gone-text');
  check('28e5b what the feed says about it is an empty shell: no words, no place, no size', tt && tt.isDeleted === true && !tt.text && !tt.originalText && tt.x === 0 && tt.y === 0 && !tt.width && !tt.height, JSON.stringify(tt && { text: tt.text, originalText: tt.originalText, x: tt.x, y: tt.y, w: tt.width, h: tt.height, isDeleted: tt.isDeleted }));
  const ownerFeed = (await L.api('/boards/' + G.id + '/elements?since=0')).elements.find(e => e.id === 'gone-text');
  check('28e5c (the owner\'s own feed still has it in full: other tabs of the owner and scripts are unaffected)', ownerFeed?.text === 'SECRET-PASSWORD-123');
  const tomb = feed0.find(e => e.id === 'gone-img');
  const listed = ((await sh(gv.token)).body.files || []).map(x => x.id);
  const pic = await sh(gv.token, '/files/gonepic', { binary: true }), pic2 = await sh(ge.token, '/files/gonepic', { binary: true });
  check('28e6 nor a deleted picture: its file is not listed, not named in the feed, and not served (404)', !listed.includes('gonepic') && !(tomb && tomb.fileId) && pic.status === 404 && pic2.status === 404, 'listed: ' + JSON.stringify(listed) + '; feed names fileId: ' + (tomb ? tomb.fileId : '(no tombstone)') + '; GET → ' + pic.status + ' (view) ' + pic2.status + ' (edit)');
  const back = await sh(ge.token, '/elements', { method: 'POST', json: { elements: [{ id: 'gone-text', isDeleted: false }] } });
  const liveNow = (await L.api('/boards/' + G.id)).elements.map(e => e.id + (e.text ? ':' + e.text : ''));
  check('28e7 an edit link cannot bring a deleted shape back by naming its id', !liveNow.some(x => /SECRET/.test(x)), back.status + ' ' + JSON.stringify(back.body?.results || back.body?.error) + '; live now: ' + liveNow.join(', '));
  if (liveNow.some(x => /SECRET/.test(x))) await L.api('/boards/' + G.id + '/elements/gone-text', { method: 'DELETE' });
  // …while deletions made from now on still reach an open visitor tab (the feed must keep naming what went away)
  await L.api('/boards/' + G.id + '/elements/stays', { method: 'DELETE' });
  const feed1 = (await sh(gv.token, '/elements?since=' + ((await sh(gv.token)).body.board.rev - 1))).body.elements || [];
  check('28e8 the feed still tells visitors THAT a shape was deleted (id, version, isDeleted), so open tabs drop it', feed1.some(e => e.id === 'stays' && e.isDeleted === true && typeof e.version === 'number'), JSON.stringify(feed1.map(e => ({ id: e.id, isDeleted: e.isDeleted, version: e.version }))));
  await L.api('/boards/' + G.id + '?permanent=true', { method: 'DELETE' });

  // --- more replies for the leak check: reads, and every error a visitor can provoke
  await sh(view.token); await sh(view.token, '/elements'); await sh(view.token, '/elements?since=0'); await sh(edit.token); await sh(edit.token, '/elements?since=0');
  await sh(view.token, '/elements?since=-1'); await sh(view.token, '/elements?since=abc'); await sh(view.token, '/files/nope'); await sh(edit.token, '/files/nope');
  await sh(edit.token, '/elements', { method: 'POST', json: { elements: [{ type: 'nonsense' }] } }); await sh(edit.token, '/elements', { method: 'POST', json: { elements: 'x' } }); await sh(edit.token, '/elements', { method: 'POST', json: {} });
  await sh(edit.token, '/elements', { method: 'POST', body: '{bad', headers: { 'content-type': 'application/json' } }); await sh(edit.token, '/elements', { method: 'POST', json: { elements: [{ id: 'nope', x: 5 }] } });
  await sh(edit.token, '/elements', { method: 'POST', json: { elements: [{ type: 'image', x: 1, y: 1, width: 5, height: 5, fileId: 'missing-file' }] } });
  await sh(edit.token, '/thumbnail?rev=abc', { method: 'PUT', body: 'x', headers: { 'content-type': 'image/png' } }); await sh(edit.token, '/thumbnail?rev=99999', { method: 'PUT', body: Buffer.from(L.fileB64('test.png'), 'base64'), headers: { 'content-type': 'image/png' } });
  await sh(edit.token, '/nothing-here'); await sh(edit.token, '', { method: 'PATCH', body: 'x' }); await sh(edit.token, '', { method: 'PATCH', json: { appState: { gridSize: 'x' } } });
  await sh(edit.token, '/elements', { method: 'POST', json: { elements: [{ type: 'rectangle', x: 1, y: 1, width: 5, height: 5 }] } });
  const secrets = { 'board id': A.id, 'other board id': B.id, 'other board name': 'Zebra-private-B', 'other link (view)': view.token, 'other board link': viewB.token, 'other board file': 'secretfile' };
  const leaks = []; for (const s of seen) for (const [k, v] of Object.entries(secrets)) { const own = s === undefined; if ((s.text.includes(v) || s.headers.includes(v)) && !(k === 'other link (view)' && /no API endpoint/.test(s.text)) && !(k === 'other board file' && /\/files\/secretfile/.test(s.what))) leaks.push(k + ' in ' + s.what + ' (' + s.status + '): ' + s.text.slice(0, 160)); }
  check('28f none of the ' + seen.length + ' replies a visitor got (data and errors, bodies and headers) names the board id, another board, or another link', leaks.length === 0, leaks.slice(0, 4).join(' || '));
  const five = seen.filter(s => s.status >= 500);
  check('28f2 and none was a server error (5xx)', five.length === 0, five.map(s => s.what + ' ' + s.status + ' ' + s.text.slice(0, 100)).join(' | '));
  const cached = seen.filter(s => /application\/json/.test(s.headers) && !/no-store/.test(s.headers));
  check('28f3 every JSON reply to a visitor says Cache-Control: no-store', cached.length === 0, cached.map(s => s.what + ' ' + s.status).join(' | '));
  const ownerList = await fetch(L.API + '/boards/' + A.id + '/shares'), ownerNew = await fetch(L.API + '/boards/' + A.id + '/shares', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"access":"view"}' });
  const nw = (await ownerNew.json()).share; await L.revokeShare(nw.token);
  check('28f4 the owner\'s replies that carry tokens (list of links, new link) are not cacheable either', /no-store/.test(ownerList.headers.get('cache-control') || '') && /no-store/.test(ownerNew.headers.get('cache-control') || ''), 'list: ' + ownerList.headers.get('cache-control') + ', new: ' + ownerNew.headers.get('cache-control'));

  // --- in the browser: the token does not leave with the visitor
  await L.api('/boards/' + A.id + '/elements', { method: 'POST', body: { elements: [{ id: 'linked', type: 'rectangle', x: 400, y: 100, width: 160, height: 100, backgroundColor: '#a5d8ff', link: OUT + '/from-shape-link' }] } });
  // a shape whose link is script, put there by someone with the edit link: clicking it must run nothing
  await sh(edit.token, '/elements', { method: 'POST', json: { elements: [{ id: 'evil-link', type: 'rectangle', x: 400, y: 480, width: 160, height: 100, backgroundColor: '#ffc9c9', link: 'javascript:window.__pwned=1' }, { id: 'evil-link2', type: 'rectangle', x: 700, y: 480, width: 160, height: 100, link: 'data:text/html,<script>opener.__pwned=2</script>' }] } });
  const { page: v, ctx } = await L.visit(b, view.path, 'V'); await sleep(1500);
  const metas = await v.evaluate(() => [...document.querySelectorAll('meta[name="referrer"]')].map(m => m.content));
  console.log('   referrer meta tags on the share page: ' + JSON.stringify(metas));
  await v.evaluate((u) => fetch(u + '/fetch', { mode: 'no-cors' }).catch(() => {}), OUT); await v.evaluate((u) => new Promise(r => { const i = new Image(); i.onload = i.onerror = r; i.src = u + '/img'; }), OUT);
  // the link on a shape: click its icon (top right of the shape), as a visitor would
  const pos = await v.evaluate(() => { const e = window.h.elements.find(e => e.id === 'linked'); const s = window.h.state; return { x: (e.x + e.width + s.scrollX) * s.zoom.value, y: (e.y + s.scrollY) * s.zoom.value }; });
  const popup = new Promise(r => { const h = async t => { if (t.type() === 'page' && t.url() !== v.url()) { b.off('targetcreated', h); r(await t.page()); } }; b.on('targetcreated', h); setTimeout(() => r(null), 6000); });
  await v.mouse.move(pos.x + 4, pos.y - 12); await sleep(200); await v.mouse.move(pos.x + 8, pos.y - 8); await sleep(400); await v.mouse.click(pos.x + 8, pos.y - 8);
  const pop = await popup; await sleep(1200);
  const popRef = pop ? await pop.evaluate(() => ({ referrer: document.referrer, opener: !!window.opener })).catch(() => null) : null;
  if (pop) await pop.close().catch(() => {});
  const opened = []; const onTab = (t) => { if (t.type() === 'page') opened.push(t.url()); }; b.on('targetcreated', onTab);
  for (const id of ['evil-link', 'evil-link2']) { const ep = await v.evaluate((id) => { const e = window.h.elements.find(e => e.id === id); const s = window.h.state; return e ? { x: (e.x + e.width + s.scrollX) * s.zoom.value, y: (e.y + s.scrollY) * s.zoom.value, link: e.link } : null; }, id);
    if (ep) { await v.mouse.move(ep.x + 4, ep.y - 12); await sleep(200); await v.mouse.move(ep.x + 8, ep.y - 8); await sleep(400); await v.mouse.click(ep.x + 8, ep.y - 8); await sleep(700); await v.keyboard.press('Escape'); } }
  const pw = await v.evaluate(() => ({ pwned: window.__pwned ?? null, path: location.pathname.startsWith('/s/'), links: window.h.elements.filter(e => /^evil/.test(e.id)).map(e => e.link) }));
  await sleep(500); b.off('targetcreated', onTab);
  for (const pg of await ctx.pages()) if (pg !== v && pg.url() === 'about:blank') await pg.close().catch(() => {});
  check('28g4 a shape link made of script ("javascript:…", "data:text/html…") is defused when the board loads (about:blank) and runs nothing when clicked', pw.pwned === null && pw.path && pw.links.every(l => !/^(javascript|data):/i.test(l || '')) && opened.every(u => u === 'about:blank' || u === ''), JSON.stringify(pw) + ' tabs opened: ' + JSON.stringify(opened));
  // a plain link clicked in the page (same tab), e.g. one of the menu's outside links
  await v.evaluate((u) => { const a = document.createElement('a'); a.href = u + '/anchor'; a.textContent = 'x'; a.id = 'out-link'; document.body.appendChild(a); a.click(); }, OUT); await sleep(1500);
  const fromBoard = refs.filter(r => r.url !== '/favicon.ico'); // (the outside page's own icon request has that page as Referer)
  const tokenOut = refs.filter(r => (r.referer || '').includes(view.token) || (r.referer || '').includes('/s/'));
  console.log('   what the outside site saw: ' + JSON.stringify(refs));
  check('28g requests and clicks from a shared board to another site (fetch, picture, the link on a shape, a plain link) never carry the link\'s address as Referer', fromBoard.length >= 4 && tokenOut.length === 0, fromBoard.length + ' requests seen; with the address: ' + JSON.stringify(tokenOut));
  check('28g2 the link on a shape opened a new tab that cannot reach back (no opener, no referrer)', !!pop && popRef && popRef.referrer === '' && popRef.opener === false, pop ? JSON.stringify(popRef) : 'no new tab opened');
  check('28g3 Referer is left out altogether (policy no-referrer), not just cut down to the site', fromBoard.every(r => r.referer === null), JSON.stringify(fromBoard.map(r => r.url + ': ' + r.referer)));
  await ctx.close();

  // --- addresses that are almost a share link
  for (const [label, path, want] of [['trailing slash', view.path + '/', 'board'], ['query and hash', view.path + '?x=1#y', 'board'], ['upstream #json= hash', view.path + '#json=abc,def', 'board']]) {
    const r = await L.visit(b, path, 'odd', { wait: false }); const ok = await r.page.waitForSelector('[data-testid="board-view-only"]', { timeout: 15000 }).then(() => true, () => false);
    check('28h ' + label + ': still this shared board, view only', ok && (await r.page.title()).startsWith('Scope A'), await r.page.title() + ' ' + r.page.url().replace(view.token, '<token>'));
    await r.ctx.close();
  }
  const tOdd = Date.now() - 1000;
  for (const [label, path] of [['a full stop glued on (as at the end of a sentence)', view.path + '.'], ['a closing bracket glued on', view.path + ')'], ['something after the token', view.path + '/edit'], ['cut short', view.path.slice(0, 20)], ['/s/ alone', '/s/']]) {
    const r = await L.visit(b, path, 'odd', { wait: false }); await sleep(3500);
    const st = { url: new URL(r.page.url()).pathname.replace(view.token, '<token>'), msg: await L.pageMessage(r.page), title: await r.page.title(), ownerUi: !!(await r.page.$('.BoardHeader__boards')), calls: r.reqs.map(q => q.method + ' ' + q.path.replace(view.token, '<token>').replace(/\/api\/boards\/[\w-]+/, '/api/boards/<id>')).slice(0, 6) };
    check('28i ' + label + ': a "link doesn\'t work" page (or the board) — never the owner\'s boards, never a new board', !st.ownerUi && !/^\/b\//.test(st.url) && !st.calls.some(c => /\/api\/boards/.test(c)), JSON.stringify(st));
    await r.ctx.close();
  }
  const fresh = (await L.api('/boards')).boards.filter(x => x.name === 'Untitled' && Date.parse(x.createdAt) >= tOdd); // what the landing page would have made
  check('28i2 none of those addresses created a board', fresh.length === 0, fresh.map(x => x.id).join(','));
  await L.api('/boards/' + B.id + '?permanent=true', { method: 'DELETE' });
} finally { site.close(); L.dump(); await b.close(); await L.removeMadeBoards(); }
