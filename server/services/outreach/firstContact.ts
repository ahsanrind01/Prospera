import { z } from 'zod';
import type { LeadRecord, DraftingOutput } from '../../../src/types';
import { verifiedEmail } from '../../../src/lib/emailEvidence';
import { isSafeRemoteUrlSyntax } from '../../../agents/enrichment/lib/remoteUrlSecurity';

const review = z.object({
  observation: z.string().trim().min(12).max(240),
  sourceUrl: z.string().url().max(1000),
  role: z.string().trim().min(2).max(80),
  confirmed: z.literal(true),
});

export function safeFirstContact(subject: unknown, message: unknown) {
  if (typeof subject !== 'string' || !subject.trim() || typeof message !== 'string' || !message.trim()) return false;
  // The pilot has no approved public proof library. Keep the opening link-free.
  return !/https?:|www\.|localhost|\b(?:schema\.org|localbusiness|meta description|seo|ssl|tracking pixel|guarantee[ds]?|lost revenue|losing jobs)\b|[$£€]\s*\d|\d+%/i.test(subject + ' ' + message);
}

export function firstContact(lead: LeadRecord, input: unknown): DraftingOutput | null {
  const parsed = review.safeParse(input);
  const recipient = verifiedEmail(lead.raw, lead.enrichment);
  if (!parsed.success || !recipient || !lead.raw.website) return null;
  const { observation, sourceUrl, role } = parsed.data;
  if (!isSafeRemoteUrlSyntax(sourceUrl) || /[\r\n?]/.test(observation)) return null;
  const site = /^https?:\/\//i.test(lead.raw.website) ? lead.raw.website : 'https://' + lead.raw.website;
  if (new URL(sourceUrl).hostname.replace(/^www\./, '') !== new URL(site).hostname.replace(/^www\./, '')) return null;

  const subject = 'Handling callback requests';
  const message = `Hi,\n\n${observation}\n\nI build simple callback queues so each inquiry has an owner and a next step. Would a short walkthrough be useful?\n\nIf you prefer no more emails, just reply “no thanks”.`;
  if (!safeFirstContact(subject, message)) return null;
  return {
    channel: 'email', recipient, subject, message,
    reviewEvidence: { observation, role, sourceUrl, confirmedAt: new Date().toISOString() },
    languageNotes: 'First email for review only. Confirm permission and add the sender details and required disclosures before use.',
    sequence: {
      touch1: { subject, message, delayDays: 0 },
      touch2: { subject: null, message: '', delayDays: 0 },
      touch3: { subject: null, message: '', delayDays: 0 },
    },
  };
}
