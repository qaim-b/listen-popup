/* Listening, in the popup. Two sources, transcribed apart: what this computer plays (the other side of a call: "Them") and the
 * microphone ("Me"). Each is cut into phrases at pauses (lib/audio-segmenter.js); a finished phrase is turned into text by the speech
 * engine on this computer and saved as a line. While a phrase is still being said, its words so far are read again as soon as there is
 * more of it, so the popup shows them as they come. When a side goes quiet, its last pieces are read once more as a whole. With speakers instead of headphones the microphone also hears the other side: a line of mine
 * waits 2.5 s, shown at once, and is dropped if the same words came from the computer's sound. Exposes window.listenEngine. */
(() => {
  const Audio = window.ListenAudio; const Speech = window.ListenSpeech; const lp = window.lp;
  const SIGNAL_FLOOR = 0.0015;        // quieter than this is a dead input, not a quiet voice
  // fast: a graphics card or an Apple chip. On the processor everything is read less often, and nothing twice
  let fast = false;
  const PARTIAL_EVERY_MS = () => (fast ? 80 : 250);        // the shortest gap between two reads of the same phrase
  const PARTIAL_NEW_AUDIO_MS = () => (fast ? 120 : 200);   // a phrase is read again only when this much more was said
  const PARTIAL_MIN_VOICED_MS = () => (fast ? 300 : 400);  // shorter than this the engine guesses
  const HOLD_MS = 2500;               // my line waits this long for the same words from the computer's sound (echo from speakers)
  const ECHO_WINDOW_MS = 9000;

  const live = { active: false, starting: false, pipes: [], streams: [], ctx: null, timers: [], partial: { them: '', you: '' }, held: [], recent: [], recentShort: new Map(), said: [], generation: 0, hasSystem: false, hasMic: false, micError: '', startedAt: 0, lastSignalAt: 0, lastThemSignalAt: 0, usual: {}, since: { them: 0, you: 0 }, turn: { them: [], you: [] }, again: [] };
  const tq = { finals: [], busy: false, partialBusy: false, idle: [] };
  const heard = () => window.dispatchEvent(new Event('listen:heard'));
  const rate = () => (live.ctx ? live.ctx.sampleRate : 16000);
  const hint = () => live.said.slice(-2).join(' ').slice(-180);
  const words = (text) => new Set(String(text).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean));
  const overlap = (a, b) => { if (a.size < 3 || b.size < 3) return 0; let shared = 0; for (const w of a) if (b.has(w)) shared += 1; return shared / Math.min(a.size, b.size); };
  const transcribe = (samples, effort, prompt = hint()) => lp.transcribe({ bytes: Audio.encodeWav(samples, rate()), prompt, effort }).then((text) => String(text || '').replace(/\s+/g, ' ').trim());
  const loudness = (samples) => { let sum = 0; for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i]; return Math.sqrt(sum / Math.max(1, samples.length)); };
  // the clock time a piece began, from the sound itself, so a busy engine never moves a line
  const clockOf = (pipe, startMs) => (pipe.lastFrameAt || Date.now()) - Math.max(0, pipe.segmenter.clockMs - startMs);

  // quiet: painted together with the line being saved, never before it
  function setPartial(source, text, quiet = false) {
    if ((live.partial[source] || '') === text) return;
    if (!live.partial[source]) live.since[source] = Date.now();
    live.partial[source] = text;
    if (text && !quiet) heard();   // a cleared partial waits for its line, so the words never blink out in between
  }

  // ── finished phrases, one at a time ──
  function enqueue(segment, source, pipe = live.pipes.find((p) => p.source === source)) { if (pipe && !segment.saidAt) segment.saidAt = clockOf(pipe, segment.startMs); tq.finals.push({ segment, source, generation: live.generation }); pump(); }
  async function pump() {
    if (tq.busy) return;
    tq.busy = true;
    try {
      while (tq.finals.length) {
        const job = tq.finals.shift();
        try {
          const text = await transcribe(job.segment.samples, 'careful');
          if (job.generation !== live.generation) continue;
          setPartial(job.source, restOf(job, text), true);
          handleLine(text, job.segment, job.source);
        } catch (error) {
          // the speech engine stopped (it crashed, or is starting again): the next request starts it, so this phrase is tried once more
          if (!job.retried) { job.retried = true; await new Promise((resolve) => setTimeout(resolve, 500)); tq.finals.unshift(job); continue; }
          live.error = String(error && error.message || error).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
        }
      }
    } finally { tq.busy = false; for (const resolve of tq.idle.splice(0)) resolve(); }
  }
  const whenIdle = () => (tq.busy || tq.finals.length ? new Promise((resolve) => tq.idle.push(resolve)) : Promise.resolve());

  // what stays on screen when a line is saved: nothing, or, while they talk on without a break, the words shown after it
  function restOf(job, text) {
    const pipe = live.pipes.find((p) => p.source === job.source); const next = pipe && pipe.segmenter.peek();
    if (!next || !job.segment.saidAt || clockOf(pipe, next.startMs) - (job.segment.saidAt + (Number(job.segment.durationMs) || 0)) > 900) return '';
    return Speech.restAfter(live.partial[job.source], text);
  }

  // ── a finished turn, read once more as a whole ──
  // Someone who looks for words pauses in the middle of a sentence, so it arrives in pieces, and a piece of two or three words is where the
  // engine guesses most. When that side has paused for a moment, its last pieces go to the engine together, once, and the better words take
  // the pieces' place (lib/sessions.cjs improve). Only with a fast engine, and only when nothing newer is waiting.
  const TURN_MAX_MS = 26000;   // the engine hears 30 s at a time
  const TURN_GAP_MS = 2500;    // pieces further apart are not one turn
  const TURN_QUIET_MS = 900;   // that side has been silent this long
  let lineNo = 0;
  function keepPiece(source, segment, text) {
    if (!fast || !segment.samples) return '';
    const key = `${live.startedAt}-${++lineNo}`; const list = live.turn[source]; const last = list[list.length - 1];
    if (last && (list.reduce((sum, p) => sum + p.ms, 0) + segment.durationMs > TURN_MAX_MS || segment.saidAt - last.endAt > TURN_GAP_MS)) closeTurn(source);
    live.turn[source].push({ key, text, samples: segment.samples, saidAt: segment.saidAt, ms: segment.durationMs, endAt: segment.saidAt + segment.durationMs });
    return key;
  }
  function closeTurn(source) { const pieces = live.turn[source]; live.turn[source] = []; if (pieces.length > 1) live.again.push({ pieces, generation: live.generation }); }
  function closeTurns(now) {
    for (const pipe of live.pipes) {
      const last = live.turn[pipe.source][live.turn[pipe.source].length - 1];
      if (last && !pipe.segmenter.speaking && now - last.endAt > TURN_QUIET_MS && !(pipe.source === 'you' && live.held.length)) closeTurn(pipe.source);
    }
  }
  /** The pieces as one sound, with the pauses between them kept short. */
  function joined(pieces) {
    const parts = [];
    pieces.forEach((p, i) => { if (i) parts.push(new Float32Array(Math.round(rate() * Math.min(500, Math.max(0, p.saidAt - pieces[i - 1].endAt)) / 1000))); parts.push(p.samples); });
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }
  async function readAgain() {
    const job = live.again.shift(); if (!job) return;
    tq.partialBusy = true;
    try {
      const was = job.pieces.map((p) => p.text).join(' '); const text = await transcribe(joined(job.pieces), 'careful', '');
      if (job.generation !== live.generation || text === was || Speech.withoutLoop(text) !== text || !Speech.sameSpeech(was, text) || Speech.isLikelyHallucination(text)) return;
      if (await lp.improveLines(job.pieces.map((p) => p.key), text)) heard();
    } catch { /* the lines stay as they were */ } finally { tq.partialBusy = false; }
  }

  // ── the words being said ──
  function partialTick() {
    if (!live.active || tq.busy || tq.finals.length || tq.partialBusy) return;   // finished phrases first
    const now = Date.now();
    if (fast) { closeTurns(now); if (live.again.length) { readAgain(); return; } }
    // whoever has waited longest goes first, so neither side's words wait behind the other's
    const order = [...live.pipes].sort((a, b) => (a.lastPartialAt || 0) - (b.lastPartialAt || 0));
    for (const pipe of order) {
      const peek = pipe.segmenter.peek();
      if (!peek || peek.voicedMs < PARTIAL_MIN_VOICED_MS()) continue;
      const fresh = pipe.lastPartial && pipe.lastPartial.id === peek.id ? peek.durationMs - pipe.lastPartial.durationMs : peek.durationMs;
      if (fresh < PARTIAL_NEW_AUDIO_MS() || now - (pipe.lastPartialAt || 0) < PARTIAL_EVERY_MS()) continue;
      pipe.lastPartial = { id: peek.id, durationMs: peek.durationMs }; pipe.lastPartialAt = now;
      tq.partialBusy = true;
      const generation = live.generation;
      transcribe(peek.samples, 'quick').then((text) => {
        const clean = Speech.withoutLoop(text, { before: true });   // stuck on a phrase: only the words before it
        const current = pipe.segmenter.peek();
        if (generation !== live.generation || !current || current.id !== peek.id) return;   // that phrase ended: its line is on its way
        if (!clean || Speech.isLikelyHallucination(clean, peek.voicedMs)) return;
        // my microphone hearing the other side through the speakers: only possible while their sound played during my phrase
        if (pipe.source === 'you' && live.hasSystem && live.lastThemSignalAt >= now - peek.durationMs && overlap(words(clean), words(live.partial.them || live.said[live.said.length - 1] || '')) >= 0.5) return;
        setPartial(pipe.source, clean);
      }).catch(() => { /* a read that fails is simply not shown */ }).finally(() => { tq.partialBusy = false; if (fast) partialTick(); });   // the other side's words, or the next ones, at once
      return;
    }
  }

  // ── a finished line ──
  function isEcho(text) {
    const mine = words(text);
    if (mine.size < 3) return false;
    const now = Date.now();
    live.recent = live.recent.filter((entry) => now - entry.at < ECHO_WINDOW_MS);
    return live.recent.some((entry) => { if (entry.source === 'you') return false; let shared = 0; for (const w of mine) if (entry.words.has(w)) shared += 1; return shared / Math.min(mine.size, entry.words.size) >= 0.7; });
  }
  function handleLine(text, segment, source) {
    const clean = Speech.withoutLoop(text.replace(/\s+/g, ' ').trim());
    // how loudly each side usually speaks: a lone "Yeah." said at that loudness is an answer, not a quiet room, and is kept each time
    const level = segment.samples ? loudness(segment.samples) : 0; const loud = Boolean(live.usual[source]) && level >= live.usual[source] * 0.6;
    if (!clean || Speech.isLikelyHallucination(clean, segment.voicedMs, { loud })) return;
    if (level && clean.split(' ').length >= 5) live.usual[source] = live.usual[source] ? live.usual[source] * 0.8 + level * 0.2 : level;
    if (!segment.saidAt) segment.saidAt = Date.now() - (Number(segment.durationMs) || 0) - 300;
    if (!loud && Speech.isRepeatedShort(clean, source, Date.now(), live.recentShort)) return;
    const both = live.hasSystem && live.hasMic;
    if (both && source === 'you' && !live.stopping) {   // when stopping, a line of mine is saved at once
      if (isEcho(clean)) return;
      const entry = { clean, segment, words: words(clean), timer: null };
      // the words I am saying now stay when this line is saved; only the line itself gives way
      entry.timer = setTimeout(() => { live.held = live.held.filter((e) => e !== entry); if (live.partial.you === clean) setPartial('you', (live.held[live.held.length - 1] || {}).clean || ''); commit(clean, segment, 'you'); }, HOLD_MS);
      live.held.push(entry);
      setPartial('you', clean);
      return;
    }
    if (both && source === 'them') {
      const mine = words(clean); const dropped = [];
      live.held = live.held.filter((entry) => { if (overlap(mine, entry.words) >= 0.6) { clearTimeout(entry.timer); dropped.push(entry.clean); return false; } return true; });
      if (dropped.includes(live.partial.you)) setPartial('you', (live.held[live.held.length - 1] || {}).clean || '');
    }
    commit(clean, segment, source);
  }
  function commit(clean, segment, source) {
    live.recent.push({ at: Date.now(), source, words: words(clean) });
    live.said.push(clean); if (live.said.length > 20) live.said.shift();
    lp.appendLine({ who: source, text: clean, saidAt: segment.saidAt, key: keepPiece(source, segment, clean) }).then(heard, () => {});
  }

  // ── a copy key: finish the phrase being said first, or only say what they are saying now ──
  async function flushNow(maxWaitMs = 1500) {
    if (!live.active) return;
    for (const pipe of live.pipes) for (const segment of pipe.segmenter.cut()) enqueue(segment, pipe.source);
    await Promise.race([whenIdle(), new Promise((resolve) => setTimeout(resolve, maxWaitMs))]);
    for (const entry of live.held) { clearTimeout(entry.timer); commit(entry.clean, entry.segment, 'you'); }
    live.held = []; setPartial('you', '');
  }
  lp.onFlush(async (request) => {
    const them = live.pipes.find((p) => p.source === 'them');
    const partial = live.partial.them || '';
    const speaking = Boolean(them && them.segmenter.speaking) || Boolean(partial);
    if (request.flush && live.active) { try { await flushNow(1200); } catch { /* the copy goes ahead with what is saved */ } }
    // a copy at once still has my last line: my lines waiting out the 2.5 s echo check are saved now, before the copy is made
    else if (live.held.length) { for (const entry of live.held) { clearTimeout(entry.timer); commit(entry.clean, entry.segment, 'you'); } live.held = []; setPartial('you', ''); }
    lp.flushed(request.id, { partial, speaking });
  });

  // ── start and stop ──
  function soft(promise, ms) {   // a source that does not answer in time is given up on (and closed if it answers late)
    return new Promise((resolve) => {
      let late = false;
      const timer = setTimeout(() => { late = true; resolve(null); }, ms);
      promise.then((stream) => { clearTimeout(timer); if (late) { try { stream && stream.getTracks().forEach((t) => t.stop()); } catch { /* gone */ } } else resolve(stream); }, () => { clearTimeout(timer); if (!late) resolve(null); });
    });
  }
  async function systemAudio() {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
      if (!stream.getAudioTracks().length) { stream.getTracks().forEach((t) => t.stop()); return null; }
      for (const track of stream.getVideoTracks()) track.applyConstraints({ width: 160, height: 90, frameRate: 1 }).catch(() => {});   // the picture is not used
      return stream;
    } catch { return null; }
  }
  async function microphone() {
    live.micError = '';
    try { return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }); }
    catch (error) { live.micError = error && (error.name === 'NotAllowedError' || error.name === 'SecurityError') ? 'blocked' : 'missing'; return null; }
  }
  function onAudio(frame, pipe) {
    if (!live.active) return;
    pipe.lastFrameAt = Date.now();
    let sum = 0; for (let i = 0; i < frame.length; i += 1) sum += frame[i] * frame[i];
    if (Math.sqrt(sum / frame.length) > SIGNAL_FLOOR) { if (pipe.source === 'you') live.lastSignalAt = Date.now(); else live.lastThemSignalAt = Date.now(); }
    for (const segment of pipe.segmenter.push(new Float32Array(frame))) enqueue(segment, pipe.source);
  }

  // One pipeline per source. The sound is read on the audio thread (audio-tap.js), so a busy popup never drops it; the ScriptProcessor (on
  // the page thread) only if the tap could not load.
  function makePipe(ctx, stream, source) {
    const input = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
    const processor = ctx.tapReady ? new AudioWorkletNode(ctx, 'listen-tap') : ctx.createScriptProcessor(2048, 1, 1);
    const silent = ctx.createGain(); silent.gain.value = 0;
    input.connect(processor); processor.connect(silent); silent.connect(ctx.destination);
    const pipe = { source, stream, processor, segmenter: Audio.createSegmenter({ sampleRate: ctx.sampleRate, ...(fast ? Audio.LISTENING : Audio.PROCESSOR) }) };
    if (ctx.tapReady) processor.port.onmessage = (event) => onAudio(event.data, pipe);
    else processor.onaudioprocess = (event) => onAudio(event.inputBuffer.getChannelData(0), pipe);
    // Microsoft: an app opening a Bluetooth headset's microphone switches the headset to its Hands-Free call mode (mono, low quality),
    // a known cause of drop-outs; the steady fix is another microphone (the laptop's) with the headphones only for sound
    if (source === 'you' && /hands-?free/i.test((stream.getAudioTracks()[0] || {}).label || '')) live.handsFree = true;
    return pipe;
  }
  // One source opened again on its own, the other keeps listening: the phrase it was hearing is kept, then a new one is opened. When the
  // headphones connect or disconnect, the computer's sound must be opened again: Windows' loopback capture stays on the device that was
  // the default when it started.
  async function restartSource(source) {
    live.sourceBusy = live.sourceBusy || {};
    if (live.sourceBusy[source] || !live.active) return;
    live.sourceBusy[source] = true; live[source === 'you' ? 'micTriedAt' : 'sysTriedAt'] = Date.now();
    try {
      const old = live.pipes.find((p) => p.source === source);
      if (old) {
        try { old.processor.disconnect(); } catch { /* already disconnected */ }
        for (const segment of old.segmenter.flush()) enqueue(segment, source, old);
        try { old.stream.getTracks().forEach((t) => t.stop()); } catch { /* gone */ }
        live.pipes = live.pipes.filter((p) => p !== old); live.streams = live.streams.filter((s) => s !== old.stream);
      }
      const stream = await soft(source === 'you' ? microphone() : systemAudio(), 8000);
      if (!live.active || !live.ctx) { try { stream && stream.getTracks().forEach((t) => t.stop()); } catch { /* gone */ } return; }
      if (!stream) { if (source === 'you') live.hasMic = false; else live.hasSystem = false; return; }
      live.pipes.push(makePipe(live.ctx, stream, source)); live.streams.push(stream);
      if (source === 'you') { live.hasMic = true; live.lastSignalAt = Date.now(); } else live.hasSystem = true;
    } finally { live.sourceBusy[source] = false; }
  }
  // every 2 s: a source that stopped is opened again; a missing microphone (or computer sound that was there before) is tried every 4 s
  function checkSources() {
    if (!live.active) return;
    for (const pipe of live.pipes) if (pipe.stream.getAudioTracks().some((t) => t.readyState === 'ended')) restartSource(pipe.source);
    if (!live.pipes.some((p) => p.source === 'you') && Date.now() - (live.micTriedAt || 0) > 4000) restartSource('you');
    if (live.hadSystem && !live.pipes.some((p) => p.source === 'them') && Date.now() - (live.sysTriedAt || 0) > 4000) restartSource('them');
  }
  let deviceTimer = null;
  navigator.mediaDevices.addEventListener('devicechange', () => {
    clearTimeout(deviceTimer);
    deviceTimer = setTimeout(() => { if (!live.active || live.stopping) return; if (live.hadSystem) restartSource('them'); restartSource('you'); }, 1000);
  });

  async function start() {
    if (live.active || live.starting) return;
    live.starting = true;
    try {
      fast = Boolean(await lp.fastEngine().catch(() => false));
      const [system, mic] = await Promise.all([soft(systemAudio(), 12000), soft(microphone(), 12000)]);
      const ctx = new AudioContext({ sampleRate: 16000 });
      try { await ctx.audioWorklet.addModule('audio-tap.js'); ctx.tapReady = true; } catch { ctx.tapReady = false; }
      live.handsFree = false;
      const pipes = [];
      for (const [stream, source] of [[system, 'them'], [mic, 'you']]) if (stream) pipes.push(makePipe(ctx, stream, source));
      Object.assign(live, { active: true, ctx, pipes, streams: [system, mic].filter(Boolean), hasSystem: Boolean(system), hadSystem: Boolean(system), hasMic: Boolean(mic), micTriedAt: Date.now(), sysTriedAt: Date.now(), startedAt: Date.now(), lastSignalAt: Date.now(), lastThemSignalAt: 0, partial: { them: '', you: '' }, held: [], recent: [], said: [], error: '' });
      live.recentShort = new Map(); live.usual = {}; live.turn = { them: [], you: [] }; live.again = [];
      live.timers = [setInterval(partialTick, fast ? 40 : 120), setInterval(checkSources, 2000)];
    } finally { live.starting = false; heard(); }
  }

  async function stop({ maxWaitMs = 4000 } = {}) {
    if (!live.active) return;
    live.stopping = true;
    for (const entry of live.held) { clearTimeout(entry.timer); commit(entry.clean, entry.segment, 'you'); }
    live.held = [];
    for (const pipe of live.pipes) for (const segment of pipe.segmenter.flush()) enqueue(segment, pipe.source, pipe);   // the phrase still being said
    live.active = false;
    for (const timer of live.timers) clearInterval(timer);
    await Promise.race([whenIdle(), new Promise((resolve) => setTimeout(resolve, maxWaitMs))]);
    // the last turn of each side is read once more too, for at most 2 s
    if (fast) { const until = Date.now() + 2000; for (const side of ['them', 'you']) closeTurn(side); while (live.again.length && Date.now() < until) await Promise.race([readAgain(), new Promise((resolve) => setTimeout(resolve, Math.max(50, until - Date.now())))]); live.again = []; }
    live.generation += 1;
    for (const stream of live.streams) { try { stream.getTracks().forEach((t) => t.stop()); } catch { /* gone */ } }
    try { await live.ctx.close(); } catch { /* closed */ }
    Object.assign(live, { pipes: [], streams: [], ctx: null, partial: { them: '', you: '' }, stopping: false });
  }

  window.listenEngine = {
    start, stop,
    /** The words on screen that are not saved lines yet: my lines in their 2.5 s wait (youDone), then the words still being said. */
    partials() { const held = live.held.map((e) => e.clean); const now = live.partial.you || ''; return { them: live.partial.them || '', youDone: held.join(' '), you: held.includes(now) ? '' : now, since: { them: live.since.them, you: live.held.length ? live.held[0].segment.saidAt : live.since.you } }; },
    status() {
      const now = Date.now();
      return { active: live.active, hasSystem: live.hasSystem, hasMic: live.hasMic, micError: live.micError, error: live.error || '', micQuiet: live.active && live.hasMic && now - live.lastSignalAt > 20000, handsFree: Boolean(live.active && live.handsFree), startedAt: live.startedAt };
    },
    /** For checks without a microphone: a line as if heard, or the words being said. */
    hear(text, source = 'them') { const segment = { voicedMs: 3000, durationMs: 1000, saidAt: Date.now() }; handleLine(String(text), segment, source === 'you' ? 'you' : 'them'); },
    say(text, source = 'them') { setPartial(source === 'you' ? 'you' : 'them', String(text || '')); },
  };
})();
