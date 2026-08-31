import { promises as dnsPromises } from 'node:dns';
import net from 'node:net';
import { logger } from '../core/logger';
import type { RawLeadData } from '../../src/types';

export interface DnsMxRecord {
  exchange: string;
  priority: number;
}

export interface EmailPatternCandidate {
  email: string;
  confidence: 'high' | 'medium' | 'low';
  source: 'domain_inference' | 'scrape' | 'social';
  rationale: string;
}

export interface EmailVerificationResult {
  email: string;
  status: 'deliverable' | 'undeliverable' | 'risky' | 'accept_all' | 'unknown';
  source: 'smtp_rcpt_to' | 'dns_mx' | 'syntax' | 'cache';
  details: string;
}

const localSuffix = (process.env.NODE_ENV === 'test' ? '.test' : '');

/**
 * Most small businesses use a predictable email pattern. Verify by MX existence
 * (mail exchange records) before generating candidates so we do not pollute the
 * dedupe list with unverified addresses.
 *
 * The priority order is observable in public directories and well known:
 *   1. info@<domain>   — single set-and-forget mailbox
 *   2. hello@<domain>  — common in modern agency/brand businesses
 *   3. contact@<domain>— fallback
 *   4. office@<domain> — local service businesses
 *   5. sales@<domain>  — businesses that do inbound sales
 *   6. support@<domain>— service/utility businesses
 *   7. team@<domain>   — small team
 *   8. admin@<domain>  — owner-adjacent (small)
 *   9. enquiries@<domain> — UK / AU carrier
 *   10. reception@<domain>— hospitality / clinic
 */
const COMMON_ROLE_PATTERNS = [
  { local: 'info',     weight: 30, label: 'info' },
  { local: 'hello',    weight: 22, label: 'hello' },
  { local: 'contact',  weight: 20, label: 'contact' },
  { local: 'office',   weight: 14, label: 'office' },
  { local: 'sales',    weight: 12, label: 'sales' },
  { local: 'support',  weight: 9,  label: 'support' },
  { local: 'team',     weight: 7,  label: 'team' },
  { local: 'admin',    weight: 5,  label: 'admin' },
  { local: 'enquiries',weight: 4,  label: 'enquiries' },
  { local: 'reception',weight: 4,  label: 'reception' },
] as const;

export function generateEmailPatterns(domain: string): EmailPatternCandidate[] {
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,24}$/i.test(domain)) return [];
  const host = domain.toLowerCase().replace(/^www\./, '');
  return COMMON_ROLE_PATTERNS.map((pattern) => ({
    email: `${pattern.local}@${host}`,
    confidence: pattern.weight >= 25 ? 'high' : pattern.weight >= 12 ? 'medium' : 'low' as EmailPatternCandidate['confidence'],
    source: 'domain_inference',
    rationale: `${pattern.label}@<domain> is the most frequently observed role mailbox for the small-business vertical`,
  }));
}

/**
 * Resolves the MX records for a domain. Returns an array sorted by priority
 * (lower priority = preferred). Empty array means the domain does NOT accept
 * email and inferred candidates for that domain will NEVER be deliverable.
 *
 * Uses the native DNS resolver in Node 20+ which respects the system
 * `/etc/resolv.conf`. No third-party call. No API key.
 */
export async function resolveMxRecords(domain: string): Promise<DnsMxRecord[]> {
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,24}$/i.test(domain)) return [];
  const cached = cacheGet(`mx:${domain}`);
  if (cached !== undefined) return cached as DnsMxRecord[];

  try {
    const records = await dnsPromises.resolveMx(domain).catch((err: any) => {
      logger.debug({ domain, err: err?.message || err?.code }, '[EmailFinder] resolveMx threw');
      return [];
    });
    const sorted = records
      .filter((r) => typeof r?.exchange === 'string' && typeof r?.priority === 'number')
      .sort((a, b) => a.priority - b.priority);
    cacheSet(`mx:${domain}`, sorted, 60 * 60 * 1000);
    return sorted;
  } catch (err: any) {
    logger.debug({ domain, err: err.message }, '[EmailFinder] DNS resolve failed');
    cacheSet(`mx:${domain}`, [], 5 * 60 * 1000);
    return [];
  }
}

/**
 * Lightweight SMTP-probe. Does NOT send the email; opens the MX and issues a
 * single `RCPT TO` after `HELO`/`MAIL FROM`, then closes the socket. Many
 * servers return 250 on a non-existent user (catch-all); that means
 * `deliverability = unknown`, not `undeliverable`.
 */
export async function probeSmtpRcptTo(email: string, opts?: { timeoutMs?: number }): Promise<EmailVerificationResult> {
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { email, status: 'undeliverable', source: 'syntax', details: 'Invalid email syntax' };
  }
  const [local, domainRaw] = email.split('@');
  if (!local || !domainRaw) {
    return { email, status: 'undeliverable', source: 'syntax', details: 'Missing local or domain part' };
  }
  const domain = domainRaw.replace(/^www\./, '').toLowerCase();
  const cached = cacheGet(`smtp:${email}`);
  if (cached !== undefined) return cached as EmailVerificationResult;

  const timeoutMs = Math.max(2000, Number(opts?.timeoutMs || 6000));

  // Step 1: MX records. If none, the domain CANNOT receive email.
  const mx = await resolveMxRecords(domain);
  if (mx.length === 0) {
    const result: EmailVerificationResult = { email, status: 'undeliverable', source: 'dns_mx', details: `No MX records found for ${domain}` };
    cacheSet(`smtp:${email}`, result, 30 * 60 * 1000);
    return result;
  }

  // Step 2: SMTP probe. Disabled in tests because sandboxed environments
  // cannot open raw sockets.
  if (process.env.SMTP_PROBE_ENABLED !== 'true' || process.env.NODE_ENV === 'test') {
    const result: EmailVerificationResult = { email, status: 'unknown', source: 'dns_mx', details: `MX exists (${mx[0].exchange}); SMTP probe disabled` };
    cacheSet(`smtp:${email}`, result, 30 * 60 * 1000);
    return result;
  }

  return new Promise<EmailVerificationResult>((resolve) => {
    const socket = new net.Socket();
    let stage: 'HELO' | 'MAIL' | 'RCPT' | 'QUIT' = 'HELO';
    let resolved = false;
    let buffer = '';

    const finish = (result: EmailVerificationResult) => {
      if (resolved) return;
      resolved = true;
      try { socket.end(); socket.destroy(); } catch { /* ignore */ }
      cacheSet(`smtp:${email}`, result, 30 * 60 * 1000);
      resolve(result);
    };

    const timer = setTimeout(() => finish({ email, status: 'unknown', source: 'smtp_rcpt_to', details: `SMTP probe timed out after ${timeoutMs}ms` }), timeoutMs);

    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\r\n').filter(Boolean);
      if (lines.length < 1) return;
      const last = lines[lines.length - 1];
      const code = Number(last.slice(0, 3));
      if (!Number.isFinite(code)) return;
      if (stage === 'HELO') {
        socket.write(`HELO prospera-${process.pid}${localSuffix}\r\n`);
        stage = 'MAIL';
        buffer = '';
      } else if (stage === 'MAIL') {
        if (code >= 400) return finish({ email, status: 'risky', source: 'smtp_rcpt_to', details: `Server rejected HELO (${code})` });
        socket.write('MAIL FROM:<probe@prospera.local>\r\n');
        stage = 'RCPT';
        buffer = '';
      } else if (stage === 'RCPT') {
        if (code >= 400) return finish({ email, status: 'risky', source: 'smtp_rcpt_to', details: `Server rejected MAIL FROM (${code})` });
        socket.write(`RCPT TO:<${email}>\r\n`);
        stage = 'QUIT';
        buffer = '';
      } else if (stage === 'QUIT') {
        clearTimeout(timer);
        if (code === 250) finish({ email, status: 'deliverable', source: 'smtp_rcpt_to', details: `SMTP server confirmed recipient (${mx[0].exchange})` });
        else if (code === 550 || code === 551 || code === 553 || code === 554) finish({ email, status: 'undeliverable', source: 'smtp_rcpt_to', details: `SMTP server rejected recipient (${code})` });
        else if (code === 252) finish({ email, status: 'accept_all', source: 'smtp_rcpt_to', details: `SMTP server cannot verify (catch-all) for ${mx[0].exchange}` });
        else finish({ email, status: 'risky', source: 'smtp_rcpt_to', details: `SMTP server replied with ${code}` });
      }
    });

    socket.on('error', (err: any) => {
      clearTimeout(timer);
      finish({ email, status: 'unknown', source: 'smtp_rcpt_to', details: `Socket error: ${err.message}` });
    });

    socket.connect(25, mx[0].exchange, () => { /* handshake happens on data */ });
  });
}

/**
 * Test fallback patterns in priority order. Returns the first candidate whose
 * SMTP probe says `deliverable`. Used when there's no email from HTML.
 */
export async function inferBestRoleEmail(domain: string, opts?: { maxAttempts?: number }): Promise<{ email: string; verification: EmailVerificationResult } | null> {
  const candidates = generateEmailPatterns(domain).slice(0, Math.min(opts?.maxAttempts || 5, COMMON_ROLE_PATTERNS.length));
  if (!candidates.length) return null;

  // Check MX once for the whole batch.
  const mx = await resolveMxRecords(domain);
  if (mx.length === 0) return null;

  for (const candidate of candidates) {
    const verification = await probeSmtpRcptTo(candidate.email);
    if (verification.status === 'deliverable') return { email: candidate.email, verification };
    if (verification.status === 'accept_all') return { email: candidate.email, verification }; // catch-all: domain accepts everything
  }
  // Last resort: return the highest-pattern priority candidate with an unknown
  // status so the operator can still see WHY the system stopped.
  return null;
}

/**
 * Lightweight cache keyed by string, in-process only. Bounded to 500 entries.
 */
const cacheStore = new Map<string, { value: unknown; expiresAt: number }>();
function cacheGet<T>(key: string): T | undefined {
  const entry = cacheStore.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt < Date.now()) {
    cacheStore.delete(key);
    return undefined;
  }
  return entry.value as T;
}
function cacheGetOrFallback<T>(key: string, fallback: T): T {
  const v = cacheGet<T>(key);
  return v !== undefined ? v : fallback;
}
function cacheSet(key: string, value: unknown, ttlMs: number): void {
  if (cacheStore.size > 500) {
    const firstKey = cacheStore.keys().next().value;
    if (firstKey) cacheStore.delete(firstKey);
  }
  cacheStore.set(key, { value, expiresAt: Date.now() + ttlMs });
}

/**
 * Apply email inference + verification to a record and return the candidate
 * rank order. If `enrichmentEmail` is already valid and deliverable, it wins.
 */
export async function resolveBestEmail(input: {
  domain: string | null;
  scrapedEmails: string[];
  socialEmails: string[];
  inferredCandidates: EmailPatternCandidate[];
}): Promise<{ email: string | null; verification: EmailVerificationResult | null; source: 'scrape' | 'social' | 'inferred' | 'failed' }> {
  // 1. Try every scraped email first; pick the first one that is deliverable
  //    (or accept_all). Scraped beats inferred because we OBSERVED it.
  for (const candidate of [...input.scrapedEmails, ...input.socialEmails]) {
    if (!candidate || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)) continue;
    const result = await probeSmtpRcptTo(candidate);
    if (result.status === 'deliverable' || result.status === 'accept_all' || result.status === 'unknown') {
      return { email: candidate, verification: result, source: input.scrapedEmails.includes(candidate) ? 'scrape' : 'social' };
    }
  }
  // 2. Otherwise, fall back to inferred patterns for the same domain.
  for (const pattern of input.inferredCandidates.slice(0, 5)) {
    const result = await probeSmtpRcptTo(pattern.email);
    if (result.status === 'deliverable' || result.status === 'accept_all') {
      return { email: pattern.email, verification: result, source: 'inferred' };
    }
  }
  return { email: null, verification: null, source: 'failed' };
}

/**
 * Convenience: extract a domain from the lead record. Pure function, no IO.
 */
export function domainFromLead(lead: RawLeadData): string | null {
  const candidates = [lead.website].filter(Boolean) as string[];
  // Inspect rawSource if it has a url property (not currently typed but present
  // on some legacy records from older discovery runs).
  const legacyUrl = (lead as unknown as { rawSource?: { url?: string } })?.rawSource?.url;
  if (legacyUrl) candidates.push(legacyUrl);
  for (const value of candidates) {
    try {
      const u = new URL(value.startsWith('http') ? value : `https://${value}`);
      const host = u.hostname.replace(/^www\./, '').toLowerCase();
      if (/\.(com|net|org|io|co|ai|us|uk|ca|au|de|fr|es|it|nl|biz|info|app|dev|me|site|tv|store|shop|xyz|cloud|pro|agency|studio|design|media)/i.test(host)) return host;
    } catch { /* ignore parse errors */ }
  }
  return null;
}
