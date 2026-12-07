/** The site name `siteNameOf` gives, except under a guarded domain, where it is the host, as the run's own site keys are. */
import { guardedDomainOf, guardedHostKey } from './site-guard.js';
import { siteNameOf } from '../host-lib.js';

export function siteNameIn(url: string, guarded?: ReadonlySet<string>): string | null {
  return guarded && guardedDomainOf(url, guarded) !== null ? guardedHostKey(new URL(url).hostname.replace(/\.+$/, '')) : siteNameOf(url);
}
