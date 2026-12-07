/**
 * The practice-host test of a press destination (addons/assistant/act/plain-destination.ts): the address must resolve to a host that
 * only echoes, and not be a redirect on it. Pure.
 */

/** Hosts that only echo what they are sent: a practice form posted there pays, signs up and sends nothing. Exact names, no subdomains. */
export const PRACTICE_HOSTS: ReadonlySet<string> = new Set(['httpbin.org', 'httpbingo.org', 'postman-echo.com', 'localhost', '127.0.0.1']);

/** An address as a web address, resolved against the page's own, or null when it does not parse or is not http(s). */
export function webAddress(url: string | undefined, base?: string): URL | null {
  try {
    const u = new URL(url ?? '', base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
}

/**
 * Whether a practice-host address could hand the press on to another host: a path that says redirect, or any query value
 * that is itself a web address (httpbin's /redirect-to?url=..., a ?next= or ?return=). Those ask, whatever the host.
 */
function redirectLike(u: URL): boolean {
  let path: string;
  try {
    path = decodeURIComponent(u.pathname);
  } catch {
    return true;
  }
  if (/redirect/i.test(path)) return true;
  for (const value of u.searchParams.values()) if (/^\s*https?:/i.test(value) || /^\s*\/\//.test(value)) return true;
  return false;
}

/** Whether an address resolves to a practice host and is not a redirect on it. */
export function practiceAddress(url: string | undefined, pageUrl: string): boolean {
  const u = webAddress(url, pageUrl);
  return u !== null && PRACTICE_HOSTS.has(u.hostname) && !redirectLike(u);
}

