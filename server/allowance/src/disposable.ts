/**
 * Throwaway-inbox domains refused for email sign-in: the common public ones, so making accounts by the dozen takes
 * more than a disposable address. A determined farmer still gets through; the per-device welcome limit covers that.
 */
const THROWAWAY = new Set([
  '10minutemail.com', 'discard.email', 'dispostable.com', 'emailondeck.com', 'fakeinbox.com', 'getnada.com',
  'guerrillamail.com', 'guerrillamail.net', 'guerrillamailblock.com', 'mailinator.com', 'maildrop.cc', 'mailnesia.com',
  'mintemail.com', 'mohmal.com', 'sharklasers.com', 'spamgourmet.com', 'temp-mail.org', 'tempmail.dev', 'tempr.email',
  'throwawaymail.com', 'trashmail.com', 'yopmail.com', 'grr.la', 'mailpoof.com', 'moakt.com', 'tmail.ws',
]);

export function isThrowawayDomain(domain: string): boolean {
  const d = domain.toLowerCase();
  for (const t of THROWAWAY) if (d === t || d.endsWith(`.${t}`)) return true;
  return false;
}
