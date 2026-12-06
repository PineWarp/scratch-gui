// Shared HTTP Basic auth builder for git remote operations (push / pull / clone).
//
// The same rule used to be copy-pasted in three places (the git-modal push
// handler, the git-modal clone handler and the File-menu gitAuth) with subtle
// differences between them. Keeping it in one place guarantees the three entry
// points authenticate identically.
//
// Convention:
//   - empty token       -> returns null, i.e. anonymous / unauthenticated.
//     Callers may simply pass null as onAuth; isomorphic-git then performs the
//     request without credentials. Note Gitee answers 401 "Unauthorized" for an
//     anonymous push, so a missing token looks exactly like a wrong one.
//   - explicit username -> used verbatim (the Remote panel's "用户名" field).
//   - otherwise         -> a host-specific placeholder, then `fallbackUsername`
//     (the commit author name — the historical behaviour, kept for Gitea /
//     GitLab / self-hosted servers where the login and the author often match).
//
// Why the placeholder is host-specific (measured against gitee.com, 2026-12-06):
//   * Gitee validates the basic-auth username against the token owner:
//       oauth2 : <PAT>   -> 200
//       <owner>: <PAT>   -> 200
//       anything else    -> 403 "The token username invalid" (empty username and
//                           GitHub's 'x-access-token' included)
//     The commit author name is a display name — frequently Chinese — so using
//     it as the username produces a 403, never a 401.
//   * Gitee answers 401 "Unauthorized" when no credentials are sent at all,
//     which is why an empty token surfaces as an opaque 401.
//   * GitHub only reads the password, so 'x-access-token' stays as the neutral
//     placeholder for every other host.
//
// isomorphic-git calls onAuth with the *unproxied* remote URL (see
// GitRemoteHTTP.discover), so the host can be read straight from it.

const USERNAME_BY_HOST = {
    'gitee.com': 'oauth2'
};

const FALLBACK_USERNAME = 'x-access-token';

// Where the Remote panel stores the account login. Kept here so both auth
// consumers (the git window and the File-menu push) read the same key.
const REMOTE_USERNAME_KEY = 'mw:git-remote-username';

// Hosts that never accept an anonymous push. Used to turn the silent
// "no token → anonymous → 401" into an actionable message instead of letting
// the user debug a 401 that has nothing to do with credentials.
const FORGE_HOSTS = new Set([
    'gitee.com',
    'github.com',
    'gitlab.com',
    'codeberg.org',
    'bitbucket.org'
]);

const hostOfUrl = url => {
    try {
        return new URL(String(url)).hostname.toLowerCase();
    } catch (e) {
        return '';
    }
};

const buildHttpAuth = ({token = '', username = '', fallbackUsername = ''} = {}) => {
    const tk = String(token || '').trim();
    // `'null'` / `'undefined'` are what a missing value turns into once it is
    // string-concatenated into a credential ("Basic base64('user:' + null)").
    // Sending that produces a real 401 from the server — "Incorrect username or
    // password" — which sends everyone looking for a token problem that does not
    // exist. Treat it as no token so the caller reports "no credentials" instead.
    if (!tk || tk === 'null' || tk === 'undefined') return null;
    const explicit = String(username || '').trim();
    const fallback = String(fallbackUsername || '').trim();
    return url => ({
        username: explicit || USERNAME_BY_HOST[hostOfUrl(url)] || fallback || FALLBACK_USERNAME,
        password: tk
    });
};

const isForgeHost = url => FORGE_HOSTS.has(hostOfUrl(url));

export {hostOfUrl, isForgeHost, REMOTE_USERNAME_KEY};
export default buildHttpAuth;
