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
  const c = { Date: Clock, offset: 0, $: () => box, el: (tag, cls, text) => Object.assign(node(), { cls, text: text ?? '' }), mark: node, english: s => s };
  vm.createContext(c);
  vm.runInContext('const ' + take('ago=ms=>', ',groups=') + ';' + take('function windowLabel(', '\nfunction renderUsage(') + take('\nfunction renderUsage(', '\nlet latest'), c);
  const text = n => typeof n === 'string' ? n : n.text + n.kids.map(text).join('');
  const claude = (iso, status = 'ok') => {
    now = Date.parse(iso);
    c.renderUsage({ now, usageStatus: { claude: status }, usage: { claude: { updatedAt: now - 60000, windows: [['5 hours', 23, at], ['Weekly', 86, at + 86400], ['Weekly Fable', 0, null]].map(([label, usedPercent, resetsAt]) => ({ label, usedPercent, resetsAt })) } } });
    const cells = box.kids[1].kids[1].kids;
    return cells.map(k => k.cls === 'bar' ? (k.classList.set.has('old') ? 'dim' : 'bar') : text(k));
  };
  assert.deepEqual(claude('2026-12-26T10:17:00Z'), ['5 hours', 'bar', '23%', 'Resets 13:00 · 1h 43m', 'Weekly', 'bar', '86%', 'Resets Sun 13:00 · 1d 1h', 'Weekly Fable', 'bar', '0%', 'No reset time'], 'every window, with the clock time Claude gives, local zone, 24h');
  assert.deepEqual(claude('2026-12-26T12:03:00Z').slice(0, 8), ['5 hours', 'dim', '23%', 'Reset 13:00 · updating', 'Weekly', 'bar', '86%', 'Resets Sun 13:00 · 23h 57m'], 'only the passed window is out of date');
  const failed = claude('2026-12-26T10:17:00Z', 'auth_required');
  assert.equal(failed.at(-1), 'Sign in to Claude Code'); assert.equal(failed.filter(x => x === 'dim').length, 3);
}

const STUB = `module.exports={createClaudePoller:({onUsage,onStatus})=>async()=>{
 if(process.env.STUB==='ok'){onUsage([{label:'5 hours',usedPercent:4,resetsAt:+process.env.NEXT},{label:'Weekly',usedPercent:2,resetsAt:+process.env.NEXT+500000}]);onStatus('ok')}else onStatus('auth_required')}};`;
async function withServer(mode, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-monitor-reset-')), port = 21000 + Math.floor(Math.random() * 20000);
  for (const f of fs.readdirSync(__dirname)) if (/\.(js|html)$/.test(f) && !f.startsWith('test-')) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'claude-usage.js'), STUB); fs.writeFileSync(path.join(dir, 'token.txt'), 'test-key');
  const next = Math.round(Date.now() / 1000) + 18000, off = {};
  for (const k of ['CHAT_WATCH', 'CODEX_WATCH', 'CODEX_USAGE', 'CURSOR_USAGE', 'GROK_WATCH', 'GROK_USAGE', 'MONITOR_NOTIFICATIONS']) off[k] = 'off';
  const child = spawn(process.execPath, [path.join(dir, 'server.js')], { env: { ...process.env, ...off, HOME: dir, PORT: String(port), CLAUDE_USAGE: 'on', STUB: mode, NEXT: String(next) }, stdio: 'ignore' });
  const call = (method, route, body) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: route, method, headers: { 'x-key': 'test-key', 'content-type': 'application/json' } }, res => { let raw = ''; res.on('data', x => raw += x); res.on('end', () => resolve(JSON.parse(raw || '{}'))); });
    req.on('error', reject); req.end(body && JSON.stringify(body));
  });
  try {
    for (let i = 0; ; i++) { try { await call('GET', '/state'); break; } catch (e) { if (i > 80) throw e; await new Promise(r => setTimeout(r, 50)); } }
    await call('POST', '/usage/claude/refresh', {});
    await run({ next, send: windows => call('POST', '/usage', { source: 'claude', windows }), claude: async () => (await call('GET', '/state')).usage.claude });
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
    withServer('login', async ({ next, send, claude }) => {
      const week = { label: 'Weekly', usedPercent: 40, resetsAt: next + 500000 };
      await send([{ label: '5 hours', usedPercent: 10, resetsAt: next }, week]);
      const first = await claude(); assert.equal(first.windows.length, 2, 'without an account reading the status line is used');
      await send([{ label: '5 hours', usedPercent: 97, resetsAt: next - 18000 }, week]);
      assert.deepEqual(await claude(), first, 'an older reset is refused and a repeat is not fresh');
      await send([{ label: '5 hours', usedPercent: 1, resetsAt: next + 18000 }]);
      assert.deepEqual((await claude()).windows, [{ label: '5 hours', usedPercent: 1, resetsAt: next + 18000 }, week], 'a new window replaces only itself');
    }),
  ]);
  console.log('Claude reset tests passed: every window, clock time, other day, passed reset, failed reading, idle sessions refused, fallback moves forward only.');
})().catch(e => { console.error(e); process.exitCode = 1; });
