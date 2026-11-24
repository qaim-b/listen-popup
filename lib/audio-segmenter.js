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
  };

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

    function frameIn(frame, out) {
      const level = rms(frame);
      const speech = level > Math.max(cfg.minThreshold, noise * cfg.thresholdFactor);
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
          segment = { id: ++lastId, frames, voiced: opening.length, silenceRun: 0, startMs: frameStart - (frames.length - 1) * cfg.frameMs };
          preRoll = [];
          opening = [];
        }
        return;
      }

      segment.frames.push(frame);
      if (speech) {
        segment.voiced += 1;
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
      } else if (segment.frames.length * cfg.frameMs >= cfg.maxSegmentMs) {
        emit(out, true);
        const tail = segment.frames.slice(-keepFrames(cfg.overlapMs));
        segment = { id: ++lastId, frames: tail, voiced: 0, silenceRun: segment.silenceRun, startMs: clock - tail.length * cfg.frameMs };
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

  return { createSegmenter, encodeWav, DEFAULTS };
}));
