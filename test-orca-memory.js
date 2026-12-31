'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { createReader } = require('./orca-memory');

async function test() {
  const MB = 1024 ** 2;
  const result = {
    app: { memory: 1638 * MB }, agentProcesses: { memory: 6349 * MB },
    totalMemory: 8006 * MB, host: { totalMemory: 32768 * MB }, workspace: 'private'
  };
  let now = 1000, calls = 0;
  const read = createReader(async (cmd, args, options) => {
    calls++;
    assert.equal(cmd, 'orca');
    assert.deepEqual(args, ['diagnostics', 'memory', '--json']);
    assert.match(options.env.PATH, /Orca\.app\/Contents\/Resources\/bin/);
    if (calls > 1) throw Error('unavailable');
    return { stdout: JSON.stringify({ result }) };
  }, () => now);
  assert.equal(calls, 0);
  const first = read();
  assert.equal(first, read());
  const sample = await first;
  assert.deepEqual(sample, { orca: 1638 * MB, agents: 6349 * MB, used: 8006 * MB,
    total: 32768 * MB, timestamp: now });
  now += 29999;
  assert.equal(await read(), sample);
  now++;
  assert.equal(await read(), null);
  assert.equal(await read(), null);
  assert.equal(calls, 2);

  for (const invalid of [{}, { app: null }, { totalMemory: '12' }, { totalMemory: 1 },
    { host: { totalMemory: 0 } }, { totalMemory: Number.MAX_SAFE_INTEGER + 1 },
    { agentProcesses: { memory: -1 } }, { app: { memory: 1.5 } }]) {
    const stdout = JSON.stringify({ result: Object.keys(invalid).length ? { ...result, ...invalid } : {} });
    assert.equal(await createReader(async () => ({ stdout }))(), null);
  }
  assert.equal(await createReader(async () => ({ stdout: 'bad' }))(), null);
  let killed;
  const timeout = createReader(async (_, __, options) => {
    try {
      return await require('node:util').promisify(require('node:child_process').execFile)(
        process.execPath, ['-e', 'setTimeout(()=>{}, 10000)'], options);
    } catch (error) { killed = error.killed; throw error; }
  });
  assert.equal(await timeout(), null);
  assert.equal(killed, true);

  const html = fs.readFileSync(__dirname + '/index.html', 'utf8');
  const doc = new JSDOM(html).window.document;
  const box = doc.getElementById('orca-memory');
  const render = vm.runInNewContext(html.slice(html.indexOf('function renderMemory('),
    html.indexOf('function watchMemory(')) + 'renderMemory', {
    $: id => doc.getElementById(id),
    el: (tag, cls, text) => Object.assign(doc.createElement(tag), {className: cls || '', textContent: text || ''})
  });
  render(sample);
  assert.equal(box.querySelector('strong').textContent, '7.8 / 32 GB');
  assert.equal(box.querySelector('small').textContent, 'Orca 1.6 GB Agents 6.2 GB Other 19 MB');
  assert.equal(box.querySelectorAll('.bar i').length, 3);
  assert.equal(box.closest('[aria-live]'), null);
  render({ ...sample, used: sample.orca + sample.agents - MB });
  assert.match(box.textContent.trim(), /Other 0 MB$/);
  render({ ...sample, agents: MB });
  const fill = box.querySelector('.memory-fill');
  assert.equal(fill.children.length, 3);
  assert.ok(Math.abs(parseFloat(fill.style.width) - sample.used / sample.total * 100) < 0.0001);
  assert.match(html, /#orca-memory .memory-fill.*border-radius:inherit;overflow:hidden/);
  assert.equal(box.parentElement.id, 'usage');
  assert.equal(doc.querySelector('.spend #orca-memory'), null);
  assert.match(box.querySelector('img').src, /^data:image\/png;base64,/);
  render(null);
  assert.equal(box.querySelector('.usage-name').textContent, 'Orca');
  assert.equal(box.querySelector('.window-name').textContent, 'Memory');
  assert.equal(box.querySelector('strong').textContent, '—');
  assert.equal(box.querySelector('.bar,small'), null);
  console.log('Orca memory checks passed');
}
test().catch(error => { console.error(error); process.exitCode = 1; });
