// Claude hook registration (including Interrupt & PostToolUseFailure), live Claude hook transitions,
// and missing-hook detection across server, page connections dialog, and doctor.js.
// Runs only in isolated temp directories and a random port; never touches the user's real configs.
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawn, spawnSync } = require('child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-monitor-hooks-'));
const home = path.join(root, 'home');
const dir = path.join(root, 'agent-monitor');
fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
fs.mkdirSync(path.join(home, '.cursor'), { recursive: true });
fs.mkdirSync(dir, { recursive: true });

const FILES = [
  'server.js', 'index.html', 'setup-claude.js', 'doctor.js',
  'notify.js', 'approve.js', 'statusline.js', 'monitor-url.js', 'auto-approve.js',
  'codex-watch.js', 'chat-watch.js', 'cursor-usage.js', 'claude-usage.js', 'grok-usage.js', 'grok-watch.js',
];
for (const f of FILES) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));

const key = 'hooks-test-key';
const port = 19200 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${port}`;
fs.writeFileSync(path.join(dir, 'token.txt'), key);

// Pre-populate user hooks + unrelated Orca hooks in Codex/Cursor to test preservation & missing-hook detection.
const claudeSettingsPath = path.join(home, '.claude', 'settings.json');
fs.writeFileSync(claudeSettingsPath, JSON.stringify({
  statusLine: { type: 'command', command: 'echo user-status' },
  hooks: {
    Stop: [{ hooks: [{ type: 'command', command: 'echo user-stop' }] }],
    Interrupt: [{ hooks: [{ type: 'command', command: 'echo user-interrupt' }] }],
  },
}, null, 2));
fs.writeFileSync(path.join(home, '.codex', 'hooks.json'), JSON.stringify({
  hooks: { Stop: [{ hooks: [{ type: 'command', command: '/usr/local/bin/orca hook stop' }] }] },
}));
fs.writeFileSync(path.join(home, '.cursor', 'hooks.json'), JSON.stringify({
  version: 1,
  hooks: { stop: [{ command: '/usr/local/bin/orca hook cursor-stop' }] },
}));

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (route, body) => fetch(base + route, {
  method: body ? 'POST' : 'GET',
  headers: { 'x-key': key, 'content-type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
});

function runNotify(status, payload) {
  const r = spawnSync(process.execPath, [path.join(dir, 'notify.js'), 'claude', status], {
    input: JSON.stringify(payload),
    env: { ...process.env, HOME: home, MONITOR_URL: base },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, 'notify.js must exit 0');
}

// 1. setup-claude.js registers the full expected Claude hook list (including Interrupt and PostToolUseFailure).
for (const pass of [1, 2]) {
  const res = spawnSync(process.execPath, [path.join(dir, 'setup-claude.js')], {
    env: { ...process.env, HOME: home },
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `setup-claude.js pass ${pass} failed: ${res.stderr}`);
}
assert(fs.existsSync(claudeSettingsPath + '.bak-monitor'), 'backup file created');
const settings = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf8'));
assert.deepEqual(settings.statusLine, { type: 'command', command: 'echo user-status' }, 'custom statusLine preserved');

const expectedEvents = {
  UserPromptSubmit: { script: 'notify.js', args: 'claude running' },
  PermissionRequest: { script: 'approve.js', args: 'claude' },
  Notification: { script: 'notify.js', args: 'claude needs_action' },
  PostToolUse: { script: 'notify.js', args: 'claude resume', matcher: '*' },
  PostToolUseFailure: { script: 'notify.js', args: 'claude resume', matcher: '*' },
  Stop: { script: 'notify.js', args: 'claude done' },
  StopFailure: { script: 'notify.js', args: 'claude needs_action' },
  Interrupt: { script: 'notify.js', args: 'claude done' },
  SessionEnd: { script: 'notify.js', args: 'claude done' },
};

for (const [event, spec] of Object.entries(expectedEvents)) {
  const entries = settings.hooks[event];
  assert(Array.isArray(entries), `missing Claude hook event: ${event}`);
  const ours = entries.filter((g) => JSON.stringify(g).includes(path.basename(dir)));
  assert.equal(ours.length, 1, `${event} should have exactly one monitor hook entry (idempotent)`);
  const cmd = ours[0].hooks[0].command;
  assert(cmd.includes(spec.script) && cmd.endsWith(spec.args), `${event} command mismatch: ${cmd}`);
  if (spec.matcher) assert.equal(ours[0].matcher, spec.matcher, `${event} matcher`);
}
assert(settings.hooks.Stop.some((g) => JSON.stringify(g).includes('echo user-stop')), 'user Stop hook preserved');
assert(settings.hooks.Interrupt.some((g) => JSON.stringify(g).includes('echo user-interrupt')), 'user Interrupt hook preserved');

// 2. Connections view surfaces missing/absent/unreadable hooks clearly.
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const ctx = vm.createContext({ Date, Math, Number, String, Object, Array });
for (const name of ['ago', 'hookLabel', 'sourceReport', 'readerLabel', 'usageProblem', 'usageFreshness', 'connectionRows']) {
  const a = html.indexOf('function ' + name + '(');
  const b = html.indexOf('\n', a);
  if (name === 'ago') {
    const ag = html.indexOf('ago=ms=>');
    const agEnd = html.indexOf(',until=', ag);
    vm.runInContext('const ' + html.slice(ag, agEnd), ctx);
    continue;
  }
  assert(a >= 0, 'found ' + name);
  const nextFn = html.indexOf('\nfunction ', a + 1);
  const nextComment = html.indexOf('\n//', a + 1);
  const end = nextComment > a && nextComment < nextFn ? nextComment : nextFn;
  vm.runInContext(html.slice(a, end), ctx);
}
const rows = ctx.connectionRows({
  now: Date.now(),
  hookConfig: { claude: 'configured', codex: 'missing', cursor: 'absent' },
  reports: { since: Date.now() - 3600e3, sources: {} },
  usage: {},
  usageStatus: {},
  grokActivity: { status: 'disabled' },
}, 'default', false);
const rowMap = Object.fromEntries(rows);
assert(rowMap['Claude Code tasks'].includes('Setup complete'));
assert(rowMap['Codex tasks'].includes('Not connected. Run setup on your Mac.'), 'missing Codex hooks surfaced');
assert(rowMap['Cursor tasks'].includes('Not connected. Run setup on your Mac.'), 'absent Cursor hooks surfaced');

// 3. End-to-end against isolated server: Interrupt, PostToolUseFailure, missing-hook detection in /state and doctor.js.
let child;
(async () => {
  try {
    child = spawn(process.execPath, [path.join(dir, 'server.js')], {
      env: {
        ...process.env, HOME: home, PORT: String(port),
        RUNNING_STALE_MIN: '0.001', APPROVAL_WAIT_SEC: '30',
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

    let state = await (await api('/state')).json();
    assert.deepEqual([state.hookConfig.claude, state.hookConfig.codex, state.hookConfig.cursor], ['configured', 'missing', 'missing'], 'server detects missing Codex & Cursor hooks when only Orca hooks exist');

    // UserPromptSubmit -> running
    runNotify('running', { session_id: 'claude-int', cwd: '/tmp/proj', prompt: 'Investigate build' });
    state = await (await api('/state')).json();
    assert.equal(state.sessions.find((s) => s.id === 'claude:claude-int').status, 'running');

    // Wait for stale -> unobserved, then PostToolUseFailure (resume) restores running.
    await pause(120);
    state = await (await api('/state')).json();
    assert.equal(state.sessions.find((s) => s.id === 'claude:claude-int').status, 'unobserved');
    runNotify('resume', { session_id: 'claude-int', cwd: '/tmp/proj', tool_name: 'Bash' });
    state = await (await api('/state')).json();
    assert.equal(state.sessions.find((s) => s.id === 'claude:claude-int').status, 'running', 'PostToolUseFailure (resume) restores running');

    // Interrupt (done) marks session done and releases any pending approval.
    const held = api('/ask', { source: 'claude', session: 'claude-int', tool: 'Bash', command: 'echo synthetic' }).then((r) => r.json());
    let hasApproval = false;
    for (let i = 0; i < 40 && !hasApproval; i++) {
      state = await (await api('/state')).json();
      hasApproval = state.sessions.some((s) => s.parentSessionId === 'claude:claude-int' && s.approval);
      if (!hasApproval) await pause(20);
    }
    assert(hasApproval, 'approval pending before interrupt');
    runNotify('done', { session_id: 'claude-int', cwd: '/tmp/proj' });
    assert.deepEqual(await held, { decision: 'none' }, 'Interrupt releases held approval');
    state = await (await api('/state')).json();
    assert.equal(state.sessions.find((s) => s.id === 'claude:claude-int').status, 'done', 'Interrupt marks Claude session done');

    // doctor.js detects missing Codex/Cursor hooks and exits non-zero.
    const doc = spawnSync(process.execPath, [path.join(dir, 'doctor.js')], {
      env: { ...process.env, HOME: home, PORT: String(port) },
      encoding: 'utf8',
    });
    assert.equal(doc.status, 1, 'doctor exits non-zero when hooks are missing');
    assert(doc.stdout.includes('Claude Code：已配置'), 'doctor confirms Claude hooks');
    assert(doc.stdout.includes('Codex：文件在，但里面没有监控的 hooks'), 'doctor flags missing Codex hooks');
    assert(doc.stdout.includes('Cursor：文件在，但里面没有监控的 hooks'), 'doctor flags missing Cursor hooks');

    console.log('Claude hooks & missing-hook tests passed: full event list, idempotency, PostToolUseFailure resume, Interrupt done/release, missing-hook detection.');
  } finally {
    if (child && child.exitCode === null && !child.signalCode) {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      await exited;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
