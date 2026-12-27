// s31  live socket, protocol level (no browser): who may connect (origin, share tokens, trash), hello rules, malformed frames,
//      view links can't save, deleted content never reaches share sockets, gone on revoke/trash/delete, rate limits, size caps
import { api, check, sleep, liveSocket, makeShare, revokeShare, removeMadeBoards, waitFor } from './lib.mjs';
const mk = async (name) => (await api('/boards', { method: 'POST', body: { name } })).board;
const rev = async (id) => (await api('/boards/' + id)).board.rev;
const B1 = await mk('s31 one'), B2 = await mk('s31 two');
await api('/boards/' + B1.id + '/elements', { method: 'POST', body: { elements: [{ id: 'secret1', type: 'text', x: 0, y: 0, width: 100, height: 20, text: 'SECRET-TEXT', originalText: 'SECRET-TEXT' }, { id: 'r1', type: 'rectangle', x: 50, y: 50, width: 80, height: 60 }] } });
const view = await makeShare(B1.id, 'view'), edit = await makeShare(B1.id, 'edit'), view2 = await makeShare(B2.id, 'view');

// --- who may connect
const refused = async (q, opts) => { const s = liveSocket(q, opts); const c = await s.closed; return c.status; };
check('31a owner socket opens, welcome has peerId/rev/access owner', await (async () => { const s = liveSocket('board=' + B1.id); const w = await s.hello('Alice'); s.close(); return w && w.access === 'owner' && typeof w.peerId === 'string' && w.rev === await rev(B1.id) && Array.isArray(w.peers); })());
check('31b Origin of another site refused (403)', (await refused('board=' + B1.id, { origin: 'http://evil.example' })) === 403);
check('31b2 Origin on another port of the same host refused (403)', (await refused('board=' + B1.id, { origin: 'http://localhost:9999' })) === 403);
check('31b3 Origin "null" refused', (await refused('board=' + B1.id, { origin: 'null' })) === 403);
check('31b4 Origin of another site refused for a share link too', (await refused('share=' + edit.token, { origin: 'https://evil.example' })) === 403);
check('31b5 same-origin Origin accepted', await (async () => { const s = liveSocket('board=' + B1.id, { origin: 'http://localhost:3201' }); const ok = await s.opened; s.close(); return ok; })());
check('31c unknown board 404, unknown token 404, both/neither 400', (await refused('board=nope')) === 404 && (await refused('share=' + 'x'.repeat(43))) === 404
  && (await refused('board=' + B1.id + '&share=' + view.token)) === 400 && (await refused('')) === 400);
check('31c2 another path does not upgrade', await (async () => { const base = 'ws://localhost:3201/api/livex?board=' + B1.id; const { WS } = await import('./lib.mjs'); const w = new WS(base); return await new Promise(r => { w.on('unexpected-response', (q, res) => { r(res.statusCode === 404); q.destroy(); }); w.on('open', () => r(false)); w.on('error', () => {}); }); })());

// --- hello rules
const closeCode = async (first, wait = 3000) => { const s = liveSocket('board=' + B1.id); await s.opened; if (first !== undefined) s.send(first); const c = await Promise.race([s.closed, sleep(wait).then(() => null)]); s.close(); return c?.code ?? 'open'; };
check('31d anything before hello closes 4400', (await closeCode({ type: 'pointer', x: 1, y: 1 })) === 4400 && (await closeCode('garbage')) === 4400);
check('31d2 hello without clientId / empty name / 65-char clientId closes 4400', (await closeCode({ type: 'hello', name: 'x' })) === 4400 && (await closeCode({ type: 'hello', name: '   ', clientId: 'a' })) === 4400 && (await closeCode({ type: 'hello', name: 'x', clientId: 'c'.repeat(65) })) === 4400);
check('31d3 no hello within 10 s closes 4400', (await closeCode(undefined, 12000)) === 4400);
const A = liveSocket('board=' + B1.id); const wa = await A.hello('Alice');
const long = liveSocket('board=' + B1.id); await long.hello('L'.repeat(80));
const joinedLong = await A.next('peer-joined');
check('31e a long name is cut to 50', joinedLong?.peer?.name === 'L'.repeat(50), joinedLong?.peer?.name?.length);
long.close(); await A.next('peer-left');

// --- malformed frames after hello are ignored, the server stays up
const M = liveSocket('board=' + B1.id); await M.hello('Mallory'); await A.next('peer-joined');
for (const f of ['not json', '[1,2,3]', 'null', '42', '"str"', '{"type":123}', '{"type":"save"}', '{"type":"save","reqId":{"a":1},"elements":"nope"}', '{"type":"pointer","x":"1","y":2}', '{"type":"pointer","x":1e400,"y":2}', '{"type":"bounds","sceneBounds":[1,2,3]}', '{"type":"follow","target":null,"following":"yes"}', '{"type":"state","userState":"sleeping"}', '{"type":"name","name":""}', '{"type":"hello","name":"again","clientId":"x"}', '{"__proto__":{"x":1},"type":"pointer","x":1,"y":1}'])
  M.send(f);
M.ws.send(Buffer.from([0xff, 0xfe, 0x00]), { binary: true });
await sleep(800);
const errs = M.msgs.filter(m => m.type === 'error');
check('31f malformed frames after hello: connection stays, save errors are bad_request', M.ws.readyState === 1 && errs.length === 2 && errs.every(e => e.code === 'bad_request'), JSON.stringify(errs).slice(0, 300));
check('31f2 after them the server still answers HTTP and new sockets', (await rev(B1.id)) > 0 && !!(await (async () => { const s = liveSocket('board=' + B1.id); const w = await s.hello('x'); s.close(); return w; })()));
const relayedJunk = A.msgs.filter(m => m.type === 'pointer'); A.msgs.length = 0;
check('31f3 junk pointer frames are not relayed (only the well-formed one)', relayedJunk.length === 1 && relayedJunk[0].x === 1 && !('__proto__' in relayedJunk[0] && relayedJunk[0].__proto__?.x), JSON.stringify(relayedJunk));
check('31f4 a second hello does not rename the peer', !A.msgs.some(m => m.type === 'peer-updated'));

// --- pointer relay: normalised, rate limited, size
M.send({ type: 'pointer', x: 5, y: 6, tool: '<img src=x onerror=alert(1)>', button: 'sideways', selectedElementIds: { a: true, b: false, c: 'yes' }, extra: 'EXTRA', from: 'spoofed', name: 'Spoof' });
const pm = await A.next('pointer');
check('31g pointer relayed normalised (tool, button, ids, no extra fields, from = real sender)', pm && pm.tool === 'pointer' && pm.button === 'up' && JSON.stringify(pm.selectedElementIds) === '{"a":true}' && !('extra' in pm) && pm.from !== 'spoofed' && !('name' in pm), JSON.stringify(pm));
A.msgs.length = 0;
for (let i = 0; i < 2000; i++) M.send({ type: 'pointer', x: i, y: i, tool: 'pointer', button: 'up', selectedElementIds: {} });
await sleep(1500); const got = A.msgs.filter(m => m.type === 'pointer').length;
check('31h pointer spam (2000 in a burst) is rate limited (≤ ~150 relayed)', got > 0 && got <= 150, got + ' relayed');
A.msgs.length = 0; await sleep(1200);
// one pointer with a huge selection
const huge = {}; for (let i = 0; i < 20000; i++) huge['id' + i + '_' + 'x'.repeat(200)] = true;
M.send({ type: 'pointer', x: 1, y: 1, tool: 'pointer', button: 'up', selectedElementIds: huge });
const hp = await A.next('pointer', 4000);
const hpSize = hp ? JSON.stringify(hp).length : 0;
check('31i a pointer with a 4 MB selection (20000 ids) is not relayed as is', hpSize < 200000, 'relayed ' + hpSize + ' bytes');
await sleep(1100); A.msgs.length = 0;
const many = {}; for (let i = 0; i < 1200; i++) many[i.toString(36)] = true; many['z'.repeat(65)] = true;
M.send({ type: 'pointer', x: 2, y: 2, tool: 'pointer', button: 'up', selectedElementIds: many });
const mp = await A.next('pointer', 3000);
check('31i2 1200 short ids + one 65-char id: at most 1000 relayed, the long one never', mp && Object.keys(mp.selectedElementIds).length <= 1000 && !mp.selectedElementIds['z'.repeat(65)], mp ? Object.keys(mp.selectedElementIds).length + ' ids' : 'nothing relayed');
// other relayed messages: name / state spam
A.msgs.length = 0;
for (let i = 0; i < 1000; i++) M.send({ type: 'name', name: 'N' + (i % 2) });
for (let i = 0; i < 1000; i++) M.send({ type: 'state', userState: i % 2 ? 'away' : 'active' });
await sleep(1500); const upd = A.msgs.filter(m => m.type === 'peer-updated').length;
check('31j name/state spam (2000) is rate limited like pointers', upd <= 150, upd + ' peer-updated relayed');
await sleep(2000); const lastUpd = A.msgs.filter(m => m.type === 'peer-updated').at(-1) || [...A.msgs].reverse().find(m => m.type === 'peer-updated');
const finalPeer = (await (async () => { const s = liveSocket('board=' + B1.id); const w = await s.hello('probe'); s.close(); return w.peers.find(p => p.peerId === pm?.from || p.name.startsWith('N')); })());
check('31j2 … but the latest name/state wins (N1, away)', finalPeer?.name === 'N1' && finalPeer?.userState === 'away', JSON.stringify(finalPeer));
await A.next('peer-updated', 200);

// --- saving over the socket
const V = liveSocket('share=' + view.token); const wv = await V.hello('Viewer');
check('31k view socket: welcome access view, lists the owner sockets by name', wv?.access === 'view' && wv.peers.some(p => p.name === 'Alice'), JSON.stringify(wv));
const r0 = await rev(B1.id);
V.send({ type: 'save', reqId: 'v1', elements: [{ id: 'vv', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }] });
V.send({ type: 'save', reqId: 'v2', elements: [{ id: 'r1', type: 'rectangle', x: 999, y: 0, width: 10, height: 10, version: 999 }] });
const ve1 = await V.next('error'), ve2 = await V.next('error');
check('31l view socket save -> error forbidden, nothing written', ve1?.code === 'forbidden' && ve1.reqId === 'v1' && ve2?.reqId === 'v2' && (await rev(B1.id)) === r0 && !(await api('/boards/' + B1.id)).elements.some(e => e.id === 'vv'));
const E = liveSocket('share=' + edit.token); const we = await E.hello('Editor'); await sleep(200); A.msgs.length = 0; V.msgs.length = 0;
E.send({ type: 'save', reqId: { weird: ['r', 1] }, elements: [{ id: 'e1', type: 'rectangle', x: 10, y: 10, width: 30, height: 30 }] });
const es = await E.next('saved');
check('31m edit socket save -> saved (reqId echoed exactly), lands on the server', es && JSON.stringify(es.reqId) === '{"weird":["r",1]}' && es.rev === await rev(B1.id) && (await api('/boards/' + B1.id)).elements.some(e => e.id === 'e1'), JSON.stringify(es).slice(0, 200));
const ca = await A.next('changes'), cv = await V.next('changes');
check('31n the others get {type:changes} with the new element; not echoed to the saver', ca?.elements?.[0]?.id === 'e1' && cv?.elements?.[0]?.id === 'e1' && !(await E.next('changes', 500)), '');
// owner deletes the secret text over HTTP: the share sockets must not see its content
const sec = (await api('/boards/' + B1.id)).elements.find(e => e.id === 'secret1');
await api('/boards/' + B1.id + '/elements', { method: 'POST', body: { elements: [{ ...sec, isDeleted: true, version: sec.version + 1 }] } });
const dA = await A.next('changes'), dV = await V.next('changes'), dE = await E.next('changes');
check('31o owner socket gets the full tombstone', JSON.stringify(dA).includes('SECRET-TEXT'));
check('31o2 view + edit sockets get a skeleton (no text, no size/position)', dV && dE && !JSON.stringify(dV).includes('SECRET') && !JSON.stringify(dE).includes('SECRET') && dV.elements[0].isDeleted === true && dV.elements[0].id === 'secret1', JSON.stringify(dV?.elements?.[0]));
// edit visitor sends an older version of the deleted text -> stale reply must be a skeleton too
E.send({ type: 'save', reqId: 's1', elements: [{ id: 'secret1', type: 'text', x: 0, y: 0, width: 5, height: 5, text: 'x', originalText: 'x', version: 1 }] });
const st = await E.next('saved');
check('31p edit socket: stale reply for a deleted shape is a skeleton', st && st.stale.length === 1 && !JSON.stringify(st).includes('SECRET'), JSON.stringify(st).slice(0, 300));
// a batch with one deleted + one live element (mixed) through HTTP as owner
await api('/boards/' + B1.id + '/elements', { method: 'POST', body: { elements: [{ id: 'secret2', type: 'text', x: 0, y: 0, width: 100, height: 20, text: 'SECRET-TWO', originalText: 'SECRET-TWO' }] } });
await V.next('changes');
const s2 = (await api('/boards/' + B1.id)).elements.find(e => e.id === 'secret2');
await api('/boards/' + B1.id + '/elements/secret2', { method: 'DELETE' });
const dV2 = await V.next('changes');
check('31p2 DELETE of one element over HTTP: share socket gets a skeleton', dV2 && !JSON.stringify(dV2).includes('SECRET'), JSON.stringify(dV2).slice(0, 300));
// settings + rename come through
await api('/boards/' + B1.id, { method: 'PATCH', body: { name: 's31 renamed', appState: { viewBackgroundColor: '#ffc9c9' } } });
const pv = await V.next('changes');
check('31q PATCH (rename + background) reaches share sockets as changes with name/appState', pv?.name === 's31 renamed' && pv?.appState?.viewBackgroundColor === '#ffc9c9', JSON.stringify(pv));
check('31q2 share sockets never see the board id in any message', ![...V.msgs, wv, pv, dV, dV2].some(m => JSON.stringify(m).includes(B1.id)) && !JSON.stringify(we).includes(B1.id));

// --- a token is only good for its own board
const V2 = liveSocket('share=' + view2.token); await V2.hello('Other board');
await sleep(300);
check('31r a socket on another board\'s link is not in this room', !A.msgs.some(m => m.type === 'peer-joined' && m.peer.name === 'Other board'));
await api('/boards/' + B1.id + '/elements', { method: 'POST', body: { elements: [{ id: 'only1', type: 'ellipse', x: 0, y: 0, width: 10, height: 10 }] } });
await sleep(500);
check('31r2 and gets none of its changes', !V2.msgs.some(m => m.type === 'changes'));

// --- revoke / trash / delete
const E2 = liveSocket('share=' + edit.token); await E2.hello('Editor 2');
await revokeShare(edit.token);
const g1 = await E.next('gone'), g2 = await E2.next('gone'), c1 = await E.closed;
check('31s revoking an edit link: both its sockets get gone link-revoked + 4404', g1?.reason === 'link-revoked' && g2?.reason === 'link-revoked' && c1.code === 4404);
await sleep(300);
check('31s2 the owner and the view socket stay connected', A.ws.readyState === 1 && V.ws.readyState === 1 && !V.msgs.some(m => m.type === 'gone'));
check('31s3 a revoked link cannot reconnect (404)', (await refused('share=' + edit.token)) === 404);
await api('/boards/' + B1.id, { method: 'DELETE' });
const ga = await A.next('gone'), gv = await V.next('gone');
check('31t trashing the board: everyone gets gone trashed + 4404', ga?.reason === 'trashed' && gv?.reason === 'trashed' && (await A.closed).code === 4404 && (await V.closed).code === 4404);
check('31t2 nobody can connect to a board in the trash', (await refused('board=' + B1.id)) === 404 && (await refused('share=' + view.token)) === 404);
await api('/boards/' + B1.id + '/restore', { method: 'POST' });
const A3 = liveSocket('board=' + B1.id); const w3 = await A3.hello('Back');
const V3 = liveSocket('share=' + view.token); await V3.hello('Viewer back');
check('31u restored: owner and view link can connect again', !!w3);
await api('/boards/' + B1.id, { method: 'DELETE' }); await A3.next('gone');
await api('/boards/' + B1.id + '/restore', { method: 'POST' });
const A4 = liveSocket('board=' + B1.id); await A4.hello('Again'); const V4 = liveSocket('share=' + view.token); await V4.hello('V again');
await api('/boards/' + B1.id, { method: 'DELETE' }); await A4.next('gone'); await V4.next('gone');
const A5 = liveSocket('board=' + B2.id); await A5.hello('B2 owner');
await api('/boards/' + B2.id, { method: 'DELETE' });
await api('/boards/' + B2.id + '?permanent=true', { method: 'DELETE' });
check('31v deleting for good (from the trash): nothing left to kick, server fine', (await A5.next('gone'))?.reason === 'trashed');

// --- too many connections; and who gets them
const B3 = await mk('s31 crowd'); const v3 = await makeShare(B3.id, 'view');
const crowd = []; for (let i = 0; i < 50; i++) { const s = liveSocket('share=' + v3.token); crowd.push(s); }
await Promise.all(crowd.map(s => s.opened)); await sleep(300);
const crowd21 = liveSocket('share=' + v3.token); const lc = await Promise.race([crowd21.closed, sleep(3000).then(() => null)]);
const openIdle = crowd.filter(s => s.ws.readyState === 1).length;
check('31w idle share sockets (no hello): only 20 stay open, the rest are closed with 4429', lc?.code === 4429 && openIdle === 20, openIdle + ' of 50 open; another: ' + JSON.stringify(lc));
crowd.push(crowd21);
const late = liveSocket('board=' + B3.id); const lw = await late.hello('Owner in a crowd');
check('31w2 … the owner still gets in (not locked out by visitors)', lw?.type === 'welcome');
for (const s of crowd) s.close(); late.close(); await sleep(300);
const peersV = []; for (let i = 0; i < 50; i++) { const s = liveSocket('share=' + v3.token); peersV.push(s); const w = await s.hello('V' + i); if (!w) break; }
const fifty = peersV.filter(s => s.ws.readyState === 1).length;
const v51 = liveSocket('share=' + v3.token); await v51.opened; v51.send({ type: 'hello', name: 'V51', clientId: 'c51' });
const c51 = await Promise.race([v51.closed, sleep(3000).then(() => null)]);
check('31w3 50 visitors in the room (nobody else): the 51st visitor\'s hello → 4429', fifty === 50 && c51?.code === 4429, fifty + ' joined; 51st: ' + JSON.stringify(c51));
const o2 = liveSocket('board=' + B3.id); const ow2 = await o2.hello('Owner 2');
check('31w4 … and the owner can still join beside 50 visitors', ow2?.type === 'welcome' && ow2.peers.length === 50, ow2?.peers?.length);
for (const s of peersV) s.close(); o2.close();
// message too big
const big = liveSocket('board=' + B3.id); await big.hello('Big');
big.send('{"type":"save","reqId":"x","elements":[' + '"' + 'y'.repeat(51 * 1024 * 1024) + '"]}');
const bc = await Promise.race([big.closed, sleep(8000).then(() => null)]);
check('31x a 51 MB message closes 1009', bc?.code === 1009, JSON.stringify(bc));
await sleep(500);
for (const s of [A, M, V, E, E2, V2, V3, A3, A4, V4, A5, late]) s.close();
await api('/boards/' + B1.id + '/restore', { method: 'POST' });
await removeMadeBoards();
console.log('done');
process.exit(0);
