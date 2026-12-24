/* What the speech engine makes up from near-silence, kept out of the conversation.
 *  - isLikelyHallucination: Whisper-style models invent stock phrases ("Thank you.", "Thanks for watching") on near-silent audio
 *  - isRepeatedShort: the same short line again from the same side within 90 s is noise from a quiet room, not speech
 *  - withoutLoop: the engine stuck on a phrase ("it's from the same, it's from the same, ...") shows it once
 *  - restAfter, sameSpeech: which words stay on screen when a line is saved, and whether a second reading may replace the first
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

  // A long talk is cut at a pause, and the live words already went past it: what was shown after the words now saved, so it stays on
  // screen until the next piece has been read for the first time ("" when the two do not fit together)
  function restAfter(shown, saved) {
    const plain = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const a = String(shown || '').split(/\s+/).filter(Boolean); const b = String(saved || '').split(/\s+/).map(plain).filter(Boolean);
    if (b.length < 3 || a.length <= b.length - 4) return '';
    const end = b.slice(-3).join(' ');
    for (const off of [0, 1, -1, 2, -2, 3, -3, 4, -4]) { const at = b.length + off; if (at >= 3 && at <= a.length && a.slice(at - 3, at).map(plain).join(' ') === end) return a.slice(at).join(' '); }
    return '';
  }

  /**
   * The engine stuck on a phrase: the phrase once, and whatever comes after the repeats. A phrase counts from its third time in a row, a
   * single word from its fifth, so "no, no, no" and "very, very, very" stay as said. before: only the words before the first repeat (for
   * the words still being said).
   */
  // The words are compared whatever stands between them ("JAN,JAN,JAN", "ha-ha-ha", with dashes), and a phrase that only counts on ("1 year, 2 year,
  // 3 year ...") is a repeat from its fifth time; digits alone (a phone number) never are.
  function withoutLoop(text, { before = false } = {}) {
    const value = clean(text); const said = [...value.matchAll(/[\p{L}\p{N}'’]+/gu)].map((m) => ({ key: m[0].toLowerCase(), from: m.index, to: m.index + m[0].length }));
    const exact = said.map((w) => w.key); const counted = exact.map((k) => (/^\p{N}+$/u.test(k) ? '0' : k));
    const timesAt = (key, i, n) => {
      const same = (at) => { for (let k = 0; k < n; k += 1) if (key[at + k] !== key[i + k]) return false; return true; };
      let times = 1; while (i + n * (times + 1) <= key.length && same(i + n * times)) times += 1;
      return times;
    };
    for (let i = 0; i < said.length; i += 1) {
      for (let n = 1; n <= 12 && i + n * 3 <= said.length; n += 1) {
        let key = exact; let times = timesAt(exact, i, n);
        if (/^\p{N}+$/u.test(exact.slice(i, i + n).join('')) || times < (n === 1 ? 5 : 3)) {
          key = counted; times = n > 1 ? timesAt(counted, i, n) : 0;
          if (times < 5 || !/\p{L}/u.test(counted.slice(i, i + n).join(''))) continue;
        }
        if (before) return value.slice(0, said[i].from).replace(/[\s\-–—]+$/, '');
        let rest = i + n * times; for (let k = 0; k < n && rest < key.length && key[rest] === key[i + k]; k += 1) rest += 1;   // the last one, cut short
        return withoutLoop(value.slice(0, said[i + n - 1].to) + value.slice(said[rest - 1].to));
      }
    }
    return value;
  }

  /** Whether a second reading of the same sound can stand for the first: about as many words, and at least half of them the same. */
  function sameSpeech(before, after) {
    const set = (t) => clean(t).toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean);
    const a = set(before); const b = set(after);
    if (!a.length || !b.length || b.length < a.length * 0.6 || b.length > a.length * 1.5 + 3) return false;
    const have = new Map(); for (const w of a) have.set(w, (have.get(w) || 0) + 1);
    let shared = 0; for (const w of b) if (have.get(w)) { shared += 1; have.set(w, have.get(w) - 1); }
    return shared >= Math.min(a.length, b.length) * 0.5;
  }

  /** Short, stock-phrase output from audio with almost no speech in it. loud: said about as loudly as that side usually speaks, so a lone
   * "Yeah." is an answer and not a quiet room. */
  function isLikelyHallucination(text, voicedMs = Infinity, { loud = false } = {}) {
    const value = clean(text);
    if (!value) return true;
    if (STOCK[2].test(value) || STOCK[3].test(value) || STOCK[1].test(value) || repeatedPhrase(value) || CAPTION.test(value) || chanted(value)) return true;
    return !loud && voicedMs < 1500 && (STOCK[0].test(value) || STOCK[4].test(value) || STOCK[5].test(value));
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

  return { withoutLoop, restAfter, sameSpeech, isLikelyHallucination, isRepeatedShort };
}));
