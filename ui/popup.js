/* The live popup's page: the conversation as text messages, newest at the bottom and always in view (unless scrolled up), the words still
 * being said in grey after the speaker's last bubble, three copy buttons (also on keys, which work anywhere), Hide and End. Only text is
 * ever set (textContent), never HTML. */
(() => {
  const lp = window.lp; const engine = window.listenEngine;
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; };
  const feed = $('#feed'); let follow = true; let lastKey = ''; let startedAt = 0; let busy = false; let again = false; let ending = false;
  // only a hand on the wheel, the bar or the keys leaves the newest words: a warning that opens above (the reader gets shorter) or many words
  // at once do not count as scrolling up
  let handAt = 0; let holding = false;
  for (const name of ['wheel', 'touchmove', 'keydown']) feed.addEventListener(name, () => { handAt = Date.now(); }, { passive: true });
  feed.addEventListener('pointerdown', () => { holding = true; }); window.addEventListener('pointerup', () => { if (holding) { holding = false; handAt = Date.now(); } });
  feed.addEventListener('scroll', () => {
    if (feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60) follow = true;
    else if (holding || Date.now() - handAt < 600) follow = false;
    else if (follow) feed.scrollTop = feed.scrollHeight;
  });
  new ResizeObserver(() => { if (follow) feed.scrollTop = feed.scrollHeight; }).observe(feed);

  // ── the keys and the copy buttons ──
  const buttons = {};
  lp.keys().then((keys) => {
    const card = $('#keys-card');
    for (const k of keys) {
      const kbd = el('kbd', '', k.label); kbd.dataset.kind = k.kind;
      const row = el('div', 'key-row'); row.append(kbd, el('span', '', k.what)); card.append(row);
      const button = el('button', `copy${k.kind === 'recent' ? ' primary' : ''}`); button.type = 'button';
      const name = el('span', 'name', k.name); const key = el('span', 'key', k.label); key.dataset.kind = k.kind;
      button.append(name, key); button.addEventListener('click', () => press(k.kind));
      buttons[k.kind] = { button, name, key, label: k.name, keyText: k.label };
      $('#actions').append(button);
    }
    markKeys(keys);
  });
  // a key another app holds is struck through in red (its button still copies); checked again every 15 s, as the app retries every 30 s
  function markKeys(keys) { for (const k of keys) for (const n of document.querySelectorAll(`[data-kind="${k.kind}"]`)) { n.classList.toggle('taken', !k.working); n.title = k.working ? '' : 'Another app is using this key, so it does not copy. The button still works.'; } }
  setInterval(() => lp.keys().then(markKeys).catch(() => {}), 15000);
  async function press(kind) {
    const b = buttons[kind]; if (!b || b.button.disabled) return;
    b.button.disabled = true; b.name.textContent = 'Copying…';
    let result = null; try { result = await lp.copy(kind); } catch { result = null; }
    flash(kind, result);
  }
  function flash(kind, result) {
    const b = buttons[kind]; if (!b) return;
    const ok = Boolean(result && !result.nothing);
    b.button.disabled = true; b.button.classList.remove('done', 'none'); b.button.classList.add(ok ? 'done' : 'none');
    b.name.textContent = !result ? 'Try again' : result.nothing ? 'Nothing new' : '✓ Copied';
    b.key.textContent = ok ? `${result.words.toLocaleString('en-US')} ${result.words === 1 ? 'word' : 'words'}` : '';
    clearTimeout(b.timer);
    b.timer = setTimeout(() => { b.button.classList.remove('done', 'none'); b.name.textContent = b.label; b.key.textContent = b.keyText; b.button.disabled = false; }, 1600);
  }
  lp.onCopied(({ kind, result }) => flash(kind, result));   // a key pressed anywhere

  // ── the conversation ──
  // when a turn began: the clock time and, in brackets, the minutes into the session
  const timeOf = (at) => (Number.isFinite(at) && startedAt ? `${new Date(startedAt + at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (${Math.floor(at / 60000)}m)` : '');
  function turnEl(who, text, saying, at) {
    const box = el('div', `turn ${who === 'you' ? 'me' : 'them'}`);
    const bubble = el('p', 'bubble');
    if (saying) bubble.append(el('span', 'saying', text)); else bubble.textContent = text;
    const name = el('span', 'who', who === 'you' ? 'Me' : 'Them'); name.append(el('span', 'when', timeOf(at)));
    box.append(name, bubble);
    return box;
  }
  function paint(state) {
    const turns = state.turns || [];
    const now = engine.partials();
    const key = `${turns.length}|${(turns[turns.length - 1] || {}).text || ''}|${now.youDone}|${now.them}|${now.you}`;
    if (key === lastKey) return;
    lastKey = key;
    const rows = turns.map((t) => turnEl(t.who, t.text, false, t.at));
    // my lines in their short wait show as said, then the words still being said, each on the speaker's last bubble when it is theirs
    for (const [who, text, said] of [['you', now.youDone, true], ['them', now.them, false], ['you', now.you, false]]) {
      if (!text) continue;
      const last = rows[rows.length - 1];
      if (last && last.classList.contains(who === 'you' ? 'me' : 'them')) last.lastElementChild.append(said ? ` ${text}` : el('span', 'saying', ` ${text}`));
      else rows.push(turnEl(who, text, !said, Math.max(0, (now.since[who] || Date.now()) - startedAt)));
    }
    if (!rows.length) rows.push(el('p', 'wait', 'Listening. What they say shows on the left, what you say on the right. Copy it with the buttons below.'));
    // only what changed is drawn again: the bubbles already on screen stay, so the words being said update one bubble, not the whole
    // conversation, several times a second
    for (const n of rows) n.dataset.k = `${n.className}|${n.textContent}`;
    const have = [...feed.children];
    let shift = have.findIndex((n) => n.dataset.k === rows[0].dataset.k);
    if (shift < 0) shift = have.length;
    for (const n of have.slice(0, shift)) n.remove();
    const kept = have.slice(shift); let same = 0;
    while (same < kept.length && same < rows.length && kept[same].dataset.k === rows[same].dataset.k) same += 1;
    for (const n of kept.slice(same)) n.remove();
    if (same < rows.length) feed.append(...rows.slice(same));
    if (follow) feed.scrollTop = feed.scrollHeight;
  }
  async function poll() {
    if (busy) { again = true; return; }
    busy = true;
    try { const state = await lp.state(); startedAt = state.startedAt || startedAt; if (state.listening || engine.status().active) paint(state); }
    catch { /* the next poll tries again */ } finally { busy = false; if (again) { again = false; poll(); } }
  }
  setInterval(poll, 600);
  window.addEventListener('listen:heard', () => poll());

  // ── the timer and the warnings ──
  const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`; };
  const mac = lp.platform === 'darwin';
  setInterval(() => {
    const s = engine.status();
    $('#rec').textContent = `● ${clock(s.active && startedAt ? Date.now() - startedAt : 0)}`;
    const warn = !s.active ? ''
      : s.error ? `Speech engine: ${s.error}`
        : !s.hasMic ? (s.micError === 'blocked' ? `The microphone is blocked. Allow it for Listen Popup in ${mac ? 'System Settings › Privacy & Security › Microphone' : 'Settings › Privacy › Microphone'}, then press End and start again.` : 'No microphone was found, so only the other side is written down.')
          : !s.hasSystem ? `The other side cannot be heard: this computer's sound could not be captured.${mac ? ' Allow Screen & System Audio Recording for Listen Popup in System Settings › Privacy & Security, then press End and start again.' : ''}`
            : s.micQuiet ? 'Almost no sound is coming from your microphone. Check it is the system default and not muted.'
              : s.handsFree ? "Tip: your Bluetooth headphones' microphone is in use, which switches them to a low-quality call mode that can cut in and out. For a steady call, use your laptop's microphone and keep the headphones for sound." : '';
    const box = $('#warn'); box.hidden = !warn; if (box.textContent !== warn) box.textContent = warn;
  }, 500);

  // ── start, hide, end ──
  lp.onBegin(async () => { lastKey = ''; startedAt = Date.now(); follow = true; ending = false; $('#end').disabled = false; $('#end').textContent = 'End'; await engine.start(); poll(); });
  $('#hide').addEventListener('click', () => lp.hidePopup());
  $('#end').addEventListener('click', async () => {
    if (ending) return; ending = true;
    const end = $('#end'); end.disabled = true; end.textContent = 'Saving…';
    try { await engine.stop({ maxWaitMs: 4000 }); } catch { /* saved as far as it got */ }
    await lp.endListening();
    feed.replaceChildren(); lastKey = '';
    end.disabled = false; end.textContent = 'End'; ending = false;
  });
})();
