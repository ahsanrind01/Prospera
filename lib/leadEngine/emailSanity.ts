/**
 * The one place that decides whether text is a usable email address, and whose
 * address it is. It has no imports, so every layer can use it.
 */

/** Mailboxes nobody reads, and names people type into sample forms. */
const UNUSABLE_LOCAL_PARTS = new Set([
  'noreply', 'no-reply', 'donotreply', 'do-not-reply', 'bounce', 'bounces', 'mailer-daemon', 'postmaster',
  'test', 'user', 'username', 'email', 'youremail', 'your-email', 'your.email', 'you', 'your', 'yourname', 'your.name',
  'name', 'example', 'sample', 'placeholder',
]);

/** Text produced by browsers and build tools. */
const ARTIFACT_LOCAL_PART = /^(?:frame[-_]|cid:|mhtml|(?:chrome|webkit|moz|sentry|webpack|vite|rollup|esbuild|snapshot|screenshot|render|puppeteer|pdfjs|extension|plugin|addon)-|[a-f0-9]{16,}$)/;

/** Endings that belong to files and local machines, not to internet addresses. */
const NOT_A_DOMAIN_ENDING = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'svg', 'gif', 'ico', 'avif', 'mp4', 'webm', 'pdf', 'woff', 'ttf', 'eot',
  'js', 'mjs', 'css', 'map', 'html', 'htm', 'php', 'json', 'xml', 'min', 'mhtml', 'blink',
  'bin', 'dat', 'pak', 'dll', 'exe', 'tar', 'gz', 'bz2', 'jar', 'war', 'iso', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'ipa', 'crx', 'xpi',
  'local', 'localhost', 'internal', 'invalid', 'test', 'example',
]);

/** Sample addresses, and services whose addresses appear in page code. */
const NOT_THE_BUSINESS = new Set([
  'example.com', 'example.org', 'domain.com', 'email.com', 'company.com', 'yourdomain.com', 'yourcompany.com', 'yoursite.com',
  'yourwebsite.com', 'mysite.com', 'mydomain.com', 'address.com', 'website.com', 'doe.com', 'business.com',
  'sentry.io', 'sentry-next.wixpress.com', 'wixpress.com', 'wix.com', 'wordpress.org', 'wordpress.com', 'schema.org', 'googleapis.com', 'bootstrap.com',
  'godaddy.com', 'squarespace.com', 'shopify.com', 'prospera.local',
]);

/** True when the text is a real address that a person could read. */
export function isPlausibleBusinessEmail(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const email = value.trim().toLowerCase();
  if (email.length > 100 || !/^[a-z0-9][a-z0-9._%+'-]*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}$/.test(email)) return false;
  const [localPart, domain] = email.split('@');
  if (NOT_A_DOMAIN_ENDING.has(domain.split('.').pop()!)) return false;
  if (/^\d+(?:\.\d+)*\.[a-z]+$/.test(domain)) return false; // "3.6.0.min"
  if ([...NOT_THE_BUSINESS].some((other) => domain === other || domain.endsWith(`.${other}`))) return false;
  return !UNUSABLE_LOCAL_PARTS.has(localPart) && !ARTIFACT_LOCAL_PART.test(localPart);
}

/** Free mail and internet-provider addresses. Many small firms run on one. */
const MAILBOX_PROVIDERS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'rocketmail.com', 'hotmail.com', 'hotmail.co.uk',
  'outlook.com', 'live.com', 'live.co.uk', 'msn.com', 'aol.com', 'aol.co.uk', 'icloud.com', 'me.com', 'mac.com', 'mail.com',
  'proton.me', 'protonmail.com', 'zohomail.com', 'gmx.com', 'gmx.co.uk', 'fastmail.com',
  'comcast.net', 'verizon.net', 'att.net', 'sbcglobal.net', 'bellsouth.net', 'cox.net', 'charter.net', 'spectrum.net',
  'earthlink.net', 'optonline.net', 'frontier.com', 'frontiernet.net', 'windstream.net', 'centurylink.net', 'rr.com', 'juno.com',
  'btinternet.com', 'btconnect.com', 'sky.com', 'virginmedia.com', 'ntlworld.com', 'talktalk.net', 'blueyonder.co.uk',
  'tiscali.co.uk', 'o2.co.uk', 'plus.com', 'plus.net',
]);

/** Hosts that many unrelated businesses share. */
const SHARED_HOSTS = /(?:^|\.)(?:wixsite|wordpress|weebly|godaddysites|square|business|carrd|site123|mystrikingly|webflow|blogspot|github|facebook|instagram|linkedin|tiktok|yelp|google|linktr)\.(?:com|site|co|me|io|ee)$/;
const NAME_FILLER = new Set(['the', 'and', 'of', 'inc', 'llc', 'ltd', 'co', 'company', 'service', 'services', 'group', 'solutions']);

/** Inboxes that a person reads, but not the person who buys. */
const SIDE_INBOX = /^(?:careers?|jobs?|hr|recruit\w*|billing|accounts?|accounting|invoices?|payables?|privacy|legal|dmca|abuse|webmaster|press|media)@/;

export function isMailboxProvider(domain: string): boolean {
  return MAILBOX_PROVIDERS.has(domain.toLowerCase());
}

function hostOf(website: string | null | undefined): string {
  if (!website) return '';
  try {
    return new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** "mail.smithtree.co.uk" -> "smithtree" */
function mainLabel(domain: string): string {
  return domain.replace(/\.(?:co|com|org|net|ltd|plc|me)\.[a-z]{2}$|\.[a-z]+$/, '').split('.').pop() || '';
}

export function isOnBusinessDomain(email: string, website: string | null | undefined): boolean {
  const domain = email.split('@')[1]?.toLowerCase() || '';
  const host = hostOf(website);
  if (!domain || !host || SHARED_HOSTS.test(domain)) return false;
  return domain === host || domain.endsWith(`.${host}`) || host.endsWith(`.${domain}`);
}

/** The words that make a business name its own: "Mike's Plumbing & Co" -> ["mikes", "plumbing"] */
export function nameWords(name: string | null | undefined): string[] {
  const words = (name || '').toLowerCase().replace(/['\u2019]/g, '').match(/[a-z0-9]+/g) || [];
  return words.filter((word) => !NAME_FILLER.has(word));
}

/** True when a domain carries the business's name. One shared word is not enough. */
export function domainCarriesName(domain: string, name: string | null | undefined): boolean {
  const label = mainLabel(domain.toLowerCase().replace(/^www\./, '')).replace(/-/g, '');
  const words = nameWords(name);
  return words.length >= 2 && [words.slice(0, 2).join(''), words.join('')].some((joined) => joined.length >= 6 && label.includes(joined));
}

/**
 * True when an address published by a business is its own: on its domain, on a
 * sister domain with the same name, or with a mailbox provider. The address of
 * the agency that built the website is not. Without a website there is nothing
 * to compare, so the address is taken as published.
 */
export function emailBelongsToBusiness(email: string, business: { website?: string | null; name?: string | null }): boolean {
  const domain = email.split('@')[1]?.toLowerCase() || '';
  if (!domain) return false;
  const host = hostOf(business.website);
  if (!host || SHARED_HOSTS.test(host) || isMailboxProvider(domain) || isOnBusinessDomain(email, business.website)) return true;

  const label = mainLabel(domain).replace(/-/g, '');
  const siteLabel = mainLabel(host).replace(/-/g, '');
  const [short, long] = label.length <= siteLabel.length ? [label, siteLabel] : [siteLabel, label];
  return (short.length >= 5 && long.includes(short)) || domainCarriesName(domain, business.name);
}

export function isSideInbox(email: string): boolean {
  return SIDE_INBOX.test(email);
}

/** The business's own addresses, best one first. Addresses of other companies are left out. */
export function rankBusinessEmails(emails: string[], business: { website?: string | null; name?: string | null }): string[] {
  const rank = (email: string) => (isSideInbox(email) ? 2 : isOnBusinessDomain(email, business.website) ? 0 : 1);
  return [...new Set(emails.map((email) => email.toLowerCase().trim()))]
    .filter((email) => isPlausibleBusinessEmail(email) && emailBelongsToBusiness(email, business))
    .map((email, order) => ({ email, order, rank: rank(email) }))
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .map((entry) => entry.email);
}
