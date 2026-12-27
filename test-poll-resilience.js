// Poll timeout, overlap guard, and disconnected indicator checks (no live server needed).
const { JSDOM } = (() => {
  for (const p of [process.env.JSDOM_PATH, 'jsdom']) if (p) try { return require(p); } catch (_) {}
  throw Error('jsdom not found: npm install jsdom, or set JSDOM_PATH');
})();
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(process.argv[2] || path.join(__dirname, 'index.html'), 'utf8');
const start = html.indexOf('function conn(');
const end = html.indexOf("$('sound').onclick=", start);
assert(start >= 0 && end > start, 'poll and conn definitions found in index.html');
const snippet = html.slice(start, end);

function makeHarness(apiImpl) {
  const dom = new JSDOM('<div class="conn" id="conn"><i></i><span>Monitor online</span></div>', { runScripts: 'outside-only' });
  const w = dom.window;
  const timers = [];
  let nextTimerId = 1;
  w.$ = (id) => w.document.getElementById(id);
  w.rendered = [];
  w.render = (data) => { w.rendered.push(data); };
  w.api = apiImpl;
  w.setTimeout = (fn, ms) => {
    const t = { id: nextTimerId++, fn, ms, cleared: false };
    timers.push(t);
    return t.id;
  };
  w.clearTimeout = (id) => {
    const t = timers.find((x) => x.id === id);
    if (t) t.cleared = true;
  };
  w.eval(snippet + '\nwindow.__poll=poll;window.__conn=conn;window.__timeout=POLL_TIMEOUT_MS;');
  return { w, timers };
}

(async () => {
  // 1. Overlap guard + 5 s abort on a hung /state request, then recovery on the next poll.
  const calls = [];
  let resolveFetch = null;
  let rejectFetch = null;
  const { w, timers } = makeHarness((route, body, signal) => {
    const call = { route, body, signal, aborted: false };
    calls.push(call);
    return new Promise((resolve, reject) => {
      resolveFetch = resolve;
      rejectFetch = reject;
      signal.addEventListener('abort', () => {
        call.aborted = true;
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      });
    });
  });

  assert(w.__timeout >= 4000 && w.__timeout <= 6000, 'poll timeout is about 5 seconds');

  const p1 = w.__poll();
  const p2 = w.__poll();
  const p3 = w.__poll();
  assert.equal(p1, p2, 'concurrent polls share the in-flight promise');
  assert.equal(p1, p3, 'third call also does not start another poll');
  assert.equal(calls.length, 1, 'never runs two /state polls at once');
  assert.equal(calls[0].route, '/state');
  assert.equal(timers.length, 1, 'one abort timer scheduled');
  assert.equal(timers[0].ms, w.__timeout);

  // Simulate frozen server hitting the 5 s timeout.
  timers[0].fn();
  await p1;
  assert.equal(calls[0].aborted, true, 'hung poll aborted by AbortController');
  assert.equal(timers[0].cleared, true, 'timer cleaned up in finally');
  assert.equal(w.$('conn').className, 'conn off', 'disconnected class set after timeout');
  assert.equal(w.$('conn').lastChild.textContent, 'Disconnected', 'disconnected text shown after timeout');

  // Next poll starts a fresh fetch and recovers cleanly.
  const p4 = w.__poll();
  assert.equal(calls.length, 2, 'a new poll runs after the aborted one finishes');
  resolveFetch({ ok: true, json: async () => ({ now: 123, sessions: [] }) });
  await p4;
  assert.equal(timers[1].cleared, true, 'timer cleared on success');
  assert.equal(w.rendered.length, 1);
  assert.equal(w.$('conn').className, 'conn', 'online class restored');
  assert.equal(w.$('conn').lastChild.textContent, 'Monitor online', 'online text restored');

  // 2. Non-200 HTTP response marks Disconnected and releases the in-flight lock.
  const p5 = w.__poll();
  resolveFetch({ ok: false, status: 500, json: async () => ({}) });
  await p5;
  assert.equal(w.$('conn').className, 'conn off');
  assert.equal(w.$('conn').lastChild.textContent, 'Disconnected');

  // 3. Network error marks Disconnected and releases the in-flight lock.
  const p6 = w.__poll();
  rejectFetch(new Error('ECONNREFUSED'));
  await p6;
  assert.equal(w.$('conn').className, 'conn off');
  assert.equal(w.$('conn').lastChild.textContent, 'Disconnected');

  // Subsequent call still works after error.
  const p7 = w.__poll();
  assert.equal(calls.length, 5, 'poll lock always released after errors');
  resolveFetch({ ok: true, json: async () => ({ now: 456, sessions: [] }) });
  await p7;
  assert.equal(w.$('conn').className, 'conn');
  w.close();

  console.log('Poll resilience tests passed: single in-flight guard, ~5 s abort on hung server, disconnected state, clean recovery.');
})().catch((e) => { console.error(e); process.exitCode = 1; });
