const MAX_HOPS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const UNREACHABLE = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);
const UNTRUSTED = new Set(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID']);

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

export function createClient({ host, apiBase, token, fetch }) {
  return { host, apiBase, token, fetch };
}

export function insideApi(url, apiBase) {
  let target;
  let base;
  try { target = new URL(url); base = new URL(apiBase); } catch { return false; }
  if (target.origin !== base.origin) return false;
  const basePath = base.pathname.replace(/\/+$/, '');
  return !basePath || target.pathname === basePath || target.pathname.startsWith(`${basePath}/`);
}

export function describeNetworkError(e, host) {
  const code = e?.cause?.code || e?.code || '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return `${host} could not be found. Check the server address, or connect to the VPN or network it needs`;
  }
  if (UNREACHABLE.has(code)) return `${host} did not answer. It may need a VPN or a proxy (HTTPS_PROXY)`;
  if (UNTRUSTED.has(code)) {
    return `${host} presented a certificate this computer does not trust (${code}). Ask for your company's CA certificate and point NODE_EXTRA_CA_CERTS at it`;
  }
  return `${host} unreachable: ${e?.cause?.message || e?.message || e}`;
}

export async function ghFetch(client, path, init = {}) {
  const { host, apiBase } = client;
  const method = init.method || 'GET';
  let url = path.startsWith('/') ? apiBase + path : path;
  if (!insideApi(url, apiBase)) {
    throw err('plugin', `refused to send the token for ${host} to ${new URL(url).origin}: that is not ${host}'s API`);
  }
  let verb = method;
  let body = init.body !== undefined ? JSON.stringify(init.body) : undefined;
  const token = await client.token();
  let res;
  for (let hop = 0; ; hop++) {
    try {
      res = await client.fetch(url, {
        method: verb,
        headers: headers(token, init.headers),
        redirect: 'manual',
        ...(body !== undefined ? { body } : {}),
      });
    } catch (e) {
      throw err('network', describeNetworkError(e, host));
    }
    if (!REDIRECTS.has(res.status)) break;
    const location = res.headers.get('location');
    if (!location) break;
    if (hop >= MAX_HOPS) throw err('plugin', `${host} redirected too many times`);
    let target;
    try { target = new URL(location, url).href; } catch { throw err('plugin', `${host} sent a redirect that is not an address`); }
    if (!insideApi(target, apiBase)) {
      throw err('plugin', `${host} redirected to ${new URL(target).origin}, which is not its API; the request was not sent there and the token stayed with ${host}`);
    }
    url = target;
    if (res.status !== 307 && res.status !== 308 && verb !== 'GET') { verb = 'GET'; body = undefined; }
  }
  if (res.status === 304) return { status: 304, headers: res.headers, json: null };
  if (res.status === 401) throw err('auth', `the token for ${host} is invalid or expired`);
  if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
    const reset = res.headers.get('x-ratelimit-reset');
    throw err('rate-limit', `${host} rate limit exhausted${reset ? ` (resets at epoch ${reset})` : ''}`);
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json())?.message || ''; } catch {}
    throw Object.assign(
      err('plugin', `${host} API ${res.status}${detail ? `: ${detail}` : ''} (${method} ${url})`),
      { status: res.status, detail },
    );
  }
  return { status: res.status, headers: res.headers, json: await res.json() };
}
