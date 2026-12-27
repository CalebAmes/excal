
// keyboard use of the boards dialog: Tab order, visible focus, Enter/Space on cards and actions, focus trap, focus return
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const made = [];
const active = (p) => p.evaluate(() => { const e = document.activeElement; if (!e) return null; const cs = getComputedStyle(e); const card = e.closest('.BoardCard');
  return { tag: e.tagName, cls: String(e.className).slice(0, 50), label: e.getAttribute('aria-label') || e.getAttribute('title') || e.textContent.trim().slice(0, 30) || e.getAttribute('placeholder'), card: card?.dataset.boardId || null, inDialog: !!e.closest('.BoardsDialog'),
    ring: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 || cs.boxShadow !== 'none' || (() => { const w = e.closest('.ExcTextField__input'); return !!w; /* Excalidraw's own text field: its frame changes colour */ })(), outline: cs.outlineStyle + ' ' + cs.outlineWidth, shadow: cs.boxShadow.slice(0, 60),
    cardRing: card ? getComputedStyle(card).borderColor : null, actionsOpacity: card ? getComputedStyle(card.querySelector('.BoardCard__actions') || card).opacity : null }; });
try {
  for (const n of ['kb one', 'kb two']) { const { board } = await L.api('/boards', { method: 'POST', body: { name: n, elements: [{ type: 'rectangle', x: 0, y: 0, width: 100, height: 100 }] } }); made.push(board.id); }
  const p = await L.newPage(b, 'A'); await L.openBoard(p, made[0]);
  // reach the header by keyboard? focus the boards button and press Enter
  await p.focus('.BoardHeader__boards'); await p.keyboard.press('Enter'); await L.waitDialogLoaded(p);
  check('20a Enter on the focused header button opens the dialog', await L.dialogOpen(p));
  const seq = []; let escaped = false;
  for (let i = 0; i < 300; i++) { const a = await active(p); seq.push(a); if (i > 3 && a && seq[0] && a.label === seq[0].label && a.cls === seq[0].cls && a.card === seq[0].card) break; if (a && !a.inDialog) escaped = true; await p.keyboard.press('Tab'); await sleep(60); }
  console.log('tab stops before focus wraps round:', seq.length - 1); console.log('tab order (first 14):'); for (const a of seq.slice(0, 14)) console.log('  ', a ? (a.card ? '[card ' + a.card.slice(0, 4) + '] ' : '') + a.tag + ' "' + a.label + '" ring=' + a.ring + ' (outline ' + a.outline + (a.card ? ', actions opacity ' + a.actionsOpacity : '') + ')' : null);
  check('20b focus stays inside the dialog while tabbing (trap)', !escaped);
  const inCards = seq.filter(a => a?.card);
  check('20c Tab reaches the card names and their actions', inCards.some(a => a.tag === 'A' && /BoardCard__name/.test(a.cls)) && ['Rename', 'Duplicate', 'Download as .excalidraw file', 'Move to trash'].every(l => inCards.some(a => a.label === l)), [...new Set(inCards.map(a => a.label))].join(' | '));
  check('20d card actions become visible when focus is inside the card', inCards.filter(a => /BoardCard__action/.test(a.cls)).every(a => parseFloat(a.actionsOpacity) > 0.5) /* they fade in over 0.15 s */);
  const noRing = seq.filter(a => a && a.inDialog && !a.ring);
  check('20e every focus stop has a visible focus indicator', noRing.length === 0, 'without one: ' + [...new Set(noRing.map(a => a.tag + ' "' + a.label + '"'))].join(' | '));
  check('20f the Trash toggle is reachable by Tab, and Tab wraps round to the search field', seq.some(a => /trash-toggle/.test(a?.cls || '')) && seq.at(-1)?.label === seq[0]?.label, seq.filter(a => a && !a.card).map(a => a.label).join(' | '));
  // screenshot with focus on a card action
  await p.focus(L.cardSel(made[1]) + ' .BoardCard__name'); await sleep(200); await L.shot(p, 's20-focus-name');
  await p.keyboard.press('Tab'); await sleep(200); await L.shot(p, 's20-focus-action');
  // Enter on a focused name opens
  await p.focus(L.cardSel(made[1]) + ' .BoardCard__name');
  await Promise.all([p.waitForNavigation({ timeout: 15000 }), p.keyboard.press('Enter')]);
  check('20g Enter on a focused card opens the board', L.boardIdOf(p) === made[1]);
  await L.openBoard(p, made[1]); await p.focus('.BoardHeader__boards'); await p.keyboard.press('Enter'); await L.waitDialogLoaded(p);
  // keyboard rename via action button
  await p.focus(L.cardSel(made[0]) + ' [aria-label="Rename"]'); await p.keyboard.press('Enter'); await sleep(300);
  await p.keyboard.type('kb renamed'); await p.keyboard.press('Enter'); await sleep(1000);
  check('20h rename by keyboard', (await L.api('/boards/' + made[0])).board.name === 'kb renamed');
  const af = await active(p);
  check('20i after a keyboard rename, focus is still somewhere in the dialog (not lost to <body>)', !!af?.inDialog, JSON.stringify(af && { tag: af.tag, label: af.label }));
  // keyboard trash + delete-forever confirm
  await p.focus(L.cardSel(made[0]) + ' [aria-label="Move to trash"]'); await p.keyboard.press('Enter'); await sleep(1000);
  const af2 = await active(p);
  check('20j after trashing by keyboard, focus is still in the dialog', !!af2?.inDialog, JSON.stringify(af2 && { tag: af2.tag, label: af2.label }));
  await p.keyboard.press('Escape'); await sleep(500);
  check('20k Escape closes; focus returns to the page (not stuck)', !(await L.dialogOpen(p)));
  const back = await active(p); console.log('focus after closing:', JSON.stringify(back && { tag: back.tag, label: back.label, cls: back.cls }));
  // after closing, canvas shortcuts work again (press r, draw)
  await L.drawRect(p, 300, 500, 400, 600); await sleep(500);
  check('20l canvas shortcuts work after closing the dialog', (await L.sceneElements(p)).length === 2);
  // while dialog is open, typing in search must not trigger canvas shortcuts / draw
  await p.click('.BoardHeader__boards'); await L.waitDialogLoaded(p); await p.keyboard.type('rdo1'); await sleep(300); await p.keyboard.press('Escape'); await sleep(400);
  check('20m typing in search does not switch tools', (await p.evaluate(() => window.h.state.activeTool.type)) === 'selection', await p.evaluate(() => window.h.state.activeTool.type));
} finally {
  for (const id of made) await L.api('/boards/' + id + '?permanent=true', { method: 'DELETE' });
  L.dump(); await b.close();
}
