// Dua ESP32 virtual. Jalankan dari folder backend dengan npm run demo.
'use strict';
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const env = {
  ...process.env, PORT:'3103', SERIAL_PORT:'off', DISCOVERY:'off',
  GB_DEMO:'1', DEVICE_TOKEN:randomBytes(32).toString('hex'),
  DB_PATH:'./data/demo.db', SIM_ROLE:''
};
const children = new Set();
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill();
}
function run(file, args=[]) {
  const child = spawn(process.execPath, [path.join(__dirname, file), ...args],
    {cwd:__dirname, env, stdio:'inherit'});
  children.add(child);
  child.on('error', () => stop(1));
  child.on('exit', (code) => { children.delete(child); stop(code ?? 1); });
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
run('server.js');
async function launch() {
  for (let i=0; i<40 && !stopping; i++) {
    await new Promise(resolve => setTimeout(resolve, 250));
    try {
      const r = await fetch('http://127.0.0.1:3103/api/state', {redirect:'error',signal:AbortSignal.timeout(1000)});
      const state = await r.json();
      if (!stopping && state.demo === true) {
        run('simulator.js', ['ws://127.0.0.1:3103']);
        console.log('Demo lokal di http://127.0.0.1:3103. Tekan Ctrl+C untuk berhenti.');
        return;
      }
    } catch { /* Backend masih memulai. */ }
  }
  if (!stopping) { console.error('Periksa port 3103 dan versi Node.js.'); stop(1); }
}
launch();
