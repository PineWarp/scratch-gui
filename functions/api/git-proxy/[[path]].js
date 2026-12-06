// Same-origin git smart-HTTP relay.
//
// Route:  /api/git-proxy/<host>/<path>[?<query>]
//         e.g. /api/git-proxy/gitee.com/owner/repo.git/info/refs?service=git-upload-pack
//
// That is exactly the URL isomorphic-git builds from its `corsProxy` option:
// it strips the scheme from the remote URL and joins with "/", so the scheme is
// re-added here. Do NOT accept the `…/https://host/…` shape: repeating the
// scheme is what makes the public cors.isomorphic-git.org answer 403 (its edge
// treats it as a suspicious URL) and the browser then reports a CORS failure.
//
// Why this exists instead of the public proxy:
//   * gitee.com sends no `Access-Control-Allow-Origin` on `info/refs` or
//     `git-receive-pack`, so a browser cannot reach it directly at all.
//   * push sends `Authorization: Basic <PAT>`; routing that through a third
//     party hands them the token. Here it stays on our own origin (and never
//     touches a log or a cache).
//
// Safety rails (the endpoint is public, so it must not become an open proxy):
//   * host allowlist below;
//   * path must be a git smart-HTTP endpoint (`info/refs`, `git-upload-pack`,
//     `git-receive-pack`);
//   * a request carrying a foreign `Origin` is refused (same-origin GETs send
//     no Origin at all, so this only blocks other sites using us).
//
// The dev server mirrors this route in webpack.config.js.

const ALLOWED_HOSTS = new Set([
    'gitee.com',
    'github.com',
    'gitlab.com',
    'codeberg.org',
    'bitbucket.org'
]);

// <anything>.git/info/refs  |  <anything>.git/git-upload-pack  |  .../git-receive-pack
const GIT_ENDPOINT_RE = /\/(?:info\/refs|git-upload-pack|git-receive-pack)$/;

const ROUTE_PREFIX = '/api/git-proxy/';

// Browsers cannot set User-Agent on a fetch; some git servers and WAFs behave
// better when the request looks like git instead of Chrome.
const UPSTREAM_USER_AGENT = 'git/2.43.0 (bilup-git-proxy)';

// Headers worth forwarding. Everything else (cookies, sec-*, accept-encoding,
// referer) is dropped on purpose: no credentials or page context should leak
// to the git host, and hop-by-hop headers must not be replayed.
const FORWARD_REQUEST_HEADERS = [
    'content-type',
    'accept',
    'git-protocol',
    'content-encoding'
];

const CORS_HEADERS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'Authorization, Content-Type, Accept, Git-Protocol',
    'access-control-max-age': '86400'
};

// Requests from the packaged desktop app arrive with a custom-scheme Origin
// (or `null`), not https. They are the main consumer of this relay, so they are
// allowed explicitly; everything else still has to be our own web origin.
const ALLOWED_ORIGIN_PATTERNS = [
    /^https?:\/\/(?:[a-z0-9-]+\.)*bilup\.org$/i,
    /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i,
    /^tw[_-]editor:\/\/[^/]*$/i,
    /^null$/i
];

const isAllowedOrigin = origin => ALLOWED_ORIGIN_PATTERNS.some(re => re.test(origin));

const badRequest = (message, status = 400) => new Response(message, {
    status,
    headers: {...CORS_HEADERS, 'content-type': 'text/plain; charset=utf-8'}
});

export const onRequest = async context => {
    const {request} = context;
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
        return new Response(null, {status: 204, headers: CORS_HEADERS});
    }

    if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'POST') {
        return badRequest('Method not allowed', 405);
    }

    // Same-origin callers send no Origin at all; the packaged desktop app sends
    // its custom scheme. Anything else is someone else's page driving us.
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin && !isAllowedOrigin(origin)) {
        return badRequest('Cross-origin use of this proxy is not allowed', 403);
    }

    if (!url.pathname.startsWith(ROUTE_PREFIX)) {
        return badRequest('Not a git proxy route');
    }

    const remainder = url.pathname.slice(ROUTE_PREFIX.length);
    let target;
    try {
        target = new URL(`https://${remainder}${url.search}`);
    } catch (e) {
        return badRequest('Malformed upstream URL');
    }

    if (!ALLOWED_HOSTS.has(target.hostname)) {
        return badRequest(`Host not allowed: ${target.hostname}`, 403);
    }

    if (!GIT_ENDPOINT_RE.test(target.pathname)) {
        return badRequest('Only git smart-HTTP endpoints are proxied', 403);
    }

    const headers = new Headers();
    for (const name of FORWARD_REQUEST_HEADERS) {
        const value = request.headers.get(name);
        if (value) headers.set(name, value);
    }
    const auth = request.headers.get('authorization');
    if (auth) headers.set('authorization', auth);
    headers.set('user-agent', UPSTREAM_USER_AGENT);

    const init = {
        method: request.method,
        headers,
        // Git servers routinely 301 `repo` -> `repo.git` and `http` -> `https`;
        // following here keeps the browser on our origin for the whole exchange.
        redirect: 'follow'
    };
    if (request.method === 'POST' && request.body) {
        init.body = request.body;
        // Required by fetch implementations that check it (undici / Node) and
        // ignored by the Workers runtime; without it the upload is rejected
        // before it ever leaves the edge.
        init.duplex = 'half';
    }

    let upstream;
    try {
        upstream = await fetch(target.toString(), init);
    } catch (e) {
        return badRequest(`Upstream fetch failed: ${e && e.message ? e.message : e}`, 502);
    }

    const responseHeaders = new Headers(CORS_HEADERS);
    const contentType = upstream.headers.get('content-type');
    if (contentType) responseHeaders.set('content-type', contentType);
    // git advertisements and packfiles are per-request; never let an edge or
    // the browser cache them (a stale advertisement breaks push).
    responseHeaders.set('cache-control', 'no-store');

    // Status and body are passed through untouched — isomorphic-git reads the
    // 401 / 403 / 404 to decide whether to prompt for credentials.
    return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: responseHeaders
    });
};
