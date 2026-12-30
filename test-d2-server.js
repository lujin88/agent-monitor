// The real server in a temporary folder, with a fake gh and fictional bills.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { spawn } = require('node:child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-monitor-d2-')), port = 21000 + Math.floor(Math.random() * 20000);
for (const f of fs.readdirSync(__dirname)) if (/\.(js|html)$/.test(f) && !f.startsWith('test-')) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
fs.writeFileSync(path.join(dir, 'token.txt'), 'test-key');
const bin = path.join(dir, 'bin'), ran = path.join(dir, 'gh-ran');
fs.mkdirSync(bin);
const answer = JSON.stringify({ data: { search: { issueCount: 1, nodes: [{ number: 7, title: 'Demo', url: 'https://github.com/example/demo/pull/7', repository: { name: 'demo' } }] } } });
fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho run >> '${ran}'\nsleep 1\necho '${answer}'\n`, { mode: 0o755 });
const off = {};
for (const k of ['CHAT_WATCH', 'CODEX_WATCH', 'CODEX_USAGE', 'CLAUDE_USAGE', 'CURSOR_USAGE', 'GROK_WATCH', 'GROK_USAGE', 'ANTIGRAVITY_USAGE', 'MONITOR_NOTIFICATIONS']) off[k] = 'off';
let child;
const start = () => { child = spawn(process.execPath, [path.join(dir, 'server.js')], { env: { ...process.env, ...off, HOME: dir, PATH: bin + ':/usr/bin:/bin', PORT: String(port) }, stdio: 'ignore' }); };
const call = (method, route, body, key = 'test-key') => new Promise((resolve, reject) => {
  const req = http.request({ hostname: '127.0.0.1', port, path: route, method, headers: { 'x-key': key, 'content-type': 'application/json' } }, res => { let raw = ''; res.on('data', x => raw += x); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw || '{}') })); });
  req.on('error', reject); req.end(body && JSON.stringify(body));
});
const ready = async () => { for (let i = 0; ; i++) { try { return await call('GET', '/state'); } catch (e) { if (i > 100) throw e; await new Promise(r => setTimeout(r, 50)); } } };
const stop = () => new Promise(done => { child.once('exit', done); child.kill('SIGTERM'); });

(async () => {
  start(); await ready();
  assert(!fs.existsSync(ran), 'Starting up and /state never call gh');
  assert.equal((await call('GET', '/pull-requests', null, 'wrong')).status, 401, 'The list needs the access key');
  const slow = Promise.all([call('GET', '/pull-requests'), call('GET', '/pull-requests')]);
  const asked = Date.now();
  await call('GET', '/state');
  assert(Date.now() - asked < 800, '/state answers while gh is still running');
  const [a, b] = await slow;
  assert.deepEqual([a.body.status, a.body.total, a.body.items[0].number], ['ok', 1, 7]);
  assert.deepEqual(a.body, b.body);
  assert.equal(fs.readFileSync(ran, 'utf8').trim().split('\n').length, 1, 'Two dashboards, one gh call');

  for (const [provider, currency, cents] of [['claude', 'CHF', 3450], ['codex', 'EUR', 1250], ['cursor', 'USD', 2099]])
    assert.equal((await call('POST', '/billing', { provider, subscription: { plan: 'Demo', currency, cents } })).status, 200);
  for (const [source, session] of [['claude', 'a'], ['claude', 'b'], ['codex', 'c']]) {
    await call('POST', '/event', { source, session, status: 'running', title: 'Demo' });
    await call('POST', '/event', { source, session, status: 'done' });
    await call('POST', '/event', { source, session, status: 'done' }); // A repeat is not a second task.
  }
  await stop(); start();
  const { body } = await ready();
  assert.deepEqual(Object.values(body.billing).map(s => [s.currency, s.cents]), [['CHF', 3450], ['EUR', 1250], ['USD', 2099]], 'Three currencies survive a restart');
  assert.deepEqual(body.history.week, { sources: { claude: 2, codex: 1 }, since: null }, 'Counts by agent survive a restart');
  assert.equal(body.history.days.at(-1).count, 3);
  console.log('D2 server checks passed: gh on demand and off the main path, three currencies saved, weekly counts by agent.');
})().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => { child?.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); });
