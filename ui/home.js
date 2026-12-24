/* The home page: the one-time setup (started by itself on first launch), the Listen mode button, and every past session, each opening as
 * text messages with Copy all and Delete. Only text is ever set (textContent), never HTML. */
(() => {
  const lp = window.lp;
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; };
  const gb = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);
  const when = (ms) => new Date(ms).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const length = (a, b) => { const m = Math.max(1, Math.round(((b || Date.now()) - a) / 60000)); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
  let openId = null; let listeningSince = 0;

  // ── setup ──
  async function setUp(auto) {
    const status = await lp.setupStatus();
    if (status.ready) { showReady(); return; }
    $('#setup').hidden = false; $('#ready').hidden = true;
    if (status.unsupported) { $('#setup-text').textContent = status.unsupported; $('#setup-retry').hidden = false; return; }
    $('#setup-text').textContent = `Listen Popup downloads its speech engine and model for this computer (${gb(status.downloadBytes)}, chosen for your ${status.why}). This happens once; afterwards everything works offline.`;
    $('#setup-retry').hidden = true; $('#setup-step').textContent = 'Starting…';
    if (!auto && status.running) return;
    const result = await lp.setupRun();
    if (result && result.ready) { showReady(); return; }
    $('#setup-step').textContent = (result && result.error) || 'The setup did not finish.';
    $('#setup-retry').hidden = false;
  }
  lp.onSetupProgress((p) => {
    const pct = p.total ? Math.min(100, Math.round((p.received / p.total) * 100)) : 0;
    $('#setup-bar').style.width = `${pct}%`; $('.bar').setAttribute('aria-valuenow', String(pct));
    $('#setup-step').textContent = p.total && p.step.startsWith('Downloading') ? `${p.step} · ${gb(p.received)} of ${gb(p.total)}` : p.step;
  });
  $('#setup-retry').addEventListener('click', () => setUp(true));

  function showReady() { $('#setup').hidden = true; $('#ready').hidden = false; refreshListening(); }

  // ── Listen mode ──
  $('#listen').addEventListener('click', async () => {
    const button = $('#listen'); button.disabled = true; button.textContent = 'Starting…'; $('#listen-note').textContent = '';
    const result = await lp.openListening().catch((error) => ({ error: error.message }));
    button.disabled = false; button.textContent = 'Listen mode';
    if (result && result.error) $('#listen-note').textContent = result.error;
    refreshListening();
  });
  $('#show').addEventListener('click', () => lp.showPopup());
  async function refreshListening() {
    const s = await lp.listening();
    listeningSince = s.listening ? s.startedAt : 0;
    $('#live').hidden = !s.listening; $('#listen').hidden = s.listening; $('#show').hidden = s.popupShown;
    tick();
  }
  function tick() { if (listeningSince) $('#live-text').textContent = `Listening · ${length(listeningSince)}`; }
  setInterval(tick, 15000);
  // the copy keys, checked again every 15 s (a key another app held may come free: the app retries every 30 s)
  const paintKeys = () => lp.keys().then((keys) => {
    $('#keys').replaceChildren(...keys.map((k) => { const li = el('li'); li.append(el('kbd', k.working ? '' : 'taken', k.label), document.createTextNode(k.working ? k.what : `${k.what} (this key is taken by another app; the popup's button still works)`)); return li; }));
  }).catch(() => {});
  paintKeys(); setInterval(paintKeys, 15000);

  // ── names to expect ── saved half a second after the last key, and at once when the box is left; the next words heard already use them
  const names = $('#names'); let namesTimer = null; let namesSaved = '';
  async function saveNames() {
    clearTimeout(namesTimer); namesTimer = null;
    const text = names.value; if (text === namesSaved) return;
    const result = await lp.saveNames(text).catch((error) => ({ error: error.message }));
    if (result.error) { $('#names-note').textContent = result.error; return; }
    namesSaved = text; $('#names-note').textContent = 'Saved';
  }
  lp.names().then((text) => { namesSaved = text; if (!names.value) names.value = text; }).catch(() => {});
  names.addEventListener('input', () => { $('#names-note').textContent = ''; clearTimeout(namesTimer); namesTimer = setTimeout(saveNames, 500); });
  names.addEventListener('blur', saveNames);

  // ── sessions ──
  async function paintList() {
    const sessions = await lp.sessions();
    const rows = sessions.map((s) => {
      const li = el('li'); const row = el('button', 'row'); row.type = 'button';
      const head = el('div', 'row-head'); head.append(el('span', '', when(s.startedAt)));
      if (s.live) head.append(el('span', 'live-tag', '● Listening now'));
      head.append(el('span', 'row-meta', `${length(s.startedAt, s.endedAt)} · ${s.words.toLocaleString('en-US')} words`));
      row.append(head, el('div', 'row-first', s.first || '(nothing said yet)'));
      row.addEventListener('click', () => openSession(s.id));
      li.append(row); return li;
    });
    $('#rows').replaceChildren(...rows);
    $('#empty').hidden = sessions.length > 0;
  }
  async function openSession(id) {
    const s = await lp.session(id);
    if (!s) { closeSession(); return; }
    openId = id;
    $('#list-view').hidden = true; $('#names-view').hidden = true; $('#session-view').hidden = false;
    $('#session-title').textContent = when(s.startedAt);
    $('#session-meta').textContent = `${length(s.startedAt, s.endedAt)} · ${s.words.toLocaleString('en-US')} words${s.live ? ' · still listening' : ''}`;
    const rows = s.turns.map((t) => { const box = el('div', `turn ${t.who === 'you' ? 'me' : 'them'}`); box.append(el('span', 'who', t.who === 'you' ? 'Me' : 'Them'), el('p', 'bubble', t.text)); return box; });
    if (!rows.length) rows.push(el('p', 'wait', 'Nothing was said in this session.'));
    $('#transcript').replaceChildren(...rows);
    resetDelete();
    window.scrollTo(0, 0);
  }
  function closeSession() { openId = null; $('#session-view').hidden = true; $('#names-view').hidden = false; $('#list-view').hidden = false; paintList(); }
  $('#back').addEventListener('click', closeSession);
  $('#copy-all').addEventListener('click', async () => {
    const b = $('#copy-all'); const result = await lp.copySession(openId);
    b.textContent = result && !result.nothing ? `✓ Copied ${result.words.toLocaleString('en-US')} words` : 'Nothing to copy';
    setTimeout(() => { b.textContent = 'Copy all'; }, 1600);
  });
  // a delete asks once more in place (no dialog): the first click arms it for 3 s
  let armed = null;
  function resetDelete() { clearTimeout(armed); armed = null; const b = $('#delete'); b.classList.remove('confirm'); b.textContent = 'Delete'; }
  $('#delete').addEventListener('click', async () => {
    const b = $('#delete');
    if (!armed) { b.classList.add('confirm'); b.textContent = 'Delete for good?'; armed = setTimeout(resetDelete, 3000); return; }
    resetDelete();
    if (await lp.deleteSession(openId)) closeSession();
  });

  lp.onSessionsChanged((info) => { refreshListening(); if (info && info.open) openSession(info.open); else if (openId) openSession(openId); else paintList(); });
  setUp(true);
  paintList();
})();
