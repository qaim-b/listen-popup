'use strict';
// What the user typed on the home page, kept in one small file on this computer: <user data>/settings.json.

const { MAX_CHARS } = require('./names.cjs');

function createSettings({ fs, path, file }) {
  let data = {};
  try { const read = JSON.parse(fs.readFileSync(file, 'utf8')); if (read && typeof read === 'object' && !Array.isArray(read)) data = read; } catch { /* none yet, or unreadable: start empty */ }
  return {
    names: () => (typeof data.names === 'string' ? data.names : ''),
    /** Saves the list and returns it as kept. Throws when the file cannot be written. */
    setNames(text) {
      const next = { ...data, names: String(text || '').slice(0, MAX_CHARS) };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(next, null, 2)); fs.renameSync(tmp, file);
      data = next;
      return data.names;
    },
  };
}

module.exports = { createSettings };
