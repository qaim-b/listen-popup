'use strict';
// The built app on a clean computer: node tests/app.check.cjs "dist/win-unpacked/Listen Popup.exe"
// It does its one-time setup by itself, keeps the names typed in, opens the popup on Listen mode and saves on End. GitHub runs it on the
// Windows build before a release; that computer has no microphone and no graphics card.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, ms, ask) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { last = await ask(); if (last) return last; } catch (error) { last = error.message; } await wait(300); } throw new Error(`${what}: not within ${ms / 1000} s (${last})`); }

async function page(port, name) {
  const target = await until(`the window ${name}`, 30000, async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page' && t.url.includes(name)));
  const socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0; const open = new Map(); socket.onmessage = (event) => { const m = JSON.parse(event.data); open.get(m.id)?.(m); open.delete(m.id); };
  return (expression) => new Promise((resolve, reject) => {
    const n = ++id; open.set(n, (m) => (m.error || m.result.exceptionDetails ? reject(new Error(JSON.stringify(m.error || m.result.exceptionDetails).slice(0, 300))) : resolve(m.result.result.value)));
    socket.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  });
}

(async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'listen-popup-app-')); const port = 9333;
  const app = spawn(path.resolve(process.argv[2]), [`--user-data-dir=${data}`, `--remote-debugging-port=${port}`], { stdio: 'inherit' });
  let failed = null;
  try {
    const home = await page(port, 'home.html');
    await until('the one-time setup', 300000, async () => { const s = await home("({ ready: !document.getElementById('ready').hidden, step: document.getElementById('setup-step').textContent, again: !document.getElementById('setup-retry').hidden })"); if (s.again) throw new Error(s.step); return s.ready; });
    console.log('The setup finished by itself.');
    await home("(() => { const n = document.getElementById('names'); n.value = 'Nguyen (Newen), Siobhan'; n.dispatchEvent(new Event('input')); })()");
    await until('the names', 5000, () => home("document.getElementById('names-note').textContent === 'Saved'"));
    if (JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8')).names !== 'Nguyen (Newen), Siobhan') throw new Error('The names were not kept.');
    console.log('The names are kept.');
    await home("document.getElementById('listen').click()");
    await until('Listen mode', 60000, () => home('window.lp.listening().then((s) => s.listening && s.popupShown)'));
    const popup = await page(port, 'popup.html');
    await popup("window.lp.appendLine({ who: 'them', text: 'Hello from the check.', saidAt: Date.now() })");
    await until('the line in the popup', 10000, () => popup("/Hello from the check\\./.test(document.getElementById('feed').textContent) && /\\(0m\\)/.test(document.getElementById('feed').textContent)"));
    await popup("document.getElementById('end').click()");
    await until('the saved session', 20000, () => home("window.lp.sessions().then((s) => s.length === 1 && !s[0].live && /Hello from the check/.test(s[0].first))"));
    console.log('Listen mode opens, shows a line with its time, and End saves it.');
  } catch (error) { failed = error; }
  app.kill(); await wait(1500);
  try { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* the computer is thrown away anyway */ }
  if (failed) { console.error(failed); process.exit(1); }
  process.exit(0);
})();
