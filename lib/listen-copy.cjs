'use strict';
// What the copy keys put on the clipboard, and the turns the popup shows. The other person is "Them", I am "Me". Pure: no window, no
// clipboard, no model. The main process calls it with a session's lines ({ t: ms from the start, text: "Them: ..." or "You: ..." }).
//   clean(text, options)        a line made right: fillers and repeated words out, numbers and money as figures, capitals and the final
//                               stop; each fix is recorded
//   turnsOf(lines, settings)    the conversation as turns: their lines merged across my short replies ("mm", "yeah"), my real lines as
//                               my turns, and a turn of theirs that cut me off carries my half-answer
//   copyOf(kind, lines, state)  the text a key puts on the clipboard, every turn on its own line as "Them: ..." or "Me: ...": 'turn'
//                               (their last turn), 'since' (both of us since the last copy) or 'all' (the whole conversation)

const ME = 'Me';   // "Me", not "You": pasted into an AI chat, "You" would read as the AI itself
const DEFAULTS = Object.freeze({
  friend: 'Them',
  shortReplies: true,        // my replies of three words or fewer, with them going on within 3 s, do not end their turn
  includeCutOff: true,       // "their last turn" puts my half-answer above their turn when they cut me off
  waitForFinal: false,       // a press copies at once, with their words still being said marked "still talking"; a second press within
                             // 2.5 s while they talk waits for their last words
  fixFillers: true, fixNumbers: true, fixVocabulary: true, fixCaps: true,
  prefix: '',                // text before every copy
});
const RECENT_TURNS = 4;     // "Last 4 turns": a turn is everything one person says before the other really replies
const SHORT_WORDS = 3;
// a short reply counts as listening ("mm", "yeah right", "got it") only when every word of it is one of these; "My answer." is an answer
const BACKCHANNEL = new Set('mm mmm mhm hmm hm uh huh uh-huh um ah oh yeah yes yep yup right okay ok sure i see got it cool great nice good true exactly alright all interesting makes sense totally absolutely wow fine gotcha understood'.split(' '));
const isBackchannel = (text) => { const w = String(text).toLowerCase().replace(/[^a-z\s-]/g, ' ').split(/\s+/).filter(Boolean); return w.length > 0 && w.length <= SHORT_WORDS && w.every((x) => BACKCHANNEL.has(x)); };
const SHORT_GAP_MS = 3000;
const CUT_OFF_MS = 1000;
const MS_PER_WORD = 350;     // a line's end is not stored: about this long per word

function settingsOf(raw = {}) {
  const s = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (raw[k] !== undefined && typeof raw[k] === typeof DEFAULTS[k]) s[k] = raw[k];
  s.friend = String(s.friend || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 40) || DEFAULTS.friend;
  s.prefix = String(s.prefix || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
  return s;
}

// ── cleaning a line ──────────────────────────────────────────────────────────
const SMALL = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES = { hundred: 100, thousand: 1000 };
const BIG = new Set(['million', 'billion', 'trillion']);
const NUM_WORD = new RegExp(`^(?:${[...Object.keys(SMALL), ...Object.keys(TENS), ...Object.keys(SCALES)].join('|')})$`, 'i');
/** A run of number words ("twenty five", "one hundred and twenty", "two point five") as a number, or null. */
function wordsToNumber(words) {
  let total = 0; let current = 0; let seen = false; let decimals = '';
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i].toLowerCase();
    if (w === 'and') continue;
    if (w === 'point') { decimals = words.slice(i + 1).map((d) => SMALL[d.toLowerCase()]).filter((d) => d !== undefined && d < 10).join(''); break; }
    if (SMALL[w] !== undefined) { current += SMALL[w]; seen = true; } else if (TENS[w] !== undefined) { current += TENS[w]; seen = true; } else if (w === 'hundred') { current = (current || 1) * 100; seen = true; } else if (w === 'thousand') { total += (current || 1) * 1000; current = 0; seen = true; } else return null;
  }
  if (!seen) return null;
  return Number(`${total + current}${decimals ? `.${decimals}` : ''}`);
}
// money in dollars, pounds, euros or yen gets its sign
const CURRENCY = { dollar: '$', dollars: '$', pound: '£', pounds: '£', euro: '€', euros: '€', yen: '¥' };
function cleanNumbers(text, fixes) {
  // a run of number words, with its unit after it: percent, million, billion, a currency
  const tokens = text.split(/(\s+)/);
  const out = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const word = tokens[i].replace(/[,.;:!?]+$/, '');
    if (!NUM_WORD.test(word)) { out.push(tokens[i]); continue; }
    const run = []; let j = i; let trail = ''; let consumed = i;
    while (j < tokens.length) {
      const raw = tokens[j]; if (/^\s+$/.test(raw)) { j += 1; continue; }
      const w = raw.replace(/[,.;:!?]+$/, '');
      const isPoint = /^point$/i.test(w) && run.length;
      const isAnd = /^and$/i.test(w) && run.length && NUM_WORD.test(String(tokens[j + 2] || '').replace(/[,.;:!?]+$/, ''));
      if (!NUM_WORD.test(w) && !isPoint && !isAnd) break;
      run.push(w); trail = raw.slice(w.length); j += 1; consumed = j;
      if (trail) break;
    }
    j = consumed;   // the space after the last number word stays where it was
    const value = wordsToNumber(run);
    // the next words: a unit makes even "five" a figure; without one, only a number of ten or more, or two words, is written as a figure
    let k = j; while (k < tokens.length && /^\s+$/.test(tokens[k])) k += 1;
    const next = String(tokens[k] || ''); const nextWord = next.replace(/[,.;:!?]+$/, '').toLowerCase();
    let k2 = k + 1; while (k2 < tokens.length && /^\s+$/.test(tokens[k2])) k2 += 1;
    const after = String(tokens[k2] || '').replace(/[,.;:!?]+$/, '').toLowerCase();
    const unit = trail ? '' : nextWord;
    const isPercent = unit === 'percent' || (unit === 'per' && after === 'cent');
    const isBig = BIG.has(unit);
    let k3 = k2 + 1; while (k3 < tokens.length && /^\s+$/.test(tokens[k3])) k3 += 1;
    const afterCurrency = String(tokens[isBig ? k3 : k2] || '').toLowerCase();
    // "pounds of coffee" is a weight, not money
    const sign = /^pounds?$/.test(isBig ? after : unit) && afterCurrency === 'of' ? '' : CURRENCY[isBig ? after : unit] || '';
    const isDollars = Boolean(sign);   // any currency (the name is from when only dollars were read)
    if (value === null || (!isPercent && !isBig && !isDollars && run.length === 1 && value < 10)) { out.push(tokens[i]); continue; }
    const original = tokens.slice(i, isPercent ? (unit === 'per' ? k2 + 1 : k + 1) : isDollars ? (isBig ? k2 + 1 : k + 1) : isBig ? k + 1 : j).join('');
    let figure = String(value);
    let end = j; let tail = trail;
    if (isPercent) { figure = `${value}%`; end = unit === 'per' ? k2 + 1 : k + 1; tail = (unit === 'per' ? String(tokens[k2]) : next).replace(/^[a-z]+/i, ''); }
    else if (isDollars && isBig) { figure = `${sign}${value} ${unit}`; end = k2 + 1; tail = String(tokens[k2]).replace(/^[a-z]+/i, ''); }
    else if (isDollars) { figure = `${sign}${value}`; end = k + 1; tail = next.replace(/^[a-z]+/i, ''); }
    else if (isBig) { figure = `${value} ${unit}`; end = k + 1; tail = next.replace(/^[a-z]+/i, ''); }
    out.push(figure + tail);
    fixes.push(`${original.trim().replace(/[,.;:!?]+$/, '')} → ${figure}`);
    i = end - 1;
  }
  return cleanMoney(out.join(''), fixes);
}
// money the speech engine already wrote in figures ("4 pounds", "1.1 million euros"), and the pence or cents said after it at the end
// of a phrase ("£4 60." → "£4.60."; "£4 60 stores" stays, as 60 is not pence there)
function cleanMoney(text, fixes) {
  const fix = (re, make) => (t) => t.replace(re, (...m) => { const to = make(...m); if (to !== m[0]) fixes.push(`${m[0]} → ${to}`); return to; });
  return [
    fix(/\b(\d+(?:\.\d+)?) (million|billion|trillion) (dollars?\b|euros?\b|yen\b|pounds?\b(?! of\b))/gi, (_m, n, big, cur) => `${CURRENCY[cur.toLowerCase()]}${n} ${big.toLowerCase()}`),
    fix(/\b(\d+(?:\.\d+)?) (dollars?\b|euros?\b|yen\b|pounds?\b(?! of\b))/gi, (_m, n, cur) => `${CURRENCY[cur.toLowerCase()]}${n}`),
    // pence at the end of a phrase, or before a linking word ("from £4 20 to £4.60"); never before a noun ("£4 60 stores")
    fix(/([$£€])(\d+) (\d{2})(?: (?:pence|cents?))?(?=[.,;!?]|$| (?:to|and|or|per|each|a|an|for|in|at|from|on|with|vs|versus|but|so|now|then|last|this|which|that|is|was|while|compared|up|down|before|after|today)\b)/gi, (_m, sign, whole, part) => `${sign}${whole}.${part}`),
  ].reduce((t, step) => step(t), text);
}
const FILLER = /(^|[\s,])(?:u+m+|u+h+|e+r+m+|a+h+|h+m+|m{2,}|er)(?=[\s,.!?]|$)[,]?/gi;
const YOU_KNOW = /(^|[.!?]\s+|,\s*)you know,\s*/gi;
function cleanFillers(text, fixes) {
  let count = 0;
  let t = text.replace(FILLER, (m, lead) => { count += 1; return lead === ',' ? ',' : lead; });
  t = t.replace(YOU_KNOW, (m, lead) => { count += 1; return lead; });
  // a word said twice in a row ("the the", "I I")
  t = t.replace(/\b([A-Za-z']+)(?:\s+\1\b)+/gi, (m, w) => { count += 1; return w; });
  if (count) fixes.push(`${count} filler${count === 1 ? '' : 's'} or repeat${count === 1 ? '' : 's'} removed`);
  return t;
}
function cleanVocabulary(text, vocabulary, fixes) {
  let t = text;
  for (const term of String(vocabulary || '').split(/[,;\n]+/).map((x) => x.trim().replace(/\.$/, '')).filter((x) => /[a-z]/i.test(x) && x.length >= 2 && x.length <= 40)) {
    const re = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}\\b`, 'gi');
    t = t.replace(re, (m) => { if (m !== term) fixes.push(`${m} → ${term}`); return term; });
  }
  return t;
}
function cleanCaps(text, fixes, cutOff = false) {
  let t = text.replace(/\s+([,.!?;:])/g, '$1').replace(/,\s*,/g, ',').replace(/\s{2,}/g, ' ').trim().replace(/^[,;:\s]+/, '');
  const before = t;
  t = t.replace(/\bi\b/g, 'I').replace(/(^|[.!?]\s+)([a-z])/g, (m, lead, c) => lead + c.toUpperCase());
  if (t && !cutOff && !/[.!?…"”)]$/.test(t)) t += '.';   // a line cut off mid-sentence gets no full stop
  if (t !== before) fixes.push('capitals and punctuation');
  return t;
}
/** One Friend line made right, with the fixes it took. */
function clean(text, { vocabulary = '', settings = DEFAULTS, cutOff = false } = {}) {
  const s = settingsOf(settings);
  const fixes = [];
  let t = String(text || '').replace(/\s+/g, ' ').trim();
  if (s.fixFillers) t = cleanFillers(t, fixes);
  if (s.fixNumbers) t = cleanNumbers(t, fixes);
  if (s.fixVocabulary) t = cleanVocabulary(t, vocabulary, fixes);
  if (s.fixCaps) t = cleanCaps(t, fixes, cutOff);
  return { text: t.replace(/\s{2,}/g, ' ').trim(), fixes };
}

// ── turns ────────────────────────────────────────────────────────────────────
const wordsIn = (s) => String(s || '').trim().split(/\s+/).filter(Boolean).length;
function linesOf(lines = []) {
  return (Array.isArray(lines) ? lines : []).map((l, i) => {
    const raw = String((l && l.text) || l || '');
    const m = raw.match(/^(You|Them):\s*(.*)$/s);
    return { i, t: Number(l && l.t) || 0, who: m && m[1] === 'You' ? 'you' : 'friend', text: (m ? m[2] : raw).trim() };
  }).filter((l) => l.text).sort((a, b) => a.t - b.t || a.i - b.i);
}
/** The conversation as turns, oldest first: { who, start, end, lines, text, cutOff } (a Friend turn's cutOff is my half-answer). */
function turnsOf(lines = [], raw = {}) {
  const s = settingsOf(raw);
  const all = linesOf(lines);
  const turns = [];
  for (let n = 0; n < all.length; n += 1) {
    const line = all[n];
    const end = line.t + wordsIn(line.text) * MS_PER_WORD;
    const last = turns[turns.length - 1];
    if (line.who === 'you') {
      // a short reply while Friend goes on ("mm", "yeah", "right") does not end Friend's turn
      const nextFriend = all.slice(n + 1).find((x) => x.who === 'friend');
      const nextYou = all.slice(n + 1).find((x) => x.who === 'you');
      const short = s.shortReplies && isBackchannel(line.text) && last && last.who === 'friend' && nextFriend && nextFriend.t - end <= SHORT_GAP_MS && (!nextYou || nextYou.t > nextFriend.t);
      if (short) { last.fillers = [...(last.fillers || []), line.text]; continue; }
    }
    if (last && last.who === line.who) { last.lines.push(line); last.text = `${last.text} ${line.text}`; last.end = Math.max(last.end, end); continue; }
    const turn = { who: line.who, start: line.t, end, lines: [line], text: line.text, cutOff: '' };
    // Friend starting while my line was still unfinished (or within 1 s of it) cut me off
    if (line.who === 'friend' && last && last.who === 'you' && !isBackchannel(last.text) && !/[.!?]["”)]?$/.test(last.text.trim()) && line.t <= last.end + CUT_OFF_MS) turn.cutOff = last.text;
    turns.push(turn);
  }
  return turns;
}

// ── what a key copies ────────────────────────────────────────────────────────
const firstWords = (text, n = 6) => { const w = String(text).replace(/\s+/g, ' ').trim().split(' '); return w.slice(0, n).join(' ') + (w.length > n ? '…' : ''); };
/**
 * The copy of one key. kind: 'turn' | 'recent' (the last 4 turns, both of us) | 'since' | 'all'. state: { marker (the t of the last line copied, -1 for none), vocabulary,
 * settings, partial (Friend's words still being said, when copying at once) }. Returns { text, words, upTo, nothing, cutOff, stillTalking,
 * first, fixes }.
 */
function copyOf(kind, lines, { marker = -1, vocabulary = '', settings = DEFAULTS, partial = '' } = {}) {
  const s = settingsOf(settings);
  const turns = turnsOf(lines, s);
  const cleanTurn = (turn) => clean(turn.text, { vocabulary, settings: s });
  const lastLineT = (turn) => turn.lines[turn.lines.length - 1].t;
  const label = (who) => (who === 'you' ? ME : s.friend);
  const parts = []; let fixes = []; let upTo = marker; let cutOff = false;
  if (kind === 'turn') {
    const turn = [...turns].reverse().find((x) => x.who === 'friend');
    if (!turn && !partial) return { nothing: true, text: '', words: 0, upTo: marker };
    if (turn) {
      const c = cleanTurn(turn); fixes = c.fixes;
      if (turn.cutOff && s.includeCutOff) { cutOff = true; parts.push(`${ME} (cut off): "${clean(turn.cutOff, { settings: s, cutOff: true }).text}"`); }
      parts.push(`${s.friend}: ${c.text}`);
      upTo = Math.max(marker, lastLineT(turn));
    }
  } else {
    // 'since': both of us after the last copy; 'all': the whole conversation from the start
    const from = kind === 'all' || kind === 'recent' ? -1 : marker;
    const fresh = turns.filter((x) => lastLineT(x) > from).slice(kind === 'recent' ? -RECENT_TURNS : 0);
    if (!fresh.length && !partial) return { nothing: true, text: '', words: 0, upTo: marker };
    fresh.forEach((turn, i) => {
      // a turn copied before in part keeps only its newer lines; my line they cut off says so, and gets no full stop
      const lines = turn.lines.filter((l) => l.t > from);
      const cut = turn.who === 'you' && Boolean(fresh[i + 1] && fresh[i + 1].cutOff);
      const c = clean(lines.map((l) => l.text).join(' '), { vocabulary, settings: s, cutOff: cut });
      fixes = [...fixes, ...c.fixes];
      parts.push(`${label(turn.who)}${cut ? ' (cut off)' : ''}: ${c.text}`);
      upTo = Math.max(upTo, lastLineT(turn));
    });
  }
  const stillTalking = Boolean(partial && partial.trim());
  if (stillTalking) {
    // the words being said go on with their turn when it is the last one, else they start one
    const p = clean(partial, { vocabulary, settings: s }).text; const last = parts.length - 1;
    if (last >= 0 && parts[last].startsWith(`${s.friend}: `)) parts[last] += ` ${p} (still talking)`; else parts.push(`${s.friend} (still talking): ${p}`);
  }
  const body = parts.join('\n\n');
  const text = s.prefix ? `${s.prefix}\n${body}` : body;
  return { nothing: false, text, words: wordsIn(body.replace(/^[^:\n]{1,40}?(?: \(cut off\)| \(still talking\))?:\s*/gm, '').replace(/ \(still talking\)$/, '')), upTo, cutOff, stillTalking, first: firstWords(body.replace(/^[^:\n]{1,40}:\s*/, '')), fixes };
}

module.exports = { DEFAULTS, settingsOf, clean, wordsToNumber, turnsOf, copyOf, firstWords };
