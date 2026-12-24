'use strict';
// The real engine and the real models on a computer without a graphics card: node tests/engine.check.cjs [folder to keep the downloads in]
// GitHub runs it before a release is built; it downloads about 0.8 GB, so npm test leaves it out. Part 1 is what such a computer gets from
// the one-time setup: a small model, which gets about one word in eight of this recording wrong. Part 2 reads with the larger model and the
// requests a graphics card gets, only slower.
// The recording is 11 seconds of President Kennedy in 1961 (public domain), from the samples of whisper.cpp.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { createSetup, ASSETS } = require('../lib/setup.cjs');
const { createLocalSpeech } = require('../lib/local-speech.cjs');
const Audio = require('../lib/audio-segmenter.js');
const Speech = require('../lib/speech-filters.js');

const SAMPLE = 'https://raw.githubusercontent.com/ggml-org/whisper.cpp/d1be6fde11ac6e0407606b4e42fe72d34add8037/samples/jfk.wav';
const SAMPLE_SHA256 = '59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e';
const SAID = 'and so my fellow americans ask not what your country can do for you ask what you can do for your country';
const RATE = 16000;
const words = (text) => String(text).toLowerCase().replace(/[^a-z' ]/g, ' ').split(/\s+/).filter(Boolean);

function wrongWords(said, read) {
  const a = words(said); const b = words(read);
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) { const next = [i]; for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row = next; }
  return { wrong: row[b.length], of: a.length };
}

/** The recording twice, with pauses, for each take: how long the pauses are, how loud the room is and how loud the voice. */
async function talks(takes) {
  const wav = Buffer.from(await (await fetch(SAMPLE)).arrayBuffer());
  if (crypto.createHash('sha256').update(wav).digest('hex') !== SAMPLE_SHA256) throw new Error('The recording is not the expected one.');
  const at = wav.indexOf('data', 12, 'latin1') + 8;
  const voice = Float32Array.from({ length: Math.floor((wav.length - at) / 2) }, (_, i) => wav.readInt16LE(at + i * 2) / 32768);
  return takes.map(({ pause, room, loud }) => {
    const gap = Math.round(pause * RATE); const out = new Float32Array(gap + (voice.length + gap) * 2);
    out.set(voice, gap); out.set(voice, gap * 2 + voice.length);
    let seed = 1; for (let i = 0; i < out.length; i += 1) { seed = (seed * 16807) % 2147483647; out[i] = out[i] * loud + (seed / 2147483647 - 0.5) * room; }
    return out;
  });
}
const CLEAR = [{ pause: 1.4, room: 0.002, loud: 1 }];
const SEVERAL = [...CLEAR, { pause: 1.1, room: 0.002, loud: 0.4 }, { pause: 1.27, room: 0.01, loud: 1 }, { pause: 1.33, room: 0.01, loud: 0.4 }, { pause: 1.18, room: 0.03, loud: 1 }, { pause: 1.45, room: 0.03, loud: 0.4 }];

async function part(name, { dir, pick, cutting, takes, peeks, allowed, longest, inTime }) {
  const setup = createSetup({ fs, path, os, spawnSync, crypto, dir, forceCpu: true, ...(pick ? { pick } : {}) });
  let shown = ''; await setup.run((p) => { if (p.step !== shown) { shown = p.step; console.log(`  ${p.step}`); } });
  const speech = createLocalSpeech({ fs, path, spawn, readConfig: () => ({ ...setup.config(), vocabulary: '' }), defaultDir: () => dir });
  const problems = [];
  try {
    await speech.start();
    const said = []; const live = [];
    for (const sound of await talks(takes)) {
      const cut = Audio.createSegmenter({ sampleRate: RATE, ...cutting }); const pieces = []; let nextPeek = 0;
      for (let i = 0; i + 512 <= sound.length; i += 512) {
        pieces.push(...cut.push(sound.slice(i, i + 512)));
        const peek = cut.peek();
        if (peek && peek.voicedMs > 1500 && live.length < peeks && i > nextPeek) { live.push(peek); nextPeek = i + 5 * RATE; }
      }
      said.push([...pieces, ...cut.flush()]);
    }
    const read = async (samples, effort) => { const t = Date.now(); const text = await speech.transcribe({ bytes: Audio.encodeWav(samples, RATE), effort }); return { text, ms: Date.now() - t, sound: (samples.length / RATE) * 1000 }; };
    const lines = []; let wrong = 0; let of = 0;
    for (const pieces of said) {
      const own = []; for (const piece of pieces) own.push(await read(piece.samples, 'careful'));
      const count = wrongWords(`${SAID} ${SAID}`, own.map((l) => l.text).join(' ')); wrong += count.wrong; of += count.of; lines.push(...own);
    }
    const early = []; for (const peek of live) early.push(await read(peek.samples, 'quick'));
    for (const l of lines) console.log(`  line   ${(l.sound / 1000).toFixed(1)} s of sound, read in ${(l.ms / 1000).toFixed(1)} s: ${l.text}`);
    for (const l of early) console.log(`  so far ${(l.sound / 1000).toFixed(1)} s of sound, read in ${(l.ms / 1000).toFixed(1)} s: ${l.text}`);
    const stuck = [...lines, ...early].filter((l) => Speech.withoutLoop(l.text) !== l.text).length;
    const longestPiece = Math.max(...lines.map((l) => l.sound));
    console.log(`${name}: ${wrong} of ${of} words wrong, ${stuck} lines stuck on a phrase, longest piece ${(longestPiece / 1000).toFixed(1)} s`);
    if (wrong > of * allowed) problems.push(`${wrong} of ${of} words wrong, ${Math.floor(of * allowed)} allowed`);
    if (stuck) problems.push(`${stuck} lines stuck on a phrase`);
    if (longest && longestPiece > longest) problems.push(`a piece of ${longestPiece} ms, longer than the engine hears`);
    if (inTime && lines.reduce((n, l) => n + l.ms, 0) > lines.reduce((n, l) => n + l.sound, 0)) problems.push('reading takes longer than speaking');
    if (!early.length) problems.push('no words read while they are being said');
  } finally { speech.stop(); }
  return problems.map((p) => `${name}: ${p}`);
}

(async () => {
  const keep = process.argv[2]; const root = keep ? path.resolve(keep) : fs.mkdtempSync(path.join(os.tmpdir(), 'listen-popup-engine-'));
  const problems = await part('Without a graphics card', { dir: path.join(root, 'processor'), cutting: Audio.PROCESSOR, takes: SEVERAL, peeks: 4, allowed: 0.25, longest: 10000, inTime: true });
  const engine = process.platform === 'win32' ? ASSETS.winCpu : ASSETS.linuxCpu;
  problems.push(...await part('The larger model', { dir: path.join(root, 'graphics'), pick: () => ({ engine, model: ASSETS.turbo, why: 'graphics card requests' }), cutting: Audio.LISTENING, takes: CLEAR, peeks: 2, allowed: 0.05 }));
  if (!keep) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  console.log('Both read well.');
})().catch((error) => { console.error(error); process.exit(1); });
