'use strict';
// Open pull requests waiting on the signed-in GitHub user, read through the gh CLI.
// gh keeps its own login: no token, account name or gh error text ever leaves this module.
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);

const FRESH_MS = 5 * 60000, RETRY_MS = 60000, SHOWN = 3;
const QUERY = `query{search(type:ISSUE,first:${SHOWN},query:"is:pr is:open draft:false archived:false author:@me sort:updated-desc"){issueCount nodes{...on PullRequest{number title url repository{name}}}}}`;
const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;

function parse(stdout) {
  const { issueCount, nodes } = JSON.parse(stdout).data.search;
  if (!Number.isSafeInteger(issueCount) || issueCount < 0 || !Array.isArray(nodes)) throw Error('unexpected response');
  const items = nodes.filter(n => n && PR_URL.test(n.url) && Number.isSafeInteger(n.number))
    .map(n => ({ number: n.number, title: String(n.title || '').slice(0, 200), repo: String(n.repository?.name || '').slice(0, 100), url: n.url }));
  return { total: Math.max(issueCount, items.length), items };
}
function failure(err) {
  if (err.code === 'ENOENT') return 'missing';
  // gh exits with 4 when it has no login; an expired login answers 401.
  if (err.code === 4 || /gh auth login|HTTP 401|Bad credentials/i.test(String(err.stderr || ''))) return 'signed_out';
  return 'unavailable';
}
// Runs only when a visible dashboard asks. Every dashboard shares one request and its result.
function createReader(execute = run, now = Date.now) {
  let pending = null, result = null, next = 0;
  return function read() {
    if (process.env.MONITOR_GITHUB === 'off') return Promise.resolve({ status: 'disabled', total: 0, items: [] });
    if (pending) return pending;
    if (result && now() < next) return Promise.resolve(result);
    pending = Promise.resolve().then(() => execute('gh', ['api', 'graphql', '-f', 'query=' + QUERY], {
      timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', PATH: [
        process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'
      ].filter(Boolean).join(':') }
    })).then(({ stdout }) => {
      result = { status: 'ok', ...parse(stdout), updatedAt: now() };
      next = now() + FRESH_MS;
    }).catch(err => {
      const status = failure(err);
      // Offline keeps the last list, labelled with its age. A signed-out list is dropped.
      result = status === 'unavailable' && result?.updatedAt ? { ...result, status } : { status, total: 0, items: [] };
      next = now() + RETRY_MS;
    }).then(() => result).finally(() => { pending = null; });
    return pending;
  };
}

module.exports = { createReader, read: createReader() };
