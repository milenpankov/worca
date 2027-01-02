const refuse = (message) => Object.assign(new Error(message), { kind: 'plugin', field: 'server' });

export function parseServer(input) {
  const trimmed = String(input ?? '').trim();
  if (/^[a-z][a-z0-9+.-]*:\/\/\/*$/i.test(trimmed)) throw refuse(`Server: "${trimmed}" is not a server address`);
  const raw = trimmed.replace(/\/$/, '');
  if (!raw) return { host: 'github.com', apiBase: 'https://api.github.com', web: 'https://github.com' };
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(raw);
  if (scheme && scheme[1].toLowerCase() !== 'https') {
    throw refuse(`Server: only https addresses are supported ("${raw}")`);
  }
  let url;
  try { url = new URL(scheme ? raw : `https://${raw}`); } catch { throw refuse(`Server: "${raw}" is not a server address`); }
  if (url.username || url.password) throw refuse(`Server: enter the server only, without a user name ("${raw}")`);
  if (url.pathname !== '/' && url.pathname !== '') {
    throw refuse(`Server: enter the server only, without a path such as /api/v3 or /owner/repo ("${raw}")`);
  }
  if (url.search || url.hash) throw refuse(`Server: enter the server only, without ?query or #fragment ("${raw}")`);
  if (!url.hostname) throw refuse(`Server: "${raw}" is not a server address`);
  let host = url.host.toLowerCase();
  if (host === 'www.github.com' || host === 'api.github.com') host = 'github.com';
  const ghe = /^([^.:]+)\.ghe\.com(:\d+)?$/.exec(host);
  const apiBase = host === 'github.com' ? 'https://api.github.com'
    : ghe ? `https://api.${ghe[1]}.ghe.com${ghe[2] || ''}`
      : `https://${host}/api/v3`;
  return { host, apiBase, web: `https://${host}` };
}
