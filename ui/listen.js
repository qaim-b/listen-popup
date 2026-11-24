/* Listening, in the popup. Two sources, transcribed apart: what this computer plays (the other side of a call: "Them") and the
 * microphone ("Me"). Each is cut into phrases at pauses (lib/audio-segmenter.js); a finished phrase is turned into text by the speech
 * engine on this computer and saved as a line. While a phrase is still being said, its words so far are read again about every 0.25 s,
 * so the popup shows them as they come. With speakers instead of headphones the microphone also hears the other side: a line of mine
 * waits 2.5 s, shown at once, and is dropped if the same words came from the computer's sound. Exposes window.listenEngine. */
(() => {
  const Audio = window.ListenAudio; const Speech = window.ListenSpeech; const lp = window.lp;
  const SIGNAL_FLOOR = 0.0015;        // quieter than this is a dead input, not a quiet voice
  const PARTIAL_EVERY_MS = 250;       // the shortest gap between two reads of the same phrase
  const PARTIAL_NEW_AUDIO_MS = 200;   // a phrase is read again only when this much more was said
  const PARTIAL_MIN_VOICED_MS = 400;  // shorter than this the engine guesses
  const HOLD_MS = 2500;               // my line waits this long for the same words from the computer's sound (echo from speakers)
  const ECHO_WINDOW_MS = 9000;

  const live = { active: false, starting: false, pipes: [], streams: [], ctx: null, timers: [], partial: { them: '', you: '' }, held: [], recent: [], recentShort: new Map(), said: [], generation: 0, hasSystem: false, hasMic: false, micError: '', startedAt: 0, lastSignalAt: 0, lastThemSignalAt: 0 };
  const tq = { finals: [], busy: false, partialBusy: false, idle: [] };
  const heard = () => window.dispatchEvent(new Event('listen:heard'));
  const rate = () => (live.ctx ? live.ctx.sampleRate : 16000);
  const hint = () => live.said.slice(-2).join(' ').slice(-180);
  const words = (text) => new Set(String(text).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean));
  const overlap = (a, b) => { if (a.size < 3 || b.size < 3) return 0; let shared = 0; for (const w of a) if (b.has(w)) shared += 1; return shared / Math.min(a.size, b.size); };
  const transcribe = (samples) => lp.transcribe({ bytes: Audio.encodeWav(samples, rate()), prompt: hint() }).then((text) => String(text || '').replace(/\s+/g, ' ').trim());

  function setPartial(source, text) {
    if ((live.partial[source] || '') === text) return;
    live.partial[source] = text;
    if (text) heard();   // a cleared partial waits for its line, so the words never blink out in between
  }

  // ── finished phrases, one at a time ──
  function enqueue(segment, source) { tq.finals.push({ segment, source, generation: live.generation }); pump(); }
  async function pump() {
    if (tq.busy) return;
    tq.busy = true;
    try {
      while (tq.finals.length) {
        const job = tq.finals.shift();
        try {
          const text = await transcribe(job.segment.samples);
          if (job.generation !== live.generation) continue;
          setPartial(job.source, '');
          handleLine(text, job.segment, job.source);
        } catch (error) { live.error = String(error && error.message || error).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, ''); }
      }
    } finally { tq.busy = false; for (const resolve of tq.idle.splice(0)) resolve(); }
  }
  const whenIdle = () => (tq.busy || tq.finals.length ? new Promise((resolve) => tq.idle.push(resolve)) : Promise.resolve());

  // ── the words being said ──
  function partialTick() {
    if (!live.active || tq.busy || tq.finals.length || tq.partialBusy) return;   // finished phrases first
    const now = Date.now();
    // whoever has waited longest goes first, so neither side's words wait behind the other's
    const order = [...live.pipes].sort((a, b) => (a.lastPartialAt || 0) - (b.lastPartialAt || 0));
    for (const pipe of order) {
      const peek = pipe.segmenter.peek();
      if (!peek || peek.voicedMs < PARTIAL_MIN_VOICED_MS) continue;
      const fresh = pipe.lastPartial && pipe.lastPartial.id === peek.id ? peek.durationMs - pipe.lastPartial.durationMs : peek.durationMs;
      if (fresh < PARTIAL_NEW_AUDIO_MS || now - (pipe.lastPartialAt || 0) < PARTIAL_EVERY_MS) continue;
      pipe.lastPartial = { id: peek.id, durationMs: peek.durationMs }; pipe.lastPartialAt = now;
      tq.partialBusy = true;
      const generation = live.generation;
      transcribe(peek.samples).then((clean) => {
        const current = pipe.segmenter.peek();
        if (generation !== live.generation || !current || current.id !== peek.id) return;   // that phrase ended: its line is on its way
        if (!clean || Speech.isLikelyHallucination(clean, peek.voicedMs)) return;
        // my microphone hearing the other side through the speakers: only possible while their sound played during my phrase
        if (pipe.source === 'you' && live.hasSystem && live.lastThemSignalAt >= now - peek.durationMs && overlap(words(clean), words(live.partial.them || live.said[live.said.length - 1] || '')) >= 0.5) return;
        setPartial(pipe.source, clean);
      }).catch(() => { /* a read that fails is simply not shown */ }).finally(() => { tq.partialBusy = false; });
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
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean || Speech.isLikelyHallucination(clean, segment.voicedMs)) return;
    if (!segment.saidAt) segment.saidAt = Date.now() - (Number(segment.durationMs) || 0) - 300;
    if (Speech.isRepeatedShort(clean, source, Date.now(), live.recentShort)) return;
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
    lp.appendLine({ who: source, text: clean, saidAt: segment.saidAt }).then(heard, () => {});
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
    let sum = 0; for (let i = 0; i < frame.length; i += 1) sum += frame[i] * frame[i];
    if (Math.sqrt(sum / frame.length) > SIGNAL_FLOOR) { if (pipe.source === 'you') live.lastSignalAt = Date.now(); else live.lastThemSignalAt = Date.now(); }
    for (const segment of pipe.segmenter.push(new Float32Array(frame))) enqueue(segment, pipe.source);
  }

  async function start() {
    if (live.active || live.starting) return;
    live.starting = true;
    try {
      const [system, mic] = await Promise.all([soft(systemAudio(), 12000), soft(microphone(), 12000)]);
      const ctx = new AudioContext({ sampleRate: 16000 });
      const pipes = [];
      for (const [stream, source] of [[system, 'them'], [mic, 'you']]) {
        if (!stream) continue;
        const input = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
        const processor = ctx.createScriptProcessor(2048, 1, 1);
        const silent = ctx.createGain(); silent.gain.value = 0;
        input.connect(processor); processor.connect(silent); silent.connect(ctx.destination);
        const pipe = { source, processor, segmenter: Audio.createSegmenter({ sampleRate: ctx.sampleRate }) };
        processor.onaudioprocess = (event) => onAudio(event.inputBuffer.getChannelData(0), pipe);
        pipes.push(pipe);
      }
      Object.assign(live, { active: true, ctx, pipes, streams: [system, mic].filter(Boolean), hasSystem: Boolean(system), hasMic: Boolean(mic), startedAt: Date.now(), lastSignalAt: Date.now(), lastThemSignalAt: 0, partial: { them: '', you: '' }, held: [], recent: [], said: [], error: '' });
      live.recentShort = new Map();
      live.timers = [setInterval(partialTick, 120)];
    } finally { live.starting = false; heard(); }
  }

  async function stop({ maxWaitMs = 4000 } = {}) {
    if (!live.active) return;
    live.stopping = true;
    for (const entry of live.held) { clearTimeout(entry.timer); commit(entry.clean, entry.segment, 'you'); }
    live.held = [];
    for (const pipe of live.pipes) for (const segment of pipe.segmenter.flush()) enqueue(segment, pipe.source);   // the phrase still being said
    live.active = false;
    for (const timer of live.timers) clearInterval(timer);
    await Promise.race([whenIdle(), new Promise((resolve) => setTimeout(resolve, maxWaitMs))]);
    live.generation += 1;
    for (const stream of live.streams) { try { stream.getTracks().forEach((t) => t.stop()); } catch { /* gone */ } }
    try { await live.ctx.close(); } catch { /* closed */ }
    Object.assign(live, { pipes: [], streams: [], ctx: null, partial: { them: '', you: '' }, stopping: false });
  }

  window.listenEngine = {
    start, stop,
    /** The words on screen that are not saved lines yet: my lines in their 2.5 s wait (youDone), then the words still being said. */
    partials() { const held = live.held.map((e) => e.clean); const now = live.partial.you || ''; return { them: live.partial.them || '', youDone: held.join(' '), you: held.includes(now) ? '' : now }; },
    status() {
      const now = Date.now();
      return { active: live.active, hasSystem: live.hasSystem, hasMic: live.hasMic, micError: live.micError, error: live.error || '', micQuiet: live.active && live.hasMic && now - live.lastSignalAt > 20000, startedAt: live.startedAt };
    },
    /** For checks without a microphone: a line as if heard, or the words being said. */
    hear(text, source = 'them') { const segment = { voicedMs: 3000, durationMs: 1000, saidAt: Date.now() }; handleLine(String(text), segment, source === 'you' ? 'you' : 'them'); },
    say(text, source = 'them') { setPartial(source === 'you' ? 'you' : 'them', String(text || '')); },
  };
})();
