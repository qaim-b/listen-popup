'use strict';
// The only bridge between the pages and the app: window.lp. The pages get no Node and no file access.
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel, fn) => { const handler = (_event, ...args) => fn(...args); ipcRenderer.on(channel, handler); return () => ipcRenderer.removeListener(channel, handler); };

contextBridge.exposeInMainWorld('lp', {
  platform: process.platform,
  keys: () => invoke('keys:list'),
  // the home page
  setupStatus: () => invoke('setup:status'),
  setupRun: () => invoke('setup:run'),
  onSetupProgress: (fn) => on('setup:progress', fn),
  names: () => invoke('names:get'),
  saveNames: (text) => invoke('names:set', text),
  openListening: () => invoke('listen:open'),
  listening: () => invoke('listen:status'),
  showPopup: () => invoke('popup:show'),
  sessions: () => invoke('sessions:list'),
  session: (id) => invoke('sessions:get', id),
  copySession: (id) => invoke('sessions:copy', id),
  deleteSession: (id) => invoke('sessions:delete', id),
  onSessionsChanged: (fn) => on('sessions:changed', fn),
  // the popup
  onBegin: (fn) => on('listen:begin', fn),
  transcribe: (request) => invoke('speech:transcribe', request),
  appendLine: (line) => invoke('session:append', line),
  improveLines: (keys, text) => invoke('session:improve', keys, text),
  fastEngine: () => invoke('speech:fast'),
  state: () => invoke('listen:state'),
  copy: (kind) => invoke('listen:copy', kind),
  onCopied: (fn) => on('listen:copied', fn),
  onFlush: (fn) => on('listen:flush', fn),
  flushed: (id, data) => ipcRenderer.send('listen:flushed', id, data),
  hidePopup: () => invoke('popup:hide'),
  endListening: () => invoke('listen:end'),
});
