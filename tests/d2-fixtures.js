'use strict';
// Fictional data only: no real account, bill, task or repository.
const day = Date.UTC(2026, 11, 30, 12);
const G = 1024 ** 3;
const limits = (now, rows) => ({ updatedAt: now, windows: rows.map(([label, usedPercent, hours]) => ({ label, usedPercent, resetsAt: hours == null ? null : now / 1000 + hours * 3600, updatedAt: now })) });

function state(now, busy, over = {}) {
  return {
    now, waitSec: 120, local: false, reviewWindow: { start: now - 6 * 3600000 },
    billing: { claude: { plan: 'Demo Plus', currency: 'CHF', cents: 3450 } },
    usage: {
      claude: limits(now, [['5 hours', 100, 4], ['Weekly', 38, 48]]),
      antigravity: limits(now, [['5 hours', 23, 4], ['Weekly', 50, 48]]),
      codex: limits(now, [['5 hours', 19, 4], ['Weekly', 44, 48]]),
      cursor: limits(now, [['5 hours', 31, 4], ['Weekly', 62, 48]]),
      grok: limits(now, [['5 hours', 27, 4], ['Weekly', 56, 48]])
    },
    usageStatus: {}, reports: { sources: {} }, hookConfig: { claude: 'configured', codex: 'configured', cursor: 'configured' },
    history: { days: [{ date: '2026-12-30', count: 8 }], week: { sources: { claude: 14, codex: 9, cursor: 4, grok: 2 }, since: null } },
    sessions: busy ? [approval(now, 1, '检查组件间距'), task(now, 'codex', '核对用量布局', 20), task(now, 'cursor', '整理测试结果', 180)] : [],
    ...over
  };
}
const approval = (now, n, title, message = '') => ({
  id: 'claude:demo:' + n, source: 'claude', status: 'needs_action', title, message, updatedAt: now - 5000, startedAt: now - 60000,
  approval: { aid: 'demo-' + n, tool: 'Bash', command: 'npm run demo -- ' + n, expiresAt: now + 120000 }
});
const task = (now, source, title, seconds) => ({ id: source + ':demo', source, status: 'running', title, startedAt: now - seconds * 1000, updatedAt: now - 1000 });
const pulls = {
  status: 'ok', total: 5, updatedAt: day,
  items: [['Tidy card spacing', 'demo-app', 12], ['Add a dark theme to settings', 'demo-site', 8], ['Update sample data', 'demo-kit', 3]]
    .map(([title, repo, number]) => ({ title, repo, number, url: `https://github.com/example/${repo}/pull/${number}` }))
};
const memory = { orca: 1.2 * G, agents: 3.4 * G, used: 19 * G, total: 32 * G, timestamp: day };
module.exports = { day, state, approval, task, limits, pulls, memory };
