// Runs the API (auto-restart on change) and the Vite dev server together.
// Calls node directly (no npx/.cmd shims) so it works in folders with special characters like "&".
import { spawn } from 'node:child_process';
const run = (args) => spawn(process.execPath, args, { stdio: 'inherit' });
const procs = [run(['--watch', 'server/index.js']), run(['node_modules/vite/bin/vite.js'])];
const stop = () => { procs.forEach((p) => p.kill()); process.exit(); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
