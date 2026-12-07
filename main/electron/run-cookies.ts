/**
 * Copying a person's logins for one site into the session a run works in. Pure over a small cookie-jar port, so the
 * rules are tested without a browser: which cookies count as the site's, how each is written again, and which changed
 * cookies go back when the run ends.
 */

/** The part of Electron's `Cookie` this file reads. */
export interface JarCookie {
  name: string;
  value: string;
  domain?: string;
  hostOnly?: boolean;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expirationDate?: number;
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
}

/** What `cookies.set` takes, for the cookies above. */
export interface JarSet {
  url: string;
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expirationDate?: number;
  sameSite?: JarCookie['sameSite'];
}

/** The part of Electron's `Session.cookies` this file uses. */
export interface CookieJar {
  get(filter: { url?: string }): Promise<JarCookie[]>;
  set(details: JarSet): Promise<void>;
}

const bareDomain = (domain: string | undefined): string => (domain ?? '').replace(/^\./, '').toLowerCase();

/** True when a cookie for `domain` belongs to the site `host`: the host itself or any name under it. */
export const domainInSite = (domain: string | undefined, host: string): boolean => {
  const d = bareDomain(domain);
  return d === host || d.endsWith(`.${host}`);
};

/** The host of a site key, which carries a port for an address with no registrable domain (`127.0.0.1:8080`). */
export const hostOfSite = (site: string): string => (site.startsWith('[') ? site.replace(/\]:\d+$/, ']') : site.replace(/:\d+$/, ''));

/** Names a cookie across jars: the same login is the same name on the same domain and path. */
export const cookieKey = (c: JarCookie): string => `${c.name}\n${bareDomain(c.domain)}${c.hostOnly ? '' : '.'}\n${c.path ?? '/'}`;

/**
 * The `set` that writes `cookie` again in another jar, host-only when it was, and over https only when it was secure.
 * With `onlyHost` it is host-only for that host whatever it was, so a login for one host of a guarded domain stays on it.
 */
export function setFor(cookie: JarCookie, onlyHost?: string): JarSet {
  const host = onlyHost ?? bareDomain(cookie.domain);
  const path = cookie.path ?? '/';
  return {
    url: `${cookie.secure ? 'https' : 'http'}://${host}${path}`,
    name: cookie.name,
    value: cookie.value,
    ...(cookie.hostOnly || onlyHost !== undefined ? {} : { domain: cookie.domain ?? host }),
    path,
    ...(cookie.secure !== undefined ? { secure: cookie.secure } : {}),
    ...(cookie.httpOnly !== undefined ? { httpOnly: cookie.httpOnly } : {}),
    ...(cookie.expirationDate !== undefined ? { expirationDate: cookie.expirationDate } : {}),
    ...(cookie.sameSite !== undefined ? { sameSite: cookie.sameSite } : {}),
  };
}

/** What one run has copied, kept so a cookie the site rotated on use can be noticed at the end. */
export class CopiedLogins {
  private readonly copied = new Map<string, JarCookie>();

  /**
   * Copies every cookie of `host`'s site, and every cookie a request to `url` would carry, from `from` to `to`.
   * httpOnly cookies are included. Returns how many were written; one the jar refuses is left out. With `exact`
   * (the site is one host of a guarded domain) only the cookies set for `host` itself and those a request to `url`
   * would carry are copied, and each is written host-only, so no sibling host of the domain receives it.
   */
  async copy(from: CookieJar, to: CookieJar, host: string, url: string, exact = false): Promise<number> {
    const [all, sent] = await Promise.all([from.get({}), from.get({ url })]);
    const wanted = new Map<string, JarCookie>();
    const own = (c: JarCookie): boolean => (exact ? bareDomain(c.domain) === host : domainInSite(c.domain, host));
    for (const c of [...all.filter(own), ...sent]) wanted.set(cookieKey(c), c);
    let written = 0;
    for (const [, cookie] of wanted) {
      try {
        await to.set(setFor(cookie, exact ? host : undefined));
        const kept = exact ? { ...cookie, domain: host, hostOnly: true } : cookie;
        this.copied.set(cookieKey(kept), kept);
        written++;
      } catch {
        // A cookie the jar will not hold (a prefix rule, a bad domain) is one login less, never a failed run.
      }
    }
    return written;
  }

  /**
   * The names of copied server-set (httpOnly) cookies whose value the run changed: a site that issues a new token on
   * each use. Nothing is written anywhere, since a cookie set during a run is never copied back to the person's session.
   */
  async rotated(from: CookieJar): Promise<string[]> {
    if (this.copied.size === 0) return [];
    const names: string[] = [];
    for (const cookie of await from.get({})) {
      const was = this.copied.get(cookieKey(cookie));
      if (was?.httpOnly && cookie.httpOnly && cookie.value !== was.value) names.push(cookie.name);
    }
    return names;
  }

  get size(): number {
    return this.copied.size;
  }
}
