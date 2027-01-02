import { execFileSync } from 'node:child_process';

const spawnGh = (host) =>
  execFileSync('gh', ['auth', 'token', '--hostname', host], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });

export function ghAuthToken(host, run = spawnGh) {
  let detail;
  try {
    const out = String(run(host) || '').trim();
    if (out) return out;
    detail = 'gh auth token printed nothing';
  } catch (e) {
    if (e?.code === 'ENOENT') {
      throw Object.assign(new Error(`no token is set for ${host} and the gh CLI is not installed`), { kind: 'auth' });
    }
    detail = String(e?.stderr || '').trim() || e?.message || String(e);
  }
  throw Object.assign(
    new Error(`no token is set for ${host} and "gh auth token --hostname ${host}" gave none: ${detail}. Run "gh auth login --hostname ${host}" or add a token`),
    { kind: 'auth' },
  );
}
