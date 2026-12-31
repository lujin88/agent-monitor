// Claude reset times: what the dashboard writes, and which reading is allowed to replace which.
process.env.TZ = 'Europe/Zurich';
const assert = require('assert/strict'), fs = require('fs'), http = require('http'), os = require('os'), path = require('path'), vm = require('vm');
const { spawn } = require('child_process');

function checkText() {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const take = (from, to) => { const a = html.indexOf(from); assert(a >= 0, 'missing ' + from); return html.slice(a, html.indexOf(to, a)); };
  const node = () => ({ style: {}, kids: [], text: '', classList: { set: new Set(), add(c) { this.set.add(c); }, toggle(c, on) { on ? this.set.add(c) : this.set.delete(c); } }, setAttribute() {}, append(...k) { this.kids.push(...k); }, appendChild(k) { this.kids.push(k); }, replaceChildren() { this.kids = []; }, set textContent(v) { this.text = v; } });
  const box = node(), at = Date.parse('2026-12-26T12:00:00Z') / 1000;
  let now = 0;
  class Clock extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }
  const c = { Date: Clock, offset: 0, $: () => box, el: (tag, cls, text) => Object.assign(node(), { cls, text: text ?? '' }), mark: node, textOr: s => s };
  vm.createContext(c);
  vm.runInContext('const ' + take('ago=ms=>', ',groups=') + ';' + take('function windowLabel(', '\nfunction renderUsage(') + take('\nfunction renderUsage(', '\nlet latest'), c);
  const text = n => typeof n === 'string' ? n : n.text + n.kids.map(text).join('');
  const claude = (iso, status = 'ok', fableAge = 0) => {
    now = Date.parse(iso);
    const data={ now, usageStatus: { claude: status }, usage: { claude: { updatedAt: now - 60000, windows: [['5 hours', 23, at], ['Weekly', 86, at + 86400], ['Weekly Fable', 0, null]].map(([label, usedPercent, resetsAt]) => ({ label, usedPercent, resetsAt, ...(label === 'Weekly Fable' && { updatedAt: now - fableAge }) })) } } };
    const rows = c.multiUsage(data,data.usage.claude,'claude','Claude').kids;
    assert.equal(rows.filter(row => row.cls === 'usage-limit').length, 3);
    const cells = rows.flatMap(row => row.cls === 'usage-limit' ? row.kids : [row]);
    return cells.map(k => k.cls === 'bar' ? (k.classList.set.has('old') ? 'dim' : 'bar') : text(k));
  };
  assert.deepEqual(claude('2026-12-26T10:17:00Z'), ['5h', 'bar', '23%', 'Weekly', 'bar', '86%', 'Resets in 1d 1h', 'Weekly Fable', 'bar', '0%'], 'every window; only one at 80% or more shows its reset');
  assert.deepEqual(claude('2026-12-26T12:03:00Z').slice(0, 7), ['5h', 'dim', '23%', 'Weekly', 'bar', '86%', 'Resets in 23h 57m'], 'only the passed window is out of date');
  // The full time stays in the tooltip; a passed reset near the limit says it is updating.
  now = (at + 180) * 1000;
  assert.equal(c.claudeReset(at, now, false), 'Reset 13:00 · updating');
  assert.equal(c.claudeReset(at, now, true), 'Reset 13:00', 'not "updating" while the reading fails');
  assert.equal(c.claudeReset(at + 86400, now, false), 'Resets in 23h 57m · Sun 13:00', 'clock time Claude gives, local zone, 24h');
  assert.deepEqual(claude('2026-12-26T10:17:00Z', 'ok', 3600000).filter(x => x === 'bar' || x === 'dim'), ['bar', 'bar', 'dim'], 'a row nobody refreshed is dimmed on its own');
  for(const src of ['claude','codex','antigravity','cursor','grok'])box.append(c.providerUsage({now,usage:{}},src,src,false));
  for (const item of box.kids) assert.equal(text(item).match(/unavailable/gi).length, 1, 'said once, under the bar; a second label runs into the bar');
  const failed = claude('2026-12-26T10:17:00Z', 'auth_required');
  assert.equal(failed.at(-1), 'Sign in to Claude Code'); assert.equal(failed.filter(x => x === 'dim').length, 3);
}

const STUB = `module.exports={createClaudePoller:({onUsage,onStatus})=>async()=>{
 if(process.env.STUB==='ok'){onUsage([{label:'5 hours',usedPercent:4,resetsAt:+process.env.NEXT},{label:'Weekly',usedPercent:2,resetsAt:+process.env.NEXT+500000}]);onStatus('ok')}else onStatus('auth_required')}};`;
async function withServer(mode, run, { resetIn = 18000, stored } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-monitor-reset-')), port = 21000 + Math.floor(Math.random() * 20000);
  for (const f of fs.readdirSync(__dirname)) if (/\.(js|html)$/.test(f) && !f.startsWith('test-')) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'claude-usage.js'), STUB); fs.writeFileSync(path.join(dir, 'token.txt'), 'test-key');
  if (stored) fs.writeFileSync(path.join(dir, 'usage.json'), JSON.stringify({ claude: stored }));
  const next = Math.round(Date.now() / 1000) + resetIn, off = {};
  for (const k of ['CHAT_WATCH', 'CODEX_WATCH', 'CODEX_USAGE', 'CURSOR_USAGE', 'GROK_WATCH', 'GROK_USAGE', 'MONITOR_NOTIFICATIONS']) off[k] = 'off';
  const child = spawn(process.execPath, [path.join(dir, 'server.js')], { env: { ...process.env, ...off, HOME: dir, PORT: String(port), CLAUDE_USAGE: 'on', STUB: mode, NEXT: String(next) }, stdio: 'ignore' });
  const call = (method, route, body) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: route, method, headers: { 'x-key': 'test-key', 'content-type': 'application/json' } }, res => { let raw = ''; res.on('data', x => raw += x); res.on('end', () => resolve(JSON.parse(raw || '{}'))); });
    req.on('error', reject); req.end(body && JSON.stringify(body));
  });
  try {
    for (let i = 0; ; i++) { try { await call('GET', '/state'); break; } catch (e) { if (i > 80) throw e; await new Promise(r => setTimeout(r, 50)); } }
    await call('POST', '/usage/claude/refresh', {});
    await run({ next, send: windows => call('POST', '/usage', { source: 'claude', windows }), claude: async () => (await call('GET', '/state')).usage.claude, rows: async () => (await call('GET', '/state')).usage.claude.windows.map(w => [w.label, w.usedPercent, w.resetsAt]) });
  } finally { child.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); }
}

(async () => {
  checkText();
  await Promise.all([
    withServer('ok', async ({ next, send, claude }) => {
      const before = await claude();
      assert.equal((await send([{ label: '5 hours', usedPercent: 97, resetsAt: next - 18000 }, { label: 'Weekly', usedPercent: 86, resetsAt: next - 100000 }])).ok, true);
      assert.deepEqual(await claude(), before, 'an idle session must not replace the account reading');
    }),
    withServer('login', async ({ next, send, claude, rows }) => {
      const week = { label: 'Weekly', usedPercent: 40, resetsAt: next + 500000 };
      await send([{ label: '5 hours', usedPercent: 10, resetsAt: next }, week]);
      const first = await claude(); assert.equal(first.windows.length, 2, 'without an account reading the status line is used');
      await send([{ label: '5 hours', usedPercent: 97, resetsAt: next - 18000 }, week]);
      assert.deepEqual(await claude(), first, 'an older reset is refused and a repeat is not fresh');
      await send([{ label: '5 hours', usedPercent: 1, resetsAt: next + 18000 }]);
      assert.deepEqual(await rows(), [['5 hours', 1, next + 18000], ['Weekly', 40, next + 500000]], 'a new window replaces only itself');
    }),
  ]);
  const cases = {
    'rollover: a new window beats a fresh account reading of the passed one': () => withServer('ok', async ({ next, send, rows }) => {
      await send([{ label: '5 hours', usedPercent: 99, resetsAt: next - 18000 }]);
      assert.deepEqual((await rows())[0], ['5 hours', 4, next], 'older than the passed window');
      await send([{ label: '5 hours', usedPercent: 1, resetsAt: next + 18000 }, { label: 'Weekly', usedPercent: 90, resetsAt: next + 900000 }]);
      assert.deepEqual(await rows(), [['5 hours', 1, next + 18000], ['Weekly', 2, next + 500000]], 'only the passed window may be replaced');
    }, { resetIn: -60 }),
    'old labels: one row per limit': () => {
      const soon = Math.round(Date.now() / 1000) + 9000, at = Date.now() - 60000;
      return withServer('login', async ({ send, rows }) => {
        const expected = [['5 hours', 20, soon], ['Weekly', 85, soon + 400000]];
        assert.deepEqual(await rows(), expected, 'saved rows');
        await send([{ label: '5 小时', usedPercent: 61, resetsAt: soon - 18000 }, { label: '每周', usedPercent: 12, resetsAt: soon - 200000 }]);
        assert.deepEqual(await rows(), expected, 'old client, older numbers');
        await send([{ label: '每周', usedPercent: 86, resetsAt: soon + 400000 }]);
        assert.deepEqual(await rows(), [expected[0], ['Weekly', 86, soon + 400000]], 'old client, newer numbers');
      }, { stored: { updatedAt: at, windows: [{ label: '5 小时', usedPercent: 20, resetsAt: soon }, { label: '每周', usedPercent: 12, resetsAt: soon - 200000 }, { label: 'Weekly', usedPercent: 85, resetsAt: soon + 400000 }] } });
    },
    'missing reset time: never moves back': () => withServer('login', async ({ next, send, claude, rows }) => {
      await send([{ label: 'Weekly', usedPercent: 85 }]);
      const first = await claude();
      await send([{ label: 'Weekly', usedPercent: 12 }]); await send([{ label: 'Weekly', usedPercent: 85 }]);
      await send([{ label: 'Weekly', usedPercent: 99, resetsAt: next - 90000 }]);
      assert.deepEqual(await claude(), first, 'lower, repeated or already passed');
      await send([{ label: 'Weekly', usedPercent: 86, resetsAt: next }]); await send([{ label: 'Weekly', usedPercent: 99 }]);
      assert.deepEqual(await rows(), [['Weekly', 86, next]], 'a known reset time is kept');
    }),
    'partial update: untouched rows keep their age': () => {
      const soon = Math.round(Date.now() / 1000) + 9000, at = Date.now() - 3600000;
      const w = (label, usedPercent) => ({ label, usedPercent, resetsAt: soon });
      return withServer('login', async ({ send, claude }) => {
        await send([w('5 hours', 21), w('Weekly', 85)]);
        const got = (await claude()).windows.map(x => x.updatedAt > at);
        assert.deepEqual(got, [true, true, false], 'same report confirms Weekly, says nothing about Fable');
      }, { stored: { updatedAt: at, windows: [w('5 hours', 20), w('Weekly', 85), w('Weekly Fable', 0)] } });
    },
  };
  const failed = (await Promise.all(Object.entries(cases).map(([name, run]) => run().then(() => null, e => name + '\n  ' + e.message.split('\n')[0])))).filter(Boolean);
  assert.equal(failed.length, 0, 'FAILED\n' + failed.join('\n'));
  console.log('Claude reset tests passed: every window, clock time, other day, passed reset, failed reading, idle sessions refused, fallback moves forward only, rollover, old labels, missing reset times, row ages.');
})().catch(e => { console.error(e); process.exitCode = 1; });
