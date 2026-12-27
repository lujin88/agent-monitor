// Safe hardening regressions from review-1227:
// - notify.js ignores incomplete/malformed input (no ghost "default" task) and clips huge prompts/messages
// - server.js cleans leftover *.json.<pid>.tmp files at startup without touching .corrupt-* or other files
// - server.js omits pre-06:00 completed tasks from /state while retaining them on disk
// - server.js coalesces state.json writes to at most once per STATE_SAVE_MS (and flushes on shutdown)
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');
const { spawn, spawnSync } = require('child_process');

// 1. notify.js: ignore incomplete/invalid stdin, preserve Cursor continue reply, clip huge prompt & message.
function runNotifyVm(source, status, stdinText) {
  const requests = [];
  let printed = '';
  let exited = false;
  const stdin = new EventEmitter();
  stdin.setEncoding = () => {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'notify.js'), 'utf8'), {
    require(name) {
      if (name === 'http') {
        return {
          request(options) {
            const req = { options, on() {}, end(body) { req.body = JSON.parse(body); req.rawLength = Buffer.byteLength(body); } };
            requests.push(req);
            return req;
          },
        };
      }
      if (name === 'fs') return { readFileSync: () => 'test-key' };
      return require(name);
    },
    __dirname: '/tmp/synthetic-monitor',
    URL,
    Buffer,
    setTimeout: () => 0,
    process: {
      argv: ['node', 'notify.js', source, status],
      env: {},
      stdin,
      stdout: { write(s) { printed += s; } },
      exit() { exited = true; },
    },
  });
  if (stdinText !== undefined) stdin.emit('data', stdinText);
  stdin.emit('end');
  return { requests, printed, exited };
}

for (const bad of ['', '   ', 'null', '[]', '"text"', '{"session_id":"s","prompt":"partial']) {
  const claudeRes = runNotifyVm('claude', 'running', bad);
  assert.equal(claudeRes.requests.length, 0, 'claude ignores invalid/partial payload: ' + JSON.stringify(bad));
  assert.equal(claudeRes.printed, '');
  assert.equal(claudeRes.exited, true);

  const cursorRes = runNotifyVm('cursor', 'running', bad);
  assert.equal(cursorRes.requests.length, 0, 'cursor ignores invalid/partial payload: ' + JSON.stringify(bad));
  assert.equal(cursorRes.printed, '{"continue":true}', 'cursor hook still replies continue:true');
  assert.equal(cursorRes.exited, true);
}

const huge = runNotifyVm('claude', 'running', JSON.stringify({
  session_id: 'big-prompt',
  cwd: '/tmp/work',
  prompt: 'p'.repeat(1_200_000),
  message: 'm'.repeat(1_200_000),
}));
assert.equal(huge.requests.length, 1);
assert.equal(huge.requests[0].body.title.length, 140);
assert(huge.requests[0].body.title.endsWith('…'));
assert.equal(huge.requests[0].body.message.length, 200);
assert(huge.requests[0].body.message.endsWith('…'));
assert(huge.requests[0].rawLength < 1024, 'oversized prompt/message clipped well below 1 MB');

// 2. Unit test save() coalescing: writes at most once per STATE_SAVE_MS and never starves on continuous writes.
{
  const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  const start = src.indexOf('let saveTimer = null');
  const end = src.indexOf('\nfunction clip(', start);
  assert(start >= 0 && end > start);
  const timers = [];
  let writes = 0;
  const ctx = {
    STATE_SAVE_MS: 5000,
    DATA_FILE: '/synthetic/state.json',
    sessions: { a: { id: 'a' } },
    closing: false,
    isRecord: (x) => !!x && typeof x === 'object' && !Array.isArray(x),
    writeJson: () => { writes++; },
    setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.cleared = true; },
  };
  vm.createContext(ctx);
  vm.runInContext(src.slice(start, end) + '\nthis.isDirty = () => stateDirty;', ctx);

  // 12 rapid saves schedule exactly one 5 s timer (no timer reset / no starvation).
  for (let i = 0; i < 12; i++) ctx.save();
  assert.equal(timers.length, 1, 'burst coalesced to a single timer');
  assert.equal(timers[0].ms, 5000);
  assert.equal(timers[0].cleared, false, 'subsequent saves must not clear/starve the scheduled timer');
  assert.equal(ctx.isDirty(), true);
  assert.equal(writes, 0);

  timers[0].fn();
  assert.equal(writes, 1);
  assert.equal(ctx.isDirty(), false);

  // Another save schedules a new timer.
  ctx.save();
  assert.equal(timers.length, 2);
}

// 3. End-to-end against isolated server: temp-file cleanup, huge prompt via notify.js,
//    smaller /state payload (omits pre-06:00 done tasks while keeping them on disk), and shutdown flush inside 5 s window.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'safe-hardening-'));
const dir = path.join(root, 'agent-monitor');
const home = path.join(root, 'home');
fs.mkdirSync(dir);
fs.mkdirSync(home);
for (const f of ['server.js', 'notify.js', 'monitor-url.js', 'codex-watch.js', 'chat-watch.js', 'cursor-usage.js', 'claude-usage.js', 'grok-usage.js', 'grok-watch.js']) {
  fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
}
const key = 'safe-hardening-key';
const port = 19700 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
fs.writeFileSync(path.join(dir, 'token.txt'), key);

// Leftover temp files + preserved files.
fs.writeFileSync(path.join(dir, 'state.json.3614.tmp'), 'leftover');
fs.writeFileSync(path.join(dir, 'reports.json.3614.tmp'), 'leftover');
fs.writeFileSync(path.join(dir, 'usage.json.9999.tmp'), 'leftover');
fs.writeFileSync(path.join(dir, 'state.json.corrupt-123'), 'keep-corrupt');
fs.writeFileSync(path.join(dir, 'unrelated.tmp'), 'keep-unrelated');

const now = Date.now();
const cutoff = new Date(now);
cutoff.setHours(6, 0, 0, 0);
if (cutoff.getTime() > now) cutoff.setDate(cutoff.getDate() - 1);
const oldAt = cutoff.getTime() - 2 * 3600e3; // before 06:00 today, well within 7-day retention
const initialState = {};
for (let i = 0; i < 40; i++) {
  initialState[`codex:old-${i}`] = {
    id: `codex:old-${i}`, source: 'codex', project: 'proj', title: `Old finished ${i}`,
    message: '', status: 'done', startedAt: oldAt - 1000, updatedAt: oldAt,
  };
}
initialState['codex:today-done'] = {
  id: 'codex:today-done', source: 'codex', project: 'proj', title: 'Today finished',
  message: '', status: 'done', startedAt: now - 5000, updatedAt: now - 1000,
};
initialState['codex:active'] = {
  id: 'codex:active', source: 'codex', project: 'proj', title: 'Active task',
  message: '', status: 'running', startedAt: now - 5000, updatedAt: now - 1000,
};
initialState['codex:unknown'] = {
  id: 'codex:unknown', source: 'codex', project: 'proj', title: 'Unknown task',
  message: 'No recent activity · status unknown', status: 'unobserved', startedAt: oldAt - 1000, updatedAt: oldAt,
};
fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(initialState));

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (route, body) => fetch(base + route, {
  method: body ? 'POST' : 'GET',
  headers: { 'x-key': key, 'content-type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
});

let child;
(async () => {
  try {
    child = spawn(process.execPath, [path.join(dir, 'server.js')], {
      env: {
        ...process.env, HOME: home, PORT: String(port),
        CODEX_WATCH: 'off', CODEX_USAGE: 'off', CURSOR_USAGE: 'off',
        GROK_WATCH: 'off', GROK_USAGE: 'off', CLAUDE_USAGE: 'off',
        CHAT_WATCH: 'off', MONITOR_NOTIFICATIONS: 'off',
      },
      stdio: 'ignore',
    });
    for (let i = 0; i < 80; i++) {
      try { if ((await api('/state')).status === 200) break; } catch (_) {}
      await pause(25);
    }

    // Leftover monitor .tmp files removed at startup; corrupt & unrelated files preserved.
    const names = fs.readdirSync(dir);
    assert(!names.includes('state.json.3614.tmp'), 'leftover state temp file removed');
    assert(!names.includes('reports.json.3614.tmp'), 'leftover reports temp file removed');
    assert(!names.includes('usage.json.9999.tmp'), 'leftover usage temp file removed');
    assert(names.includes('state.json.corrupt-123'), 'corrupt backup preserved');
    assert(names.includes('unrelated.tmp'), 'unrelated temp file untouched');

    // /state only sends shown tasks (3), omitting the 40 pre-06:00 done tasks.
    let state = await (await api('/state')).json();
    assert.deepEqual(state.sessions.map((s) => s.id).sort(), ['codex:active', 'codex:today-done', 'codex:unknown']);

    // Huge >1 MB prompt via real notify.js succeeds instead of hitting 413.
    const res = spawnSync(process.execPath, [path.join(dir, 'notify.js'), 'claude', 'running'], {
      input: JSON.stringify({ session_id: 'mega', cwd: '/tmp/mega-proj', prompt: 'x'.repeat(1_300_000) }),
      env: { ...process.env, HOME: home, MONITOR_URL: base },
      encoding: 'utf8',
    });
    assert.equal(res.status, 0);
    state = await (await api('/state')).json();
    const mega = state.sessions.find((s) => s.id === 'claude:mega');
    assert(mega, 'oversized prompt task appears instead of being rejected with 413');
    assert.equal(mega.title.length, 140);

    // Rapid burst stays coalesced inside the 5 s default window, then flushes cleanly on SIGTERM.
    const mtimeBefore = fs.statSync(path.join(dir, 'state.json')).mtimeMs;
    await Promise.all(Array.from({ length: 10 }, (_, i) =>
      api('/event', { source: 'claude', session: `coalesce-${i}`, status: 'running', title: `Task ${i}` })));
    await pause(350);
    assert.equal(fs.statSync(path.join(dir, 'state.json')).mtimeMs, mtimeBefore, 'default 5 s throttle avoids immediate disk rewrites');

    const exited = new Promise((r) => child.once('exit', (code) => r(code)));
    child.kill('SIGTERM');
    assert.equal(await exited, 0);

    const persisted = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    assert(persisted['codex:old-0'], 'pre-06:00 completed tasks are still retained on disk for 7 days');
    assert(persisted['claude:mega'], 'mega task persisted on shutdown');
    for (let i = 0; i < 10; i++) assert(persisted[`claude:coalesce-${i}`], `coalesced task ${i} flushed on shutdown`);

    console.log('Safe hardening tests passed: notify.js validation & clipping, startup temp cleanup, smaller /state payload, 5 s save coalescing & shutdown flush.');
  } finally {
    if (child && child.exitCode === null && !child.signalCode) {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      await exited;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
