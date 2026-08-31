/**
 * Shared email-sanity predicate.
 *
 * This module intentionally has ZERO imports so it can be used by both the
 * provider layer (`lib/budget/apifyClient.ts`) and the mapping layer
 * (`agents/finder/mapping.ts`) without creating a circular dependency.
 *
 * The single rule here is the authoritative definition of "an email address
 * this system is willing to treat as a real, usable business contact". Both
 * the observability counter and the actual field promotion MUST use it, so
 * the number an operator sees in the trace is exactly the number of leads
 * that really received an email — not an inflated count that includes
 * addresses the mapper silently rejected.
 */

/** Local-parts that are never a human-monitored business inbox. */
const UNUSABLE_LOCAL_PARTS = [
  'noreply',
  'no-reply',
  'donotreply',
  'do-not-reply',
  'bounce',
  'bounces',
  'mailer-daemon',
  'postmaster',
  'test',
  'user',
  'email',
  'example',
  'sample',
  'placeholder',
];

/** Tool/browser artifact prefixes that a permissive regex would otherwise match. */
const ARTIFACT_LOCAL_PREFIXES = [
  'frame-',
  'frame_',
  'cid:',
  'mhtml',
  'chrome-',
  'webkit-',
  'moz-',
  'sentry-',
  'webpack-',
  'vite-',
  'rollup-',
  'esbuild-',
  'snapshot-',
  'screenshot-',
  'render-',
  'puppeteer-',
];

/** File-extension-shaped or binary-shaped "TLDs" that are never real domains. */
const ARTIFACT_TLDS = new Set([
  'blink', 'mhtml', 'png', 'jpg', 'jpeg', 'webp', 'svg', 'gif', 'ico',
  'bin', 'dat', 'pak', 'so', 'dll', 'exe', 'zip', 'tar', 'gz', 'bz2',
  '7z', 'jar', 'war', 'iso', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'ipa',
  'crx', 'xpi', 'local', 'localhost', 'internal', 'invalid', 'test',
]);

/** Vendor/CDN/library domains that appear in scraped HTML but are not the business. */
const NON_BUSINESS_DOMAINS = [
  'example.com',
  'domain.com',
  'sentry.io',
  'wixpress.com',
  'wix.com',
  'wordpress.org',
  'schema.org',
  'googleapis.com',
  'bootstrap.com',
  'prospera.local',
];

/**
 * Returns true only when the string is a syntactically valid address whose
 * local-part and TLD both survive the artifact and role-account filters.
 *
 * Deliberately conservative: a false negative costs one lead, a false
 * positive costs sender-domain reputation on a cold-outbound system.
 */
export function isPlausibleBusinessEmail(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const email = value.trim().toLowerCase();

  // Structural check. Single @, non-empty local and domain, real-looking TLD.
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,24}$/.test(email)) return false;

  const atIndex = email.lastIndexOf('@');
  const localPart = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  const tld = domain.split('.').pop() || '';

  if (ARTIFACT_TLDS.has(tld)) return false;
  if (NON_BUSINESS_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) return false;
  if (ARTIFACT_LOCAL_PREFIXES.some((prefix) => localPart.startsWith(prefix))) return false;
  if (UNUSABLE_LOCAL_PARTS.includes(localPart)) return false;

  // A long pure-hex local-part is a content-hash, not a mailbox.
  if (/^[a-f0-9]{16,}$/.test(localPart)) return false;

  // Build-tool slugs such as "chrome-extension" or "vite-client".
  if (/^(chrome|webkit|moz|sentry|webpack|vite|rollup|esbuild)-/.test(localPart)) return false;

  return true;
}
