#!/usr/bin/env node
// Agent Monitor server — zero dependencies, needs Node 16+.
//  - hooks report status:            POST /event   (local only)
//  - hooks ask for an approval:      POST /ask     (local only, held open until you answer)
//  - hooks / statusline report usage: POST /usage (local only)
//  - Codex plan usage is polled from `codex app-server` every few minutes
//  - iPad reads / answers:           GET /state, POST /decide, POST /dismiss
// Everything except the page itself needs the access key in token.txt.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const PORT = Number(process.env.PORT) || 7777;
// Where the dashboard listens. Default: this Mac only (127.0.0.1, plus ::1 because macOS
// resolves localhost to IPv6 first). MONITOR_HOST=0.0.0.0 opens it to devices on the same
// network, for approving from an iPad at home. Hook endpoints stay loopback-only either way.
const LISTEN_HOST = process.env.MONITOR_HOST || '127.0.0.1';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const WAIT_SEC = Number(process.env.APPROVAL_WAIT_SEC) || 60; // how long an approval waits for the iPad
const RUNNING_STALE_MS = (Number(process.env.RUNNING_STALE_MIN) || 30) * 60e3;
const DONE_RETENTION_MS = (Number(process.env.DONE_RETENTION_HOURS) || 24 * 7) * 3600e3;
const DATA_FILE = path.join(__dirname, 'state.json');
const TOKEN_FILE = path.join(__dirname, 'token.txt');
const STATUSES = ['running', 'needs_action', 'done', 'unobserved'];
// How long a sent decision waits for the hook's receipt (kept below the Dashboard's 8 s request limit).
const ACK_WAIT_MS = Math.max(1, Math.min(7000, Number(process.env.APPROVAL_ACK_MS) || 4000));
const SHUTDOWN_MS = Math.max(1, Math.min(10000, Number(process.env.SHUTDOWN_TIMEOUT_MS) || 3000)); // hard limit for a graceful stop
const STATE_SAVE_MS = Math.max(10, Math.min(60000, Number(process.env.STATE_SAVE_MS) || 5000)); // coalesce disk writes, always flushed on shutdown
const CLAUDE_REFRESH_MIN_MS = 60 * 1000; // one Claude usage attempt per minute, scheduled or manual
let closing = false; // set once on SIGTERM/SIGINT

let TOKEN = '';
try { TOKEN = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch (_) {}
if (!TOKEN) {
  TOKEN = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(TOKEN_FILE, TOKEN, { mode: 0o600 });
}

// Durable JSON state. A damaged or wrongly shaped file is set aside (never silently
// overwritten by the next save), and writes go to a temp file that is renamed into place,
// one write per file at a time, so a crash or overlapping save cannot leave a torn file.
const isRecord = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
function loadJson(file, valid = isRecord) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { return undefined; }
  let data;
  try { data = JSON.parse(raw); } catch (_) {}
  if (valid(data)) return data;
  try { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); } catch (_) {}
  console.error(`Ignored unreadable ${path.basename(file)}; kept a copy next to it.`);
  return undefined;
}
// Null-prototype maps: keys come from clients ("constructor", "__proto__", ...).
function recordMap(x) {
  const out = Object.create(null);
  if (isRecord(x)) for (const [k, v] of Object.entries(x)) if (isRecord(v)) out[k] = v;
  return out;
}
// Remove temp files left behind by an earlier interrupted save (SIGKILL / power loss).
function cleanTempFiles(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (_) { return; }
  for (const name of names) {
    if (!/^(state|usage|reports|billing|history)\.json\.\d+\.tmp$/.test(name)) continue;
    try { fs.unlinkSync(path.join(dir, name)); } catch (_) {}
  }
}
cleanTempFiles(__dirname);

const writers = Object.create(null);
function writeJson(file, data) {
  // ok: result of the last completed write; idle: callbacks waiting for the queue to empty.
  const w = writers[file] || (writers[file] = { busy: false, next: null, ok: null, idle: [] });
  if (w.busy) { w.next = data; return; }
  w.busy = true;
  const tmp = `${file}.${process.pid}.tmp`;
  const next = () => {
    w.busy = false;
    if (w.next !== null) { const d = w.next; w.next = null; writeJson(file, d); }
    else for (const cb of w.idle.splice(0)) cb();
  };
  const failed = (err) => {
    // Only metadata, never payloads. Finish cleanup before reusing the temp path;
    // otherwise this unlink could delete a newer queued write.
    console.error(`Could not save ${path.basename(file)} (${err.code || 'I/O error'}).`);
    w.ok = false;
    fs.unlink(tmp, () => next());
  };
  fs.writeFile(tmp, data, { mode: 0o600 }, (err) => {
    if (err) return failed(err);
    fs.rename(tmp, file, (e) => { if (e) return failed(e); w.ok = true; next(); });
  });
}
// Names of the files whose latest write failed, for the dashboard's "Not saving" warning.
function saveError() {
  const failed = Object.keys(writers).filter((f) => writers[f].ok === false).map((f) => path.basename(f));
  return failed.length ? `Could not save ${failed.join(', ')}` : undefined;
}
// Resolves once every queued write has finished, with the names of files whose
// latest write failed. Uses the same queues, so the newest snapshot is the one on disk.
function drainWrites() {
  return Promise.all(Object.entries(writers).map(([file, w]) => new Promise((resolve) => {
    const done = () => resolve(w.ok === false ? path.basename(file) : null);
    if (w.busy) w.idle.push(done); else done();
  }))).then((failed) => failed.filter(Boolean));
}

let sessions = recordMap(loadJson(DATA_FILE));
for (const [k, s] of Object.entries(sessions)) {
  if (!STATUSES.includes(s.status)) { delete sessions[k]; continue; }
  s.id = k;
  if (typeof s.source !== 'string') s.source = k.split(':')[0];
}
for (const s of Object.values(sessions)) { if (s.approval) s.message = 'Dashboard restarted. Confirm this request in the agent app.'; delete s.approval; } // pending approvals don't survive a restart
for (const s of Object.values(sessions)) { // nor does a wait for a hook's receipt
  if (isRecord(s.delivery) && s.delivery.state === 'awaiting') {
    s.delivery = { ...s.delivery, state: 'unconfirmed' };
    s.message = 'Dashboard decision sent · the hook did not confirm receipt. Check the agent app.';
  }
}

const pending = Object.create(null); // approval id -> { res, id, timer, secret }
const receipts = Object.create(null); // approval id -> decision sent, awaiting the hook's receipt

// Plan usage (percent of the 5-hour / weekly limits), per source.
// Manual prices are independent of provider usage snapshots. Amounts are integer cents.
const BILLING_FILE = path.join(__dirname, 'billing.json');
const billingProviders = ['claude', 'antigravity', 'codex', 'cursor'];
function validPrice(p) {
  return isRecord(p) && typeof p.plan === 'string' && p.plan.trim().length > 0 && p.plan.length <= 48 &&
    Number.isSafeInteger(p.cents) && p.cents >= 0 && p.cents <= 99999999;
}
function validSubscription(s) {
  if (!validPrice(s) || !['USD','EUR','GBP','CAD','AUD','CHF','CNY'].includes(s.currency)) return false;
  if (s.renewal !== undefined) {
    if (typeof s.renewal !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s.renewal)) return false;
    const date = new Date(s.renewal);
    if (!Number.isFinite(+date) || date.toISOString().slice(0,10) !== s.renewal) return false;
  }
  return (s.next === undefined || (s.renewal && validPrice(s.next) &&
    Object.keys(s.next).every(k => ['plan','cents'].includes(k)))) &&
    Object.keys(s).every(k => ['plan','cents','currency','renewal','next'].includes(k));
}
// Grok Bot shares Cursor's subscription. Accept legacy files without charging
// twice or discarding unrelated plans. Preserve the old entry until Cursor is edited.
let { grok: legacyGrok, ...billing } = loadJson(BILLING_FILE, data => isRecord(data) && Object.entries(data).every(
  ([provider, sub]) => (provider === 'grok' || billingProviders.includes(provider)) && validSubscription(sub))) || {};

const USAGE_FILE = path.join(__dirname, 'usage.json');
const usage = recordMap(loadJson(USAGE_FILE));
// The Accessibility window observer depends on chats being visible on screen, so it is
// no longer a status source. It runs only when explicitly enabled with CHAT_WATCH=on.
const CHAT_WATCH_ON = process.env.CHAT_WATCH === 'on';
const chatTracking = { status: CHAT_WATCH_ON ? 'starting' : 'disabled', checkedAt: null, observedWindows: 0 };

// When each source last actually reported (hook, local log or notification estimate).
// Kept separately from tasks so dismissing a task never turns into "never reported".
const REPORTS_FILE = path.join(__dirname, 'reports.json');
let reports = { since: Date.now(), sources: Object.create(null) };
{ const r = loadJson(REPORTS_FILE, (x) => isRecord(x) && isRecord(x.sources)); if (r) reports = { ...r, sources: recordMap(r.sources) }; }
let reportsTimer = null;
function writeReports() { reportsTimer = null; writeJson(REPORTS_FILE, JSON.stringify(reports)); }
function noteReport(source, channel) {
  if (closing) return;
  const key = clip(source || 'unknown', 30) + (channel === 'hook' ? '' : ':' + channel);
  reports.sources[key] = { at: Date.now() };
  clearTimeout(reportsTimer);
  reportsTimer = setTimeout(writeReports, 500);
}

// Background timers are collected so a graceful shutdown can stop them all.
const background = [];
const every = (fn, ms) => background.push(setInterval(fn, ms));
const after = (fn, ms) => background.push(setTimeout(fn, ms));

// Hook configuration is checked, not assumed. Only a per-app state leaves this function;
// the settings files themselves (which may hold other secrets) are never sent anywhere.
function hookConfigStatus() {
  const mine = /(notify|approve)\.js/, folder = path.basename(__dirname);
  const check = (file) => {
    let data;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { return e.code === 'ENOENT' ? 'absent' : 'unreadable'; }
    const commands = [];
    (function walk(x) {
      if (Array.isArray(x)) x.forEach(walk);
      else if (x && typeof x === 'object') { if (typeof x.command === 'string') commands.push(x.command); Object.values(x).forEach(walk); }
    })(data && data.hooks);
    return commands.some((c) => mine.test(c) && c.includes(folder)) ? 'configured' : 'missing';
  };
  const home = os.homedir();
  return {
    checkedAt: Date.now(),
    claude: check(path.join(home, '.claude', 'settings.json')),
    codex: check(path.join(home, '.codex', 'hooks.json')),
    cursor: check(path.join(home, '.cursor', 'hooks.json')),
  };
}
let hookConfig = hookConfigStatus();
every(() => { hookConfig = hookConfigStatus(); }, 60 * 1000);

// Health of the separate macOS notification reader. Only whitelisted health fields are
// passed on; the file never contains notification titles or bodies, and anything else
// that might appear in it is dropped here.
const READER_FIELDS = ['status', 'checkedAt', 'mode', 'observedSinceLaunch', 'waitingSinceLaunch', 'completedSinceLaunch', 'ignoredSinceLaunch', 'lastNotificationAt', 'openErrno', 'openError', 'launchedBy'];
function notificationReaderStatus() {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(__dirname, 'notification-reader-status.json'), 'utf8'));
    const out = { present: true };
    for (const k of READER_FIELDS) {
      if (typeof r[k] === 'number' || typeof r[k] === 'boolean') out[k] = r[k];
      else if (typeof r[k] === 'string') out[k] = clip(r[k], 60);
    }
    return out;
  } catch (_) { return { present: false }; }
}
// macOS notifications (with sound) are opt-in, so a reinstalled LaunchAgent stays quiet.
const notificationStatus = {status:process.env.MONITOR_NOTIFICATIONS !== 'on' ? 'disabled' : 'not_attempted', delivery:'unverified'};
const grokActivity = { status: 'starting' };
const usageStatus = {}; // per source: 'ok' | 'missing' | 'nodata' | 'error' | 'timeout'

function usageWindows(windows) {
  return (Array.isArray(windows) ? windows : [])
    .filter(isRecord)
    .map((w) => {
      let r = Number(w.resetsAt);
      if (!isFinite(r) || r <= 0) r = null;
      else if (r > 1e12) r = Math.round(r / 1000); // tolerate milliseconds
      // A missing percentage is "no data", not 0 % used (Number(null) === 0).
      const used = typeof w.usedPercent === 'number' || (typeof w.usedPercent === 'string' && w.usedPercent.trim()) ? Number(w.usedPercent) : NaN;
      return { label: clip(w.label, 20), usedPercent: used, resetsAt: r };
    })
    .filter((w) => isFinite(w.usedPercent))
    .map((w) => ({ ...w, usedPercent: Math.max(0, Math.min(100, w.usedPercent)) }))
    .slice(0, 8);
}

function planLabel(plan) {
  return typeof plan === 'string' && /^[a-z][a-z0-9_ +.-]{0,39}$/i.test(plan) && !/^unknown$/i.test(plan);
}
function setUsage(source, windows, {plan, cycleEnd, cursorPlan, trialEnd} = {}) {
  const list = usageWindows(windows);
  if (!list.length || closing) return false;
  const rec = { windows: list, updatedAt: Date.now() };
  if (planLabel(plan)) rec.plan = plan;
  if (planLabel(cursorPlan)) rec.cursorPlan = cursorPlan;
  if (Number.isSafeInteger(trialEnd) && trialEnd > 0 && trialEnd < 1e11) rec.trialEnd = trialEnd;
  if (Number.isSafeInteger(cycleEnd) && cycleEnd > 0 && cycleEnd < 1e11) rec.cycleEnd = cycleEnd;
  usage[source] = rec;
  writeJson(USAGE_FILE, JSON.stringify(usage));
  return true;
}

// Claude Code's status line repeats the numbers from that session's last reply, even when the
// session has been idle since before a reset. So it is only a fallback: a window may only move
// forward, and while the account reading (claude-usage.js) is current it may only replace a
// window whose reset has passed since. Each row keeps its own age: a report about one limit
// says nothing about the others.
const CLAUDE_FRESH_MS = 15 * 60 * 1000;
const RESET_JITTER_SEC = 60;
const OLD_CLAUDE_LABELS = { '5 小时': '5 hours', '每周': 'Weekly' }; // older status line and saved data
let claudeAccountAt = 0; // last account reading by this process

function claudeWindowIsNewer(old, w, now) {
  if (!old) return true;
  if (w.resetsAt == null) return old.resetsAt == null && w.usedPercent > old.usedPercent;
  if (old.resetsAt == null) return w.resetsAt * 1000 > now;
  const ahead = w.resetsAt - old.resetsAt;
  return ahead > RESET_JITTER_SEC || (ahead >= -RESET_JITTER_SEC && w.usedPercent > old.usedPercent);
}
// Folds windows into rows, one per limit. Returns whether any row moved forward.
function addClaudeWindows(rows, windows, now, mayReplace = () => true) {
  let changed = false;
  const repeated = [];
  for (const raw of windows) {
    const w = { ...raw, label: OLD_CLAUDE_LABELS[raw.label] || raw.label };
    const i = rows.findIndex((x) => x.label === w.label), old = rows[i];
    if (!mayReplace(old, w)) continue;
    if (claudeWindowIsNewer(old, w, now)) {
      if (old) rows[i] = w; else rows.push(w);
      changed = true;
    } else if (old.usedPercent === w.usedPercent && old.resetsAt === w.resetsAt) repeated.push([old, w]);
  }
  // A report that moved one row forward is live, so the rows it repeats are confirmed too.
  if (changed) for (const [old, w] of repeated) old.updatedAt = w.updatedAt;
  return changed;
}
function addClaudeStatusline(windows) {
  const now = Date.now();
  const incoming = usageWindows(windows).map((w) => ({ ...w, updatedAt: now }));
  if (!incoming.length || closing) return false;
  const rec = usage.claude;
  const rows = (rec?.windows || []).map((w) => ({ ...w, updatedAt: w.updatedAt ?? rec.updatedAt }));
  const accountCurrent = usageStatus.claude === 'ok' && now - claudeAccountAt < CLAUDE_FRESH_MS;
  const rolledOver = (old, w) => !!old?.resetsAt && old.resetsAt * 1000 <= now && w.resetsAt * 1000 > now;
  // Nothing new: keep the record as it is, so a repeated reading is not shown as fresh.
  if (!addClaudeWindows(rows, incoming, now, accountCurrent ? rolledOver : undefined)) return true;
  usage.claude = { ...(accountCurrent && rec?.plan ? {plan: rec.plan} : {}), windows: rows.slice(0, 8), updatedAt: now };
  writeJson(USAGE_FILE, JSON.stringify(usage));
  return true;
}
// Saved data can hold the old labels, or the same limit under both.
if (usage.claude) {
  const rows = [], saved = usage.claude.windows;
  addClaudeWindows(rows, (Array.isArray(saved) ? saved : []).filter(isRecord), Date.now());
  usage.claude = { ...usage.claude, windows: rows };
}

// Codex: ask the local app-server for the account's rate-limit windows.
// The desktop app bundles Codex without necessarily adding it to the shell PATH.
// Prefer an explicit override, then the bundled macOS binary, and finally PATH.
const BUNDLED_CODEX_BIN = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const CODEX_BIN = process.env.CODEX_BIN || (fs.existsSync(BUNDLED_CODEX_BIN) ? BUNDLED_CODEX_BIN : 'codex');
const CODEX_POLL_MS = 5 * 60 * 1000;
let codexBusy = false;
let stopCodex = null; // ends the running app-server poll (used on shutdown)

// Calendar days belong to the monitor Mac, including when a paired device is abroad.
const HISTORY_FILE = path.join(__dirname, 'history.json');
const history = recordMap(loadJson(HISTORY_FILE, data => isRecord(data) &&
  Object.values(data).every(day => isRecord(day) && Number.isSafeInteger(day.completed) && day.completed >= 0)));
function dayKey(now, offset = 0) {
  const d = new Date(now);
  d.setDate(d.getDate() + offset);
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
}
function recordHistory(now, completed = false, source = '') {
  const key = dayKey(now), cutoff = dayKey(now, -13);
  for (const date of Object.keys(history)) if (date < cutoff) delete history[date];
  const day = history[key] ??= { completed: 0 };
  if (completed) {
    day.completed++;
    // Per-agent counts start with this version. Older days keep only their total.
    if (source) {
      // No prototype: an agent may report any name, including __proto__.
      day.sources = Object.assign(Object.create(null), isRecord(day.sources) ? day.sources : null);
      day.sources[source] = (Number.isSafeInteger(day.sources[source]) ? day.sources[source] : 0) + 1;
    }
  }
  else {
    // Save a coherent reading, never fill missing accounts from a different day.
    const snapshot = {};
    for (const [src, rec] of Object.entries(currentUsage(now))) {
      if (usageStatus[src] && usageStatus[src] !== 'ok') continue;
      const windows = rec.windows?.filter(w => now - (w.updatedAt ?? rec.updatedAt) <= 900000 &&
        (!w.resetsAt || w.resetsAt * 1000 > now));
      if (windows?.length && now - rec.updatedAt <= 900000)
        snapshot[src] = {updatedAt: rec.updatedAt, windows};
    }
    if (Object.keys(snapshot).length) day.snapshot = {now, usage: snapshot};
  }
  writeJson(HISTORY_FILE, JSON.stringify(history));
}
// Completed tasks by agent, Monday to today. `since` is set when earlier tasks this week were
// recorded without an agent, so the dashboard can say what the split covers.
function weekByAgent(now) {
  const sources = Object.create(null), today = (new Date(now).getDay() + 6) % 7;
  let first = null, missing = false;
  for (let i = -today; i <= 0; i++) {
    const date = dayKey(now, i), day = history[date];
    if (!day) continue;
    let counted = 0;
    for (const [src, n] of Object.entries(isRecord(day.sources) ? day.sources : {})) {
      if (!Number.isSafeInteger(n) || n <= 0) continue;
      sources[src] = (sources[src] || 0) + n;
      counted += n;
    }
    if (counted) first ??= date;
    if (day.completed > counted) missing = true;
  }
  return { sources, since: missing ? first : null };
}
function dashboardHistory(now) {
  const days = Array.from({length: 8}, (_, i) => {
    const date = dayKey(now, i - 7);
    return {date, count: history[date]?.completed ?? null};
  });
  const monday = -((new Date(now).getDay() + 6) % 7), week = weekByAgent(now);
  for (let i = 1; i <= 7; i++) {
    const date = dayKey(now, monday - i);
    if (history[date]?.snapshot) return {days, week, lastWeek: {date, ...history[date].snapshot}};
  }
  return {days, week, lastWeek: null};
}

// Read just quota buckets from the CLI. Never store the command response or account data.
function antigravityWindows(result, now) {
  const groups = result?.command?.data?.groups;
  if (result?.status !== 'SUCCESS' || result.command?.name !== 'usage' || !Array.isArray(groups)) return [];
  const rows = [];
  for (const group of groups) {
    if (typeof group?.name !== 'string' || !Array.isArray(group.buckets)) continue;
    const name = group.name.replace(/ models$/i, '').replace('Claude and GPT', 'Claude/GPT').trim();
    if (!name) continue;
    for (const b of group.buckets) {
      const left = b?.remaining_fraction;
      if (!Number.isFinite(left) || left < 0 || left > 1 || !b.window || typeof b.window !== 'string') continue;
      const reset = b.reset_time ? Date.parse(b.reset_time) : null;
      if (reset !== null && (!Number.isFinite(reset) || reset <= now)) continue;
      const label = name.slice(0,32) + ' · ' + (b.window === 'weekly' ? 'Weekly' : b.window.slice(0,12));
      rows.push({label, usedPercent:(1-left)*100, resetsAt:reset ? Math.ceil(reset/1000) : null});
    }
  }
  return rows.slice(0,8);
}

let agyChild = null, agyReading = null;
function pollAntigravity() {
  if (closing || agyChild || process.env.ANTIGRAVITY_USAGE === 'off') return;
  if (!process.env.AGY_BIN && !fs.existsSync(path.join(os.homedir(), '.gemini', 'antigravity-cli'))) return;
  const bin = process.env.AGY_BIN || (fs.existsSync('/opt/homebrew/bin/agy') ? '/opt/homebrew/bin/agy' : 'agy');
  agyChild = execFile(bin, ['usage','--json'], {timeout:15000, maxBuffer:256*1024}, (error, stdout) => {
    agyChild = null;
    agyReading = null;
    if (closing || error) return;
    try {
      const updatedAt = Date.now(), windows = antigravityWindows(JSON.parse(stdout), updatedAt);
      if (windows.length) agyReading = {windows, updatedAt};
    } catch (_) { /* Missing or malformed quota is unavailable, never zero. */ }
  });
}

function currentUsage(now) {
  if (!agyReading || now - agyReading.updatedAt > 15*60*1000) return usage;
  const windows = agyReading.windows.filter(w => !w.resetsAt || w.resetsAt*1000 > now);
  return windows.length ? {...usage, antigravity:{...agyReading, windows}} : usage;
}

function codexWindows(r) {
  const out = [];
  if (!r || typeof r !== 'object') return out;
  for (const k of ['primary', 'secondary']) {
    const w = r[k];
    if (!w) continue;
    const pct = w.usedPercent ?? w.used_percent;
    let mins = w.windowDurationMins ?? w.window_minutes ?? (w.limit_window_seconds ? w.limit_window_seconds / 60 : null);
    mins = mins == null ? null : Number(mins);
    const label = mins == null ? k : Math.abs(mins - 300) < 30 ? '5 小时' : Math.abs(mins - 10080) < 60 ? '每周' : Math.round(mins / 60) + ' 小时';
    out.push({ label, usedPercent: pct, resetsAt: w.resetsAt ?? w.resets_at ?? w.reset_at });
  }
  return out;
}

function pollCodex() {
  if (codexBusy || closing || process.env.CODEX_USAGE === 'off') return;
  codexBusy = true;
  let child = null, buf = '', done = false, step = 0;
  const finish = (status) => {
    if (done) return;
    done = true; clearTimeout(timer); codexBusy = false; stopCodex = null;
    try { child && child.kill(); } catch (_) {}
    if (status) usageStatus.codex = status;
  };
  const timer = setTimeout(() => finish('timeout'), 15000);
  stopCodex = () => finish(null);
  try { child = spawn(CODEX_BIN, ['app-server', '--listen', 'stdio://'], { stdio: ['pipe', 'pipe', 'ignore'] }); }
  catch (_) { return finish('missing'); }
  child.on('error', () => finish('missing'));
  child.on('exit', () => finish(step < 2 ? 'error' : null));
  // An app-server that exits early makes stdin emit EPIPE asynchronously; unhandled, that
  // 'error' event would terminate the whole monitor.
  child.stdin.on('error', () => {});
  const write = (o) => { try { child.stdin.write(JSON.stringify(o) + '\n'); } catch (_) {} };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    if (done) return;
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch (_) { continue; }
      if (!isRecord(m)) continue;
      if (m.id === 0 && step === 0) {
        step = 1;
        write({ method: 'initialized' });
        write({ method: 'account/rateLimits/read', id: 1 });
      } else if (m.id === 1) {
        step = 2;
        if (m.error) return finish('error');
        const r = m.result && (m.result.rateLimits || m.result);
        if (setUsage('codex', codexWindows(r), {plan: r?.planType})) finish('ok'); else finish('nodata');
      }
    }
    if (buf.length > 1024 * 1024) finish('error'); // unterminated output; don't grow without bound
  });
  write({ method: 'initialize', id: 0, params: { clientInfo: { name: 'agent-monitor', title: 'Agent Monitor', version: '1.0' } } });
}

let saveTimer = null, stateDirty = false;
function writeState() {
  clearTimeout(saveTimer); saveTimer = null; stateDirty = false;
  // Approvals never survive a restart, so the requested command (which can contain
  // secrets) is not written to disk; the marker is kept for the restart message.
  writeJson(DATA_FILE, JSON.stringify(sessions,
    (k, v) => k === 'approval' && isRecord(v) ? { aid: v.aid, tool: v.tool, expiresAt: v.expiresAt } : v));
}
function save() {
  stateDirty = true;
  // Coalesce bursts: write at most once per STATE_SAVE_MS, and always flush on shutdown.
  if (closing || saveTimer) return;
  saveTimer = setTimeout(writeState, STATE_SAVE_MS);
}

function clip(s, n = 160) {
  s = String(s || '').replace(/[ \t]+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// Resolves to a plain object, or to an { error } marker for an oversized, malformed or
// non-object body (null, arrays, strings...). An empty body is an empty object.
const MAX_BODY = 1e6;
function readJson(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { resolve({ error: 413 }); req.pause(); return; }
      chunks.push(c);
    });
    // Decode once at the end so multi-byte characters split across chunks stay intact.
    req.on('end', () => {
      if (size > MAX_BODY) return;
      const text = Buffer.concat(chunks).toString('utf8');
      let body;
      try { body = text.trim() ? JSON.parse(text) : {}; } catch (_) { return resolve({ error: 400 }); }
      resolve(isRecord(body) ? { body } : { error: 400 });
    });
    req.on('error', () => resolve({ error: 400 }));
    req.on('close', () => resolve({ error: 400 })); // no-op if already resolved
  });
}

function sendBodyError(res, code) {
  // Oversized bodies are not drained; close the connection after answering.
  if (code === 413) res.setHeader('Connection', 'close');
  send(res, code, { ok: false, error: code === 413 ? 'body too large' : 'invalid JSON object' });
}

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

// A local proxy (for example tailscale serve) connects from 127.0.0.1 on behalf of another
// device, so a request that says it was forwarded never counts as this Mac.
function isLoopback(req) {
  const a = req.socket.remoteAddress;
  if (!(a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1')) return false;
  return !Object.keys(req.headers).some((h) => h === 'x-forwarded-for' || h === 'forwarded' || h === 'x-real-ip' || h.startsWith('tailscale-'));
}

// DNS rebinding: a web page on a domain that resolves to this Mac must not be served.
// Only IP literals, localhost and *.local names are accepted.
function hostAllowed(req) {
  const raw = String(req.headers.host || '');
  const name = raw.startsWith('[') ? raw.slice(1, raw.indexOf(']')) : raw.replace(/:\d+$/, '');
  if (!name) return false;
  if (name === 'localhost' || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.local$/i.test(name)) return true;
  return net.isIP(name) !== 0;
}

// Addresses another device on the same network can use (for the QR code on this Mac).
function lanAddresses() {
  if (LOOPBACK_HOSTS.has(LISTEN_HOST)) return [];
  return Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
    (list || []).filter((i) => i.family === 'IPv4' && !i.internal && (LISTEN_HOST === '0.0.0.0' || LISTEN_HOST === i.address))
      .map((i) => ({ name, address: i.address })));
}

function keyOk(given) {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Review is a daily display window, not deletion or an approval decision.
// Calendar arithmetic keeps 06:00 in Mac local time across daylight-saving changes.
function reviewWindow(now = Date.now()) {
  const start = new Date(now);
  start.setHours(6, 0, 0, 0);
  if (start.getTime() > now) start.setDate(start.getDate() - 1);
  const next = new Date(start);
  next.setDate(next.getDate() + 1);
  return { start: start.getTime(), nextReset: next.getTime(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
}

function prune() {
  const now = Date.now();
  let changed = false;
  for (const [id, s] of Object.entries(sessions)) {
    const age = now - s.updatedAt;
    // "Status unknown" records expire like completed ones; otherwise they pile up forever.
    // A record still holding a live approval request is never removed here.
    if ((s.status === 'done' || (s.status === 'unobserved' && !requestsFor(id).length)) && age > DONE_RETENTION_MS) {
      delete sessions[id];
      changed = true;
    } else if (s.status === 'needs_action' && !requestsFor(id).length && Number.isFinite(s.updatedAt) &&
        s.updatedAt < reviewWindow(now).start) {
      // A "waiting for you" card with no live request (Dashboard wait ended, or a Grok/Cursor
      // reminder) is cleared at the daily 06:00 reset. It was answered in the agent app or
      // abandoned; the Monitor never hears which. It becomes "status unknown" and then
      // expires with the done-task retention. A live approval request is never touched.
      s.status = 'unobserved';
      s.message = 'Not answered here before the 6:00 AM reset · status unknown';
      delete s.approval;
      delete s.errorType;
      changed = true;
    } else if (s.status === 'running' && s.stateSource !== 'chat-observer' && age > RUNNING_STALE_MS) {
      s.status = 'unobserved';
      s.message = 'No recent activity · status unknown';
      delete s.completionReason;
      changed = true;
    }
  }
  if (changed) save();
}

// Answer a held /ask request. decision: allow | deny | none (= let the Mac prompt handle it)
function resolvePending(aid, decision) {
  const p = pending[aid];
  if (!p) return null;
  clearTimeout(p.timer);
  delete pending[aid];
  p.delivered = false; // the hook may already have gone away (timed out or killed)
  if (!p.res.writableEnded && !p.res.destroyed && p.res.socket && !p.res.socket.destroyed) {
    // An approve/deny carries this request's private receipt secret, only ever sent to
    // the hook connection that asked. "none" needs no receipt: the hook prints nothing.
    const reply = p.secret && decision !== 'none' ? { decision, aid, receipt: p.secret } : { decision };
    try {
      p.res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      p.res.end(JSON.stringify(reply));
      p.delivered = true;
    } catch (_) {}
  }
  return p;
}

function requestsFor(id) { return Object.values(pending).filter(p => p.id === id); }
function publicSessions(window = reviewWindow()) {
  const start = window?.start;
  return Object.values(sessions).flatMap(s => {
    const queue = requestsFor(s.id);
    if (queue.length) {
      return queue.map(p => ({ ...s, id: s.id + ':approval:' + p.approval.aid,
        parentSessionId: s.id, approval: p.approval, message: p.description, updatedAt: p.createdAt }));
    }
    if (s.status === 'done' && Number.isFinite(start) && !(Number(s.updatedAt) >= start)) return [];
    return [s];
  });
}
function notifyAttention(source, approval = false) {
  if (process.platform !== 'darwin' || process.env.MONITOR_NOTIFICATIONS !== 'on') return;
  const name = {codex:'Codex',claude:'Claude',cursor:'Cursor',grok:'Grok',doctor:'Notification test'}[source] || 'Agent';
  notificationStatus.status = 'sending';
  notificationStatus.lastAttemptAt = Date.now();
  // Fixed AppleScript, arguments as data. Never expose commands or access keys in notifications.
  execFile('/usr/bin/osascript', ['-e', 'on run argv\ndisplay notification (item 1 of argv) with title "Agent Monitor" subtitle (item 2 of argv) sound name "Glass"\nend run',
    approval ? `Review the request in your Dashboard within ${WAIT_SEC} seconds.` : 'Open your Dashboard to see what needs your attention.', name + (approval ? ' needs approval' : ' needs your attention')],
    {timeout:3000}, error => {notificationStatus.status = error ? 'error' : 'submitted';});
}
// Returns false when nothing was delivered, otherwise how the decision was delivered:
//   'released'    "none" reached the hook; the agent app's own prompt takes over
//   'awaiting'    approve/deny written to a hook that will confirm receipt (see settleReceipt)
//   'unsupported' approve/deny written to a legacy hook that cannot confirm receipt
// Writing to the socket alone never counts as confirmed, and nothing here can prove
// that the agent actually ran the tool.
const RECEIPT_MESSAGES = {
  awaiting: 'Dashboard decision sent · waiting for the hook to confirm receipt.',
  unconfirmed: 'Dashboard decision sent · the hook did not confirm receipt. Check the agent app.',
  unsupported: 'Dashboard decision sent · this hook cannot confirm receipt. Check the agent app.',
};
function decide(aid, decision) {
  if (typeof aid !== 'string' || !pending[aid]) return false;
  // A request past its deadline is released to the agent app, never approved late
  // (timers can fire late after the Mac sleeps or the event loop is busy).
  const expired = decision !== 'none' && Date.now() >= pending[aid].approval.expiresAt;
  const p = resolvePending(aid, expired ? 'none' : decision);
  if (expired) decision = 'none';
  // An answer nobody received did not unblock the agent.
  else if (!p.delivered) decision = 'none';
  const delivery = decision === 'none' ? 'released' : p.secret ? 'awaiting' : 'unsupported';
  if (delivery === 'awaiting') {
    receipts[aid] = { secret: p.secret, id: p.id, decision, expiresAt: Date.now() + ACK_WAIT_MS, waiters: [], timer: setTimeout(() => settleReceipt(aid, false), ACK_WAIT_MS) };
  }
  const s = sessions[p.id];
  if (s) {
    const next = requestsFor(p.id)[0];
    delete s.delivery;
    if (next) { s.approval = next.approval; s.status = 'needs_action'; s.message = next.description; }
    else if (decision === 'none') {
      delete s.approval;
      s.status = 'needs_action';
      s.message = 'Dashboard approval ended. Confirm this request in the agent app.';
    } else {
      // Sent but not confirmed: the outcome is unknown until the hook's receipt arrives.
      delete s.approval;
      s.status = 'unobserved';
      s.message = RECEIPT_MESSAGES[delivery];
      s.delivery = { aid, decision, state: delivery };
    }
    s.updatedAt = Date.now();
    save();
  }
  // Only report success to the Dashboard when the decision really reached the waiting hook.
  return !expired && p.delivered ? delivery : false;
}

// Ends the wait for a hook's receipt exactly once: confirmed by a matching /ack, or
// unconfirmed when the wait runs out. A newer event (which replaces the record and its
// delivery marker) or another queued request is never overwritten by a late receipt.
function settleReceipt(aid, confirmed) {
  const r = receipts[aid];
  if (!r) return false;
  clearTimeout(r.timer);
  delete receipts[aid];
  const s = sessions[r.id];
  if (s && isRecord(s.delivery) && s.delivery.aid === aid && s.delivery.state === 'awaiting' && !requestsFor(r.id).length) {
    s.delivery = { ...s.delivery, state: confirmed ? 'confirmed' : 'unconfirmed' };
    if (confirmed) { s.status = 'running'; s.message = ''; }
    else s.message = RECEIPT_MESSAGES.unconfirmed;
    s.updatedAt = Date.now();
    save();
  }
  for (const resolve of r.waiters) resolve(confirmed ? 'confirmed' : 'unconfirmed');
  return true;
}
function receiptOutcome(aid) {
  const r = receipts[aid];
  return r ? new Promise((resolve) => r.waiters.push(resolve)) : Promise.resolve('unconfirmed');
}
// 200 confirmed; 403 wrong secret or decision (the receipt stays open for the real hook);
// 410 unknown, already confirmed or expired.
function acknowledge(aid, secret, decision) {
  const r = typeof aid === 'string' ? receipts[aid] : undefined;
  if (!r) return 410;
  if (Date.now() >= r.expiresAt) { settleReceipt(aid, false); return 410; }
  const a = Buffer.from(typeof secret === 'string' ? secret : ''), b = Buffer.from(r.secret);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b) || decision !== r.decision) return 403;
  settleReceipt(aid, true);
  return 200;
}

function applyEvent(e) {
  const source = clip(e.source || 'unknown', 30);
  const session = clip(e.session || 'default', 100);
  const id = `${source}:${session}`;
  const prev = sessions[id];
  const now = Date.now();
  let status = e.status;

  // Parallel tools can finish while another tool is waiting for the user.
  // Activity is not an approval decision; keep every live request until answered or expired.
  if (requestsFor(id).length && (status === 'resume' || status === 'running')) return id;

  if (status === 'resume') {
    if (prev && ['needs_action', 'unobserved'].includes(prev.status)) status = 'running';
    else if (prev && prev.status === 'running') {
      prev.updatedAt = now;
      prev.message = '';
      save();
      return id;
    } else return id;
  }
  if (!STATUSES.includes(status)) return null;

  if (status === 'needs_action' && prev && prev.status === 'done' &&
      /waiting for your input/i.test(e.message || '')) return id;

  // Stopped by an error: neither the idle reminder about a minute later nor closing the
  // session means it recovered. Only new activity (running, resume, Stop) clears it.
  const stopped = prev && prev.status === 'needs_action' && prev.errorType;
  if (stopped && status === 'needs_action' && !e.errorType && /waiting for your input/i.test(e.message || '')) return id;
  if (stopped && status === 'done' && e.event === 'SessionEnd') return id;

  // The agent moved on (answered on the Mac, finished, ...): release any held approval.
  if (status === 'done' || e.errorType) for (const p of requestsFor(id)) resolvePending(p.approval.aid, 'none');

  const startsNewTask = status === 'running' && (!prev || prev.status === 'done');
  const rec = {
    id,
    source,
    project: clip(e.project || (prev && prev.project) || '', 60),
    title: e.title ? clip(e.title, 140) : (prev && prev.title) || '',
    message: ['needs_action','unobserved'].includes(status) ? clip(e.message || '', 200) : '',
    status,
    startedAt: startsNewTask ? now : (prev && prev.startedAt) || now,
    updatedAt: now,
  };
  if(e.progress) rec.progress=e.progress;
  else if(prev?.progress && !startsNewTask) rec.progress=prev.progress;
  for (const field of ['stateSource','taskKind','observationKey']) if(e[field] || prev?.[field]) rec[field] = clip(e[field] || prev[field], 80);
  if (status === 'needs_action' && e.errorType) rec.errorType = /^[a-z_]{1,40}$/.test(e.errorType) ? e.errorType : 'unknown';
  if (status === 'done') rec.completionReason = clip(e.reason || 'hook', 40);
  if (status === 'needs_action' && !rec.errorType && prev && prev.approval) rec.approval = prev.approval;
  sessions[id] = rec;
  if (status === 'done' && prev?.status !== 'done' && !['SessionEnd','Interrupt','StopFailure'].includes(e.event) &&
      rec.stateSource !== 'macos-notification') recordHistory(now, true, source);
  if (status === 'needs_action' && prev?.status !== 'needs_action') notifyAttention(source, false);
  save();
  return id;
}

// A failure while handling one request must never take down the monitor (and with it
// every held approval): answer 500 instead of leaving an unhandled rejection.
// server answers on 127.0.0.1; server6 on ::1 (see the listen calls at the end).
const server = http.createServer(onRequest), server6 = http.createServer(onRequest);
function onRequest(req, res) {
  handleRequest(req, res).catch(() => {
    if (!res.headersSent) { try { send(res, 500, { ok: false, error: 'internal error' }); } catch (_) {} }
    else res.destroy();
  });
}

async function handleRequest(req, res) {
  const u = new URL(req.url, 'http://localhost');
  const url = u.pathname;
  if (!hostAllowed(req)) return send(res, 421, { error: 'unknown host' });

  if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
    fs.readFile(path.join(__dirname, 'index.html'), (err, buf) => {
      if (err) { res.writeHead(500); return res.end('index.html missing'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(buf);
    });
    return;
  }

  if (req.method === 'GET' && url === '/vendor-qrcode.js') {
    fs.readFile(path.join(__dirname, 'vendor-qrcode.js'), (err, buf) => {
      if (err) { res.writeHead(404); return res.end('missing'); }
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(buf);
    });
    return;
  }

  if (req.method === 'GET' && url === '/favicon.png') {
    fs.readFile(path.join(__dirname, 'favicon.png'), (err, buf) => {
      if (err) { res.writeHead(404); return res.end('favicon missing'); }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
      res.end(buf);
    });
    return;
  }

  // Requests that change something take the key only from the x-key header: a key in a
  // URL ends up in browser history, logs and screenshots.
  const givenKey = req.headers['x-key'] || (req.method === 'GET' ? u.searchParams.get('key') : null);
  if (!keyOk(givenKey)) return send(res, 401, { error: 'unauthorized' });

  if (req.method === 'GET' && url === '/orca-memory') {
    return send(res, 200, await require('./orca-memory').read());
  }

  if (req.method === 'GET' && url === '/pull-requests') {
    return send(res, 200, await require('./github-prs').read());
  }

  if (req.method === 'GET' && url === '/state') {
    if (!closing) prune();
    const now = Date.now();
    const window = reviewWindow(now);
    return send(res, 200, { now, waitSec: WAIT_SEC, local: isLoopback(req), sessions: publicSessions(window), billing, history: dashboardHistory(now), usage: currentUsage(now), usageStatus, chatTracking, notificationStatus,
      reports, hookConfig, notificationReader: notificationReaderStatus(), grokActivity, reviewWindow: window, saveError: saveError() });
  }

  // For the "Open on iPad" QR code, built on this Mac's own page. The key is never sent:
  // the page already has it. Only this Mac may ask.
  if (req.method === 'GET' && url === '/lan-addresses') {
    if (!isLoopback(req)) return send(res, 403, { error: 'local only' });
    return send(res, 200, { port: PORT, localOnly: LOOPBACK_HOSTS.has(LISTEN_HOST), addresses: lanAddresses() });
  }

  // Shutting down: no new mutations. Held approvals have already been released.
  if (closing && req.method === 'POST') {
    res.setHeader('Connection', 'close');
    return send(res, 503, { ok: false, error: 'shutting down' });
  }

  if (req.method === 'POST' && url === '/usage/claude/refresh') {
    if (process.env.CLAUDE_USAGE === 'off') return send(res, 409, { ok: false, status: 'disabled', error: 'Claude usage is turned off' });
    const r = await refreshClaude();
    if (r.status === 'too_soon') {
      const retryAfterSec = Math.ceil(r.retryAfterMs / 1000);
      res.setHeader('Retry-After', String(retryAfterSec));
      return send(res, 429, { ok: false, status: 'too_soon', retryAfterSec, lastAttemptAt: r.lastAttemptAt });
    }
    // The result of this attempt (possibly shared with concurrent callers), never an older one.
    return send(res, 200, { ok: r.status === 'ok', status: r.status, attemptedAt: r.attemptedAt });
  }

  if (req.method === 'POST' && url === '/chat-tracking/setup') {
    if (!isLoopback(req)) return send(res, 403, {error:'Enable chat tracking from this Dashboard on your Mac.'});
    const app = path.join(__dirname, 'ChatObserver.app');
    if (!fs.existsSync(app)) return send(res, 503, {error:'Chat observer is not installed.'});
    execFile('/usr/bin/open', [app, '--args', '--request-access'], {timeout:5000}, error => {
      send(res, error ? 500 : 200, {ok:!error});
    });
    return;
  }

  if (req.method === 'POST' && (url === '/event' || url === '/ask' || url === '/usage' || url === '/ack')) {
    if (!isLoopback(req)) return send(res, 403, { error: 'local only' });
    const { body: e, error } = await readJson(req);
    if (error) return sendBodyError(res, error);
    if (closing) return send(res, 503, { ok: false, error: 'shutting down' }); // began while reading

    // The hook confirms it received a decision and flushed it to the agent. This is
    // receipt only: it does not prove that the agent ran the tool.
    if (url === '/ack') {
      const code = acknowledge(e.aid, e.receipt, e.decision);
      return send(res, code, code === 200 ? { ok: true } : { ok: false, error: code === 403 ? 'receipt mismatch' : 'unknown or expired receipt' });
    }

    if (url === '/usage') {
      const source = e.source == null || e.source === '' ? 'claude' : e.source;
      if (typeof source !== 'string' || !/^[a-z0-9_-]{1,30}$/i.test(source)) return send(res, 400, { ok: false, error: 'bad source' });
      return (source === 'claude' ? addClaudeStatusline(e.windows) : setUsage(source, e.windows)) ? send(res, 200, { ok: true }) : send(res, 400, { ok: false });
    }

    if (url === '/event') {
      delete e.progress;
      const id = applyEvent(e);
      if (id) noteReport(e.source, e.stateSource === 'macos-notification' ? 'notification' : e.reason === 'watcher' ? 'log' : 'hook');
      return id ? send(res, 200, { ok: true, id }) : send(res, 400, { ok: false, error: 'bad status' });
    }

    // /ask: hold the request open until the iPad answers, the wait runs out, or the agent goes away.
    // The Dashboard must show exactly what would be approved: no coerced "[object Object]".
    for (const k of ['command', 'tool', 'description']) {
      if (e[k] !== undefined && e[k] !== null && typeof e[k] !== 'string') return send(res, 400, { ok: false, error: 'bad ' + k });
    }
    const source = clip(e.source || 'unknown', 30);
    const session = clip(e.session || 'default', 100);
    const id = `${source}:${session}`;
    const prev = sessions[id];
    const now = Date.now();
    const aid = crypto.randomBytes(8).toString('hex');
    noteReport(source, 'hook');
    sessions[id] = {
      id, source,
      project: clip(e.project || (prev && prev.project) || '', 60),
      title: (prev && prev.title) || '',
      message: clip(e.description || '', 200),
      status: 'needs_action',
      startedAt: (prev && prev.startedAt) || now,
      updatedAt: now,
      approval: { aid, tool: clip(e.tool || '', 100), command: String(e.command || ''), expiresAt: now + WAIT_SEC * 1000 },
    };
    const timer = setTimeout(() => decide(aid, 'none'), WAIT_SEC * 1000);
    // Hooks that can confirm receipt say so with ack: 1. The secret binds that receipt to
    // this request; it lives only here (never in /state, state.json or logs).
    const secret = e.ack === 1 ? crypto.randomBytes(16).toString('hex') : null;
    pending[aid] = { res, id, timer, secret, approval: sessions[id].approval, description: sessions[id].message, createdAt: now };
    res.on('close', () => { if (pending[aid]) decide(aid, 'none'); });
    // The hook may have gone away while its body was being read; 'close' has then already
    // fired and would never release this request.
    if (res.destroyed || req.socket.destroyed) { decide(aid, 'none'); return; }
    notifyAttention(source, true);
    save();
    return;
  }

  if (req.method === 'POST' && url === '/decide') {
    const { body, error } = await readJson(req);
    if (error) return sendBodyError(res, error);
    if (closing) return send(res, 503, { ok: false, error: 'shutting down' });
    const { aid, decision } = body;
    const d = decision === 'mac' ? 'none' : decision;
    if (typeof aid !== 'string' || !['allow', 'deny', 'none'].includes(d)) return send(res, 400, { ok: false });
    const delivery = decide(aid, d);
    if (!delivery) return send(res, 410, { ok: false, error: 'expired' });
    // delivery: confirmed | unconfirmed | unsupported | released. Only "confirmed" means
    // the hook acknowledged receipt; the others must never be shown as confirmed.
    const outcome = delivery === 'awaiting' ? await receiptOutcome(aid) : delivery;
    // Older open dashboards inspect only ok. Never let them claim an unconfirmed
    // decision succeeded; the new page uses delivery to show the terminal warning.
    return send(res, 200, { ok: outcome === 'confirmed' || outcome === 'released', delivery: outcome });
  }

  if (req.method === 'POST' && url === '/billing') {
    const { body, error } = await readJson(req);
    if (error) return sendBodyError(res, error);
    if (closing) return send(res, 503, { ok: false });
    const { provider, subscription } = body;
    if (!billingProviders.includes(provider) || (subscription !== null && !validSubscription(subscription)))
      return send(res, 400, { ok: false });
    const updated = { ...billing };
    if (subscription === null) delete updated[provider];
    else updated[provider] = subscription;
    // Small, infrequent manual edits. Acknowledge only after atomic replacement.
    const tmp = BILLING_FILE + '.' + process.pid + '.tmp';
    try {
      const stored = legacyGrok && provider !== 'cursor' ? {...updated, grok: legacyGrok} : updated;
      fs.writeFileSync(tmp, JSON.stringify(stored), { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, BILLING_FILE);
    } catch (_) {
      try { fs.unlinkSync(tmp); } catch (_) {}
      return send(res, 500, { ok: false });
    }
    if (provider === 'cursor') legacyGrok = undefined;
    billing = updated;
    return send(res, 200, { ok: true, billing });
  }

  if (req.method === 'POST' && url === '/dismiss') {
    const { body, error } = await readJson(req);
    if (error) return sendBodyError(res, error);
    if (closing) return send(res, 503, { ok: false, error: 'shutting down' });
    const { id, allDone } = body;
    if ((id !== undefined && typeof id !== 'string') || (allDone !== undefined && typeof allDone !== 'boolean')) return send(res, 400, { ok: false });
    if (allDone) {
      for (const [k, s] of Object.entries(sessions)) if (s.status === 'done') delete sessions[k];
    } else if (id) {
      const s = sessions[id];
      for (const p of requestsFor(id)) resolvePending(p.approval.aid, 'none');
      delete sessions[id];
    }
    save();
    return send(res, 200, { ok: true });
  }

  res.writeHead(404); res.end('not found');
}

// Hooks are fast but can be absent in an already-open desktop session.
// Reconcile lifecycle records without changing pending approval decisions.
const { createCodexWatcher, reconciliation } = require('./codex-watch');
const scanCodex = createCodexWatcher({
  root: process.env.CODEX_SESSIONS_DIR,
  onSnapshot: snapshot => {
    if (closing) return; // an asynchronous scan may finish during the final save
    const event = reconciliation(snapshot, sessions[`codex:${snapshot.id}`]);
    if(event){
      const id=applyEvent(event);
      if(id) noteReport('codex','local-log');
      if(id && !requestsFor(id).length){
        sessions[id].updatedAt=event.observedAt;
        if(event.startedAt)sessions[id].startedAt=event.startedAt;
        sessions[id].stateSource='local-lifecycle';save();
      }
    }
    const rec=sessions[`codex:${snapshot.id}`],progress=snapshot.progress;
    // Hooks can arrive after the corresponding local record. Merge progress without
    // overwriting a newer status, timestamp or pending approval.
    if(rec && !snapshot.excluded && progress && snapshot.startedAt >= (rec.startedAt||0)-5000 &&
       (!rec.progress || progress.observedAt>rec.progress.observedAt)) {rec.progress={...progress};save();}
  },
});
after(scanCodex, 500);
every(scanCodex, 2000);

const { createChatWatcher } = require('./chat-watch');
const scanChats = createChatWatcher({
  seed: Object.values(sessions),
  onEvent: event => { if (!closing) applyEvent(event); },
  onHealth: health => Object.assign(chatTracking, health),
});
if (CHAT_WATCH_ON) {
  after(scanChats, 750);
  every(scanChats, 4000);
}

const { createCursorPoller } = require('./cursor-usage');
const pollCursor = createCursorPoller({
  // Cursor's own poller derives every reset from billingCycleEnd. Hook resets are not billing dates.
  onUsage: windows => setUsage('cursor', windows, {cycleEnd: windows[0]?.resetsAt}),
  onStatus: status => { usageStatus.cursor = status; },
});
after(pollCursor, 1000);
every(pollCursor, 5 * 60 * 1000);

const { createGrokWatcher } = require('./grok-watch');
const stopGrokWatch = createGrokWatcher({
  seed: Object.values(sessions),
  onEvent: event => { if (!closing) applyEvent(event); },
  onHealth: health => {
    Object.assign(grokActivity, health);
    if (health.status === 'connected' && health.lastReportAt) noteReport('grok', 'stream');
  },
});

const { createGrokPoller } = require('./grok-usage');
const pollGrok = createGrokPoller({
  onUsage: (windows, details) => setUsage('grok', windows, details),
  onStatus: status => { usageStatus.grok = status; },
});
after(pollGrok, 2500);
every(pollGrok, 5 * 60 * 1000);

// One Claude usage attempt at a time, and at most one attempt per minimum interval
// (failed attempts count). Concurrent callers share the in-flight attempt and get its
// own result; callers inside the interval get { status: 'too_soon', retryAfterMs }
// without any credential or network work.
function createRefreshGate(run, minIntervalMs, now = Date.now) {
  let inFlight = null, lastAttemptAt = null;
  return function refresh() {
    if (inFlight) return inFlight;
    const wait = lastAttemptAt + minIntervalMs - now();
    if (lastAttemptAt !== null && wait > 0) return Promise.resolve({ status: 'too_soon', retryAfterMs: wait, lastAttemptAt });
    const attemptedAt = lastAttemptAt = now();
    inFlight = Promise.resolve().then(run)
      .then((status) => ({ status: status || 'error', attemptedAt }), () => ({ status: 'error', attemptedAt }))
      .finally(() => { inFlight = null; });
    return inFlight;
  };
}

const { createClaudePoller } = require('./claude-usage');
let claudeAttemptStatus = null; // status reported by the current attempt only
const pollClaude = createClaudePoller({
  onUsage: (windows, plan) => { if (setUsage('claude', windows, {plan})) claudeAccountAt = Date.now(); },
  onStatus: status => { usageStatus.claude = status; claudeAttemptStatus = status; },
});
const refreshClaude = createRefreshGate(async () => {
  claudeAttemptStatus = null;
  await pollClaude();
  return claudeAttemptStatus;
}, CLAUDE_REFRESH_MIN_MS);
// Scheduled polls go through the same gate; a recent manual refresh simply skips one.
const scheduledClaude = () => { if (process.env.CLAUDE_USAGE !== 'off' && !closing) refreshClaude(); };
after(scheduledClaude, 2000);
every(scheduledClaude, 5 * 60 * 1000);

after(pollAntigravity, 3000);
recordHistory(Date.now());
after(() => recordHistory(Date.now()), 15000);
every(() => recordHistory(Date.now()), 5 * 60 * 1000);
every(pollAntigravity, 5 * 60 * 1000);
after(pollCodex, 1500);
every(pollCodex, CODEX_POLL_MS);

// A failed save is retried even when no new event arrives, so "Not saving" clears by itself.
every(() => { if (writers[DATA_FILE]?.ok === false) save(); }, 60 * 1000);

// Graceful stop on SIGTERM/SIGINT: refuse new mutations, release held approvals to the
// agent app (never approve them), stop background work, then write the latest state
// through the normal per-file queues and exit within SHUTDOWN_MS. This does not protect
// against SIGKILL, crashes or power loss.
function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n${signal} received; saving and stopping.`);
  const deadline = setTimeout(() => {
    console.error('Shutdown timed out before saving finished; latest changes may be lost.');
    process.exit(1);
  }, SHUTDOWN_MS);
  for (const t of background) clearInterval(t);
  try { stopGrokWatch(); } catch (_) {}
  if (agyChild) agyChild.kill();
  if (stopCodex) stopCodex();
  for (const server of servers) {
    server.close();
    if (server.closeIdleConnections) server.closeIdleConnections();
  }

  // Held hooks get "none" (the normal prompt appears on the Mac). Their sessions keep the
  // approval marker, so the next start shows "Dashboard restarted. Confirm ... in the agent app."
  const replies = [];
  for (const aid of Object.keys(pending)) {
    const p = resolvePending(aid, 'none');
    if (p && p.delivered && !p.res.writableFinished) replies.push(new Promise((r) => { p.res.once('finish', r); p.res.once('close', r); }));
  }
  // Decisions already sent stay unconfirmed: their receipt can no longer arrive.
  for (const aid of Object.keys(receipts)) settleReceipt(aid, false);

  if (stateDirty || saveTimer) writeState();
  if (reportsTimer) { clearTimeout(reportsTimer); writeReports(); }
  Promise.all([drainWrites(), ...replies]).then(([failed]) => {
    clearTimeout(deadline);
    if (failed.length) console.error(`Stopped, but could not save ${failed.join(', ')}; the previous copy is kept.`);
    process.exit(failed.length ? 1 : 0);
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// LISTEN_HOST (default 127.0.0.1) plus ::1 for localhost. Hook endpoints check
// isLoopback() themselves, so they stay on this Mac whatever LISTEN_HOST is.
const servers = [server, server6];
const coversIPv6Loopback = LISTEN_HOST === '::' || LISTEN_HOST === '::1';
server6.on('error', (err) => {
  if (err.code === 'EADDRNOTAVAIL' || err.code === 'EAFNOSUPPORT') {
    console.error(`IPv6 loopback unavailable (${err.code}); use http://127.0.0.1:${PORT}/`);
    return;
  }
  throw err;
});
if (!coversIPv6Loopback) server6.listen(PORT, '::1');
server.listen(PORT, LISTEN_HOST, () => {
  console.log('\nAgent Monitor is running.\n');
  // The access key is never printed: logs are kept on disk. It is in token.txt.
  console.log(`  On this Mac:  http://localhost:${PORT}/`);
  console.log(LOOPBACK_HOSTS.has(LISTEN_HOST) ? '  Other devices: off (MONITOR_HOST=' + LISTEN_HOST + ')'
    : '  Other devices: use "Open on iPad or phone" on this Mac\'s dashboard (same Wi-Fi only).');
  console.log('\nAdd ?key=<contents of token.txt> once; the key is remembered. Keep it private: it can approve commands.');
  console.log(`Approvals wait ${WAIT_SEC}s for the dashboard, then fall back to the normal prompt on the Mac.\n`);
});
