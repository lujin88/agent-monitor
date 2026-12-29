// Trouble display (Option C header status strip): offline/frozen state, lost hooks warning,
// stuck/quiet running tasks, StopFailure needs-action display, default compact tab, and quota tones.
const assert = require('assert/strict'), fs = require('fs'), path = require('path');
const { JSDOM } = (() => {
  for (const p of [process.env.JSDOM_PATH, 'jsdom']) {
    if (p) try { return require(p); } catch (_) {}
  }
  throw Error('jsdom not found: npm install jsdom, or set JSDOM_PATH');
})();

const html = fs.readFileSync(process.argv[2] || path.join(__dirname, 'index.html'), 'utf8');
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function openPage(getState, { compact = false } = {}) {
  let stateCalls = 0;
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'http://localhost/?key=test',
    pretendToBeVisual: true,
    beforeParse(w) {
      w.matchMedia = () => ({ matches: compact, addEventListener() {}, addListener() {} });
      Object.defineProperty(w.HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return 1200; } });
      Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return compact ? 800 : 1200; } });
      w.HTMLElement.prototype.getBoundingClientRect = function () {
        return { height: this.classList.contains('live-row') ? 80 : 44, width: compact ? 380 : 400, top: 0, left: 0 };
      };
      w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      w.HTMLDialogElement.prototype.close = function () { this.open = false; };
      w.fetch = async (url) => {
        const route = new URL(url, 'http://localhost').pathname;
        if (route === '/state') {
          stateCalls++;
          const res = getState(stateCalls);
          if (res instanceof Error) throw res;
          if (res.__status) return { ok: false, status: res.__status, json: async () => ({}) };
          return { ok: true, status: 200, json: async () => res };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };
    },
  });
  return { w: dom.window, calls: () => stateCalls };
}

(async () => {
  const now = Date.now();
  const baseState = (over = {}) => ({
    now,
    waitSec: 60,
    sessions: [],
    usage: {},
    usageStatus: {},
    reports: { sources: {} },
    chatTracking: { status: 'disabled' },
    notificationStatus: {},
    hookConfig: { claude: 'configured', codex: 'configured', cursor: 'configured' },
    grokActivity: {},
    reviewWindow: { start: 0, nextReset: now + 1e7 },
    ...over,
  });

  // 1. Healthy state: header status strip stays hidden, zero overhead.
  {
    const { w } = openPage(() => baseState());
    await tick(60);
    const strip = w.document.getElementById('status-strip');
    const shell = w.document.querySelector('.shell');
    assert.equal(strip.hidden, true, 'Status strip must stay hidden when healthy');
    assert.equal(shell.classList.contains('has-strip'), false);
    assert.equal(shell.classList.contains('is-offline'), false);
    w.close();
  }

  // 2. Trouble state: missing hooks + quiet task (sorted first, 10h 40m) + StopFailure + offline + retry recovery.
  {
    let fail = false;
    const state = baseState({
      hookConfig: { claude: 'configured', codex: 'missing', cursor: 'missing' },
      reports: { sources: { 'codex:local-log': { at: now - 60000 } } },
      saveError: 'ENOSPC',
      sessions: [
        { id: 'codex:active', source: 'codex', title: 'Build settings screen', status: 'running', startedAt: now - 12 * 60000, updatedAt: now - 60000 },
        { id: 'codex:quiet', source: 'codex', title: 'Migrate database schema', status: 'running', startedAt: now - 640 * 60000, updatedAt: now - 26 * 60000, progress: { source: 'local-events', completedActions: 12, lastActivity: 'Command finished' } },
        { id: 'claude:sf', source: 'claude', title: 'Refactor auth middleware', status: 'needs_action', errorType: 'rate_limit', message: 'API Error: Rate limit reached', updatedAt: now - 4 * 60000, startedAt: now - 34 * 60000 },
      ],
      usage: {
        codex: { updatedAt: now - 60000, windows: [{ label: 'Weekly', usedPercent: 85, resetsAt: Math.round((now + 3600000) / 1000) }] },
        cursor: { updatedAt: now - 60000, windows: [{ label: 'Monthly', usedPercent: 98, resetsAt: Math.round((now + 7200000) / 1000) }] },
        grok: { updatedAt: now - 60000, windows: [{ label: 'Weekly', usedPercent: 40, resetsAt: Math.round((now + 5400000) / 1000) }] },
      },
      usageStatus: { claude: 'token_expired', grok: 'error' },
    });

    const { w, calls } = openPage(() => (fail ? new Error('offline') : state));
    await tick(60);

    const strip = w.document.getElementById('status-strip');
    const shell = w.document.querySelector('.shell');
    assert.equal(strip.hidden, false, 'Strip visible when hooks are missing');
    assert(strip.textContent.includes('Cursor: no hooks'), 'Shows Cursor missing hooks');
    assert(strip.textContent.includes('Codex: approvals not tracked'), 'Shows Codex local-log-only warning');
    assert(strip.textContent.includes('Not saving'), 'Shows saveError chip');
    assert(strip.textContent.includes('1 stopped'), 'Summary includes StopFailure count');
    assert(strip.textContent.includes('1 quiet'), 'Summary includes quiet count');

    // Clicking a hook warning chip opens Connections dialog.
    const cursorChip = [...strip.querySelectorAll('button')].find((b) => b.textContent.includes('Cursor: no hooks'));
    cursorChip.click();
    assert(w.document.querySelector('.chat-settings')?.open, 'Hook chip opens Connections dialog');
    w.document.querySelector('.chat-settings').close();

    // Quiet task sorts first, shows Quiet 26m, formats 10h 40m elapsed, has no sweeping progressbar.
    const liveRows = [...w.document.querySelectorAll('#running-list .live-row')];
    assert.equal(liveRows[0].dataset.taskId, 'codex:quiet', 'Quiet task sorts before active task');
    assert(liveRows[0].classList.contains('is-quiet'));
    assert(liveRows[0].textContent.includes('Quiet 26m'));
    assert(liveRows[0].textContent.includes('10h 40m elapsed'));
    assert.equal(liveRows[0].textContent.match(/26m/g).length, 1, 'the quiet time is said once');
    assert(!/No update|Updated/.test(liveRows[0].textContent));
    assert.equal(liveRows[0].querySelector('[role="progressbar"]'), null, 'Quiet task omits animated progressbar');
    assert.equal(liveRows[1].dataset.taskId, 'codex:active');
    assert(liveRows[1].querySelector('[role="progressbar"]'), 'Active task keeps progressbar');

    // StopFailure renders in Needs your action with Rate limit chip and Stopped status.
    const sfRow = w.document.querySelector('#need-list .ask-row');
    assert(sfRow.classList.contains('stop-failure'));
    assert.equal(sfRow.querySelector('.status-chip-inline').textContent, 'Rate limit');
    assert.equal(sfRow.querySelector('.live-status').textContent, 'Stopped');
    assert(!sfRow.textContent.includes('StopFailure'), 'no internal wording on the card');
    assert.equal(sfRow.textContent.match(/stopped/gi).length, 1, '"Stopped" is said once');
    assert.equal(sfRow.querySelector('.live-meta').textContent, '4m ago');
    assert(w.document.getElementById('tab-need').classList.contains('has-need'));

    // Quota warning tones + preserved reset time on refresh error + expired Claude token copy.
    const usageItems = [...w.document.querySelectorAll('#usage .usage-item')];
    assert(usageItems[2].querySelector('.bar').classList.contains('warn'), '85% usage bar gets warn tone');
    assert(usageItems[0].textContent.includes('Expired · open Claude Code to refresh'), 'token_expired advice');
    assert(usageItems[3].querySelector('.bar').classList.contains('high'), '98% usage bar gets high tone');
    assert(usageItems[4].textContent.includes('Refresh failed') && usageItems[4].textContent.includes('Resets in'), 'Refresh error keeps reset time');

    // Simulate monitor going offline on next poll.
    fail = true;
    await tick(1600);
    assert.equal(shell.classList.contains('is-offline'), true, 'Offline state sets .is-offline on shell');
    assert(strip.textContent.includes('Monitor offline'), 'Strip shows Monitor offline');
    const retryBtn = strip.querySelector('.strip-action');
    assert(retryBtn && retryBtn.textContent === 'Retry', 'Strip includes Retry button');

    // Redrawing the page while offline (tab, page arrow, resize) must not make old data look live.
    const metaText = () => strip.querySelector('.status-meta').textContent;
    const syncBefore = metaText();
    assert(/last sync \d\d:\d\d/.test(syncBefore));
    const realNow = w.Date.now;
    w.Date.now = () => realNow.call(w.Date) + 5 * 60000; // five minutes later, still offline
    for (const id of ['tab-run', 'tab-ready', 'tab-need']) {
      w.document.getElementById(id).click();
      await tick(40);
      assert.equal(shell.classList.contains('is-offline'), true, id + ' click keeps the offline dimming');
      assert(strip.textContent.includes('Monitor offline'), id + ' click keeps the offline strip');
      assert.equal(metaText(), syncBefore, id + ' click does not change the last sync time');
    }
    w.dispatchEvent(new w.Event('resize'));
    await tick(120);
    assert.equal(shell.classList.contains('is-offline'), true, 'resize keeps the offline dimming');
    assert.equal(metaText(), syncBefore);

    // The strip is not rebuilt while its warnings stay the same: focus survives updates.
    retryBtn.focus();
    await tick(1600);
    assert.equal(strip.querySelector('.strip-action'), retryBtn, 'same Retry button after another failed poll');
    assert.equal(w.document.activeElement, retryBtn);
    assert(/Monitor offline· 5m ago/.test(strip.textContent), 'the age still updates: ' + strip.textContent);
    w.Date.now = realNow;

    // Recover on Retry click.
    fail = false;
    const beforeCalls = calls();
    retryBtn.click();
    await tick(60);
    assert(calls() > beforeCalls, 'Retry triggers poll');
    assert.equal(shell.classList.contains('is-offline'), false, 'Recovery clears .is-offline');
    assert(!strip.textContent.includes('Monitor offline'));
    w.close();
  }

  // 2b. A replaced key: say so, and offer no Retry because it cannot help.
  {
    const { w } = openPage(() => ({ __status: 401 }));
    await tick(60);
    const strip = w.document.getElementById('status-strip');
    assert(strip.textContent.includes('Access key changed · open the new link'));
    assert(!strip.textContent.includes('Monitor offline'));
    assert.equal(strip.querySelector('.strip-action'), null);
    w.close();
  }

  // 3. Compact view (iPad portrait / phone): opens on Running tab when Action is 0 and Running > 0.
  {
    const { w } = openPage(() => baseState({
      sessions: [{ id: 'claude:r1', source: 'claude', title: 'Active task', status: 'running', startedAt: now - 60000, updatedAt: now }],
    }), { compact: true });
    await tick(60);
    assert.equal(w.document.querySelector('.shell').dataset.panel, 'run', 'Compact view opens on Running when Action is 0');
    assert.equal(w.document.getElementById('tab-run').getAttribute('aria-selected'), 'true');
    w.close();
  }

  // 4. Token discipline: new trouble CSS introduces zero hard-coded hex colours.
  const troubleCss = html.slice(html.indexOf('/* Trouble display:'), html.indexOf('@media(prefers-reduced-motion'));
  assert(troubleCss.length > 100, 'Found trouble CSS section');
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(troubleCss), false, 'New trouble CSS must use design tokens only, no hard-coded hex colours');

  console.log('Trouble display tests passed: healthy hidden strip, offline/retry recovery, missing hooks & saveError chips, quiet task sorting & formatting, StopFailure display, compact default tab, quota tones, token discipline.');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
