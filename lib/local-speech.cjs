'use strict';
// Local speech-to-text. Audio is transcribed by whisper.cpp's `whisper-server` running as a child process of
// the app and bound to 127.0.0.1. Nothing is sent anywhere else, and there is no
// fallback: if the engine or model is missing or fails, the caller gets an error and the audio goes nowhere.
//
// The one network call this module makes is to `http://127.0.0.1:<port>/`. `assertLoopback` enforces that
// before every request, so even a bug elsewhere cannot point audio at another host.

const net = require('node:net');
const { engineRelPath, engineEnv } = require('./platform.cjs');

const LOOPBACK = '127.0.0.1';
const DEFAULT_VOCABULARY = '';
const DEFAULT_LANGUAGE = 'en';
const STARTUP_TIMEOUT_MS = 120000;
const REQUEST_TIMEOUT_MS = 45000;
const PROMPT_MAX_CHARS = 700;

// The engine works on a 30 s window (1500 steps). For the words still being said about 20 s of it is enough and reads a third faster (0.15 s
// against 0.22 s on an RTX 3070). Never closer to the end of the sound than about 4 s: a window that only just fits makes the engine repeat
// a phrase to the end of its line (30 times out of 31) and takes longer, not shorter.
const LIVE_WINDOW = 1024;
const windowFor = (bytes) => ((Math.max(0, Buffer.byteLength(Buffer.from(bytes)) - 44) / 32000) * 50 + 200 <= LIVE_WINDOW ? LIVE_WINDOW : 1500);

class SpeechUnavailableError extends Error {
  constructor(code, message) { super(message); this.name = 'SpeechUnavailableError'; this.code = code; }
}

function assertLoopback(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' || parsed.hostname !== LOOPBACK) {
    throw new SpeechUnavailableError('not-local', `Refusing to send audio to ${parsed.host}: transcription only talks to this computer (${LOOPBACK}).`);
  }
  return parsed;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, LOOPBACK, () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

/** whisper.cpp prints markers instead of text for silence or noise; they are not speech. */
function cleanTranscript(text) {
  return String(text || '')
    .replace(/\[(?:BLANK_AUDIO|MUSIC|NOISE|SILENCE|INAUDIBLE|APPLAUSE|LAUGHTER)[^\]]*\]/gi, ' ')
    .replace(/\((?:silence|music|noise|inaudible|applause|laughter|blank audio)[^)]*\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function silentWav(seconds = 1, sampleRate = 16000) {
  const samples = Math.floor(seconds * sampleRate);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0); buffer.writeUInt32LE(36 + samples * 2, 4); buffer.write('WAVE', 8); buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22); buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34); buffer.write('data', 36);
  buffer.writeUInt32LE(samples * 2, 40);
  return buffer;
}

/**
 * readConfig() -> { dir, engine, model, language, vocabulary, threads }   (speech.json; every field optional)
 * defaultDir() -> folder searched when the config names none.
 */
// onWords: every transcribed line's words with the engine's own certainty ([{ word, probability }])
function createLocalSpeech({ fs, path, spawn, fetchImpl = fetch, readConfig, defaultDir, pickPort = freePort, log = () => {}, platform = process.platform, startupTimeoutMs = STARTUP_TIMEOUT_MS, onWords = () => {} }) {
  let child = null;
  let port = 0;
  let starting = null;
  let stopping = false;
  let lastError = '';
  let engineLog = [];
  let accel = '';

  function paths() {
    const config = readConfig() || {};
    const dir = path.resolve(config.dir || defaultDir());
    const engine = path.resolve(dir, config.engine || engineRelPath(platform));
    const model = path.resolve(dir, config.model || path.join('models', 'ggml-large-v3-turbo-q8_0.bin'));
    return {
      config, dir, engine, model,
      language: String(config.language || DEFAULT_LANGUAGE),
      vocabulary: typeof config.vocabulary === 'string' ? config.vocabulary : DEFAULT_VOCABULARY,
      threads: Number.isFinite(config.threads) && config.threads > 0 ? Math.floor(config.threads) : 4,
      // extra engine options from the setup (the processor path: a shorter audio window and no slow retries); only plain flags and numbers
      extra: Array.isArray(config.args) ? config.args.map(String).filter((a) => /^(?:-{1,2}[a-z][\w-]*|\d{1,5})$/.test(a)).slice(0, 12) : [],
    };
  }

  function missing(p) {
    if (!fs.existsSync(p.engine)) {
      return new SpeechUnavailableError('no-engine', `The speech engine is not set up yet (${p.engine}). The one-time setup on the home page installs it.`);
    }
    if (!fs.existsSync(p.model)) {
      return new SpeechUnavailableError('no-model', `The speech model is not downloaded yet (${p.model}). The one-time setup on the home page downloads it.`);
    }
    return null;
  }

  const note = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      engineLog.push(line.trim());
      if (engineLog.length > 200) engineLog.shift();
      if (/found \d+ CUDA devices?/i.test(line) || /using CUDA/i.test(line)) accel = 'GPU (CUDA)';
      if (/no GPU found|using CPU backend|CPU only/i.test(line) && !accel) accel = 'CPU';
    }
  };

  async function waitUntilReady(p) {
    const deadline = Date.now() + startupTimeoutMs;
    const url = `http://${LOOPBACK}:${port}/`;
    assertLoopback(url);
    while (Date.now() < deadline) {
      if (!child) throw new SpeechUnavailableError('engine-exited', `The speech engine stopped while loading. ${engineLog.slice(-3).join(' | ')}`);
      try {
        const response = await fetchImpl(url, { signal: AbortSignal.timeout(2000) });
        if (response.status < 500) return;
      } catch { /* not listening yet */ }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new SpeechUnavailableError('timeout', 'The speech engine did not finish loading in time.');
  }

  function start() {
    if (child && port && !starting) return Promise.resolve();
    if (starting) return starting;
    const p = paths();
    const problem = missing(p);
    if (problem) { lastError = problem.message; return Promise.reject(problem); }
    starting = (async () => {
      engineLog = []; accel = ''; lastError = ''; stopping = false;
      port = await pickPort();
      const args = ['-m', p.model, '--host', LOOPBACK, '--port', String(port), '-l', p.language, '-t', String(p.threads), '-nt', ...p.extra];
      log(`[speech] starting ${p.engine} on ${LOOPBACK}:${port}`);
      let proc;
      try { proc = spawn(p.engine, args, { cwd: path.dirname(p.engine), env: engineEnv(platform, path.dirname(p.engine)), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
      catch (error) { throw new SpeechUnavailableError('spawn-failed', `The local speech engine could not start: ${error.message}`); }
      child = proc;
      proc.stdout?.on('data', note);
      proc.stderr?.on('data', note);
      proc.on('error', (error) => { lastError = `The local speech engine could not start: ${error.message}`; if (child === proc) { child = null; port = 0; } });
      proc.on('exit', (code) => {
        if (child === proc) { child = null; port = 0; }
        if (!stopping) lastError = `The speech engine stopped unexpectedly (exit code ${code}). ${engineLog.slice(-3).join(' | ')}`.trim();
      });
      await waitUntilReady(p);
      log(`[speech] ready (${accel || 'unknown accelerator'})`);
    })().catch((error) => {
      lastError = error.message;
      const dead = child; child = null; port = 0;
      try { dead?.kill(); } catch { /* already gone */ }
      throw error;
    }).finally(() => { starting = null; });
    return starting;
  }

  // effort: 'quick' for the words still being said (they are read again a moment later), 'careful' for a finished line: five ways of reading
  // it side by side, the best one kept. Both only on a graphics card or an Apple chip; on the processor the setup's own options stand
  async function transcribe({ bytes, prompt = '', effort = '' }) {
    await start();
    const p = paths();
    const url = `http://${LOOPBACK}:${port}/inference`;
    assertLoopback(url);
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(bytes)], { type: 'audio/wav' }), 'audio.wav');
    // the text alone: asking for each word's certainty (verbose_json) cost the engine about 40% more time per request
    form.append('response_format', 'json');
    form.append('temperature', '0.0');
    form.append('language', p.language);
    if (!p.extra.length && effort === 'quick') { form.append('audio_ctx', String(windowFor(bytes))); form.append('temperature_inc', '0.0'); form.append('best_of', '1'); }
    if (!p.extra.length && effort === 'careful') { form.append('beam_size', '5'); form.append('audio_ctx', '0'); form.append('temperature_inc', '0.2'); }
    const hint = [p.vocabulary, String(prompt || '').trim()].filter(Boolean).join(' ').slice(-PROMPT_MAX_CHARS);
    if (hint) form.append('prompt', hint);
    let response;
    try {
      response = await fetchImpl(url, { method: 'POST', body: form, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      lastError = `The local speech engine did not answer: ${error.message}`;
      throw new SpeechUnavailableError('no-answer', lastError);
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body?.error) {
      lastError = `The local speech engine reported an error: ${body?.error || response.status}`;
      throw new SpeechUnavailableError('engine-error', lastError);
    }
    try { const words = (Array.isArray(body.segments) ? body.segments : []).flatMap((s) => (Array.isArray(s && s.words) ? s.words : [])); if (words.length) onWords(words); } catch { /* the certainty is a help, never a failure */ }
    return cleanTranscript(body.text);
  }

  async function test() {
    const began = Date.now();
    await start();
    const startedMs = Date.now() - began;
    const t0 = Date.now();
    await transcribe({ bytes: silentWav(1), prompt: '' });
    return { startupMs: startedMs, roundTripMs: Date.now() - t0, accel: accel || 'unknown' };
  }

  function status() {
    const p = paths();
    const problem = missing(p);
    const running = Boolean(child && port && !starting);
    return {
      state: problem ? 'not-installed' : starting ? 'starting' : running ? 'ready' : lastError ? 'error' : 'stopped',
      ready: running,
      message: problem ? problem.message : lastError,
      dir: p.dir, engine: p.engine, model: p.model,
      engineFound: fs.existsSync(p.engine), modelFound: fs.existsSync(p.model),
      language: p.language, vocabulary: p.vocabulary, accel, fast: !p.extra.length,   // fast: a graphics card or an Apple chip (the setup gives the processor its own options)
    };
  }

  function stop() {
    stopping = true;
    const dead = child; child = null; port = 0;
    try { dead?.kill(); } catch { /* already gone */ }
  }

  return { start, transcribe, test, status, stop };
}

module.exports = { createLocalSpeech, windowFor, SpeechUnavailableError, assertLoopback, cleanTranscript, silentWav, DEFAULT_VOCABULARY, LOOPBACK };
