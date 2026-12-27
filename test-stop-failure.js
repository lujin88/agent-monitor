// From hook to card: the command that setup-claude.js registers for StopFailure is run with a real
// StopFailure payload against a real server, and the real page draws what that server returns.
// Also "Not saving" from a real failed write. Isolated temp folder and random port only.
const assert = require('assert/strict'), fs = require('fs'), os = require('os'), path = require('path');
const { spawn, spawnSync } = require('child_process');
const { JSDOM } = (() => {
  for (const p of [process.env.JSDOM_PATH, 'jsdom']) if (p) try { return require(p); } catch (_) {}
  throw Error('jsdom not found: npm install jsdom, or set JSDOM_PATH');
})();

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-monitor-stop-'));
const home = path.join(root, 'home'), dir = path.join(root, 'agent-monitor');
fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
fs.mkdirSync(dir);
for (const f of fs.readdirSync(__dirname)) if (/\.(js|html)$/.test(f) && !f.startsWith('test-')) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
const key = 'stop-test-key', port = 19800 + Math.floor(Math.random() * 500), base = `http://127.0.0.1:${port}`;
fs.writeFileSync(path.join(dir, 'token.txt'), key);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (route, body) => fetch(base + route, { method: body ? 'POST' : 'GET', headers: { 'x-key': key }, body: body ? JSON.stringify(body) : undefined });
const state = async () => (await api('/state')).json();
async function until(check, what) {
  for (let i = 0; i < 120; i++) { const v = await check(); if (v) return v; await pause(50); }
  throw Error('timed out: ' + what);
}

const setup = spawnSync(process.execPath, [path.join(dir, 'setup-claude.js')], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
assert.equal(setup.status, 0, setup.stderr);
const hooks = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).hooks;
// Runs the registered command itself, as Claude Code does.
function fire(event, payload = {}) {
  const r = spawnSync('/bin/sh', ['-c', hooks[event][0].hooks[0].command], {
    input: JSON.stringify({ session_id: 's1', cwd: '/tmp/proj', hook_event_name: event, ...payload }),
    env: { ...process.env, HOME: home, MONITOR_URL: base }, encoding: 'utf8',
  });
  assert.equal(r.status, 0, event + ' hook exits 0');
  assert.equal(r.stdout, '', event + ' hook prints nothing');
}
const task = async () => (await state()).sessions.find((s) => s.id === 'claude:s1');

function openPage() {
  return new JSDOM(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), {
    runScripts: 'dangerously', url: `${base}/?key=${key}`, pretendToBeVisual: true,
    beforeParse(w) {
      w.matchMedia = () => ({ matches: false, addEventListener() {} });
      for (const p of ['clientHeight', 'clientWidth']) Object.defineProperty(w.HTMLElement.prototype, p, { configurable: true, get: () => 1200 });
      w.fetch = (url, o = {}) => fetch(new URL(url, base), { method: o.method, headers: { ...o.headers }, body: o.body });
    },
  }).window;
}

let child, w;
(async () => {
  try {
    child = spawn(process.execPath, [path.join(dir, 'server.js')], {
      env: { ...process.env, HOME: home, PORT: String(port), STATE_SAVE_MS: '50', CODEX_WATCH: 'off', CODEX_USAGE: 'off', CURSOR_USAGE: 'off', GROK_WATCH: 'off', GROK_USAGE: 'off', CLAUDE_USAGE: 'off', CHAT_WATCH: 'off', MONITOR_NOTIFICATIONS: 'off' },
      stdio: 'ignore',
    });
    await until(() => api('/state').then((r) => r.ok, () => false), 'server start');

    // Prompt, then the turn ends on a usage limit.
    fire('UserPromptSubmit', { prompt: 'Refactor auth middleware' });
    assert.equal((await task()).status, 'running');
    fire('StopFailure', { error: 'rate_limit', error_details: '429 Too Many Requests', last_assistant_message: 'API Error: Rate limit reached' });
    let s = await task();
    assert.deepEqual([s.status, s.errorType, s.message, s.title], ['needs_action', 'rate_limit', 'API Error: Rate limit reached', 'Refactor auth middleware']);

    // The real page shows it.
    w = openPage();
    const row = await until(() => w.document.querySelector('#need-list .stop-failure'), 'stopped card');
    assert.equal(row.querySelector('.status-chip-inline').textContent, 'Rate limit');
    assert.equal(row.querySelector('.live-status').textContent, 'Stopped');
    assert(row.textContent.includes('API Error: Rate limit reached'));
    assert(!row.textContent.includes('StopFailure'));

    // The reminder a minute later and closing the session do not hide the failure.
    fire('Notification', { notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
    fire('SessionEnd', { reason: 'other' });
    s = await task();
    assert.deepEqual([s.status, s.errorType], ['needs_action', 'rate_limit']);

    // Every way of continuing clears it.
    const stop = (error) => fire('StopFailure', { error });
    for (const [name, resume, expected] of [
      ['new prompt', () => fire('UserPromptSubmit', { prompt: 'go on' }), 'running'],
      ['tool activity', () => fire('PostToolUse', { tool_name: 'Bash' }), 'running'],
      ['automatic resume', () => fire('Notification', { notification_type: 'quota_auto_resume_fired', message: 'Resuming' }), 'running'],
      ['normal end', () => fire('Stop'), 'done'],
    ]) {
      stop('server_error');
      assert.equal((await task()).errorType, 'server_error', name);
      resume();
      s = await task();
      assert.deepEqual([s.status, s.errorType], [expected, undefined], name + ' clears the error');
    }
    await until(() => !w.document.querySelector('#need-list .stop-failure'), 'card leaves the page');

    // Without a title or an error text the card still says "Stopped" once.
    fire('StopFailure', { session_id: 's2', error: 'server_error' });
    const bare = await until(() => w.document.querySelector('[data-task-id="claude:s2"].stop-failure'), 'untitled stopped card');
    assert.equal(bare.textContent.match(/stopped/gi).length, 1, bare.textContent);

    // Unknown or odd types stay safe; a held approval is released because the turn is over.
    stop('<b>x</b>');
    assert.equal((await task()).errorType, 'unknown');
    stop(undefined);
    assert.equal((await task()).errorType, 'unknown');
    fire('UserPromptSubmit', { prompt: 'again' });
    const held = api('/ask', { source: 'claude', session: 's1', tool: 'Bash', command: 'echo hi' }).then((r) => r.json());
    await until(async () => (await state()).sessions.some((x) => x.approval), 'held approval');
    stop('rate_limit');
    assert.deepEqual(await held, { decision: 'none' });
    s = await task();
    assert.deepEqual([s.errorType, s.approval], ['rate_limit', undefined]);

    // Grok reads Claude's hook file too: there it stays an ordinary end, not a Claude card.
    fire('StopFailure', { session_id: undefined, hook_event_name: undefined, sessionId: 'g1', hookEventName: 'StopFailure', error: 'rate_limit' });
    assert.equal((await state()).sessions.some((x) => x.source === 'grok' && x.status === 'needs_action'), false);

    // "Not saving": block the temp file with a folder, then unblock it.
    assert.equal((await state()).saveError, undefined);
    const block = path.join(dir, `state.json.${child.pid}.tmp`);
    await pause(200);
    fs.mkdirSync(block);
    fire('UserPromptSubmit', { prompt: 'one more' });
    assert.equal(await until(async () => (await state()).saveError, 'saveError'), 'Could not save state.json');
    await until(() => w.document.getElementById('status-strip').textContent.includes('Not saving'), 'Not saving chip');
    fs.rmdirSync(block);
    fire('Stop');
    await until(async () => !(await state()).saveError, 'saveError clears');
    await until(() => !w.document.getElementById('status-strip').textContent.includes('Not saving'), 'chip clears');

    console.log('Stop failure tests passed: registered hook to card, reminder and session end keep it, every resume clears it, held approval released, Grok unaffected, Not saving appears and clears.');
  } finally {
    if (w) w.close();
    if (child && child.exitCode === null) { const gone = new Promise((r) => child.once('exit', r)); child.kill('SIGTERM'); await gone; }
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
