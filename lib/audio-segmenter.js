/* Splits a live audio stream into utterances.
 *
 * The old pipeline cut the microphone every 12 seconds regardless of what was
 * being said: words were sliced in half at the boundary, silence was uploaded
 * and billed, and every line arrived at least 12 seconds late. This one listens
 * for speech and cuts when the speaker pauses, so each upload is a whole phrase
 * and a question is sent about 0.7 seconds after it ends.
 *
 * Plain energy-based voice detection with an adaptive noise floor: no model, no
 * native code, the same on Windows and macOS. Works on 16 kHz mono Float32 audio.
 *
 * Loaded two ways: as a <script> in the renderer (exposes ListenAudio) and with
 * require() in tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ListenAudio = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const DEFAULTS = {
    sampleRate: 16000,
    frameMs: 20,
    startFrames: 3,        // 60 ms of speech before a segment opens
    minSpeechMs: 240,      // shorter blips (a cough, a click) are dropped
    hangoverMs: 700,       // a pause this long ends the segment
    longSegmentMs: 4000,   // once a phrase has run this long...
    shortHangoverMs: 300,  // ...a pause this short ends it too (a breath or a stumble in a long, rambling answer)
    maxSegmentMs: 8000,    // a monologue is cut here...
    overlapMs: 400,        // ...and the next piece starts this far back, so no word is split
    preRollMs: 300,        // audio kept from before speech was detected
    tailKeepMs: 200,       // trailing silence kept on the end of a segment
    minThreshold: 0.006,   // never treat anything quieter than this (RMS, 0..1) as speech (noise-suppressed mics are quiet)
    thresholdFactor: 3,    // speech must be this many times the noise floor
    noiseAlpha: 0.05,
    keepFactor: 0,         // once a sentence is going, sound this many times over the background still belongs to it (0: only speech does)
    keepMin: 0.002,        // ...but never anything quieter than this
    keepShare: 0.08,       // ...or than this share of how loudly the sentence was said (someone else's voice from the headphones)
    quietCutMs: 0,         // when a monologue is cut: look back this far for the quietest moment and cut there (0: at the limit, with overlapMs)
  };
  // What the popup uses. The words being said are on screen anyway, so the pieces are longer (the engine hears whole sentences), and a
  // monologue is cut at its quietest moment, between two words, instead of through one. A voice drops at the end of a sentence, and that
  // was taken for silence and thrown away: keepFactor keeps the sentence going while anything is heard over the background, and more
  // sound is kept before and after it.
  const LISTENING = { hangoverMs: 800, longSegmentMs: 9000, shortHangoverMs: 450, maxSegmentMs: 16000, quietCutMs: 4000, keepFactor: 1.7, preRollMs: 500, tailKeepMs: 350 };
  // On a processor the engine hears 10 s at a time (lib/setup.cjs), so there a piece is never longer than about 8 s. It also uses the
  // small model, which makes up words when it is given a quiet or noisy stretch, so a sentence ends with the speech: the defaults, as is.
  const PROCESSOR = {};

  function createSegmenter(options = {}) {
    const cfg = { ...DEFAULTS, ...options };
    const frameLen = Math.round((cfg.sampleRate * cfg.frameMs) / 1000);
    const keepFrames = (ms) => Math.ceil(ms / cfg.frameMs);

    let carry = new Float32Array(0);
    let noise = 0.004;
    let preRoll = [];
    let opening = [];
    let segment = null;
    let clock = 0; // ms of audio consumed so far (start of the next frame)
    let lastId = 0; // every segment gets an id, so a live partial can tell whether it still belongs to the phrase being spoken

    const rms = (frame) => {
      let sum = 0;
      for (let i = 0; i < frame.length; i += 1) sum += frame[i] * frame[i];
      return Math.sqrt(sum / frame.length);
    };
    // the background: the quietest 100 ms of the last 8 s (between two words it is heard even while someone talks), so quiet speech is
    // measured against the room and not against itself
    const recent = []; const smooth = []; let near = 0;
    function background(level) {
      recent.push(level); if (recent.length > 5) recent.shift();
      near = recent.reduce((sum, l) => sum + l, 0) / recent.length;
      if (recent.length === 5) smooth.push(near); if (smooth.length > keepFrames(8000)) smooth.shift();
      let low = Infinity; for (const l of smooth) if (l < low) low = l;
      return low === Infinity ? noise : low;
    }
    const pushPreRoll = (frame) => {
      preRoll.push(frame);
      const max = keepFrames(cfg.preRollMs);
      if (preRoll.length > max) preRoll.shift();
    };
    const join = (frames) => {
      const out = new Float32Array(frames.length * frameLen);
      frames.forEach((frame, index) => out.set(frame, index * frameLen));
      return out;
    };

    function emit(out, forced) {
      const trailing = Math.max(0, segment.silenceRun - keepFrames(cfg.tailKeepMs));
      const frames = trailing ? segment.frames.slice(0, segment.frames.length - trailing) : segment.frames;
      const voicedMs = segment.voiced * cfg.frameMs;
      if (voicedMs >= cfg.minSpeechMs) {
        out.push({ samples: join(frames), startMs: segment.startMs, durationMs: frames.length * cfg.frameMs, voicedMs, forced });
      }
    }

    /** The frame to cut a monologue at: the middle of the quietest 100 ms of its last quietCutMs. */
    function quietest() {
      const levels = segment.levels; const span = Math.max(1, keepFrames(100));
      let best = -1; let low = Infinity;
      for (let i = Math.max(1, levels.length - keepFrames(cfg.quietCutMs)); i + span <= levels.length; i += 1) {
        let sum = 0; for (let k = 0; k < span; k += 1) sum += levels[i + k];
        if (sum <= low) { low = sum; best = i; }
      }
      return best < 0 ? levels.length : best + Math.floor(span / 2);
    }

    function frameIn(frame, out) {
      const level = rms(frame);
      const speech = level > Math.max(cfg.minThreshold, noise * cfg.thresholdFactor, segment && cfg.keepFactor ? segment.loud * cfg.keepShare : 0);
      const still = Boolean(cfg.keepFactor) && background(level) * cfg.keepFactor < near && near > Math.max(cfg.keepMin, segment ? segment.loud * cfg.keepShare : 0);   // quiet, but not silence
      const frameStart = clock;
      clock += cfg.frameMs;

      if (!segment) {
        if (speech) {
          opening.push(frame);
        } else {
          for (const held of opening) pushPreRoll(held); // too short to be speech: it was noise
          opening = [];
          noise = (1 - cfg.noiseAlpha) * noise + cfg.noiseAlpha * level;
          pushPreRoll(frame);
        }
        if (opening.length >= cfg.startFrames) {
          const frames = [...preRoll, ...opening];
          segment = { id: ++lastId, frames, levels: frames.map(rms), voiced: opening.length, silenceRun: 0, loud: level, startMs: frameStart - (frames.length - 1) * cfg.frameMs };
          preRoll = [];
          opening = [];
        }
        return;
      }

      segment.frames.push(frame);
      segment.levels.push(level);
      if (speech) {
        segment.loud += (level - segment.loud) * 0.05;   // how loudly this sentence is said
        segment.voiced += 1;
        segment.silenceRun = 0;
      } else if (still) {
        segment.silenceRun = 0;
      } else {
        segment.silenceRun += 1;
        noise = (1 - cfg.noiseAlpha) * noise + cfg.noiseAlpha * level;
      }

      // a long phrase also ends at a short pause: a rambling speaker ("you know, maybe, I don't know") rarely stops for the full
      // hangover, so their finished lines only came at the hard cut, seconds behind
      const pauseMs = segment.silenceRun * cfg.frameMs;
      const longPhrase = segment.frames.length * cfg.frameMs >= cfg.longSegmentMs;
      if (pauseMs >= cfg.hangoverMs || (longPhrase && pauseMs >= cfg.shortHangoverMs)) {
        emit(out, false);
        segment = null;
      } else if (segment.frames.length * cfg.frameMs >= cfg.maxSegmentMs && cfg.quietCutMs) {
        const at = quietest(); const whole = segment; const tail = whole.frames.slice(at); const levels = whole.levels.slice(at);
        const spoken = levels.filter((l) => l > Math.max(cfg.minThreshold, noise * cfg.thresholdFactor)).length;
        segment = { ...whole, frames: whole.frames.slice(0, at), voiced: Math.max(0, whole.voiced - spoken), silenceRun: 0 };
        emit(out, true);
        segment = { id: ++lastId, frames: tail, levels, voiced: spoken, silenceRun: whole.silenceRun, loud: whole.loud, startMs: whole.startMs + at * cfg.frameMs };
      } else if (segment.frames.length * cfg.frameMs >= cfg.maxSegmentMs) {
        emit(out, true);
        const tail = segment.frames.slice(-keepFrames(cfg.overlapMs));
        segment = { id: ++lastId, frames: tail, levels: segment.levels.slice(-tail.length), voiced: 0, silenceRun: segment.silenceRun, loud: segment.loud, startMs: clock - tail.length * cfg.frameMs };
      }
    }

    return {
      /** Feed any amount of audio; returns the segments completed by it. */
      push(chunk) {
        const out = [];
        let data = chunk;
        if (carry.length) {
          data = new Float32Array(carry.length + chunk.length);
          data.set(carry, 0);
          data.set(chunk, carry.length);
        }
        let offset = 0;
        while (offset + frameLen <= data.length) {
          frameIn(data.subarray(offset, offset + frameLen), out);
          offset += frameLen;
        }
        carry = data.slice(offset);
        return out;
      },

      /**
       * The phrase being spoken right now, so far (for a live partial transcript), or null when nobody is speaking or it is still
       * too short to be speech. It does not change anything: the segment goes on and ends as usual.
       */
      peek() {
        if (!segment || segment.voiced * cfg.frameMs < cfg.minSpeechMs) return null;
        return { id: segment.id, samples: join(segment.frames), startMs: segment.startMs, durationMs: segment.frames.length * cfg.frameMs, voicedMs: segment.voiced * cfg.frameMs };
      },

      /**
       * Ends the phrase being spoken now (when a copy key is pressed, so the copy has the last words) and keeps listening:
       * the noise floor and any partial frame are kept, unlike flush().
       */
      cut() {
        const out = [];
        if (segment) emit(out, true);
        segment = null;
        opening = [];
        return out;
      },

      /** End of stream: closes any segment that is in progress. */
      flush() {
        const out = [];
        if (segment) emit(out, false);
        segment = null;
        opening = [];
        preRoll = [];
        carry = new Float32Array(0);
        return out;
      },

      get speaking() { return Boolean(segment); },
      /** ms of audio heard so far, so a piece's start can be put on the clock: now minus (clockMs - startMs). */
      get clockMs() { return clock; },
      get noiseFloor() { return noise; },
    };
  }

  /** 16-bit PCM mono WAV, the one container every Whisper-compatible endpoint accepts. */
  function encodeWav(samples, sampleRate = 16000) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const text = (offset, value) => { for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i)); };
    text(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    text(8, 'WAVE');
    text(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    text(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i += 1) {
      const clamped = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(44 + i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    }
    return buffer;
  }

  return { createSegmenter, encodeWav, DEFAULTS, LISTENING: { ...LISTENING }, PROCESSOR: { ...PROCESSOR } };
}));
