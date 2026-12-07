/** How one other open page is shown to the model: its address and text only when the person ticked it. */

import type { OpenPage } from './open-pages.js';
import { openPageForModel } from './private-page.js';
import { siteNameOf } from '../host-lib.js';
import type { ActionDigest } from './types.js';

/** `digest` as an `OpenPage`: a page not `ticked` keeps only its title (masked when the page is private) and site name. */
export function openPageView(digest: ActionDigest, ticked: boolean, allowSecrets: boolean): OpenPage {
  const shown = openPageForModel(digest, allowSecrets);
  const site = siteNameOf(digest.url) ?? 'unknown site';
  return ticked ? { read: true, site, url: shown.url, title: shown.title, excerpt: shown.excerpt } : { read: false, site, title: shown.title };
}
