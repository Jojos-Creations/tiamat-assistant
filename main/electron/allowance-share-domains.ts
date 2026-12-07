/** The "share the site's name" switch in Settings, for adventure outcomes: off unless the person turns it on. */

import { hostSettings } from '../../host-lib.js';

const SHARE_DOMAINS_FILE = 'share-adventure-domains.json';

export function shareAdventureDomains(): boolean {
  return hostSettings().read<boolean>(SHARE_DOMAINS_FILE, false, (p): p is boolean => typeof p === 'boolean');
}

export function setShareAdventureDomains(on: boolean): void {
  hostSettings().write(SHARE_DOMAINS_FILE, on === true);
}
