'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const Copy = require('../lib/listen-copy.cjs');
const Speech = require('../lib/speech-filters.js');
const { choose, createSetup, ASSETS } = require('../lib/setup.cjs');
const { createSessions } = require('../lib/sessions.cjs');
const { keyLabel, engineRelPath } = require('../lib/platform.cjs');
const { assertLoopback } = require('../lib/local-speech.cjs');
const Audio = require('../lib/audio-segmenter.js');

const lines = [
  { t: 0, text: 'Them: so the client has twenty five stores in malls' },
  { t: 4000, text: 'You: I would start with revenue per store' },
  { t: 9000, text: 'Them: fine. what drives it?' },
];

test('a line is made right: fillers out, numbers and money as figures, capitals and a full stop', () => {
  assert.equal(Copy.clean('um so the the client has twenty five stores').text, 'So the client has 25 stores.');
  assert.equal(Copy.clean('the average ticket went from four pounds twenty to four pounds sixty').text, 'The average ticket went from £4.20 to £4.60.');
  assert.equal(Copy.clean('we have 4 pounds 60 stores').text, 'We have £4 60 stores.', 'never pence before a noun');
  assert.equal(Copy.clean('margins fell eight percent').text, 'Margins fell 8%.');
});

test('the copies are "Them:" and "Me:" lines: their last turn, since the last copy, everything', () => {
  const all = Copy.copyOf('all', lines, { marker: -1 });
  assert.equal(all.text, 'Them: So the client has 25 stores in malls.\n\nMe: I would start with revenue per store.\n\nThem: Fine. What drives it?');
  assert.equal(Copy.copyOf('turn', lines, { marker: -1 }).text, 'Them: Fine. What drives it?');
  assert.equal(Copy.copyOf('since', lines, { marker: all.upTo }).nothing, true, 'nothing new right after a copy');
  const more = [...lines, { t: 15000, text: 'You: price times volume' }];
  assert.equal(Copy.copyOf('since', more, { marker: all.upTo }).text, 'Me: Price times volume.');
});

test('my short replies do not end their turn, and a turn of theirs that cut me off carries my half-answer', () => {
  const turns = Copy.turnsOf([{ t: 0, text: 'Them: the stores in malls lost the most' }, { t: 2500, text: 'You: mm' }, { t: 3500, text: 'Them: and the airports too' }]);
  assert.equal(turns.length, 1);
  const cut = Copy.copyOf('turn', [{ t: 0, text: 'You: I think the main driver is' }, { t: 1200, text: 'Them: sorry, why malls?' }], { marker: -1 });
  assert.match(cut.text, /^Me \(cut off\): /);
});

test('made-up words from near-silence are dropped; a short line said again and again too', () => {
  assert.equal(Speech.isLikelyHallucination('Thanks for watching!'), true);
  assert.equal(Speech.isLikelyHallucination('[MUSIC]'), true);
  assert.equal(Speech.isLikelyHallucination('Revenue fell by a fifth.'), false);
  const state = new Map();
  assert.equal(Speech.isRepeatedShort('All right.', 'them', 0, state), false);
  assert.equal(Speech.isRepeatedShort('All right.', 'them', 5000, state), true);
});

test('setup picks the engine and model for the computer', () => {
  assert.deepEqual([choose({ platform: 'win32', arch: 'x64', hasNvidia: true }).engine, choose({ platform: 'win32', arch: 'x64', hasNvidia: true }).model], [ASSETS.winCuda, ASSETS.turbo]);
  assert.deepEqual([choose({ platform: 'win32', arch: 'x64' }).engine, choose({ platform: 'win32', arch: 'x64' }).model], [ASSETS.winCpu, ASSETS.base]);
  assert.equal(choose({ platform: 'darwin', arch: 'arm64', bundledEngine: '/A/engine/whisper-server' }).engine.path, '/A/engine/whisper-server');
  assert.equal(choose({ platform: 'darwin', arch: 'arm64', bundledEngine: '/A' }).model, ASSETS.turbo);
  assert.match(choose({ platform: 'darwin', arch: 'arm64' }).unsupported, /brew install whisper-cpp/);
  assert.equal(choose({ platform: 'linux', arch: 'x64' }).engine, ASSETS.linuxCpu);
  assert.ok(choose({ platform: 'win32', arch: 'ia32' }).unsupported);
  for (const asset of Object.values(ASSETS)) { assert.match(asset.sha256, /^[0-9a-f]{64}$/); assert.match(asset.url, /^https:\/\/(github\.com\/ggml-org\/whisper\.cpp|huggingface\.co\/ggerganov\/whisper\.cpp)\//); }
});

test('setup downloads, checks every file against its checksum, and writes the config; a wrong file is thrown away', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-setup-'));
  const body = Buffer.from('model bytes');
  const asset = { label: 'the speech model', file: 'm.bin', url: 'https://example.invalid/m.bin', size: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex') };
  const fetchImpl = async () => ({ ok: true, status: 200, body: (async function* () { yield body; })() });
  const make = (a) => createSetup({ fs, path, os, crypto, fetchImpl, spawnSync: () => ({ status: 1 }), platform: 'darwin', arch: 'arm64', dir, pick: () => ({ engine: { path: process.execPath }, model: a, why: 'test' }) });
  const steps = [];
  const status = await make(asset).run((p) => steps.push(p.step));
  assert.equal(status.ready, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).model, path.join(dir, 'models', 'm.bin'));
  assert.ok(steps.includes('Ready'));
  const bad = { ...asset, file: 'bad.bin', sha256: '0'.repeat(64) };
  await assert.rejects(make(bad).run(), /checksum/);
  assert.equal(fs.existsSync(path.join(dir, 'models', 'bad.bin')), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sessions are kept on this computer, listed newest first, opened, deleted; an empty one is not kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-sessions-'));
  let clock = 1000;
  const store = createSessions({ fs, path, dir, now: () => clock });
  const s = store.start();
  store.append({ who: 'them', text: 'So the client has 25 stores.', saidAt: 1500 });
  store.append({ who: 'you', text: 'Revenue first.', saidAt: 4000 });
  assert.equal(store.list()[0].live, true);
  clock = 61000;
  const done = store.end();
  assert.equal(done.lines, 2);
  assert.deepEqual(store.get(s.id).lines, [{ t: 500, text: 'Them: So the client has 25 stores.' }, { t: 3000, text: 'You: Revenue first.' }]);
  assert.equal(store.latest().id, s.id, 'after End the keys copy this one');
  store.start(); assert.equal(store.end(), null, 'nothing said: not kept');
  assert.equal(store.list().length, 1);
  assert.equal(store.get('../../etc/passwd'), null, 'ids are checked');
  assert.equal(store.remove(s.id), true);
  assert.equal(store.list().length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('keys read right on each computer; the engine path; speech only ever goes to this computer', () => {
  assert.equal(keyLabel('CommandOrControl+Alt+1', 'win32'), 'Ctrl Alt 1');
  assert.equal(keyLabel('CommandOrControl+Alt+1', 'darwin'), '⌘⌥1');
  assert.equal(engineRelPath('win32'), 'engine\\whisper-server.exe');
  assert.throws(() => assertLoopback('http://example.com/inference'));
  assert.doesNotThrow(() => assertLoopback('http://127.0.0.1:8080/inference'));
});

test('a phrase is cut at a pause and encoded as 16 kHz WAV', () => {
  const seg = Audio.createSegmenter({ sampleRate: 16000 });
  const tone = new Float32Array(16000).map((_, i) => 0.2 * Math.sin(i / 5));
  const out = [...seg.push(tone), ...seg.push(new Float32Array(16000))];
  assert.equal(out.length, 1);
  const wav = Audio.encodeWav(out[0].samples, 16000);
  assert.equal(Buffer.from(wav).toString('ascii', 0, 4), 'RIFF');
});

test('the last 4 turns, both sides, whoever spoke; copies at once by default', () => {
  const chat = [
    { t: 0, text: 'Them: Thanks for joining.' }, { t: 3000, text: 'You: Thanks for having me.' },
    { t: 6000, text: 'Them: Our client is a bakery chain.' }, { t: 9000, text: 'Them: Profits fell by a fifth.' },
    { t: 13000, text: 'You: Can I check the objective?' }, { t: 17000, text: 'Them: Profit over three years.' },
  ];
  assert.equal(Copy.copyOf('recent', chat, { marker: -1 }).text, 'Me: Thanks for having me.\n\nThem: Our client is a bakery chain. Profits fell by a fifth.\n\nMe: Can I check the objective?\n\nThem: Profit over three years.');
  assert.equal(Copy.DEFAULTS.waitForFinal, false, 'a key copies at once');
});
