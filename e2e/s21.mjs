
// leaving a board the moment after an edit (New board, another card, search+Enter): nothing lost, no "Leave site?" prompt
import * as L from './lib.mjs';
const { sleep, check } = L;
const b = await L.launch();
const made = [];
const mk = async (name) => { const { board } = await L.api('/boards', { method: 'POST', body: { name } }); made.push(board.id); return board; };
try {
  const other = await mk('s21 other');
  const p = await L.newPage(b, 'A');
  const prompts = []; p.on('dialog', async d => { prompts.push(d.type() + ': ' + d.message().slice(0, 60)); await d.accept(); });
  const quickDraw = async () => { await p.keyboard.press('r'); await p.mouse.move(400, 300); await p.mouse.down(); await p.mouse.move(520, 380, { steps: 3 }); await p.mouse.up(); };
  const settle = async (from) => { await p.waitForFunction((id) => /^\/b\//.test(location.pathname) && !location.pathname.endsWith(id), { timeout: 20000 }, from).catch(() => {}); await L.editorReady(p).catch(() => {}); await sleep(1200); };
  // (a) draw, then main menu -> New board at once
  let cur = await mk('s21 a'); await L.openBoard(p, cur.id); prompts.length = 0;
  await quickDraw(); await p.click('.main-menu-trigger'); await L.clickButton(p, 'New board'); await settle(cur.id);
  let nb = L.boardIdOf(p); if (nb && nb !== cur.id) made.push(nb);
  check('21a draw + main menu "New board" at once: shape saved on the old board, no prompt, new board opens', (await L.liveElements(cur.id)).length === 1 && prompts.length === 0 && nb && nb !== cur.id, 'old board has ' + (await L.liveElements(cur.id)).length + ' shape(s); prompts: ' + JSON.stringify(prompts) + '; now on ' + nb);
  // (b) draw, open the dialog, click another card at once
  cur = await mk('s21 b'); await L.openBoard(p, cur.id); prompts.length = 0;
  await quickDraw(); await p.click('.BoardHeader__boards'); await p.waitForSelector(L.cardSel(other.id)); await p.click(L.cardSel(other.id) + ' .BoardCard__name'); await settle(cur.id);
  check('21b draw + dialog + click another card at once: saved, no prompt', (await L.liveElements(cur.id)).length === 1 && prompts.length === 0 && L.boardIdOf(p) === other.id, 'old board has ' + (await L.liveElements(cur.id)).length + '; prompts: ' + JSON.stringify(prompts) + '; now on ' + L.boardIdOf(p));
  // (c) draw, dialog, New board
  cur = await mk('s21 c'); await L.openBoard(p, cur.id); prompts.length = 0;
  await quickDraw(); await p.click('.BoardHeader__boards'); await p.waitForSelector('.BoardsDialog'); await L.clickButton(p, 'New board'); await settle(cur.id);
  nb = L.boardIdOf(p); if (nb && nb !== cur.id) made.push(nb);
  check('21c draw + dialog "New board" at once: saved, no prompt', (await L.liveElements(cur.id)).length === 1 && prompts.length === 0 && nb && nb !== cur.id, 'old board has ' + (await L.liveElements(cur.id)).length + '; prompts: ' + JSON.stringify(prompts));
  // (d) still typing in a text element, then dialog + Enter on a search
  cur = await mk('s21 d'); await L.openBoard(p, cur.id); prompts.length = 0;
  await p.keyboard.press('t'); await p.mouse.click(500, 400); await p.keyboard.type('half-typed note');
  await p.click('.BoardHeader__boards'); await p.waitForSelector('.BoardsDialog__search input'); await L.waitDialogLoaded(p); await p.click('.BoardsDialog__search input'); await p.keyboard.type('s21 other'); await sleep(200); await p.keyboard.press('Enter'); await settle(cur.id);
  const els = await L.liveElements(cur.id);
  check('21d text being typed + dialog + search Enter: text saved, no prompt', els.length === 1 && els[0].text === 'half-typed note' && prompts.length === 0 && L.boardIdOf(p) === other.id, JSON.stringify(els.map(e => [e.type, e.text])) + '; prompts: ' + JSON.stringify(prompts));
  // (e) draw, command palette -> New board
  cur = await mk('s21 e'); await L.openBoard(p, cur.id); prompts.length = 0;
  await quickDraw(); await p.keyboard.down('Control'); await p.keyboard.press('/'); await p.keyboard.up('Control'); await p.waitForSelector('.command-palette-dialog'); await p.keyboard.type('New board'); await sleep(300); await p.keyboard.press('Enter'); await settle(cur.id);
  nb = L.boardIdOf(p); if (nb && nb !== cur.id) made.push(nb);
  check('21e draw + command palette "New board": saved, no prompt', (await L.liveElements(cur.id)).length === 1 && prompts.length === 0 && nb && nb !== cur.id, 'old board has ' + (await L.liveElements(cur.id)).length + '; prompts: ' + JSON.stringify(prompts) + '; now on ' + nb);
  // (f) draw, then straight to "/" by URL is a plain navigation: the browser's own prompt is expected there (not checked)
} finally {
  for (const id of made) await L.api('/boards/' + id + '?permanent=true', { method: 'DELETE' });
  L.dump(); await b.close();
}
