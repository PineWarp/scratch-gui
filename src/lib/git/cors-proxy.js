// Where each remote's git HTTP traffic gets relayed.
//
// Why a proxy at all: neither gitee.com nor github.com sends an
// `Access-Control-Allow-Origin` header on the smart-HTTP endpoints
// (`GET <repo>.git/info/refs?service=git-upload-pack`, `POST .../git-receive-pack`),
// so a browser cannot talk to them directly. Every clone / fetch / pull / push
// has to be relayed by something that does send CORS headers.
//
// Two relay options:
//
//   1. `https://cors.isomorphic-git.org` — the public free service the library
//      ships with. Works for GitHub, but it is a shared service with no SLA and
//      its edge rejects URLs that look suspicious: a proxied URL that repeats
//      the scheme (`…/https://gitee.com/…` instead of `…/gitee.com/…`) is
//      answered with a Cloudflare "you have been blocked" 403 that carries no
//      CORS headers. The browser then reports the failure twice:
//      "blocked by CORS policy: No 'Access-Control-Allow-Origin'" and
//      "net::ERR_FAILED 403". Worse, pushes through it hand the user's PAT
//      (`Authorization: Basic …`) to a third party.
//
//   2. `/api/git-proxy/<host>/<path>` — our own Cloudflare Pages Function
//      (see functions/api/git-proxy/[[path]].js). Same origin, host allowlist,
//      git-path allowlist, forwards the request verbatim (method, body,
//      Authorization). This is what Gitee needs, and it keeps credentials on
//      our own infrastructure.
//
// Selection is a table, not a chain of ifs: a new host is one line. Everything
// that is not listed keeps the historical public proxy, so a deployment without
// the Pages Function cannot regress GitHub / GitLab.
/* global location */

import {getItem as getStorageItem, setItem, removeItem} from '../utils/safe-storage.js';

const PUBLIC_PROXY = 'https://cors.isomorphic-git.org';
const SAME_ORIGIN_ROUTE = '/api/git-proxy';

// Where the relay lives in production. The packaged desktop app serves the
// editor from `tw-editor://`, so `location.origin` is not a usable base — it
// calls the deployed Function instead (which explicitly allows that Origin).
//
// The host is `com.bilup.org`: that is what the `web` branch is served from on
// Cloudflare Pages, and CI copies `functions/` to that branch's root so
// `/api/git-proxy` actually executes (see .github/workflows/CI.yml, "Deploy to
// web branch"). NOT `www.bilup.org` — that host serves the Hugo marketing site
// and answers every path with an HTML page, which isomorphic-git reports as
// "Remote did not reply using the 'smart' HTTP protocol".
const HOSTED_PROXY_ORIGIN = 'https://com.bilup.org';

// hostname -> relay kind. 'own' = our /api/git-proxy Function.
// Only Gitee is listed on purpose: GitHub / GitLab already work through the
// public proxy, and listing them here would make this change a regression on
// any deployment that does not ship the Pages Function.
const HOST_RELAYS = {
    'gitee.com': 'own'
};

// A user-supplied relay wins over everything below. Lets a self-hosted /
// blocked-network deployment point at its own worker without a rebuild, and
// lets us test the proxy from the dev server.
const OVERRIDE_KEY = 'mw:git-cors-proxy';

const readLocal = key => {
    try {
        const value = getStorageItem(key);
        return value === null ? '' : String(value).trim();
    } catch (e) {
        return '';
    }
};

// `location` is absent under Node (unit tests / SSR), hence the guard.
const ownProxy = () => {
    if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol)) {
        return `${location.origin}${SAME_ORIGIN_ROUTE}`;
    }
    // Desktop shell / file:// / any non-http origin: use the deployed relay.
    return `${HOSTED_PROXY_ORIGIN}${SAME_ORIGIN_ROUTE}`;
};

const parseRemoteUrl = url => {
    if (!url) return null;
    try {
        return new URL(String(url).trim());
    } catch (e) {
        return null;
    }
};

const hostOf = url => {
    const parsed = parseRemoteUrl(url);
    return parsed ? parsed.hostname.toLowerCase() : '';
};

// Public entry point used by every network operation in browser-git.js.
const corsProxyForUrl = url => {
    const override = readLocal(OVERRIDE_KEY);
    if (override) return override;

    const relay = HOST_RELAYS[hostOf(url)];
    if (relay === 'own') {
        return ownProxy();
    }
    return PUBLIC_PROXY;
};

const getProxyOverride = () => readLocal(OVERRIDE_KEY);

const setProxyOverride = value => {
    const trimmed = String(value || '').trim();
    if (!trimmed) {
        removeItem(OVERRIDE_KEY);
        return;
    }
    setItem(OVERRIDE_KEY, trimmed);
};

export {
    PUBLIC_PROXY,
    SAME_ORIGIN_ROUTE,
    HOST_RELAYS,
    OVERRIDE_KEY,
    corsProxyForUrl,
    getProxyOverride,
    setProxyOverride,
    hostOf
};
