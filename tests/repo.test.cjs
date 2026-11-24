'use strict';
// Guards for the repository itself: no personal or unrelated details anywhere, pages that only ever set text, and the wiring the app
// depends on.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
function files(dir = ROOT) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.git', 'engine-mac'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(full)); else if (/\.(c?js|html|css|json|md|yml)$/.test(entry.name) && entry.name !== 'package-lock.json') out.push(full);
  }
  return out;
}

test('no personal or unrelated details anywhere in the repository', () => {
  const banned = /pancakes|qaim|oliver|wyman|mckinsey|consult|case interview|interviewer|tokyo|onedrive|keychron/i;
  for (const file of files()) {
    if (file === __filename) continue;
    const hit = fs.readFileSync(file, 'utf8').match(banned);
    assert.equal(hit, null, `${path.relative(ROOT, file)} mentions "${hit && hit[0]}"`);
  }
});

test('the pages only ever set text, never HTML, and load nothing from the internet', () => {
  for (const file of files(path.join(ROOT, 'ui'))) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, path.basename(file));
    if (file.endsWith('.html')) { assert.match(text, /Content-Security-Policy" content="default-src 'self'; script-src 'self';/); assert.doesNotMatch(text, /https?:\/\//); }
  }
});

test('the wiring: three copy keys always on, the screen share\'s sound for the other side, the popup never throttled', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.cjs'), 'utf8');
  for (const n of ['1', '2', '3']) assert.match(main, new RegExp(`accelerator: 'CommandOrControl\\+Alt\\+${n}'`));
  assert.match(main, /callback\(\{ video: sources\[0\], audio: 'loopback' \}\)/);
  assert.match(main, /backgroundThrottling: false/);
  assert.match(main, /contextIsolation: true, nodeIntegration: false, sandbox: true/);
  assert.doesNotMatch(main, /setContentProtection/, 'the popup is visible in screen shares like any window');
});
