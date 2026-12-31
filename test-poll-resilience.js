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
  const dom = new JSDOM('<button id="chat-status"><span class="conn" id="conn"><i></i><span>Online</span></span></button><button id="pulse"><strong data-live="2 agents working" data-last="Last seen: 2 agents"></strong></button>', { runScripts: 'outside-only' });
  const w = dom.window;
  const timers = [];
  let nextTimerId = 1;
  w.$ = (id) => w.document.getElementById(id);
  w.rendered = [];
  w.render = (data) => { w.rendered.push(data); };
  w.api = apiImpl;
  w.offline = [];
  w.offlineReason = '';
  w.setOffline = (reason) => { w.offlineReason = reason; w.offline.push(reason); };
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
  assert.equal(w.$('conn').lastChild.textContent, 'Monitor offline', 'disconnected text shown after timeout');

  // Next poll starts a fresh fetch and recovers cleanly.
  const p4 = w.__poll();
  assert.equal(calls.length, 2, 'a new poll runs after the aborted one finishes');
  resolveFetch({ ok: true, json: async () => ({ now: 123, sessions: [] }) });
  await p4;
  assert.equal(timers[1].cleared, true, 'timer cleared on success');
  assert.equal(w.rendered.length, 1);
  assert.equal(w.$('conn').className, 'conn', 'online class restored');
  assert.equal(w.$('conn').lastChild.textContent, 'Online', 'online text restored');

  // 2. Non-200 HTTP response marks Monitor offline and releases the in-flight lock.
  const p5 = w.__poll();
  resolveFetch({ ok: false, status: 500, json: async () => ({}) });
  await p5;
  assert.equal(w.$('conn').className, 'conn off');
  assert.equal(w.$('conn').lastChild.textContent, 'Monitor offline');

  // 3. Network error marks Monitor offline and releases the in-flight lock.
  const p6 = w.__poll();
  rejectFetch(new Error('ECONNREFUSED'));
  await p6;
  assert.equal(w.$('conn').className, 'conn off');
  assert.equal(w.$('conn').lastChild.textContent, 'Monitor offline');

  assert.equal(w.$('chat-status').getAttribute('aria-label'), 'Monitor offline · Connections');

  assert.equal(w.$('pulse').textContent,'Last seen: 2 agents');
  // Subsequent call still works after error.
  const p7 = w.__poll();
  assert.equal(calls.length, 5, 'poll lock always released after errors');
  resolveFetch({ ok: true, json: async () => ({ now: 456, sessions: [] }) });
  await p7;
  assert.equal(w.$('pulse').textContent,'2 agents working');
  assert.equal(w.$('chat-status').getAttribute('aria-label'), 'Online · Connections');
  assert.equal(w.$('conn').className, 'conn');

  // 4. An action (Dismiss / Approve / Refresh) while a poll is in flight cancels that poll, whose
  //    data may be from before the action, and asks again at once.
  const shownBefore = w.rendered.length;
  const stalePoll = w.__poll();
  assert.equal(calls.length, 6);
  const answerStale = resolveFetch;
  assert.equal(w.__poll(), stalePoll, 'a periodic poll joins the one in flight');
  const afterAction = w.__poll(true);
  assert.equal(calls.length, 7, 'the action asks again without waiting for the old request');
  assert.equal(calls[5].aborted, true, 'the outdated request is cancelled');
  assert.equal(w.__poll(), afterAction, 'periodic polls join the new request');
  const answerFresh = resolveFetch;
  answerStale({ ok: true, json: async () => ({ now: 500, sessions: [{ id: 'dismissed-card' }] }) });
  await new Promise((r) => setImmediate(r));
  assert.equal(w.rendered.length, shownBefore, 'the outdated answer is never shown');
  assert.equal(w.$('conn').className, 'conn', 'cancelling does not show Monitor offline');
  answerFresh({ ok: true, json: async () => ({ now: 600, sessions: [] }) });
  await Promise.all([stalePoll, afterAction]);
  assert.equal(w.rendered.length, shownBefore + 1);
  assert.equal(w.rendered.at(-1).now, 600, 'everyone waiting gets the post-action state');

  // The old answer can also arrive in full but still be parsing when the action happens.
  let finishParse;
  const parsing = w.__poll();
  resolveFetch({ ok: true, json: () => new Promise((r) => { finishParse = r; }) });
  await new Promise((r) => setImmediate(r));
  const afterParse = w.__poll(true);
  finishParse({ now: 650, sessions: [{ id: 'dismissed-card' }] });
  await new Promise((r) => setImmediate(r));
  assert.equal(w.rendered.at(-1).now, 600, 'an outdated answer still being parsed is not shown');

  // The new request still has its own time limit, and polling recovers afterwards.
  timers.at(-1).fn();
  await Promise.all([parsing, afterParse]);
  assert.equal(w.$('conn').className, 'conn off', 'a hung follow-up shows Monitor offline');
  const recovered = w.__poll();
  resolveFetch({ ok: true, json: async () => ({ now: 700, sessions: [] }) });
  await recovered;
  assert.equal(w.rendered.at(-1).now, 700);
  assert.equal(w.$('conn').className, 'conn');

  // Verify user action call sites in index.html pass poll(true).
  assert(html.includes('async function dismiss(id){') && html.includes("notice('Could not update the request. Please try again.',true)}poll(true)"), 'dismiss uses poll(true)');
  assert(html.includes('await poll(true);const message=result.ok?'), 'refresh uses await poll(true)');
  assert(html.includes('if(latest)render(latest);poll(true)}'), 'approveBatch uses poll(true)');

  // A rejected key is reported as a key problem; a failed answer as offline; a good one clears both.
  for (const [answer, reason] of [[{ ok: false, status: 401 }, 'key'], [{ ok: false, status: 500 }, 'offline'], [{ ok: true, status: 200, json: async () => ({ now: 800, sessions: [] }) }, '']]) {
    const p = w.__poll();
    resolveFetch(answer);
    await p;
    assert.equal(w.offline.at(-1), reason);
    const status = reason === 'key' ? 'Not signed in' : reason ? 'Monitor offline' : 'Online';
    assert.equal(w.$('conn').lastChild.textContent, status);
    assert.equal(w.$('chat-status').getAttribute('aria-label'), status + ' · Connections');
  }

  w.close();

  console.log('Poll resilience tests passed: single in-flight guard, ~5 s abort on hung server, action-triggered follow-up poll, disconnected state, clean recovery.');
})().catch((e) => { console.error(e); process.exitCode = 1; });
