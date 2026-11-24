'use strict';
// What differs between Windows, macOS and Linux, as pure functions of a platform string so each branch is testable anywhere.

const path = require('node:path');

/** The speech engine's file name on that platform. */
function engineName(platform) {
  return platform === 'win32' ? 'whisper-server.exe' : 'whisper-server';
}

/** Where the speech engine sits inside the speech folder. */
function engineRelPath(platform) {
  return platform === 'win32' ? path.win32.join('engine', engineName(platform)) : path.posix.join('engine', engineName(platform));
}

/** Extra environment for the speech engine. The Linux builds ship shared libraries next to the executable. */
function engineEnv(platform, engineDir, env = process.env) {
  if (platform !== 'linux') return env;
  const existing = env.LD_LIBRARY_PATH ? `:${env.LD_LIBRARY_PATH}` : '';
  return { ...env, LD_LIBRARY_PATH: `${engineDir}${existing}` };
}

/** Chromium switches that must be set before the app is ready. */
function chromiumSwitches(platform) {
  // Lets getDisplayMedia({ audio: 'loopback' }) capture what the speakers play through PulseAudio/PipeWire.
  return platform === 'linux' ? [['enable-features', 'PulseaudioLoopbackForScreenShare']] : [];
}

/** The copy keys as people press them: Ctrl+Alt on Windows and Linux, Cmd+Option on a Mac. */
function keyLabel(accelerator, platform) {
  const mac = platform === 'darwin';
  return String(accelerator).replace('CommandOrControl', mac ? '⌘' : 'Ctrl').replace('Alt', mac ? '⌥' : 'Alt').split('+').join(mac ? '' : ' ');
}

module.exports = { engineName, engineRelPath, engineEnv, chromiumSwitches, keyLabel };
