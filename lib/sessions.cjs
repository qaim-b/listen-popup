'use strict';
// The conversations, kept on this computer only: one JSON file per session in <user data>/sessions, so the home page can open any of
// them afterwards. A session holds lines as the copy module reads them: { t: ms from the start of the session to the line's first word,
// text: "Them: ..." or "You: ..." }. A session that ends with no lines is not kept.

/** Words said in a session's lines, as heard (the list and a session's page both show this). */
const wordsOf = (lines) => lines.reduce((n, l) => n + String(l.text || '').replace(/^\w+:\s*/, '').split(/\s+/).filter(Boolean).length, 0);

function createSessions({ fs, path, dir, now = Date.now, newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` }) {
  let current = null; let timer = null;
  const keyed = new Map();   // the popup's name of a recent line -> { line, text }, in memory only: see improve
  const safe = (id) => (/^[\w-]{4,64}$/.test(String(id || '')) ? String(id) : null);
  const fileOf = (id) => path.join(dir, `${id}.json`);
  function write(session) {
    fs.mkdirSync(dir, { recursive: true });
    const file = fileOf(session.id); const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(session)); fs.renameSync(tmp, file);
  }
  function flush() { if (timer) { clearTimeout(timer); timer = null; } if (current) write(current); }
  const later = () => { if (!timer) timer = setTimeout(() => { timer = null; if (current) write(current); }, 1000); };

  function read(id) { const ok = safe(id); if (!ok) return null; try { const s = JSON.parse(fs.readFileSync(fileOf(ok), 'utf8')); return s && Array.isArray(s.lines) ? s : null; } catch { return null; } }
  const metaOf = (s) => ({ id: s.id, startedAt: s.startedAt, endedAt: s.endedAt || null, lines: s.lines.length, words: wordsOf(s.lines), first: (s.lines.find((l) => /^Them:/.test(l.text)) || s.lines[0] || { text: '' }).text.replace(/^\w+:\s*/, '').slice(0, 140), live: Boolean(current && current.id === s.id) });

  return {
    /** Starts a session (or returns the open one). */
    start() { if (!current) { current = { id: newId(), startedAt: now(), endedAt: null, lines: [] }; } return current; },
    /** Adds a finished line: who 'them' or 'you', the clock time its first word was said, and the popup's name for it (key). */
    append({ who, text, saidAt, key }) {
      if (!current) return null;
      const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 4000);
      if (!clean) return null;
      const at = Number.isFinite(saidAt) ? saidAt : now();
      const line = { t: Math.max(0, Math.round(at - current.startedAt)), text: `${who === 'you' ? 'You' : 'Them'}: ${clean}` };
      current.lines.push(line); later();
      if (key) { keyed.set(String(key), { line, text: line.text }); if (keyed.size > 200) keyed.delete(keyed.keys().next().value); }
      return line;
    },
    /** One side's last lines, read once more as a whole: the better words take their place, as one line. Not when a line was changed or
     * removed meanwhile, belongs to the other side, or when the other side said a real sentence in between. */
    improve(keys, text) {
      const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 8000);
      const known = (Array.isArray(keys) ? keys : []).map((k) => keyed.get(String(k)));
      if (!current || !clean || !known.length || known.some((k) => !k || k.line.text !== k.text || !current.lines.includes(k.line))) return false;
      const lines = known.map((k) => k.line); const who = (l) => l.text.slice(0, l.text.indexOf(':')); const [first, ...rest] = lines;
      if (lines.some((l) => who(l) !== who(first))) return false;
      if (current.lines.some((l) => who(l) !== who(first) && l.text.split(/\s+/).length > 4 && l.t > first.t && l.t < lines[lines.length - 1].t)) return false;
      first.text = `${who(first)}: ${clean}`; keyed.set(String(keys[0]), { line: first, text: first.text });
      if (rest.length) current.lines = current.lines.filter((l) => !rest.includes(l));
      later();
      return true;
    },
    /** Ends the open session; it is saved when it has lines, else dropped. Returns its meta or null. */
    end() {
      if (!current) return null;
      const done = current; current = null; if (timer) { clearTimeout(timer); timer = null; }
      done.endedAt = now();
      if (!done.lines.length) { try { fs.rmSync(fileOf(done.id), { force: true }); } catch { /* never written */ } return null; }
      write(done);
      return metaOf(done);
    },
    current: () => current,
    get(id) { return current && current.id === id ? current : read(id); },
    /** Every session, newest first, as { id, startedAt, endedAt, lines, words, first, live }. */
    list() {
      let names = []; try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { /* none yet */ }
      const out = names.map((n) => read(n.slice(0, -5))).filter(Boolean).filter((s) => !current || s.id !== current.id).map(metaOf);
      if (current) out.push(metaOf(current));
      return out.sort((a, b) => b.startedAt - a.startedAt);
    },
    /** The open session, else the newest saved one (what the copy keys copy from after End). */
    latest() { if (current) return current; const newest = this.list()[0]; return newest ? read(newest.id) : null; },
    remove(id) { const ok = safe(id); if (!ok || (current && current.id === ok)) return false; try { fs.rmSync(fileOf(ok), { force: true }); return true; } catch { return false; } },
    flush,
  };
}

module.exports = { createSessions, wordsOf };
