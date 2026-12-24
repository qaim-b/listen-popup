'use strict';
// The names and words a conversation will hold, typed once on the home page. The speech engine is told to expect them, and a way it
// usually mishears one can be written beside it in brackets: "Nguyen (Win, Newen)". Only what is written there is ever replaced.
// Pure: no files and no engine; the list itself is kept by settings.cjs on this computer.

const MAX_NAMES = 60;
const MAX_CHARS = 2000;
const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** "Nguyen (Win, Newen), Acme" -> [{ name: 'Nguyen', heard: ['Win', 'Newen'] }, { name: 'Acme', heard: [] }] */
function parse(list) {
  const out = []; const seen = new Set();
  for (const [, name, inside] of String(list || '').slice(0, MAX_CHARS).matchAll(/([^,;\n()]+)(?:\(([^)]*)\))?/g)) {
    const right = tidy(name).replace(/\.$/, '').slice(0, 40);
    if (!/[\p{L}\p{N}]/u.test(right) || seen.has(right.toLowerCase())) continue;
    seen.add(right.toLowerCase());
    out.push({ name: right, heard: String(inside || '').split(/[,;]/).map(tidy).filter((h) => h.length >= 2 && h.length <= 40) });
    if (out.length === MAX_NAMES) break;
  }
  return out;
}

/** What the engine is told to expect: the right spellings only, as a short sentence (it imitates the style of what it is told). */
function hint(list) {
  let said = '';
  for (const { name } of parse(list)) { const next = said ? `${said}, ${name}` : name; if (next.length > 480) break; said = next; }
  return said ? `${said}.` : '';
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
// The engine writes a name it does not know as capitals, as if it were an abbreviation: "KIMORA", "K.I.M.O.R.A.". Such a word becomes the
// listed name it sounds like: the same first letter, the same consonants (Soundex) and at most two letters apart. Ordinary words are never
// written that way, so "waste" or "west" can not turn into a name, and four letters are too few to tell a name from a real abbreviation.
const CODES = { b: 1, f: 1, p: 1, v: 1, c: 2, g: 2, j: 2, k: 2, q: 2, s: 2, x: 2, z: 2, d: 3, t: 3, l: 4, m: 5, n: 5, r: 6 };
function soundOf(word) {
  let out = word[0]; let before = CODES[word[0]] || 0;
  for (const c of word.slice(1)) { const code = CODES[c] || 0; if (code && code !== before) out += code; if (c !== 'h' && c !== 'w') before = code; }
  return out.slice(0, 4).padEnd(4, '0');
}
function lettersApart(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row = next; }
  return row[b.length];
}
function nearName(capitals, names) {
  const word = capitals.replace(/\./g, '').toLowerCase();
  if (word.length < 5 || names.some((n) => n.toLowerCase() === word)) return '';
  const near = names.filter((n) => /^[a-z]{5,}$/i.test(n) && soundOf(n.toLowerCase()) === soundOf(word) && lettersApart(n.toLowerCase(), word) <= 2);
  return near.length === 1 ? near[0] : '';   // two names it could be: left as heard
}

/** The misheard spellings written in the list put right, and a listed name in its own capitals. A name heard as an abbreviation
 * too. Whole words only. */
function fix(text, list) {
  let t = String(text || ''); const listed = parse(list);
  for (const { name, heard } of listed) {
    for (const wrong of [...heard, name].sort((a, b) => b.length - a.length)) t = t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escape(wrong)}(?![\\p{L}\\p{N}])`, 'giu'), () => name);
  }
  if (listed.length) t = t.replace(/(?<![\p{L}\p{N}.])(?:(?:[A-Z]\.){4,}[A-Z]?(?![\p{L}\p{N}])|[A-Z]{5,}(?![\p{L}\p{N}]))/gu, (heard, at) => {
    const name = nearName(heard, listed.map((n) => n.name)); if (!name) return heard;
    return heard.endsWith('.') && /^\s*(?:$|\p{Lu})/u.test(t.slice(at + heard.length)) ? `${name}.` : name;   // the full stop of the sentence stays
  });
  return t;
}

module.exports = { parse, hint, fix, MAX_NAMES, MAX_CHARS };
