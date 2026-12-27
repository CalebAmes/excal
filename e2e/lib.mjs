
import puppeteer from 'puppeteer-core';
export const APP = process.env.APP || 'http://localhost:3200';
export const API = process.env.API || 'http://localhost:3201/api';
export const CHROME = process.env.CHROME || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome');
export const sleep = (ms) => new Promise(r => setTimeout(r, ms));
export const outside = new Set();
export const problems = [];
// Headless Chrome always reports "hover: none" (as a touch screen does), and then the boards dialog shows the card actions
// as a row under each name instead of on hover. (--blink-settings=primaryHoverType=… does NOT change that in Chrome 131: tried.)
// To test what a person with a mouse sees, run a real window on a throw-away X display:
//   E2E_HEADED=1 xvfb-run -a -s "-screen 0 1600x1200x24" node s17.mjs        (run-all.sh does this)
export const HEADED = !!process.env.E2E_HEADED;
export async function launch() {
  return puppeteer.launch({ executablePath: CHROME, headless: HEADED ? false : 'new',
    args: ['--no-sandbox', '--window-size=1400,900', '--no-first-run', '--no-default-browser-check'], defaultViewport: { width: 1400, height: 900 } });
}
export function watch(page, tag) {
  page.on('console', async m => { if (m.type() === 'error' || m.type() === 'warning') {
    let text = m.text();
    if (/JSHandle@/.test(text)) { try { text = (await Promise.all(m.args().map(a => a.evaluate(v => v instanceof Error ? v.name + ': ' + v.message : typeof v === 'object' ? JSON.stringify(v) : String(v)).catch(() => '?')))).join(' '); } catch {} }
    // warnings: only those that point at a mistake in the app (React warnings come as console.error in dev)
    if (m.type() === 'error' || /error|warning:|deprecated|key/i.test(text)) problems.push(`[${tag}] console.${m.type()}: ${text.slice(0,300)}`); } });
  page.on('pageerror', e => problems.push(`[${tag}] pageerror: ${String(e).slice(0,300)}`));
  page.on('requestfailed', r => { const u = r.url(); problems.push(`[${tag}] requestfailed: ${r.method()} ${u.slice(0,150)} ${r.failure()?.errorText}`); });
  page.on('response', r => { if (r.status() >= 400) problems.push(`[${tag}] HTTP ${r.status()} ${r.request().method()} ${r.url().slice(0,150)}`); });
  page.on('request', r => { try { const h = new URL(r.url()).host; if (h && !/^localhost(:\d+)?$|^127\.0\.0\.1/.test(h)) outside.add(h + ' ' + r.url().slice(0,120)); } catch {} });
  return page;
}
export async function newPage(ctxOrBrowser, tag) {
  const p = await ctxOrBrowser.newPage();
  await p.setViewport({ width: 1400, height: 900 });
  return watch(p, tag);
}
export async function api(path, opts = {}) {
  const r = await fetch(API + path, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers||{}) },
    body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body });
  const t = await r.text(); let out; try { out = JSON.parse(t); } catch { return t; }
  // boards made through this helper are remembered, so a script can clear up after itself: removeMadeBoards()
  if ((opts.method || 'GET') === 'POST' && /^\/boards(\/[\w-]+\/duplicate)?$/.test(path) && out?.board?.id) madeBoards.push(out.board.id);
  return out;
}
export const madeBoards = [];
// delete for good every board this script made with api() (new boards and duplicates); for the end of a script
export async function removeMadeBoards() {
  for (const id of madeBoards.splice(0)) { await fetch(API + '/boards/' + id, { method: 'DELETE' }).catch(() => {}); await fetch(API + '/boards/' + id + '?permanent=true', { method: 'DELETE' }).catch(() => {}); }
}
export async function openBoard(page, id) {
  await page.goto(APP + '/b/' + id, { waitUntil: 'domcontentloaded' });
  await editorReady(page);
}
// the editor is up; on windows wider than 860px that includes the header with the save status (narrower ones have no header)
export async function editorReady(page) {
  await page.waitForSelector('canvas.interactive', { timeout: 60000 });
  await page.waitForFunction(() => window.h && (innerWidth <= 860 || document.querySelector('[data-testid="board-save-status"]')), { timeout: 60000 });
  await sleep(500);
}
// save status: 'saved' | 'saving' | 'offline' | 'error' (the data-status attribute of the small icon next to the board name)
export async function status(page) {
  return page.$eval('[data-testid="board-save-status"]', e => e.dataset.status).catch(() => null);
}
export async function waitStatus(page, want, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if ((await status(page)) === want) return true; await sleep(200); }
  return false;
}
// records every value the status attribute takes from now on (a save can be too quick to catch by polling); read with statusLog()
export async function recordStatus(page) {
  await page.evaluate(() => { window.__st = [document.querySelector('[data-testid="board-save-status"]')?.dataset.status];
    window.__stObs?.disconnect();
    window.__stObs = new MutationObserver(() => { const s = document.querySelector('[data-testid="board-save-status"]')?.dataset.status; if (s && s !== window.__st.at(-1)) window.__st.push(s); });
    window.__stObs.observe(document.querySelector('.BoardHeader'), { subtree: true, attributes: true, childList: true }); });
}
export const statusLog = (page) => page.evaluate(() => window.__st || []);
export async function waitFor(fn, ms = 10000, every = 200) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch {} await sleep(every); }
  return null;
}
// "/" or "/new": wait until the landing page has redirected to a board and the editor is up; returns the board id
export async function land(page, path = '/') {
  await page.goto(APP + path, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => /^\/b\/[\w-]+$/.test(location.pathname), { timeout: 60000 });
  await editorReady(page);
  return boardIdOf(page);
}
export const boardIdOf = (page) => (new URL(page.url()).pathname.match(/^\/b\/([\w-]+)$/) || [])[1] || null;
// ---- boards dialog ----
export const DIALOG = '.BoardsDialog';
export async function dialogOpen(page) { return !!(await page.$(DIALOG)); }
export async function waitDialogLoaded(page) {
  await page.waitForSelector(DIALOG, { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('.BoardsDialog .BoardCard, .BoardsDialog .BoardsDialog__hint:not(:empty)') && !/Loading/.test(document.querySelector('.BoardsDialog__hint')?.textContent || ''), { timeout: 15000 });
  await sleep(300);
}
export async function openDialog(page) {
  if (!(await dialogOpen(page))) await page.click('.BoardHeader__boards');
  await waitDialogLoaded(page);
}
export async function closeDialog(page) {
  if (await dialogOpen(page)) { await page.keyboard.press('Escape'); await page.waitForSelector(DIALOG, { hidden: true, timeout: 5000 }); }
}
export const cardSel = (id) => `.BoardCard[data-board-id="${id}"]`;
// one entry per card. The preview is a background picture holding two cells (light | dark): img = its URL, imgOk = it loads,
// imgW/imgH = its real size; empty = the text shown instead of a picture ("Empty"), if any
export async function cards(page) {
  return page.$$eval('.BoardsDialog .BoardCard', cs => Promise.all(cs.map(async c => {
    const pic = c.querySelector('.BoardCard__image');
    const img = pic ? (pic.style.backgroundImage.match(/url\("?(.*?)"?\)/) || [])[1] || null : null;
    let imgOk = null, imgW = null, imgH = null;
    if (img) { const i = new Image(); i.src = img; await i.decode().then(() => { imgOk = i.naturalWidth > 0; imgW = i.naturalWidth; imgH = i.naturalHeight; }, () => { imgOk = false; }); }
    return { id: c.dataset.boardId, name: c.querySelector('.BoardCard__name')?.textContent ?? null, meta: c.querySelector('.BoardCard__meta')?.textContent ?? null,
      img, imgOk, imgW, imgH, empty: c.querySelector('.BoardCard__empty')?.textContent ?? null, current: c.classList.contains('BoardCard--current') };
  })));
}
// where the drawing sits inside the light (left) cell of a preview: { x0, x1, y0, y1 } as fractions of the cell, ink = share of non-background pixels
export async function inkBox(page, url) {
  return page.evaluate(async (url) => { const i = new Image(); i.src = url; await i.decode(); const c = document.createElement('canvas'); const w = c.width = i.naturalWidth / 2, h = c.height = i.naturalHeight;
    const x = c.getContext('2d'); x.drawImage(i, 0, 0); const d = x.getImageData(0, 0, w, h).data; const bg = [d[0], d[1], d[2]];
    let x0 = w, x1 = -1, y0 = h, y1 = -1, n = 0;
    for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) { const k = (yy * w + xx) * 4; if (Math.abs(d[k] - bg[0]) + Math.abs(d[k + 1] - bg[1]) + Math.abs(d[k + 2] - bg[2]) > 90) { n++; if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (yy < y0) y0 = yy; if (yy > y1) y1 = yy; } }
    const r = (v) => Math.round(v * 100) / 100; return { x0: r(x0 / w), x1: r(x1 / w), y0: r(y0 / h), y1: r(y1 / h), ink: r(n / (w * h)) }; }, url);
}
// colours [r,g,b] at points of a picture; points are given as fractions of its width/height
export async function pixels(page, url, points) {
  return page.evaluate(async (url, points) => { const i = new Image(); i.src = url; await i.decode(); const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight;
    const x = c.getContext('2d'); x.drawImage(i, 0, 0); return points.map(([fx, fy]) => [...x.getImageData(Math.round(fx * (c.width - 1)), Math.round(fy * (c.height - 1)), 1, 1).data].slice(0, 3)); }, url, points);
}
export async function cardOf(page, id) { return (await cards(page)).find(c => c.id === id) || null; }
// hover the card (the actions are only visible then) and click the action with that aria-label
export async function cardAction(page, id, title) {
  await page.$eval(cardSel(id), e => e.scrollIntoView({ block: 'center' }));
  await page.hover(cardSel(id)); await sleep(250);
  await page.click(`${cardSel(id)} [aria-label="${title}"]`);
}
export async function toggleTrash(page) { await page.click('.BoardsDialog__trash-toggle'); await sleep(500); }
export async function dialogError(page) { return page.$eval('.BoardsDialog__error', e => e.textContent).catch(() => null); }
export async function clickButton(page, label, within = 'body') {
  const [b] = await page.$$(`xpath/.//*[self::button or self::a][normalize-space()="${label}"]`);
  if (!b) throw new Error('no button "' + label + '"');
  await b.click();
}
// ---- test API process on 3201 (offline scenarios) ----
import fs from 'node:fs';
import { execSync } from 'node:child_process';
const API_PORT = new URL(API).port;
export const findApi = () => { for (const pid of execSync('pgrep -f src/index.ts || true').toString().trim().split('\n').filter(Boolean)) { try { if (fs.readFileSync('/proc/' + pid + '/environ', 'utf8').includes('PORT=' + API_PORT)) return pid; } catch {} } return null; };
export const startApi = () => { if (API_PORT === '3001') throw new Error('refusing to touch the API on 3001'); execSync('bash -c "{ cd ' + new URL('../server', import.meta.url).pathname + ' && PORT=' + API_PORT + ' DB_PATH=' + (process.env.DB_PATH || '/tmp/verify-db/excalidraw.db') + ' exec setsid nohup node --disable-warning=ExperimentalWarning src/index.ts; } > /tmp/verify-api.log 2>&1 < /dev/null &"'); };
export const stopApi = async () => { if (API_PORT === '3001') throw new Error('refusing to touch the API on 3001'); const pid = findApi(); if (pid) { process.kill(+pid, 'SIGTERM'); await sleep(800); } return pid; };
export const shot = async (page, name, opts = {}) => { fs.mkdirSync(SHOTS, { recursive: true }); // a background tab cannot be photographed (the call hangs); and captureBeyondViewport would resize the page behind our back
  if (await page.evaluate(() => document.visibilityState !== 'visible').catch(() => false)) await page.bringToFront();
  return page.screenshot({ path: SHOTS + '/' + name + '.png', captureBeyondViewport: false, ...opts }); };
export const SHOTS = process.env.SHOTS || '/tmp/e2e-shots';
export async function drawRect(page, x1, y1, x2, y2, key='r') {
  await page.mouse.click(1250, 150).catch(()=>{});
  await page.keyboard.press('Escape');
  await page.keyboard.press(key);
  await page.mouse.move(x1, y1); await page.mouse.down();
  await page.mouse.move((x1+x2)/2, (y1+y2)/2, { steps: 5 });
  await page.mouse.move(x2, y2, { steps: 5 }); await page.mouse.up();
  await page.keyboard.press('Escape');
}
// scene via the excalidraw API exposed? use React internals fallback: read from window.h if present
export async function sceneElements(page) {
  return page.evaluate(() => {
    const h = window.h; // excalidraw exposes window.h in dev
    if (!h) return null;
    return h.elements.filter(e => !e.isDeleted).map(e => ({ id: e.id, type: e.type, x: e.x, y: e.y, w: e.width, h: e.height, version: e.version, bg: e.backgroundColor }));
  });
}
export async function liveElements(id) { return (await api('/boards/' + id)).elements; }
export const report = [];
export function check(name, ok, detail='') { report.push({ name, ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')); }
export function dump() {
  console.log('\n--- problems (' + problems.length + ') ---'); for (const p of problems) console.log(p);
  console.log('--- outside hosts ---'); for (const o of outside) console.log(o);
}
// ---- share links ----
export const SHARE = '.ShareLinksDialog';
export const makeShare = async (boardId, access) => (await api('/boards/' + boardId + '/shares', { method: 'POST', body: { access } })).share;
export const listShares = async (boardId) => (await api('/boards/' + boardId + '/shares')).shares;
export const revokeShare = (token) => api('/shares/' + token, { method: 'DELETE' });
export const shareDialogOpen = async (page) => !!(await page.$(SHARE));
// the owner's Share dialog, opened from the header button and loaded (rows or the "No links yet" hint showing)
export async function openShare(page) {
  if (!(await shareDialogOpen(page))) await page.click('.BoardHeader__share');
  await waitShareLoaded(page);
}
export async function waitShareLoaded(page) {
  await page.waitForSelector(SHARE, { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('.ShareLinksDialog .ShareLinks__row') || (document.querySelector('.ShareLinksDialog .ShareLinks__hint') && !/Loading/.test(document.querySelector('.ShareLinksDialog .ShareLinks__hint').textContent)), { timeout: 10000 });
  await sleep(200);
}
// one entry per link row: access ('view' | 'edit'), label ("Can view"), made ("made 27 Nov, 14:02"), url (null while the row shows the Turn off / Cancel question), confirming
export const shareRows = (page) => page.$$eval('.ShareLinksDialog .ShareLinks__row', rs => rs.map(r => ({ access: r.dataset.access,
  label: [...(r.querySelector('.ShareLinks__access')?.childNodes || [])].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim() || null, made: r.querySelector('.ShareLinks__made')?.textContent.trim() ?? null, url: r.querySelector('input')?.value ?? null, confirming: !!r.querySelector('.ShareLinks__confirm') })));
export const shareButton = (page) => page.$eval('.BoardHeader__share', e => ({ label: e.textContent.trim(), shared: e.dataset.shared })).catch(() => null);
// every request a page makes to /api from now on: [{ method, path (with the query), status }] — status is filled in when the answer comes
export function recordApi(page) {
  const log = [];
  page.on('request', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/api')) { const e = { method: r.method(), path: u.pathname + u.search, status: null }; log.push(e); r.__e = e; } });
  page.on('response', r => { const e = r.request().__e; if (e) e.status = r.status(); });
  return log;
}
// a visitor: a fresh browser context (nothing shared with the owner's tabs) on a share link. tokenOrPath: the token, or share.path.
// Returns { ctx, page, reqs } — reqs as recordApi. Waits for the editor unless opts.wait === false. opts.viewport; opts.legacyFiles (see legacyFiles).
export async function visit(browser, tokenOrPath, tag, opts = {}) {
  const ctx = await browser.createBrowserContext();
  const page = await newPage(ctx, tag);
  if (opts.viewport) await page.setViewport(opts.viewport);
  if (opts.legacyFiles) await legacyFiles(page);
  const reqs = recordApi(page);
  const path = tokenOrPath.startsWith('/') ? tokenOrPath : '/s/' + tokenOrPath;
  await page.goto(APP + path, { waitUntil: 'domcontentloaded', timeout: 120000 });
  if (opts.wait !== false) await shareReady(page);
  return { ctx, page, reqs };
}
// the editor of a share link is up: canvas there, and (wider than 860px) the header showing "View only" or the save icon
export async function shareReady(page) {
  await page.waitForSelector('canvas.interactive', { timeout: 60000 });
  await page.waitForFunction(() => window.h && (innerWidth <= 860 || document.querySelector('[data-testid="board-view-only"], [data-testid="board-save-status"]')), { timeout: 60000 });
  await sleep(500);
}
// the words of a full-page message (dead link, missing board), or null when the editor is showing
export const pageMessage = (page) => page.evaluate(() => document.querySelector('canvas.interactive') ? null : document.body.innerText.replace(/\s+/g, ' ').trim());
export const writes = (reqs) => reqs.filter(r => r.method !== 'GET' && r.method !== 'HEAD');
export async function commandPalette(page, text) {
  await page.keyboard.down('Control'); await page.keyboard.press('/'); await page.keyboard.up('Control'); await sleep(600);
  if (text) { await page.keyboard.type(text); await sleep(500); }
  return page.$$eval('.command-palette-dialog .command-item', es => es.map(e => e.textContent.trim())).catch(() => []);
}
export const menuItems = async (page) => { await page.click('.main-menu-trigger'); await sleep(400);
  return page.$$eval('.dropdown-menu .dropdown-menu-item', es => es.map(e => e.textContent.trim())); };
// drop a file on the page at x,y as a person dragging it from their desktop would (bytes given as base64)
export async function dropFile(page, x, y, name, type, b64) {
  await page.evaluate(async (b64, x, y, name, type) => {
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const file = new File([bin], name, { type });
    const dt = new DataTransfer(); dt.items.add(file);
    const target = document.elementFromPoint(x, y);
    for (const t of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
  }, b64, x, y, name, type);
}
export const fileB64 = (name) => fs.readFileSync(new URL(name, import.meta.url).pathname).toString('base64');
// paste as Ctrl+V would, with this text on the clipboard
export async function pasteText(page, text) {
  await page.evaluate((text) => { const dt = new DataTransfer(); dt.setData('text/plain', text);
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, text);
}
// what the tab holds: "id:version" of every live shape, sorted (compare with serverKey)
export const sceneKey = (page) => page.evaluate(() => window.h.elements.filter(e => !e.isDeleted).map(e => e.id + ':' + e.version).sort().join(' '));
export const serverKey = async (boardId) => (await liveElements(boardId)).map(e => e.id + ':' + e.version).sort().join(' ');
// an image stored on a board through the owner's API (file + element); returns the element id
export async function addImage(boardId, fileId = 'img' + Date.now(), x = 420, y = 120) {
  await api('/boards/' + boardId + '/files/' + fileId, { method: 'PUT', body: { mimeType: 'image/png', dataURL: 'data:image/png;base64,' + fileB64('test.png') } });
  const r = await api('/boards/' + boardId + '/elements', { method: 'POST', body: { elements: [{ type: 'image', x, y, width: 120, height: 120, fileId, status: 'saved' }] } });
  return { fileId, id: r.results?.[0]?.id };
}
export const imagesLoaded = (page) => page.evaluate(() => window.h.elements.filter(e => e.type === 'image' && !e.isDeleted).map(e => !!window.h.app.files[e.fileId]));
// Make the page behave like a browser without the File System Access API (Firefox, Safari): saving is a plain download,
// opening a plain file input (so waitForFileChooser works), and Excalidraw's export dialogs show a "file name" field.
// Call before the page loads. (Headless Chrome has the API, but its save/open windows can never be answered.)
export async function legacyFiles(page) { await page.evaluateOnNewDocument(() => { delete window.showSaveFilePicker; delete window.showOpenFilePicker; delete window.showDirectoryPicker; }); }
// files the page downloads from now on land in the returned folder
export async function downloadsOf(page) {
  const dir = fs.mkdtempSync('/tmp/e2e-dl-'); const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, browserContextId: page.browserContext().id });
  return dir;
}
export const downloaded = (dir, ext, ms = 8000) => waitFor(() => fs.readdirSync(dir).find(f => f.endsWith(ext)), ms);

// ---- live collaboration (server/LIVE.md) ----
// the other people this tab shows (Excalidraw's collaborators): [{ id, name, state, pointer, selected }]
export const peersOf = (page) => page.evaluate(() => [...window.h.app.state.collaborators.values()].map(c => ({ id: c.socketId, name: c.username, state: c.userState ?? null,
  pointer: c.pointer ?? null, button: c.button ?? null, selected: Object.keys(c.selectedElementIds || {}) })));
// the avatars in the top right: [{ initial, bg, classes, title }] (+N counter shows as an entry with more: true)
export const avatars = (page) => page.$$eval('.UserList .UserList__collaborator, .UserList .UserList__more', es => es.map(e => ({ initial: e.textContent.trim(),
  classes: e.className, more: e.classList.contains('UserList__more'), bg: e.querySelector('.Avatar')?.style.background || null })));
// waits until the tab shows exactly n other people
export const waitPeers = (page, n, ms = 10000) => waitFor(async () => (await peersOf(page)).length === n, ms, 100);
// every WebSocket frame the page sends/receives from now on (through CDP): { sent: [...parsed], received: [...parsed], raw: [...] }
export async function recordFrames(page) {
  const cdp = await page.createCDPSession(); await cdp.send('Network.enable');
  const log = { sent: [], received: [], raw: [], sockets: [], closed: [] };
  const parse = (d) => { try { return JSON.parse(d); } catch { return { unparsable: String(d).slice(0, 200) }; } };
  cdp.on('Network.webSocketCreated', e => log.sockets.push({ url: e.url, id: e.requestId, t: Date.now() }));
  cdp.on('Network.webSocketClosed', e => log.closed.push({ id: e.requestId, t: Date.now() }));
  // each parsed frame gets _t (ms since the epoch, local clock) and _i (its place in the page's whole frame log)
  let n = 0; const stamp = (m) => { if (m && typeof m === 'object') { m._t = Date.now(); m._i = n++; } return m; };
  cdp.on('Network.webSocketFrameSent', e => { log.raw.push('> ' + e.response.payloadData); const m = stamp(parse(e.response.payloadData)); if (m && typeof m === 'object') m._s = e.requestId; log.sent.push(m); });
  cdp.on('Network.webSocketFrameReceived', e => { log.raw.push('< ' + e.response.payloadData); const m = stamp(parse(e.response.payloadData)); if (m && typeof m === 'object') m._s = e.requestId; log.received.push(m); });
  cdp.on('Network.webSocketHandshakeResponseReceived', e => { const s = log.sockets.find(s => s.id === e.requestId); if (s) s.status = e.response.status; });
  return log;
}
// a raw socket from node (the server's own "ws" package): { ws, msgs, next(type, ms), send(obj), closed: Promise<{code, reason}> }
import { createRequire } from 'node:module';
const wsPkg = createRequire(new URL('../server/package.json', import.meta.url))('ws');
export const WS = wsPkg.WebSocket || wsPkg;
export function liveSocket(query, opts = {}) {
  const base = (process.env.LIVE || API.replace(/^http/, 'ws')) + '/live';
  const ws = new WS(base + (query ? '?' + query : ''), { headers: opts.headers || {}, origin: opts.origin });
  const msgs = []; const waiters = [];
  let status = null, refusedNow;
  const refused = new Promise(r => { refusedNow = r; });
  ws.on('unexpected-response', (req, res) => { status = res.statusCode; let b = ''; res.on('data', d => b += d); res.on('end', () => { out.body = b; refusedNow({ code: null, reason: b, status }); }); res.on('error', () => {}); req.on('error', () => {}); });
  const closed = Promise.race([refused, new Promise(res => ws.on('close', (code, reason) => res({ code, reason: String(reason), status })))]);
  ws.on('error', () => {});
  ws.on('message', d => { let m; try { m = JSON.parse(String(d)); } catch { m = { raw: String(d) }; } msgs.push(m); for (const w of [...waiters]) if (w.f(m)) { waiters.splice(waiters.indexOf(w), 1); w.r(m); } });
  const opened = new Promise(res => { ws.on('open', () => res(true)); ws.on('close', () => res(false)); refused.then(() => res(false)); });
  const out = { ws, msgs, closed, opened, get status() { return status; },
    send: (o) => ws.send(typeof o === 'string' ? o : JSON.stringify(o)),
    next: (type, ms = 5000, pred = () => true) => { const f = m => (type === '*' || m.type === type) && pred(m); const have = msgs.find(f); if (have) { msgs.splice(msgs.indexOf(have), 1); return Promise.resolve(have); }
      return new Promise((r) => { const w = { f: (m) => { if (f(m)) { msgs.splice(msgs.indexOf(m), 1); return true; } return false; }, r }; waiters.push(w); setTimeout(() => { if (waiters.includes(w)) { waiters.splice(waiters.indexOf(w), 1); r(null); } }, ms); }); },
    hello: async (name = 'Script', clientId = 'c' + Math.random().toString(36).slice(2)) => { await opened; out.send({ type: 'hello', name, clientId }); return out.next('welcome'); },
    close: () => { try { ws.close(); } catch {} } };
  return out;
}
// "id:version" of every shape in each tab vs the server, after waiting for them to agree; returns { ok, server, tabs: [...] }
export async function converge(pages, boardId, ms = 15000) {
  let last; const ok = await waitFor(async () => { const server = await serverKey(boardId); const tabs = await Promise.all(pages.map(p => sceneKey(p)));
    last = { server, tabs }; return tabs.every(t => t === server); }, ms, 300);
  return { ok: !!ok, ...last };
}

// A TCP proxy in front of the app (for one browser): open the app at its url to go through it. Lets a test cut that browser's
// network the way a real drop does — connections go silent (nothing closed, no FIN/RST), new ones hang — and bring it back.
//   const px = await netProxy(3290); page.goto(px.url + '/b/' + id); px.freeze({ ws: true, http: true }); px.thaw(); px.close()
//   freeze({ ws: true }) silences only the live socket (a half-open socket: HTTP still works). Vite's hot-reload socket is never touched.
import net from 'node:net';
export async function netProxy(port, target = new URL(APP)) {
  const conns = new Set(); let frozen = { ws: false, http: false };
  const srv = net.createServer((c) => {
    const up = net.connect(+target.port, target.hostname); const e = { c, up, ws: false, hmr: false, held: [], heldUp: [] }; conns.add(e);
    // Vite's own dev socket (hot reload) is left alone: cutting it makes Vite reload the page, which no real drop would do
    const cut = () => !e.hmr && frozen[e.ws ? 'ws' : 'http'];
    c.on('data', d => { if (!e.ws && !e.hmr) { const head = d.toString('latin1', 0, 2000); if (/^GET [^\r]*\r\n[\s\S]*upgrade: websocket/i.test(head)) { if (/^GET \/api\/live/.test(head)) e.ws = true; else e.hmr = true; } } if (cut()) e.heldUp.push(d); else up.write(d); });
    up.on('data', d => { if (cut()) e.held.push(d); else c.write(d); });
    const end = () => { conns.delete(e); c.destroy(); up.destroy(); };
    // while frozen the browser must not learn that the server hung up (a real drop would not tell it either)
    const upEnd = () => { if (cut()) { e.pendingEnd = true; up.destroy(); } else end(); };
    c.on('error', end); up.on('error', upEnd); c.on('close', end); up.on('close', upEnd);
  });
  await new Promise(r => srv.listen(port, '127.0.0.1', r));
  return { url: 'http://localhost:' + port, conns,
    // thaw(): what was held is delivered (as TCP would after a short drop); killAll() to end them instead
    freeze(what = { ws: true, http: true }) { frozen = { ws: !!what.ws, http: !!what.http }; },
    thaw({ deliver = true } = {}) { frozen = { ws: false, http: false }; for (const e of conns) { if (deliver) { for (const d of e.heldUp) e.up.write(d); for (const d of e.held) e.c.write(d); } e.held = []; e.heldUp = []; if (e.pendingEnd) { conns.delete(e); e.c.destroy(); } } },
    // cut every connection hard (RST) — like the far end going away
    killAll() { for (const e of [...conns]) { if (e.hmr) continue; e.c.resetAndDestroy?.() ?? e.c.destroy(); e.up.destroy(); } },
    wsCount: () => [...conns].filter(e => e.ws).length,
    close: () => new Promise(r => { for (const e of conns) { e.c.destroy(); e.up.destroy(); } srv.close(r); }) };
}
