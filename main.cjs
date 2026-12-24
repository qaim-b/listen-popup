'use strict';
// Listen Popup: a home page with one button, Listen mode, which opens the live popup. The popup shows both sides of a conversation as
// text messages while they speak (theirs from what this computer plays, mine from the microphone) and three keys copy it as
// "Them:" / "Me:" lines. Speech is turned into text by whisper.cpp on this computer; nothing is sent anywhere.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { app, BrowserWindow, ipcMain, globalShortcut, clipboard, session, desktopCapturer, screen, systemPreferences, powerMonitor } = require('electron');
const { createLocalSpeech } = require('./lib/local-speech.cjs');
const { createSetup } = require('./lib/setup.cjs');
const { createSessions, wordsOf } = require('./lib/sessions.cjs');
const { chromiumSwitches, keyLabel } = require('./lib/platform.cjs');
const Copy = require('./lib/listen-copy.cjs');
const Names = require('./lib/names.cjs');
const { createSettings } = require('./lib/settings.cjs');

for (const [name, value] of chromiumSwitches(process.platform)) app.commandLine.appendSwitch(name, value);
if (!app.requestSingleInstanceLock()) app.exit(0);

const KEYS = [
  { kind: 'turn', accelerator: 'CommandOrControl+Alt+1', name: 'Last turn', what: 'Their last turn' },
  { kind: 'recent', accelerator: 'CommandOrControl+Alt+2', name: 'Last 4 turns', what: 'The last 4 turns, both of you' },
  { kind: 'all', accelerator: 'CommandOrControl+Alt+3', name: 'Everything', what: 'The whole conversation' },
];

let home = null; let popup = null;
let setup = null; let speech = null; let sessions = null; let saved = null;
const settings = Copy.settingsOf({});
const markers = new Map();   // session id -> t of the last line copied
const pending = new Map();
let lastPress = { kind: '', at: 0, speaking: false };
const keysWorking = new Set();

const send = (win, channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); };
const sessionsChanged = (extra = {}) => send(home, 'sessions:changed', extra);

function createHome() {
  home = new BrowserWindow({
    width: 940, height: 720, minWidth: 560, minHeight: 480, show: false, backgroundColor: '#f6f6f8', title: 'Listen Popup', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  home.loadFile(path.join(__dirname, 'ui', 'home.html'));
  home.once('ready-to-show', () => home.show());
  home.on('closed', () => { home = null; app.quit(); });
}

function createPopup() {
  const { workArea } = screen.getPrimaryDisplay();
  const width = 420; const height = Math.min(720, workArea.height - 60);
  popup = new BrowserWindow({
    width, height, x: Math.round(workArea.x + (workArea.width - width) / 2), y: workArea.y + 24, minWidth: 320, minHeight: 320,
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: true, alwaysOnTop: true, skipTaskbar: true, show: false, title: 'Listen Popup',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  popup.setAlwaysOnTop(true, 'floating');
  if (process.platform === 'darwin') popup.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  popup.loadFile(path.join(__dirname, 'ui', 'popup.html'));
  popup.on('close', (event) => { if (!app.isQuitting) { event.preventDefault(); popup.hide(); sessionsChanged(); } });
}

// Shown on a screen that exists: when the monitor it stood on was unplugged while it was hidden, it comes back on the main one.
function showPopup() {
  const b = popup.getBounds(); const main = screen.getPrimaryDisplay().workArea;
  const seen = screen.getAllDisplays().some(({ workArea: a }) => Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x) >= 80 && b.y >= a.y - 20 && b.y <= a.y + a.height - 40);
  if (!seen) popup.setBounds({ x: Math.round(main.x + (main.width - 420) / 2), y: main.y + 24, width: 420, height: Math.min(720, main.height - 60) });
  popup.show();
}

// ── Copying ──────────────────────────────────────────────────────────────────
// Before copying, the popup is asked to finish the phrase being spoken (about 0.3 s); a second press soon after copies at once with the
// words so far, marked "still talking". After End, the keys copy the session just ended.
function askPopup(flush) {
  if (!popup || popup.isDestroyed() || !sessions.current()) return Promise.resolve({ partial: '', speaking: false });
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { pending.delete(id); resolve({ partial: '', speaking: false }); }, 1600);
    pending.set(id, (data) => { clearTimeout(timer); pending.delete(id); resolve(data || {}); });
    send(popup, 'listen:flush', { id, flush });
  });
}

async function copy(kind) {
  const live = sessions.current();
  const target = live || sessions.latest();
  if (!target || !target.lines.length && !live) return { nothing: true, empty: true };
  let partial = '';
  if (live) {
    const second = lastPress.kind === kind && Date.now() - lastPress.at < 2500 && lastPress.speaking;
    const atOnce = settings.waitForFinal ? second : !second;
    const reply = await askPopup(!atOnce);
    if (!atOnce) await new Promise((resolve) => setTimeout(resolve, 180));   // the finished phrase reaches the session
    lastPress = { kind, at: Date.now(), speaking: Boolean(reply.speaking) };
    partial = atOnce ? String(reply.partial || '') : '';
  }
  const fresh = live ? sessions.current() || live : target;
  const marker = markers.has(fresh.id) ? markers.get(fresh.id) : -1;
  const result = Copy.copyOf(kind, fresh.lines, { marker, settings, partial });
  if (!result.nothing) { clipboard.writeText(result.text); markers.set(fresh.id, result.upTo); }
  return { ...result, fromLast: !live };
}

function turnsFor(lines, limit = 0) {
  const all = Copy.turnsOf(lines, settings);
  const recent = limit ? all.slice(-limit) : all;
  return recent.map((t, i) => {
    const cut = t.who === 'you' && Boolean(recent[i + 1] && recent[i + 1].cutOff);
    return { who: t.who === 'you' ? 'you' : 'them', text: Copy.clean(t.text, { settings, cutOff: cut }).text, at: t.start };
  });
}

// The copy keys work whenever the app runs: a key not yet registered (another app held it) is tried again every 30 s, and all of them
// are registered again after the computer wakes or is unlocked (Windows can drop an app's keys then). A key another app holds is shown
// as taken on the home page and in the popup; its button still works.
function registerKeys() {
  for (const key of KEYS) {
    if (globalShortcut.isRegistered(key.accelerator)) { keysWorking.add(key.kind); continue; }
    const ok = globalShortcut.register(key.accelerator, async () => {
      const result = await copy(key.kind).catch(() => null);
      send(popup, 'listen:copied', { kind: key.kind, result });
    });
    if (ok) keysWorking.add(key.kind); else keysWorking.delete(key.kind);
  }
}
function refreshKeys() { globalShortcut.unregisterAll(); keysWorking.clear(); registerKeys(); }

// ── IPC ──────────────────────────────────────────────────────────────────────
function wire() {
  ipcMain.handle('keys:list', () => KEYS.map((k) => ({ kind: k.kind, name: k.name, what: k.what, label: keyLabel(k.accelerator, process.platform), working: keysWorking.has(k.kind) })));

  ipcMain.handle('setup:status', () => setup.status());
  ipcMain.handle('setup:run', async (event) => {
    try { const result = await setup.run((p) => send(BrowserWindow.fromWebContents(event.sender), 'setup:progress', p)); speech.start().catch(() => {}); return result; }
    catch (error) { return { ...setup.status(), error: error.message }; }
  });

  ipcMain.handle('listen:open', async () => {
    if (!setup.status().ready) return { error: 'The one-time setup has not finished yet.' };
    if (process.platform === 'darwin') { try { await systemPreferences.askForMediaAccess('microphone'); } catch { /* the popup reports a closed microphone */ } }
    try { await speech.start(); } catch (error) { return { error: error.message }; }
    const fresh = !sessions.current();
    sessions.start();
    if (!popup || popup.isDestroyed()) createPopup();
    const begin = () => { showPopup(); if (fresh) send(popup, 'listen:begin'); };
    if (popup.webContents.isLoading()) popup.webContents.once('did-finish-load', begin); else begin();
    sessionsChanged();
    return { ok: true };
  });
  ipcMain.handle('listen:status', () => { const s = sessions.current(); return { listening: Boolean(s), startedAt: s ? s.startedAt : 0, popupShown: Boolean(popup && !popup.isDestroyed() && popup.isVisible()) }; });
  ipcMain.handle('popup:show', () => { if (popup && !popup.isDestroyed() && sessions.current()) showPopup(); sessionsChanged(); return true; });
  ipcMain.handle('popup:hide', () => { if (popup && !popup.isDestroyed()) popup.hide(); sessionsChanged(); return true; });
  ipcMain.handle('listen:end', () => {
    sessions.flush();
    const done = sessions.end();
    if (popup && !popup.isDestroyed()) popup.hide();
    sessionsChanged({ open: done ? done.id : null });
    if (home) { if (home.isMinimized()) home.restore(); home.show(); }
    return done;
  });

  ipcMain.handle('speech:transcribe', async (_event, request) => Names.fix(await speech.transcribe({ bytes: request && request.bytes, prompt: String((request && request.prompt) || '').slice(0, 200), effort: ['quick', 'careful'].includes(request && request.effort) ? request.effort : '' }), saved.names()));
  ipcMain.handle('names:get', () => saved.names());
  ipcMain.handle('names:set', (_event, text) => { try { return { names: saved.setNames(text) }; } catch (error) { return { error: `The names could not be saved: ${error.message}` }; } });
  ipcMain.handle('session:append', (_event, line) => { const saved = line && sessions.append({ who: line.who === 'you' ? 'you' : 'them', text: line.text, saidAt: Number(line.saidAt), key: String(line.key || '').slice(0, 40) }); return Boolean(saved); });
  ipcMain.handle('session:improve', (_event, keys, text) => sessions.improve(keys, text));
  ipcMain.handle('speech:fast', () => speech.status().fast);
  ipcMain.handle('listen:state', () => { const s = sessions.current(); return s ? { listening: true, startedAt: s.startedAt, turns: turnsFor(s.lines, 60) } : { listening: false, turns: [] }; });
  ipcMain.handle('listen:copy', (_event, kind) => copy(['turn', 'recent', 'since', 'all'].includes(kind) ? kind : 'turn'));
  ipcMain.on('listen:flushed', (_event, id, data) => { const done = pending.get(id); if (done) done({ partial: String((data && data.partial) || '').slice(0, 2000), speaking: Boolean(data && data.speaking) }); });

  ipcMain.handle('sessions:list', () => sessions.list().map((m) => ({ ...m, first: Copy.clean(m.first, { settings }).text })));
  ipcMain.handle('sessions:get', (_event, id) => { const s = sessions.get(String(id || '')); return s ? { id: s.id, startedAt: s.startedAt, endedAt: s.endedAt || null, words: wordsOf(s.lines), live: s === sessions.current(), turns: turnsFor(s.lines) } : null; });
  ipcMain.handle('sessions:copy', (_event, id) => { const s = sessions.get(String(id || '')); if (!s) return { nothing: true }; const result = Copy.copyOf('all', s.lines, { marker: -1, settings }); if (!result.nothing) clipboard.writeText(result.text); return result; });
  ipcMain.handle('sessions:delete', (_event, id) => { const ok = sessions.remove(String(id || '')); sessionsChanged(); return ok; });
}

app.whenReady().then(() => {
  const userData = app.getPath('userData');
  saved = createSettings({ fs, path, file: path.join(userData, 'settings.json') });
  const bundledEngine = app.isPackaged && process.platform === 'darwin' ? path.join(process.resourcesPath, 'engine', 'whisper-server') : '';
  setup = createSetup({ fs, path, os, spawnSync, crypto, dir: path.join(userData, 'speech'), bundledEngine, forceCpu: process.env.LISTEN_POPUP_CPU === '1' });   // LISTEN_POPUP_CPU=1: the processor engine even with an NVIDIA card
  speech = createLocalSpeech({ fs, path, spawn, readConfig: () => ({ ...(setup.config() || {}), vocabulary: Names.hint(saved.names()) }), defaultDir: () => path.join(userData, 'speech') });
  sessions = createSessions({ fs, path, dir: path.join(userData, 'sessions') });
  // what this computer plays (the other side of a call) comes in as the screen share's sound; the picture is not used
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try { const sources = await desktopCapturer.getSources({ types: ['screen'] }); callback({ video: sources[0], audio: 'loopback' }); } catch { callback({}); }
  });
  wire();
  registerKeys();
  powerMonitor.on('resume', refreshKeys);
  powerMonitor.on('unlock-screen', refreshKeys);
  setInterval(registerKeys, 30000);
  createHome();
  createPopup();   // loaded hidden now, so Listen mode opens it at once
  if (setup.status().ready) speech.start().catch(() => {});   // warm, so Listen mode opens at once
});

app.on('second-instance', () => { if (home) { if (home.isMinimized()) home.restore(); home.show(); home.focus(); } });
app.on('before-quit', () => { app.isQuitting = true; try { if (sessions) { sessions.flush(); sessions.end(); } } catch { /* saved as far as it got */ } speech?.stop(); });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
