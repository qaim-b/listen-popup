'use strict';
// npm start: runs the app with Electron. ELECTRON_RUN_AS_NODE is cleared first, because some editors' terminals set it and Electron
// would then start as plain Node.
const { spawn } = require('node:child_process');
const path = require('node:path');
const electron = require('electron');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [path.join(__dirname, '..'), ...process.argv.slice(2)], { stdio: 'inherit', env });
child.on('exit', (code) => process.exit(code ?? 0));
