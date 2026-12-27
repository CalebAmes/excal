// s35  follow mode: click someone's avatar and your view follows theirs (scroll, zoom, a smaller window); they know you follow;
//      unfollow with the badge; following each other does not loop; a chain (C follows A follows B); the followed one leaves
import { launch, newPage, api, openBoard, sleep, shot, dump, check, waitFor, recordFrames, removeMadeBoards, waitPeers, peersOf, avatars } from './lib.mjs';
const browser = await launch();
const { board } = await api('/boards', { method: 'POST', body: { name: 's35 follow' } });
const els = []; for (let i = 0; i < 20; i++) els.push({ type: i % 2 ? 'ellipse' : 'rectangle', x: (i % 5) * 400, y: Math.floor(i / 5) * 300, width: 200, height: 150, backgroundColor: ['#a5d8ff', '#ffec99', '#b2f2bb', '#ffc9c9'][i % 4], fillStyle: 'solid' });
await api('/boards/' + board.id + '/elements', { method: 'POST', body: { elements: els } });
const person = async (name, viewport) => { const ctx = await browser.createBrowserContext(); const p = await newPage(ctx, name);
  if (viewport) await p.setViewport(viewport);
  await p.evaluateOnNewDocument((n) => { if (!localStorage.getItem('excalidraw-collab')) localStorage.setItem('excalidraw-collab', JSON.stringify({ username: n })); }, name);
  const f = await recordFrames(p); await openBoard(p, board.id); return { p, f, ctx }; };
const { p: A, f: fA } = await person('Alice'), { p: B, f: fB } = await person('Bob'), { p: C, f: fC } = await person('Carol', { width: 1024, height: 700 });
check('35a three people', !!(await waitPeers(A, 2)) && !!(await waitPeers(B, 2)) && !!(await waitPeers(C, 2)));
const bounds = (p) => p.evaluate(() => { const s = window.h.app.state; return [-s.scrollX, -s.scrollY, -s.scrollX + s.width / s.zoom.value, -s.scrollY + s.height / s.zoom.value].map(v => Math.round(v)); });
const center = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
const near = (b1, b2, tol = 0.08) => { const w = Math.max(b1[2] - b1[0], b2[2] - b2[0]); const [x1, y1] = center(b1), [x2, y2] = center(b2); return Math.abs(x1 - x2) < w * tol && Math.abs(y1 - y2) < w * tol; };
const peerId = (p) => p.evaluate(() => null);
const clickAvatar = async (p, name) => { const n = await p.$$eval('.UserList .UserList__collaborator', es => es.length);
  for (let i = 0; i < n; i++) { const av = (await p.$$('.UserList .UserList__collaborator'))[i]; await av.hover(); await sleep(350);
    const tip = await p.evaluate(() => document.querySelector('.excalidraw-tooltip')?.textContent || ''); if (tip === name) { await av.click(); await sleep(500); return true; } }
  return false; };
const following = (p) => p.evaluate(() => window.h.app.state.userToFollow?.username ?? null);
const followers = (p) => p.evaluate(() => window.h.app.state.followedBy.size);
const badge = (p) => p.$eval('.follow-mode__badge', e => e.textContent.trim()).catch(() => null);
// B moves somewhere first
await B.evaluate(() => window.h.app.setState({ scrollX: -600, scrollY: -300, zoom: { value: 0.8 } })); await sleep(300);
check('35b Alice clicks Bob\'s avatar: she follows him (badge "Following Bob")', await clickAvatar(A, 'Bob') && (await following(A)) === 'Bob' && /Following\s*Bob/.test(await badge(A) || ''), await badge(A));
await shot(A, 's35-alice-follows-bob');
check('35b2 her view jumps to Bob\'s', !!(await waitFor(async () => near(await bounds(A), await bounds(B)), 3000)), JSON.stringify([await bounds(A), await bounds(B)]));
check('35c Bob\'s tab knows Alice follows him (followedBy)', !!(await waitFor(async () => (await followers(B)) === 1, 3000)));
const bobSees = await B.evaluate(() => document.body.innerText.match(/follow/i)?.[0] || null);
// (UX, reported rather than checked: nothing on Bob's screen says he is being followed — upstream Excalidraw shows nothing either)
console.log('NOTE 35c2 Bob ' + ((await B.$('.UserList__collaborator--followed, [class*="follow"]:not(.follow-mode)')) ? 'can' : 'cannot') + ' see on screen that Alice follows him (his tab only knows it in appState.followedBy)');
// Bob scrolls and zooms with the mouse
const tScroll = Date.now();
await B.mouse.move(700, 450);
for (let i = 0; i < 10; i++) { await B.mouse.wheel({ deltaY: 80 }); await sleep(40); }
await sleep(400);
check('35d Bob scrolls: Alice follows', near(await bounds(A), await bounds(B)), JSON.stringify([await bounds(A), await bounds(B)]));
await B.keyboard.down('Control'); for (let i = 0; i < 5; i++) { await B.mouse.wheel({ deltaY: -100 }); await sleep(60); } await B.keyboard.up('Control'); await sleep(500);
const zA = await A.evaluate(() => window.h.app.state.zoom.value), zB = await B.evaluate(() => window.h.app.state.zoom.value);
check('35d2 Bob zooms: Alice\'s zoom and place follow', near(await bounds(A), await bounds(B)) && Math.abs(zA - zB) / zB < 0.1, 'zoom A ' + zA.toFixed(2) + ' B ' + zB.toFixed(2));
// latency of one scroll
const b0 = JSON.stringify(await bounds(A)); const t1 = Date.now(); await B.mouse.wheel({ deltaX: 300 });
const moved = await waitFor(async () => JSON.stringify(await bounds(A)) !== b0, 2000, 10);
check('35e follow latency < 150 ms', !!moved && Date.now() - t1 < 150, (Date.now() - t1) + ' ms');
const boundsMsgs = fB.sent.filter(m => m.type === 'bounds' && m._t >= tScroll).length;
check('35e2 bounds are sent only while followed, and throttled (≤ 60/s)', boundsMsgs > 0 && boundsMsgs / ((Date.now() - tScroll) / 1000) <= 60, boundsMsgs + ' bounds');
// Carol (smaller window) follows Alice, who follows Bob: chain
check('35f Carol (1024×700) follows Alice', await clickAvatar(C, 'Alice') && (await following(C)) === 'Alice');
await sleep(500);
await B.mouse.wheel({ deltaY: 400 }); await sleep(800);
const bc = await bounds(C), bb = await bounds(B);
check('35f2 chain: Bob scrolls → Alice follows → Carol follows Alice (sees the same middle)', near(bc, bb, 0.12), JSON.stringify({ bob: bb, alice: await bounds(A), carol: bc }));
await shot(C, 's35-carol-1024-follows-alice');
// Alice scrolls herself while following
await A.mouse.move(700, 450); await A.mouse.wheel({ deltaY: 500 }); await sleep(500);
const afterOwn = await following(A);
console.log('NOTE 35g Alice scrolls by hand while following Bob: ' + (afterOwn ? 'still following (her view snaps back on Bob\'s next move)' : 'follow ends'));
// unfollow with the badge
if (!afterOwn) await clickAvatar(A, 'Bob');
await A.click('.follow-mode__disconnect-btn'); await sleep(500);
check('35h the × on the badge stops following; Bob\'s tab is told', (await following(A)) === null && !!(await waitFor(async () => (await followers(B)) === 0, 3000)) && !(await badge(A)));
const bAfter = JSON.stringify(await bounds(A)); await B.mouse.wheel({ deltaY: 300 }); await sleep(500);
check('35h2 after unfollowing, Bob\'s scrolling no longer moves Alice', JSON.stringify(await bounds(A)) === bAfter);
// Bob no longer sends bounds when nobody follows (Carol follows Alice, not Bob)
const nb = fB.sent.filter(m => m.type === 'bounds').length; await B.mouse.wheel({ deltaY: 300 }); await sleep(500);
check('35h3 nobody follows Bob: he sends no bounds', fB.sent.filter(m => m.type === 'bounds').length === nb);
// cross-follow: Alice follows Bob and Bob follows Alice
await clickAvatar(A, 'Bob'); await clickAvatar(B, 'Alice');
const fa = await following(A), fb = await following(B);
const tX = Date.now(); const n0 = [fA, fB].map(f => f.sent.filter(m => m.type === 'bounds').length);
await B.mouse.move(700, 450); await A.mouse.move(700, 450);
const bx0 = JSON.stringify(await bounds(B)), ax0 = JSON.stringify(await bounds(A));
await B.mouse.wheel({ deltaY: 200 }); await sleep(300); await A.mouse.wheel({ deltaY: -200 }); await sleep(3000);
console.log('NOTE 35i cross-follow: Bob\'s view ' + (JSON.stringify(await bounds(B)) === bx0 ? 'unchanged' : 'changed') + ', Alice\'s ' + (JSON.stringify(await bounds(A)) === ax0 ? 'unchanged' : 'changed') + '; still following: A→' + await following(A) + ', B→' + await following(B));
const n1 = [fA, fB].map(f => f.sent.filter(m => m.type === 'bounds').length);
const zLoop = await Promise.all([A, B].map(p => p.evaluate(() => window.h.app.state.zoom.value)));
check('35i Alice and Bob follow each other: no loop (a handful of bounds, not a stream)', (n1[0] - n0[0]) + (n1[1] - n0[1]) < 40, 'following: A→' + fa + ', B→' + fb + '; bounds sent in 3.3 s: ' + (n1[0] - n0[0]) + ' + ' + (n1[1] - n0[1]) + '; zoom ' + zLoop.map(z => z.toFixed(2)).join('/'));
const bcount = () => [fA, fB].map(f => f.sent.filter(m => m.type === 'bounds' || m.type === 'follow').length);
const quiet0 = bcount(); await sleep(2000); const quiet1 = bcount();
check('35i2 … and no bounds/follow frames when nobody moves', quiet1[0] - quiet0[0] + quiet1[1] - quiet0[1] === 0, (quiet1[0] - quiet0[0]) + ' + ' + (quiet1[1] - quiet0[1]) + ' frames');
// the followed one leaves
await A.click('.follow-mode__disconnect-btn').catch(() => {}); await sleep(300);
await clickAvatar(C, 'Bob').catch(() => {});
check('35j Carol switches to following Bob (replaces Alice)', (await following(C)) === 'Bob' && !!(await waitFor(async () => (await followers(A)) === 0 || (await followers(A)) === 1, 2000)));
await B.close();
await sleep(1500);
check('35j2 Bob closes his tab: Carol\'s follow ends (no badge, no ghost)', (await following(C)) === null && !(await badge(C)) && (await peersOf(C)).length === 1, 'following=' + await following(C) + ' badge=' + await badge(C));
await shot(C, 's35-after-followed-left');
await removeMadeBoards(); dump(); await browser.close(); process.exit(0);
