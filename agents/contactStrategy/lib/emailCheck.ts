import { Resolver } from 'node:dns/promises';
import { LookupFailed, meteredLookup, readAnswer } from '../../../lib/budget/meteredLookup';
import { isProviderConfigured } from '../../../lib/budget/providerBudgetTracker';
import { pauseProvider } from '../../../lib/budget/providerCircuitBreaker';
import type { ContactResearchRecord } from '../../../src/types';

export type EmailStatus = NonNullable<ContactResearchRecord['emailStatus']>;

/**
 * Can this domain receive mail at all? Free, and it settles many dead
 * addresses before a credit is spent. null = the DNS server gave no answer.
 */
export async function domainAcceptsMail(domain: string): Promise<boolean | null> {
  const resolver = new Resolver({ timeout: 4_000, tries: 2 });
  const doesNotExist = (error: any) => ['ENOTFOUND', 'ENODATA'].includes(error?.code);
  try {
    const servers = await resolver.resolveMx(domain);
    // One empty entry is how a domain says "I never take mail".
    return servers.some((server) => Boolean(server.exchange) && server.exchange !== '.');
  } catch (error) {
    if (!doesNotExist(error)) return null;
  }
  // Without a mail server entry, mail goes to the domain's own address.
  try {
    return (await resolver.resolve4(domain)).length > 0;
  } catch (error) {
    return doesNotExist(error) ? false : null;
  }
}

/**
 * ZeroBounce lists shared inboxes (info@, sales@) under "do_not_mail" as a
 * marketing warning, not because they bounce. For a local business that inbox
 * is usually the right one, so it counts as deliverable.
 */
export function mapZeroBounceStatus(status: string, subStatus: string): EmailStatus {
  if (status === 'valid') return 'valid';
  if (status === 'catch-all') return 'catch_all';
  if (status === 'do_not_mail') {
    if (subStatus === 'role_based') return 'valid';
    if (subStatus === 'role_based_catch_all') return 'catch_all';
    return subStatus === 'disposable' ? 'disposable' : 'invalid';
  }
  return ['invalid', 'spamtrap', 'abuse'].includes(status) ? 'invalid' : 'unknown';
}

/** QuickEmailVerification sends its yes/no fields as text. */
export function mapQuickEmailStatus(answer: { result?: unknown; disposable?: unknown; accept_all?: unknown }): EmailStatus {
  const yes = (value: unknown) => String(value).toLowerCase() === 'true';
  if (yes(answer.disposable)) return 'disposable';
  if (answer.result === 'valid') return yes(answer.accept_all) ? 'catch_all' : 'valid';
  return answer.result === 'invalid' ? 'invalid' : 'unknown';
}

type Checker = { provider: 'quickemailverification' | 'zerobounce'; ask: (address: string) => Promise<{ value: EmailStatus; units: number }> };

/** 100 free checks a day come before 100 free checks a month. */
const CHECKERS: Checker[] = [
  {
    provider: 'quickemailverification',
    ask: async (address) => {
      const query = new URLSearchParams({ email: address, apikey: process.env.QUICKEMAILVERIFICATION_API_KEY!.trim() });
      const answer = await readAnswer('quickemailverification', await fetch(`https://api.quickemailverification.com/v1/verify?${query}`, { signal: AbortSignal.timeout(30_000) }));
      if (!answer?.result) throw new LookupFailed(String(answer?.message || 'empty answer').slice(0, 160));
      return { value: mapQuickEmailStatus(answer), units: 1 };
    },
  },
  {
    provider: 'zerobounce',
    ask: async (address) => {
      const query = new URLSearchParams({ api_key: process.env.ZEROBOUNCE_API_KEY!.trim(), email: address });
      const answer = await readAnswer('zerobounce', await fetch(`https://api.zerobounce.net/v2/validate?${query}`, { signal: AbortSignal.timeout(30_000) }));
      if (answer?.error || !answer?.status) {
        // A bad key or an empty account answers 200 with an error field.
        pauseProvider('zerobounce', 60 * 60_000, 'Key rejected or out of credits');
        throw new LookupFailed(String(answer?.error || 'empty answer').slice(0, 160));
      }
      const value = mapZeroBounceStatus(String(answer.status).toLowerCase(), String(answer.sub_status || '').toLowerCase());
      return { value, units: value === 'unknown' ? 0 : 1 }; // "unknown" is free at ZeroBounce
    },
  },
];

const MEANING: Record<EmailStatus, string> = {
  valid: 'The mailbox exists.',
  invalid: 'There is no such mailbox.',
  catch_all: 'The mail server accepts every address, so this one is likely but not proven.',
  disposable: 'This is a throw-away address.',
  unknown: 'The mail server did not say whether the mailbox exists.',
};

export function canCheckMailboxes(): boolean {
  return CHECKERS.some((checker) => isProviderConfigured(checker.provider));
}

export function isDeadAddress(status: EmailStatus | null | undefined): boolean {
  return status === 'invalid' || status === 'disposable';
}

/** Free DNS test first, then the checkers in order until one gives a clear answer. */
export async function checkEmail(address: string, records: ContactResearchRecord[], acceptsMail: (domain: string) => Promise<boolean | null>): Promise<EmailStatus> {
  const observedAt = new Date().toISOString();
  if (await acceptsMail(address.split('@')[1]) === false) {
    records.push({ provider: 'dns', status: 'completed', email: address, emailStatus: 'invalid', evidence: ['The domain has no mail server, so this address cannot receive email.'], observedAt });
    return 'invalid';
  }
  for (const { provider, ask } of CHECKERS) {
    if (!isProviderConfigured(provider)) continue;
    const { status, value, reason } = await meteredLookup(provider, () => ask(address));
    records.push({ provider, status, email: address, emailStatus: value, evidence: [value ? MEANING[value] : `Not checked: ${reason}.`], observedAt });
    if (value && value !== 'unknown') return value;
  }
  return 'unknown';
}
