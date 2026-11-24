/* What the speech engine makes up from near-silence, kept out of the conversation.
 *  - isLikelyHallucination: Whisper-style models invent stock phrases ("Thank you.", "Thanks for watching") on near-silent audio
 *  - isRepeatedShort: the same short line again from the same side within 90 s is noise from a quiet room, not speech
 * Loaded as a <script> in the popup (exposes ListenSpeech) and with require() in tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ListenSpeech = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  const normalize = (text) => clean(text).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();

  const STOCK = [
    /^(thank you|thanks|thank you very much|thanks for watching|thank you for watching|thanks for listening|bye|goodbye|you|okay|ok|yeah|so|uh|um|hmm|mm-hmm|oh)[.!?\s]*$/i,
    /^[\s.…-]*$/,
    // a sound described instead of speech: [MUSIC], (laughs), ♪, *sad music*
    /^\[.*\]$|^\(.*\)$|^♪.*$|^\*[^*]{1,40}\*[.!]?$/,
    /(subtitles? by|subtitled by|transcribed by|amara\.org|captions? by|please subscribe|like and subscribe|thanks? you for watching|thanks for watching)/i,
    // what a quiet room produces ("All right.", "Right.", "What?"); like the first list, only for a clip with almost no voice in it
    /^(?:(?:oh|ah|well|and|so),?\s+)?(all right|alright|right|yes|yep|no|nope|what|really|sure|wow|huh|hey|hello|hi|okay then|oh really|oh no|oh yes|i see|got it|mm|mhm|so)[.,!?\s]*$/i,
    // a shouted single word, not an acronym said as an answer ("EBITDA." is kept)
    /^[A-Z]{2,}!+$/,
  ];
  // one short phrase said over and over in a single line ("All right. All right. All right.")
  const repeatedPhrase = (value) => { const parts = value.split(/(?<=[.!?,])\s+/).map((p) => p.toLowerCase().replace(/[^a-z' ]/g, '').trim()).filter(Boolean); return parts.length >= 3 && new Set(parts).size === 1 && parts[0].split(' ').length <= 3; };
  // a sound written as a caption in capitals ("BELL RINGS"), several words and no lowercase or digit
  const CAPTION = /^[A-Z][A-Z'’-]+(?:[\s,]+[A-Z][A-Z'’-]+)+[.!,]?$/;
  // one or two made-up words said over and over in a single line
  const chanted = (value) => { const w = value.toLowerCase().split(/[\s,.!?-]+/).filter(Boolean); const unique = new Set(w).size; return w.length >= 3 && unique <= 2 && w.length >= 2 * unique; };

  /** Short, stock-phrase output from audio with almost no speech in it. */
  function isLikelyHallucination(text, voicedMs = Infinity) {
    const value = clean(text);
    if (!value) return true;
    if (STOCK[2].test(value) || STOCK[3].test(value) || STOCK[1].test(value) || repeatedPhrase(value) || CAPTION.test(value) || chanted(value)) return true;
    return voicedMs < 1500 && (STOCK[0].test(value) || STOCK[4].test(value) || STOCK[5].test(value));
  }

  /** The same short line again from the same side within a window: kept the first time, dropped after. state: a Map kept per session. */
  function isRepeatedShort(text, source, nowMs, state, { windowMs = 90000, maxWords = 3 } = {}) {
    const said = normalize(text);
    if (!said || said.split(' ').length > maxWords || !state) return false;
    const key = `${source}|${said}`;
    const last = state.get(key);
    state.set(key, nowMs);
    return last !== undefined && nowMs - last <= windowMs;
  }

  return { isLikelyHallucination, isRepeatedShort };
}));
