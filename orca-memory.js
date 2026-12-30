'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);

function snapshot({ result }, timestamp) {
  const { app, agentProcesses, totalMemory: used, host } = result;
  const orca = app.memory, agents = agentProcesses.memory, total = host.totalMemory;
  if (![orca, agents, used, total].every(Number.isSafeInteger) ||
      orca <= 0 || agents < 0 || used < orca || used < agents || used > total) return null;
  return { orca, agents, used, total, timestamp };
}

// Share one sample across visible dashboards. No requests means no timer or CLI work.
function createReader(execute = run, now = Date.now) {
  let pending, cached = null, next = 0;
  return function read() {
    if (pending) return pending;
    const timestamp = now();
    if (timestamp < next) return Promise.resolve(cached);
    next = timestamp + 30000;
    cached = null;
    pending = execute('orca', ['diagnostics', 'memory', '--json'], {
      timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, PATH: [
        process.env.PATH, '/Applications/Orca.app/Contents/Resources/bin',
        '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'
      ].filter(Boolean).join(':') }
    }).then(({ stdout }) => {
      cached = snapshot(JSON.parse(stdout), timestamp);
      return cached;
    }).catch(() => null).finally(() => { pending = null; });
    return pending;
  };
}

module.exports = { createReader, read: createReader() };
