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
const Names = require('../lib/names.cjs');
const { createSettings } = require('../lib/settings.cjs');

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

test('the engine stuck on a phrase shows it once, whatever stands between the words; real speech and counting stay', () => {
  const S = require('../lib/speech-filters.js'); const live = (t) => S.withoutLoop(t, { before: true });
  assert.equal(S.withoutLoop(`okay, and then, ${"it's from the same, ".repeat(40)}it's from`), "okay, and then, it's from the same");
  assert.equal(live(`but, ${"it's, ".repeat(60)}it`), 'but,');
  assert.equal(live('and then ha-ha-ha-ha-ha-ha'), 'and then');
  assert.equal(live('It took us 1 year, 2 year, 3 year, 4 year, 5 year, 6 year'), 'It took us');
  for (const said of ['No, no, no, that is fine.', 'It is very, very, very good.', 'Yeah, yeah, yeah, yeah.', 'call me at 0 9 0 1 1 1 1 1 1 2', 'step 1, step 2, step 3, done', '']) assert.equal(S.withoutLoop(said), said);
  assert.equal(S.isLikelyHallucination('Yeah.', 300), true); assert.equal(S.isLikelyHallucination('Yeah.', 300, { loud: true }), false, 'said out loud it is an answer');
  assert.equal(S.restAfter('So we met the people on Tuesday and they are', 'So we met the people on Tuesday.'), 'and they are', 'words shown after a cut stay on screen');
});

test('the quiet end of a sentence is kept, a pause still ends it, and on the processor a piece fits the 10 s the engine hears', () => {
  const A = require('../lib/audio-segmenter.js'); const SR = 16000;
  const tone = (s, a) => Float32Array.from({ length: Math.round(s * SR) }, (_, i) => a * Math.sin(i * 0.17) + 0.0015 * (Math.random() * 2 - 1));
  const sound = [tone(1, 0), tone(1.5, 0.12), tone(0.9, 0.012), tone(2, 0)]; const all = new Float32Array(sound.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of sound) { all.set(p, at); at += p.length; }
  const cut = (profile, x) => { const s = A.createSegmenter({ sampleRate: SR, ...profile }); const out = []; for (let i = 0; i < x.length; i += 512) out.push(...s.push(x.slice(i, i + 512))); out.push(...s.flush()); return out; };
  const [piece, ...more] = cut(A.LISTENING, all); assert.equal(more.length, 0); assert.ok(piece.durationMs > 2400, `the quiet 0.9 s belongs to it (${piece.durationMs} ms)`);
  for (const p of cut(A.PROCESSOR, tone(30, 0.1))) assert.ok(p.samples.length / SR < 9.5, `${(p.samples.length / SR).toFixed(1)} s`);
});

test('a better reading takes the place of a side\'s last lines, and never anything else', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-')); let clock = 1000; const s = createSessions({ fs, path, dir, now: () => clock });
  try {
    s.start(); const say = (who, text, saidAt, key) => s.append({ who, text, saidAt, key });
    say('them', 'So we met.', 1000, 'a'); say('you', 'Yeah.', 1500, 'b'); say('them', 'The people from.', 2000, 'c');
    assert.equal(s.improve(['a', 'b'], 'x y z'), false, 'two sides'); assert.equal(s.improve(['a', 'nope'], 'x y z'), false, 'an unknown line');
    assert.equal(s.improve(['a', 'c'], 'So we met the people from the center.'), true);
    assert.deepEqual(s.current().lines.map((l) => l.text), ['Them: So we met the people from the center.', 'You: Yeah.']);
    say('you', 'I would really like to say something here.', 3000, 'd'); say('them', 'And they.', 4000, 'e');
    assert.equal(s.improve(['a', 'e'], 'So we met the people and they.'), false, 'the other side said a real sentence in between');
  } finally { s.end(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the words being said are read in a window that never just fits; the processor keeps its own options', async () => {
  const { createLocalSpeech, windowFor, silentWav } = require('../lib/local-speech.cjs');
  assert.equal(windowFor(silentWav(3)), 1024); assert.equal(windowFor(silentWav(16)), 1024); assert.equal(windowFor(silentWav(17)), 1500);
  for (const args of [[], ['-ac', '512', '-nf']]) {
    const asked = []; const { EventEmitter } = require('node:events');
    const sp = createLocalSpeech({ fs: { existsSync: () => true }, path, spawn: () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} }), readConfig: () => ({ args }), defaultDir: () => os.tmpdir(), pickPort: async () => 45678,
      fetchImpl: async (url, o) => { if (o && o.body) asked.push(Object.fromEntries([...o.body.entries()].filter(([k]) => k !== 'file'))); return { ok: true, status: 200, json: async () => ({ text: 'hi' }) }; } });
    await sp.transcribe({ bytes: silentWav(2), effort: 'quick' }); await sp.transcribe({ bytes: silentWav(2), effort: 'careful' });
    assert.equal(sp.status().fast, !args.length); assert.equal(asked[0].audio_ctx, args.length ? undefined : '1024'); assert.equal(asked[1].beam_size, args.length ? undefined : '5'); sp.stop();
  }
});

test('names to expect: the engine is told the right spellings, and only what the list says is put right', () => {
  const list = 'Nguyen (Win, Newen), Siobhan;\nAcme Labs (ack me labs), nguyen, , ()';
  assert.deepEqual(Names.parse(list), [{ name: 'Nguyen', heard: ['Win', 'Newen'] }, { name: 'Siobhan', heard: [] }, { name: 'Acme Labs', heard: ['ack me labs'] }]);
  assert.equal(Names.hint(list), 'Nguyen, Siobhan, Acme Labs.');
  assert.equal(Names.fix('newen met siobhan at Ack me  labs, and we will win or winning', 'Nguyen (Newen), Siobhan, Acme Labs (ack me labs)'), 'Nguyen met Siobhan at Acme Labs, and we will win or winning');
  assert.equal(Names.fix('it costs a lot', 'A$$ (a lot)'), 'it costs A$$', 'signs in a name stay signs');
  assert.equal(Names.fix('nothing listed', ''), 'nothing listed'); assert.equal(Names.hint('  '), '');
  const long = Array.from({ length: 90 }, (_, i) => `Longish Name ${i}`).join(', ');
  assert.equal(Names.parse(long).length, Names.MAX_NAMES);
  assert.ok(Names.hint(long).length <= 482); assert.match(Names.hint(long), /Longish Name \d+\.$/, 'never cut inside a name');
});

test('the names are kept in one file on this computer; a broken file starts empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'listen-popup-settings-')); const file = path.join(dir, 'settings.json');
  try {
    const first = createSettings({ fs, path, file });
    assert.equal(first.names(), ''); assert.equal(first.setNames('Siobhan, Nguyen (Win)'), 'Siobhan, Nguyen (Win)');
    assert.equal(createSettings({ fs, path, file }).names(), 'Siobhan, Nguyen (Win)');
    assert.equal(first.setNames('x'.repeat(5000)).length, Names.MAX_CHARS);
    fs.writeFileSync(file, '{broken'); assert.equal(createSettings({ fs, path, file }).names(), '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a name heard as an abbreviation becomes the listed name it sounds like; ordinary words and real abbreviations stay', () => {
  const { fix } = require('../lib/names.cjs');
  const list = 'Kimura, Delacroix, Acme';
  assert.equal(fix('at KIMORA on Monday, with D.E.L.A.C.R.O.I. and me', list), 'at Kimura on Monday, with Delacroix and me');
  assert.equal(fix('We met at K.I.M.O.R.A. They said yes.', list), 'We met at Kimura. They said yes.', 'the full stop stays');
  assert.equal(fix('a camera, NASA, UNESCO, ACNE and KIMONO', list), 'a camera, NASA, UNESCO, ACNE and KIMONO');
  assert.equal(fix('KIMORA', 'Kimura, Kimora Ltd, Kimara'), 'KIMORA', 'two names it could be: left as heard');
  assert.equal(fix('KIMORA', ''), 'KIMORA');
});
