// The D2 dashboard in Chromium and WebKit, with fictional data only.
// SHOTS=/some/folder also saves the full-page acceptance screenshots.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright-core');
const { day, state, approval, task, limits, pulls, memory } = require('./d2-fixtures');

const night = 10 * 3600000;
const long = 'A very long request title that keeps going 检查一个特别长的任务标题 '.repeat(3) + 'x'.repeat(90);

async function open(browser, { width = 1440, height = 900, dark = false, data = {}, prs = pulls, watchTimers = false, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, timezoneId: 'UTC', hasTouch: width <= 1200, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const now = day + (dark ? night : 0);
  const view = { data: { ...state(now, false), ...data }, prs, status: 200, errors: [], posts: [] };
  page.on('pageerror', e => view.errors.push(e.message));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname === '/') return route.fulfill({ path: path.resolve(__dirname, '../index.html') });
    if (view.status !== 200 && url.pathname !== '/favicon.png')
      return view.status ? route.fulfill({ status: view.status, json: {} }) : route.abort();
    if (url.pathname === '/state') return route.fulfill({ json: view.data });
    if (url.pathname === '/orca-memory') return route.fulfill({ json: memory });
    if (url.pathname === '/pull-requests') {
      if (view.prs === 'hang') return; // GitHub never answers
      return view.prs ? route.fulfill({ json: view.prs }) : route.abort();
    }
    if (url.pathname === '/billing') {
      const { provider, subscription } = request.postDataJSON();
      view.posts.push(subscription);
      view.data = { ...view.data, billing: { ...view.data.billing, [provider]: subscription } };
      return route.fulfill({ json: { ok: true, billing: view.data.billing } });
    }
    return route.abort();
  });
  await page.clock.setFixedTime(now);
  // The page has one 60 second timer: the pull request retry.
  if (watchTimers) await page.addInitScript(() => {
    window.pullTimers = [];
    const set = window.setTimeout;
    window.setTimeout = (fn, ms, ...rest) => { if (ms === 60000) window.pullTimers.push(ms); return set(fn, ms, ...rest); };
  });
  await page.goto('http://monitor.test/?key=synthetic');
  await page.getByText('Online', { exact: true }).waitFor();
  return { page, view, now, close: () => context.close() };
}

// Every visible text on the page: size, contrast against its surface, clipping and overlap.
const audit = page => page.evaluate(() => {
  const parse = c => c.match(/[\d.]+/g).map(Number);
  const lum = c => { const [r, g, b] = parse(c).slice(0, 3).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return r * .2126 + g * .7152 + b * .0722; };
  const sizes = new Set(), weak = [], outside = [], boxes = [], gray = {};
  for (const node of document.querySelectorAll('.shell *')) {
    if (!node.getClientRects().length || ![...node.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
    const css = getComputedStyle(node), rect = node.getBoundingClientRect();
    if (rect.width <= 1 || css.visibility === 'hidden') continue;
    let surface = node;
    while (surface.parentElement && parse(getComputedStyle(surface).backgroundColor)[3] === 0) surface = surface.parentElement;
    const [low, high] = [css.color, getComputedStyle(surface).backgroundColor].map(lum).sort((a, b) => a - b), ratio = (high + .05) / (low + .05);
    const text = node.textContent.trim().slice(0, 30);
    sizes.add(css.fontSize);
    if (ratio < 4.5) weak.push([text, ratio.toFixed(2)]);
    if (css.fontSize === '12px') gray[css.color + ' on ' + getComputedStyle(surface).backgroundColor] = ratio.toFixed(2);
    if (rect.right > innerWidth + .5 || rect.left < 0) outside.push(text);
    if (!node.children.length) boxes.push([text, rect]);
  }
  const overlap = [];
  boxes.forEach(([a, r], i) => boxes.slice(i + 1).forEach(([b, q]) => {
    if (r.left < q.right - 1 && q.left < r.right - 1 && r.top < q.bottom - 3 && q.top < r.bottom - 3) overlap.push(a + ' | ' + b);
  }));
  return { sizes: [...sizes].sort(), weak, outside, overlap, gray, scroll: document.body.scrollWidth - innerWidth };
});
function clean(result, name) {
  assert.deepEqual([result.weak, result.outside, result.overlap], [[], [], []], name);
  assert(result.scroll <= 0, name + ': horizontal overflow');
  assert(result.sizes.every(size => ['12px', '13px', '15px'].includes(size)), name + ': ' + result.sizes);
}

const heavy = now => ({
  sessions: [approval(now, 1, long, long), approval(now, 2, '第二个请求'), { ...approval(now, 3, long), source: 'codex', id: 'codex:three' }, task(now, 'cursor', long, 7300), task(now, 'grok', '整理', 30)],
  billing: { claude: { plan: 'A plan with a rather long name indeed', currency: 'CHF', cents: 123450, renewal: '2027-01-08', next: { plan: 'Another long plan', cents: 99999 } }, codex: { plan: 'Demo', currency: 'EUR', cents: 99999 }, cursor: { plan: 'Demo', currency: 'USD', cents: 99999 } },
  history: { days: [{ date: '2026-12-30', count: 1234 }], week: { sources: { claude: 998, codex: 1, cursor: 340, grok: 12, gpt: 3, 'an-agent-with-a-long-name': 40 }, since: '2026-12-30' } }
});
const longPulls = { ...pulls, total: 128, items: pulls.items.map(p => ({ ...p, title: long, repo: 'a-repository-with-a-very-long-name-'.repeat(2) })) };

async function layout(browser, engine) {
  const ratios = {};
  await Promise.all([false, true].flatMap(dark => ['idle', 'busy', 'heavy'].map(async kind => {
    const now = day + (dark ? night : 0);
    const { page, view, close } = await open(browser, { dark, prs: kind === 'heavy' ? longPulls : pulls, data: kind === 'heavy' ? heavy(now) : state(now, kind === 'busy') });
    await page.locator('.pr').first().waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'), dark ? 'dark' : 'light');
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.waitForTimeout(150);
      const name = [engine, dark ? 'dark' : 'light', kind, width].join(' '), result = await audit(page);
      clean(result, name);
      Object.assign(ratios, result.gray);
      if (width <= 1024) {
        const small = await page.locator('.shell button:visible, .shell a:visible').evaluateAll(nodes => nodes.map(n => [n.textContent.trim().slice(0, 20), n.getBoundingClientRect().height]).filter(([, h]) => h < 44));
        assert.deepEqual(small, [], name + ': touch targets');
      }
      const top = selector => page.locator(selector).evaluate(n => n.getBoundingClientRect().top + document.body.scrollTop);
      assert(width < 1024 ? await top('.week') > await top('.waiting') : await top('.week') > await top('.usage-section') && await page.evaluate(() => document.querySelector('.week').getBoundingClientRect().right <= document.querySelector('.waiting').getBoundingClientRect().left), name + ': week position');
      const order = width < 1024 ? ['.need', '.waiting', '.running', '.usage-section', '.completed', '.week'] : ['.need', '.waiting', '.running', '.completed'];
      const shown = await page.evaluate(list => list.filter(s => document.querySelector(s).getClientRects().length), order);
      assert.deepEqual(shown, kind === 'idle' ? order.filter(s => s !== '.need' && s !== '.running') : order, name + ': visible panels');
      const tops = await Promise.all(shown.map(top));
      assert(tops.every((t, i) => !i || t > tops[i - 1]), name + ': panel order ' + shown.map((s, i) => s + ' ' + tops[i]));
      const link = page.locator('#pr-all');
      assert.equal(await link.isVisible(), true, name + ': link to all pull requests');
      assert(await page.evaluate(() => { const a = document.querySelector('#pr-all').getBoundingClientRect(), b = document.querySelector('#chat-status').getBoundingClientRect(); return a.right <= b.left || a.bottom <= b.top || b.bottom <= a.top; }), name + ': connection button does not cover the link');
      if (kind !== 'idle') {
        const first = await top('.need');
        const spare = await page.locator('.need .section-body').evaluate(n => n.getBoundingClientRect().bottom - Math.max(...[...n.querySelectorAll('.action')].map(b => b.getBoundingClientRect().bottom)));
        assert(spare <= 20, name + ': blank space under the last request, ' + spare);
        assert(width < 1024 ? first < await top('.running') && first < await top('.usage-section') : first < await top('.running'), name + ': requests first');
        assert.match(await page.locator('#need-list .ask-row').first().innerText(), /120s left/);
        assert.match(await page.locator('#need-list .ask-row').first().innerText(), kind === 'busy' ? /Bash/ : /npm run demo/);
        if (kind === 'busy' && width === 1440) assert(await page.evaluate(() => document.body.scrollHeight <= innerHeight), name + ': fits 1440 x 900');
      } else {
        assert(await page.locator('.need, .running').evaluateAll(n => n.every(x => !x.getClientRects().length)), 'Idle hides empty panels');
        if (width === 390) assert(await page.locator('.usage-section').evaluate(n => n.getBoundingClientRect().top) <= 422, name + ': usage starts in the top half of the first screen');
      }
    }
    assert.equal(await page.locator('.waiting h2').innerText(), 'PRs to merge');
    assert.equal(await page.getByText(/All caught up|higher plan|Waiting on you/).count(), 0);
    if (kind !== 'heavy') assert.deepEqual(await page.locator('.window-reset:not(#orca-memory *)').allTextContents(), ['Resets in 4h 0m'], 'Reset only at 80% or more');
    if (kind === 'heavy') {
      assert.equal(await page.locator('#need-list input[type=checkbox]').count(), 3);
      assert.match(await page.locator('#batch-bar').innerText(), /3 of 3 requests selected/);
      assert.equal(await page.locator('#week-note').innerText(), 'Counted since Wednesday.');
    }
    assert.deepEqual(view.errors, []);
    await close();
  })));
  return ratios;
}

async function modules(browser) {
  // A GitHub request that never answers does not hold up the rest of the page.
  const slow = await open(browser, { prs: 'hang' });
  assert.equal(await slow.page.locator('.usage-item').count(), 6);
  assert.equal(await slow.page.locator('#today strong').innerText(), '8');
  assert.equal(await slow.page.locator('#pr-note').innerText(), 'Checking pull requests…');
  await slow.close();

  const empty = await open(browser, { prs: { status: 'ok', total: 0, items: [] }, data: { history: { days: [], week: { sources: {}, since: null } } } });
  await empty.page.locator('#waiting').waitFor({ state: 'hidden' });
  assert(await empty.page.locator('#week').isHidden(), 'No data hides the week');
  clean(await audit(empty.page), 'empty modules');
  await empty.page.setViewportSize({ width: 390, height: 844 });
  assert(await empty.page.locator('.completed .section-body').evaluate(n => n.getBoundingClientRect().bottom) <= 844, 'Nothing to merge: usage and Today fit the first phone screen');
  await empty.close();

  for (const [status, copy] of [['signed_out', 'Run gh auth login on your Mac to list pull requests.'], ['unavailable', 'GitHub unavailable. Retrying.']]) {
    const view = await open(browser, { width: 390, height: 844, prs: { status, total: 0, items: [] } });
    await view.page.getByText(copy).waitFor();
    clean(await audit(view.page), status);
    await view.close();
  }
  // Turned off: the panel hides and no timer asks again.
  const off = await open(browser, { prs: { status: 'disabled', total: 0, items: [] }, watchTimers: true });
  await off.page.locator('#waiting').waitFor({ state: 'hidden' });
  await off.page.waitForTimeout(100);
  assert.deepEqual(await off.page.evaluate(() => window.pullTimers), []);
  await off.close();
  const down = await open(browser, { prs: { status: 'unavailable', total: 0, items: [] }, watchTimers: true });
  await down.page.getByText('GitHub unavailable. Retrying.').waitFor();
  await down.page.waitForFunction(() => window.pullTimers.length === 1);
  await down.close();

  // Offline on the narrowest phone: the long connection text needs the whole heading row.
  const narrow = await open(browser, { width: 320, height: 700, prs: longPulls });
  await narrow.page.locator('.pr').first().waitFor();
  narrow.view.status = 0;
  await narrow.page.getByText('Monitor offline', { exact: true }).first().waitFor({ timeout: 20000 });
  clean(await audit(narrow.page), 'offline 320');
  await narrow.close();

  const old = await open(browser, { width: 390, height: 844, prs: { ...pulls, status: 'unavailable', updatedAt: day - 720000 } });
  await old.page.getByText('GitHub unavailable · checked 12m ago').waitFor();
  assert.equal(await old.page.locator('.pr').count(), 3, 'Offline keeps the last list');
  const link = old.page.locator('.pr').first();
  assert.deepEqual(await link.evaluate(n => [n.href, n.target, n.rel]), ['https://github.com/example/demo-app/pull/12', '_blank', 'noopener noreferrer']);
  await old.close();
}

async function recovery(browser) {
  const { page, view, now, close } = await open(browser, { data: { sessions: [task(day, 'codex', 'Before', 60)] } });
  await page.locator('.agent-title', { hasText: 'Before' }).waitFor();
  view.status = 401;
  await page.getByText('Not signed in', { exact: true }).first().waitFor();
  assert.match(await page.locator('#pulse strong').innerText(), /Last seen/);
  // Watch every frame: the first one that looks live must already show the new tasks.
  await page.evaluate(() => {
    window.mixed = [];
    new MutationObserver(() => {
      const live = !document.querySelector('.shell').classList.contains('is-offline');
      if (live && document.querySelector('.agent-title')?.textContent === 'Before') window.mixed.push(1);
    }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  view.data = { ...view.data, sessions: [task(now, 'codex', 'After', 60)] };
  view.status = 200;
  await page.locator('.agent-title', { hasText: 'After' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.mixed), [], '401 recovery never mixes old tasks with a live status');
  assert.equal(await page.locator('#conn').innerText(), 'Online');

  // Ten minutes exactly is still working. One millisecond more is quiet.
  for (const [age, copy] of [[600000, '1 agent working'], [600001, '0 agents working']]) {
    view.data = { ...view.data, sessions: [{ ...task(now, 'codex', 'Edge ' + age, 900), updatedAt: now - age }] };
    await page.locator('.agent-title', { hasText: 'Edge ' + age }).waitFor();
    assert.equal(await page.locator('#pulse strong').textContent(), copy);
  }
  view.status = 0;
  await page.getByText('Monitor offline', { exact: true }).first().waitFor();
  clean(await audit(page), 'offline');
  await close();
}

async function billing(browser) {
  const { page, view, close } = await open(browser, { width: 390, height: 844 });
  for (const [currency, shown] of [['CHF', 'CHF 12.50'], ['EUR', '€12.50'], ['USD', '$12.50']]) {
    const button = page.getByRole('button', { name: 'Edit costs', exact: true });
    assert.equal(await button.innerText(), 'Edit costs');
    await button.click();
    await page.locator('#cost-form [name=price]').fill('12,50');
    await page.locator('#cost-form [name=currency]').selectOption(currency);
    await page.locator('#cost-form [type=submit]').click();
    await page.locator('#cost-dialog').waitFor({ state: 'hidden' });
    assert.deepEqual([view.posts.at(-1).currency, view.posts.at(-1).cents], [currency, 1250]);
    assert.equal((await page.locator('#monthly strong').innerText()).replace(/\u00a0/g, ' '), shown);
  }
  await close();
}

async function shots(browser, folder) {
  fs.mkdirSync(folder, { recursive: true });
  const saved = [];
  await Promise.all([[1440, 900], [1024, 768], [390, 844]].flatMap(([width, height]) => [false, true].flatMap(dark => [false, true].map(async busy => {
    const now = day + (dark ? night : 0);
    const { page, close } = await open(browser, { width, height, dark, deviceScaleFactor: 2, data: state(now, busy), prs: { ...pulls, updatedAt: now } });
    await page.locator('.pr').first().waitFor();
    await page.locator('#orca-memory .bar').waitFor();
    const full = await page.evaluate(() => document.body.scrollHeight);
    await page.setViewportSize({ width, height: Math.max(height, full) }); // The body scrolls, so grow the window.
    await page.waitForTimeout(250);
    const file = path.join(folder, `d2-${width}-${dark ? 'dark' : 'light'}-${busy ? 'busy' : 'idle'}.png`);
    await page.screenshot({ path: file });
    saved.push(file);
    await close();
  }))));
  console.log('Saved', saved.length, 'screenshots');
}

async function check(engine) {
  const browser = await engine.launch();
  try {
    const [gray] = await Promise.all([layout(browser, engine.name()), modules(browser), recovery(browser), billing(browser)]);
    console.log(engine.name(), 'passed. 12px text contrast:', gray);
    if (engine === chromium && process.env.SHOTS) await shots(browser, process.env.SHOTS);
  } finally { await browser.close(); }
}
Promise.all([chromium, webkit].map(check)).catch(err => { console.error(err); process.exitCode = 1; });
