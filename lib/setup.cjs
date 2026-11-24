'use strict';
// The one-time setup: the speech engine (whisper.cpp) and one Whisper model, chosen for this computer, downloaded from their official
// homes and checked against pinned SHA-256 sums. Afterwards <speech folder>/config.json names them, and lib/local-speech.cjs runs them.
//   Windows with an NVIDIA graphics card   the CUDA engine (685 MB) and Whisper large-v3-turbo (574 MB): fast and accurate
//   Windows without one, Linux             the processor engine (22 MB / 10 MB) and Whisper base.en (148 MB): lighter, English only
//   Mac with Apple Silicon                 the engine that ships inside the app (built for Metal) and Whisper large-v3-turbo
// Nothing else is downloaded, and no audio ever leaves the computer.

const { engineName } = require('./platform.cjs');

const RELEASE = 'https://github.com/ggml-org/whisper.cpp/releases/download/b5454';
const MODELS_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main';
const ASSETS = Object.freeze({
  winCuda: { label: 'the speech engine for NVIDIA graphics cards', file: 'whisper-bin-win-cuda-12.4.0-x64.zip', url: `${RELEASE}/whisper-bin-win-cuda-12.4.0-x64.zip`, size: 684913404, sha256: 'afef0b881c500958921c3f5523b50e59ee2ec9b6f5cbd25b324c51ed308a957a' },
  winCpu: { label: 'the speech engine', file: 'whisper-blas-bin-x64.zip', url: `${RELEASE}/whisper-blas-bin-x64.zip`, size: 21715607, sha256: 'b1158bd10edf92c9799149a6fc5d3e58da3f495241d6fb3423088130e88ffbf3' },
  linuxCpu: { label: 'the speech engine', file: 'whisper-bin-ubuntu-x64.tar.gz', url: `${RELEASE}/whisper-bin-ubuntu-x64.tar.gz`, size: 10364195, sha256: 'a72becf15d7917f990f6313867a52638b82b7f9ef237fb0c980dac56a135781c' },
  turbo: { label: 'the speech model', file: 'ggml-large-v3-turbo-q5_0.bin', url: `${MODELS_URL}/ggml-large-v3-turbo-q5_0.bin`, size: 574041195, sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2' },
  base: { label: 'the speech model', file: 'ggml-base.en.bin', url: `${MODELS_URL}/ggml-base.en.bin`, size: 147964211, sha256: 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002' },
});

/** What this computer gets: { engine: asset | { path }, model: asset, why } or { unsupported: reason }. Pure. */
function choose({ platform, arch, hasNvidia = false, bundledEngine = '', onPath = '' }) {
  if (platform === 'win32' && arch === 'x64') return hasNvidia ? { engine: ASSETS.winCuda, model: ASSETS.turbo, why: 'NVIDIA graphics card' } : { engine: ASSETS.winCpu, model: ASSETS.base, why: 'processor' };
  if (platform === 'darwin') {
    const engine = bundledEngine || onPath;
    if (!engine) return { unsupported: 'The speech engine is missing. Install it with Homebrew (brew install whisper-cpp), then open Listen Popup again.' };
    return arch === 'arm64' ? { engine: { path: engine }, model: ASSETS.turbo, why: 'Apple Silicon' } : { engine: { path: engine }, model: ASSETS.base, why: 'processor' };
  }
  if (platform === 'linux' && arch === 'x64') return { engine: ASSETS.linuxCpu, model: ASSETS.base, why: 'processor' };
  return { unsupported: `Listen Popup does not run on ${platform} ${arch} yet.` };
}

function createSetup({ fs, path, os, fetchImpl = fetch, spawnSync, crypto, platform = process.platform, arch = process.arch, dir, bundledEngine = '', forceCpu = false, pick = choose }) {
  const configFile = path.join(dir, 'config.json');
  let running = null;

  function hasNvidia() {
    if (platform !== 'win32' && platform !== 'linux') return false;
    try { const probe = spawnSync('nvidia-smi', ['-L'], { encoding: 'utf8', windowsHide: true, timeout: 8000 }); return !probe.error && probe.status === 0 && /GPU \d/.test(probe.stdout || ''); } catch { return false; }
  }
  function onPath() {
    if (platform !== 'darwin') return '';
    for (const candidate of ['/opt/homebrew/bin/whisper-server', '/usr/local/bin/whisper-server']) if (fs.existsSync(candidate)) return candidate;
    return '';
  }
  let planned = null;
  const plan = () => (planned = planned || pick({ platform, arch, hasNvidia: !forceCpu && hasNvidia(), bundledEngine: bundledEngine && fs.existsSync(bundledEngine) ? bundledEngine : '', onPath: onPath() }));

  function config() {
    try { const c = JSON.parse(fs.readFileSync(configFile, 'utf8')); return c && typeof c === 'object' ? { ...c, dir } : null; } catch { return null; }
  }
  function status() {
    const c = config(); const p = plan();
    const ready = Boolean(c && c.engine && c.model && fs.existsSync(c.engine) && fs.existsSync(c.model));
    const items = p.unsupported ? [] : [p.engine, p.model].filter((a) => a && a.url);
    return { ready, running: Boolean(running), why: p.why || '', unsupported: p.unsupported || '', downloadBytes: items.reduce((s, a) => s + a.size, 0), dir };
  }

  async function sha256Of(file) {
    const hash = crypto.createHash('sha256');
    await new Promise((resolve, reject) => fs.createReadStream(file).on('data', (c) => hash.update(c)).on('end', resolve).on('error', reject));
    return hash.digest('hex');
  }
  async function download(asset, target, progress) {
    if (fs.existsSync(target) && fs.statSync(target).size === asset.size && await sha256Of(target) === asset.sha256) { progress(asset.size); return; }
    const part = `${target}.part`;
    const response = await fetchImpl(asset.url, { redirect: 'follow' });
    if (!response.ok || !response.body) throw new Error(`The download of ${asset.label} failed (${response.status}). Check the internet connection and try again.`);
    const hash = crypto.createHash('sha256'); const out = fs.createWriteStream(part);
    let received = 0;
    try {
      for await (const chunk of response.body) {
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve));
        received += chunk.length; progress(received);
      }
    } finally { await new Promise((resolve) => out.end(resolve)); }
    if (hash.digest('hex') !== asset.sha256) { fs.rmSync(part, { force: true }); throw new Error(`${asset.file} did not match its checksum, so it was thrown away. Try again.`); }
    fs.renameSync(part, target);
  }
  function findFile(root, name) {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      const full = path.join(root, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === name) return full;
      if (entry.isDirectory()) { const hit = findFile(full, name); if (hit) return hit; }
    }
    return null;
  }
  function unpack(archive, engineDir) {
    fs.rmSync(engineDir, { recursive: true, force: true }); fs.mkdirSync(engineDir, { recursive: true });
    const tar = platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    const result = spawnSync(tar, [platform === 'win32' ? '-xf' : '-xzf', archive, '-C', engineDir], { windowsHide: true });
    if (result.error || result.status !== 0) throw new Error('The speech engine could not be unpacked.');
    const server = findFile(engineDir, engineName(platform));
    if (!server) throw new Error('The speech engine was not found in its download.');
    if (platform !== 'win32') fs.chmodSync(server, 0o755);
    return server;
  }

  /** Downloads and unpacks what plan() chose; onProgress({ step, received, total }). Resolves to status(). */
  function run(onProgress = () => {}) {
    if (running) return running;
    running = (async () => {
      const p = plan();
      if (p.unsupported) throw new Error(p.unsupported);
      const downloads = [p.engine, p.model].filter((a) => a && a.url);
      const total = downloads.reduce((s, a) => s + a.size, 0);
      fs.mkdirSync(path.join(dir, 'downloads'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'models'), { recursive: true });
      try { const s = fs.statfsSync(dir); const free = Number(s.bavail) * Number(s.bsize); if (free < total * 2.2 + 200e6) throw new Error(`Not enough free disk space: about ${((total * 2.2) / 1e9).toFixed(1)} GB is needed while setting up.`); } catch (error) { if (/disk space/.test(error.message)) throw error; }
      let done = 0;
      let engine = p.engine.path || '';
      for (const asset of downloads) {
        const isModel = asset === p.model;
        const target = isModel ? path.join(dir, 'models', asset.file) : path.join(dir, 'downloads', asset.file);
        const step = `Downloading ${asset.label}`;
        await download(asset, target, (received) => onProgress({ step, received: done + received, total }));
        done += asset.size;
        if (!isModel) { onProgress({ step: `Unpacking ${asset.label}`, received: done, total }); engine = unpack(target, path.join(dir, 'engine')); fs.rmSync(target, { force: true }); }
      }
      // on the processor: one thread per real core, a 10 s audio window instead of 30 s (phrases are cut under 9 s) and no slow retries;
      // a graphics chip keeps the engine's defaults
      const cpu = p.why === 'processor';
      const threads = cpu ? Math.max(2, Math.min(8, Math.floor(((os.cpus() || []).length || 4) / 2))) : 4;
      fs.writeFileSync(configFile, JSON.stringify({ engine, model: path.join(dir, 'models', p.model.file), threads, args: cpu ? ['-ac', '512', '-nf'] : [], why: p.why }, null, 2));
      onProgress({ step: 'Ready', received: total, total });
      return status();
    })().finally(() => { running = null; });
    return running;
  }

  return { plan, config, status, run };
}

module.exports = { createSetup, choose, ASSETS };
