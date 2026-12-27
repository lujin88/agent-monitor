// The access token is sent to this address, so only this Mac (loopback HTTP) is accepted;
// anything else falls back to the local default.
function localMonitorUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return u;
  } catch (_) {}
  return new URL('http://127.0.0.1:7777');
}

module.exports = { localMonitorUrl };
