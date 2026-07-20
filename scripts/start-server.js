const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const RUN_DIR = path.join(ROOT_DIR, '.codex-run');
const OUT_LOG = path.join(RUN_DIR, 'server.out.log');
const ERR_LOG = path.join(RUN_DIR, 'server.err.log');
const PID_FILE = path.join(RUN_DIR, 'server.pid');
const PORT = process.env.PORT || '8080';

fs.mkdirSync(RUN_DIR, { recursive: true });

const out = fs.openSync(OUT_LOG, 'a');
const err = fs.openSync(ERR_LOG, 'a');

const child = spawn(process.execPath, ['src/server.js'], {
  cwd: ROOT_DIR,
  env: {
    ...process.env,
    PORT
  },
  detached: true,
  stdio: ['ignore', out, err]
});

fs.writeFileSync(PID_FILE, `${child.pid}\n`, 'utf8');
child.unref();

console.log(`Started redeem server on http://localhost:${PORT}/`);
console.log(`PID: ${child.pid}`);
console.log(`Logs: ${OUT_LOG}`);
