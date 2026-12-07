import type { WallDetection } from './walls.js';

/**
 * Layer B. Injected into the live page every turn. READS known CAPTCHA/
 * challenge vendor fingerprints only — iframe srcs and class/id names
 * published by each vendor's own embed docs — plus a body-text fallback, and
 * reports which one it found. See the file header: this script never
 * queries for, let alone touches, any widget's own submit control.
 */
export const CHALLENGE_MARKER_SCRIPT = `(() => {
  // A widget only stops a person when it is drawn: ft.com keeps a reCAPTCHA frame at display:none on every page,
  // and counting it handed a readable page to the person for half an hour. A challenge script has no box to check.
  // Invisible reCAPTCHA draws only its 256x60 corner badge (size=invisible), and a widget declared data-size=invisible
  // (a sign-in button carrying reCAPTCHA v2 invisible) draws nothing of its own; a puzzle either escalates to is a
  // frame of its own, which still counts.
  function shown(el) {
    if (el.tagName === 'SCRIPT') return true;
    if (/[?&]size=invisible/.test(el.src || '')) return false;
    if (el.getAttribute && el.getAttribute('data-size') === 'invisible') return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  }
  function present(sel) {
    try { return Array.from(document.querySelectorAll(sel)).some(shown); } catch (e) { return false; }
  }
  // Stricter than shown(), for the vendor-neutral rules: a person could see it. At least min x min pixels (a hidden
  // 1x1 preload frame is not), not see-through, and at least partly inside the window (not parked at left:-9999px).
  function drawn(el, min) {
    if (/[?&]size=invisible/.test(el.src || '')) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) <= 0.05) return false;
    if (!(r.width >= min && r.height >= min)) return false;
    return r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight;
  }
  function all(sel) {
    try { return Array.from(document.querySelectorAll(sel)).slice(0, 3000); } catch (e) { return []; }
  }
  const checks = [
    ['reCAPTCHA', 'iframe[src*="recaptcha"], .g-recaptcha, #g-recaptcha-response'],
    ['hCaptcha', 'iframe[src*="hcaptcha"], .h-captcha'],
    ['Cloudflare Turnstile', 'iframe[src*="challenges.cloudflare.com"], .cf-turnstile, #cf-chl-widget, #challenge-form'],
    ['DataDome', 'iframe[src*="captcha-delivery.com"]'],
    // The script AWS WAF loads only to show a person its interactive puzzle; the silent challenge script is a different file.
    ['AWS WAF CAPTCHA', 'script[src*="captcha.awswaf.com"]'],
  ];
  for (const [name, sel] of checks) {
    if (present(sel)) return JSON.stringify({ present: true, reason: name + ' widget present' });
  }
  // Any vendor: a drawn frame whose src or name says captcha or challenge. Never its title: a video embed's title is
  // the video's name ("Why CAPTCHAs Are Getting Harder", "Ice Bucket Challenge").
  for (const el of all('iframe[src*="captcha" i], iframe[src*="challenge" i], iframe[name*="captcha" i]')) {
    if (drawn(el, 30)) return JSON.stringify({ present: true, reason: 'a captcha frame is drawn' });
  }
  // The page's own title while a check runs, matched whole: "Are You Human? - Wikipedia" is an article.
  const title = (typeof document.title === 'string' ? document.title : '').trim();
  if (/^(just a moment(\\.\\.\\.|\\u2026)?|checking your browser(\\.\\.\\.|\\u2026)?|attention required!?( \\| cloudflare)?|verify(ing)? (that )?you are (a )?human\\.?|human verification|access denied|access to this page has been denied\\.?|are you a robot\\??)$/i.test(title)) {
    return JSON.stringify({ present: true, reason: 'page title is a bot check: ' + title.slice(0, 60) });
  }
  // Phrases only a check uses count anywhere in the body. "I am human" alone does not: a blog post can say it.
  const bodyText = (document.body ? document.body.innerText : '').toLowerCase();
  if (/verify you are human|checking your browser|are you a robot|complete the (security )?check/.test(bodyText)) {
    return JSON.stringify({ present: true, reason: 'body text asks to verify you are human' });
  }
  // A check drawn as a button or checkbox whose whole name is the check's own words. Never a link: Wikipedia titles
  // a link to the song "I Am Not a Robot" with the song's name. The floor is 12px, not 30, so a native 13px checkbox
  // labelled "I am human" counts.
  const phrases = ['i am human', "i'm human", 'i am not a robot', "i'm not a robot", 'verify you are human', 'press and hold', 'press & hold'];
  function nameOf(el) {
    let name = (el.getAttribute && el.getAttribute('aria-label')) || '';
    if (!name.trim() && el.tagName === 'INPUT') {
      name = String(el.type).toLowerCase() === 'checkbox' ? Array.from(el.labels || []).map((l) => l.innerText || '').join(' ') : String(el.value || '');
    }
    if (!name.trim()) name = el.innerText || '';
    return name.replace(/\\u2019/g, "'").replace(/\\s+/g, ' ').trim().toLowerCase();
  }
  for (const el of all('button, input[type="button" i], input[type="submit" i], input[type="checkbox" i], [role="button"], [role="checkbox"]')) {
    if (el.tagName === 'A') continue;
    const name = nameOf(el);
    if (phrases.includes(name) && drawn(el, 12)) {
      return JSON.stringify({ present: true, reason: 'a control asks to verify you are human: ' + name });
    }
  }
  return JSON.stringify({ present: false, reason: '' });
})();`;

/** Parses CHALLENGE_MARKER_SCRIPT's JSON result. Malformed output is treated as "no challenge found" rather than thrown — a marker script glitch must never masquerade as a wall the human then has to puzzle over. */
export function interpretChallengeMarker(json: string): WallDetection | null {
  let parsed: { present?: unknown; reason?: unknown };
  try {
    parsed = JSON.parse(json) as { present?: unknown; reason?: unknown };
  } catch {
    return null;
  }
  if (parsed.present !== true) return null;
  return { kind: 'challenge', reason: typeof parsed.reason === 'string' ? parsed.reason : 'challenge widget present' };
}
