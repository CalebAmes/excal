// Screenshots of everything about share links, for a look-over (not pass/fail) — light + dark, 1400 and 1024 wide:
// owner header (not shared / shared), Share dialog (empty, with links, the "Turn off?" question, a dozen links, board in the
// trash), boards dialog with a shared card, a view link and an edit link as a visitor sees them (board, menu, empty board,
// link turned off while open, phone width), the dead-link page.
//   node shots-share.mjs [/tmp/ux-share]          makes its own boards and deletes them afterwards
import * as L from './lib.mjs';
import fs from 'node:fs';
const { sleep } = L;
const out = process.argv[2] || '/tmp/ux-share'; fs.mkdirSync(out, { recursive: true });
const b = await L.launch();
const made = [];
const mk = async (name, elements = [], appState) => { const { board } = await L.api('/boards', { method: 'POST', body: { name, elements, ...(appState ? { appState } : {}) } }); made.push(board.id); return board; };
const R = (x, y, w, h, bg, extra = {}) => ({ type: 'rectangle', x, y, width: w, height: h, backgroundColor: bg || 'transparent', ...extra });
const FLOW = [R(0, 0, 160, 70, '#a5d8ff'), { type: 'text', x: 30, y: 22, text: 'Cart' }, { type: 'arrow', x: 170, y: 35, points: [[0, 0], [90, 0]] }, R(270, 0, 160, 70, '#b2f2bb'), { type: 'text', x: 300, y: 22, text: 'Payment' }, { type: 'arrow', x: 440, y: 35, points: [[0, 0], [90, 0]] }, { type: 'diamond', x: 540, y: -15, width: 140, height: 100, backgroundColor: '#ffec99' }];
const shoot = (p, path, clip) => p.screenshot({ captureBeyondViewport: false, path, ...(clip ? { clip } : {}) });
// a page in its own browser context with the theme chosen beforehand
const themed = async (theme, w, h, tag) => { const ctx = await b.createBrowserContext(); const p = await L.newPage(ctx, tag); await p.setViewport({ width: w, height: h });
  await p.evaluateOnNewDocument((t) => { try { localStorage.setItem('excalidraw-theme', t); } catch {} }, theme); return { ctx, p }; };
try {
  for (const theme of ['light', 'dark']) {
    for (const [w, h] of [[1400, 900], [1024, 768]]) {
      const tag = out + '/' + theme + '-' + w + '-';
      const flow = await mk('Checkout flow', FLOW); const plain = await mk('Not shared yet', [R(0, 0, 120, 80, '#ffc9c9')]); const empty = await mk('Brainstorm'); await mk('Team retro notes', [R(0, 0, 200, 60, '#d0bfff')]);
      // ---- owner
      const { ctx, p } = await themed(theme, w, h, 'owner');
      await L.openBoard(p, plain.id); await sleep(1200); await p.mouse.move(w / 2, h - 150);
      await shoot(p, tag + 'owner-header-not-shared.png', { x: w - 560, y: 0, width: 560, height: 90 });
      await p.hover('.BoardHeader__share'); await sleep(900); await shoot(p, tag + 'owner-header-not-shared-tooltip.png', { x: w - 560, y: 0, width: 560, height: 130 });
      await L.openShare(p); await sleep(400); await shoot(p, tag + 'share-dialog-empty.png');
      await L.clickButton(p, 'New view link'); await sleep(700); await L.clickButton(p, 'New edit link'); await sleep(700); await p.mouse.move(w / 2, h - 30);
      await shoot(p, tag + 'share-dialog-links.png');
      await (await p.$$('.ShareLinks__row [aria-label="Copy link"]'))[0].click().catch(() => {}); await sleep(500); await shoot(p, tag + 'share-dialog-copied.png');
      await (await p.$$('.ShareLinks__row [aria-label="Turn off this link"]'))[1].hover(); await sleep(900); await shoot(p, tag + 'share-dialog-trash-tooltip.png');
      await (await p.$$('.ShareLinks__row [aria-label="Turn off this link"]'))[1].click(); await sleep(400); await p.mouse.move(w / 2, h - 30); await shoot(p, tag + 'share-dialog-confirm.png');
      await L.clickButton(p, 'Cancel'); await sleep(200); await p.keyboard.press('Escape'); await sleep(400); if (await L.shareDialogOpen(p)) await p.mouse.click(10, h - 10);
      await p.mouse.move(w / 2, h - 150); await sleep(600);
      await shoot(p, tag + 'owner-header-shared.png', { x: w - 560, y: 0, width: 560, height: 90 });
      await p.hover('.BoardHeader__share'); await sleep(900); await shoot(p, tag + 'owner-header-shared-tooltip.png', { x: w - 560, y: 0, width: 560, height: 130 });
      await shoot(p, tag + 'owner-editor-shared.png');
      if (w === 1400) {
        for (let i = 0; i < 10; i++) await L.makeShare(plain.id, i % 3 ? 'view' : 'edit');
        await L.openShare(p); await sleep(600); await p.mouse.move(w / 2, h - 30); await shoot(p, tag + 'share-dialog-12-links.png'); await p.keyboard.press('Escape'); await sleep(300); if (await L.shareDialogOpen(p)) await p.mouse.click(10, h - 10);
        const tr = await mk('In the trash', [R(0, 0, 100, 60, '#ffd8a8')]); await L.makeShare(tr.id, 'view'); await L.api('/boards/' + tr.id, { method: 'DELETE' });
        await L.openBoard(p, tr.id); await sleep(800);
        if (await p.$('.BoardHeader__share')) { await L.openShare(p); await sleep(400); await shoot(p, tag + 'share-dialog-board-in-trash.png'); await p.keyboard.press('Escape'); await sleep(300); if (await L.shareDialogOpen(p)) await p.mouse.click(10, h - 10); }
        await L.openBoard(p, plain.id); await sleep(500);
      }
      await p.click('.main-menu-trigger'); await sleep(500); await shoot(p, tag + 'owner-main-menu.png'); await p.keyboard.press('Escape'); await sleep(300);
      await L.commandPalette(p, 'share'); await shoot(p, tag + 'owner-command-palette.png'); await p.keyboard.press('Escape'); await sleep(300);
      const v = await L.makeShare(flow.id, 'view'), e = await L.makeShare(flow.id, 'edit');
      await L.openDialog(p); await sleep(4000); await p.mouse.move(w / 2, h - 30); await shoot(p, tag + 'boards-dialog-shared-cards.png'); await L.closeDialog(p);
      await ctx.close();
      // ---- visitors
      for (const [kind, share] of [['view', v], ['edit', e]]) {
        const t = await themed(theme, w, h, kind); const q = t.p;
        await q.goto(L.APP + share.path, { waitUntil: 'domcontentloaded' }); await L.shareReady(q); await sleep(1500); await q.mouse.move(w / 2, h - 150);
        await shoot(q, tag + kind + '-link.png'); await shoot(q, tag + kind + '-link-header.png', { x: w - 560, y: 0, width: 560, height: 90 });
        await q.hover('.BoardHeader__name'); await sleep(900); await shoot(q, tag + kind + '-link-header-tooltip.png', { x: w - 560, y: 0, width: 560, height: 130 });
        await q.click('.main-menu-trigger'); await sleep(500); await shoot(q, tag + kind + '-link-menu.png'); await q.keyboard.press('Escape'); await sleep(300);
        if (kind === 'edit') { await L.drawRect(q, w / 2 - 200, h - 260, w / 2 - 60, h - 180); await sleep(150); await shoot(q, tag + 'edit-link-saving.png', { x: w - 560, y: 0, width: 560, height: 90 }); await L.waitStatus(q, 'saved'); }
        if (w === 1400) { const es = await L.makeShare(empty.id, kind); await q.goto(L.APP + es.path, { waitUntil: 'domcontentloaded' }); await L.shareReady(q); await sleep(1200); await shoot(q, tag + kind + '-link-empty-board.png');
          await q.goto(L.APP + share.path, { waitUntil: 'domcontentloaded' }); await L.shareReady(q); await sleep(1000); }
        await L.revokeShare(share.token); await sleep(4500); await q.mouse.move(w / 2, h - 150); await shoot(q, tag + kind + '-link-turned-off-while-open.png');
        await q.reload({ waitUntil: 'domcontentloaded' }); await sleep(2500); if (kind === 'view') await shoot(q, tag + 'dead-link-page.png');
        await t.ctx.close();
      }
      if (w === 1400) { const ph = await themed(theme, 420, 800, 'phone'); const v2 = await L.makeShare(flow.id, 'view'), e2 = await L.makeShare(flow.id, 'edit');
        for (const [kind, s] of [['view', v2], ['edit', e2]]) { await ph.p.goto(L.APP + s.path, { waitUntil: 'domcontentloaded' }); await L.shareReady(ph.p); await sleep(1200); await shoot(ph.p, out + '/' + theme + '-phone-' + kind + '-link.png'); }
        await ph.p.goto(L.APP + '/s/' + 'x'.repeat(43), { waitUntil: 'domcontentloaded' }); await sleep(2500); await shoot(ph.p, out + '/' + theme + '-phone-dead-link-page.png'); await ph.ctx.close(); }
      for (const id of made.splice(0)) { await L.api('/boards/' + id, { method: 'DELETE' }); await L.api('/boards/' + id + '?permanent=true', { method: 'DELETE' }); }
    }
  }
  console.log('screenshots in ' + out + ': ' + fs.readdirSync(out).length + ' files');
} finally {
  for (const id of made) { await L.api('/boards/' + id, { method: 'DELETE' }); await L.api('/boards/' + id + '?permanent=true', { method: 'DELETE' }); }
  L.dump(); await b.close();
}
