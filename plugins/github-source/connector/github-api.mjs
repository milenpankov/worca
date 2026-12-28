const API = 'https://api.github.com';

function headers(token, extra = {}) {
  return {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'user-agent': 'worca-cc-github-source',
    'x-github-api-version': '2022-11-28',
    ...extra,
  };
}

function err(kind, message) {
  return Object.assign(new Error(message), { kind });
}

function rateLimitMessage(res, detail) {
  const exhausted = res.headers.get('x-ratelimit-remaining') === '0';
  const after = res.headers.get('retry-after');
  const limited = res.status === 429
    || (res.status === 403 && (exhausted || after !== null || /rate limit|abuse detection/i.test(detail)));
  if (!limited) return null;
  if (exhausted) {
    const reset = res.headers.get('x-ratelimit-reset');
    return `GitHub rate limit exhausted${reset ? ` (resets at epoch ${reset})` : ''}`;
  }
  return /^\d+$/.test(after || '') ? `GitHub rate limit reached (retry after ${after}s)`
    : 'GitHub rate limit reached: wait a few minutes and try again';
}

export async function ghFetch(gh, path, init = {}) {
  const url = path.startsWith('http') ? path : API + path;
  const token = gh.token;
  let res;
  try {
    res = await gh.fetch(url, {
      method: init.method || 'GET',
      headers: headers(token, init.headers),
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  } catch (e) {
    throw err('network', `GitHub unreachable: ${e?.message || e}`);
  }
  if (res.status === 304) return { status: 304, headers: res.headers, json: null };
  if (res.status === 401) throw err('auth', 'GitHub token invalid or expired');
  if (!res.ok) {
    let detail = '';
    try { detail = String((await res.json())?.message || ''); } catch {}
    const about = { status: res.status, detail };
    const limit = rateLimitMessage(res, detail);
    if (limit) throw Object.assign(err('rate-limit', limit), about);
    throw Object.assign(
      err('plugin', `GitHub API ${res.status}${detail ? `: ${detail}` : ''} (${init.method || 'GET'} ${url})`),
      about,
    );
  }
  return { status: res.status, headers: res.headers, json: await res.json() };
}
