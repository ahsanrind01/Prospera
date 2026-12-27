import type { ContactSenderMode } from '../../src/types';

/** Stands in the message until the sender settings are filled in. A message that still holds it cannot be approved. */
export const MISSING_SENDER = '[your name]';

/** Who signs the messages: OUTREACH_PERSONAL_NAME, OUTREACH_AGENCY_NAME, or both, as OUTREACH_SENDER_MODE says. */
export function configuredSender(): { mode: ContactSenderMode; identity: string } {
  const mode = process.env.OUTREACH_SENDER_MODE as ContactSenderMode;
  const agency = process.env.OUTREACH_AGENCY_NAME?.trim();
  const personal = process.env.OUTREACH_PERSONAL_NAME?.trim();
  if (mode === 'personal' && personal) return { mode: 'personal', identity: personal };
  if (mode === 'agency' && agency) return { mode: 'agency', identity: agency };
  if (mode === 'hybrid' && personal && agency) return { mode: 'hybrid', identity: `${personal}, ${agency}` };
  return { mode: 'not_configured', identity: MISSING_SENDER };
}

/** Where people look up who writes to them. lib/leadEngine/services.ts holds what this website sells. */
export const WEBSITE = 'https://swarmforge.agency';

/** One sentence about who offers this. A company name alone tells the reader nothing. */
export function senderIntroduction(): string {
  const { mode, identity } = configuredSender();
  return mode === 'personal' || mode === 'hybrid' ? `I'm ${identity.split(', ')[0]}, a software engineer.` : 'I\'m a software engineer.';
}

/** The name, the company and the website, each on a line of its own. */
export const senderLines = (): string => `${configuredSender().identity.replace(', ', '\n')}\n${WEBSITE}`;

/**
 * The end of every email: who writes, where they are, and how to say no. A
 * commercial email needs the last two by law in the US (CAN-SPAM), and a way
 * to say no in the UK (PECR).
 */
export function emailSignature(): string {
  return [
    senderLines(),
    process.env.OUTREACH_POSTAL_ADDRESS?.trim(),
    '\nNot interested? Reply "no" and I will not write again.',
  ].filter(Boolean).join('\n');
}

/** The public address of this app, or null while it only runs on the operator's own computer, where nobody else can open a link. */
export function publicBaseUrl(): string | null {
  try {
    const url = new URL(process.env.PUBLIC_BASE_URL?.trim() || '');
    const isPrivate = !url.hostname.includes('.') || /^(?:127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(url.hostname) || /\.(?:local|internal|test)$/.test(url.hostname);
    return /^https?:$/.test(url.protocol) && !isPrivate ? `${url.origin}${url.pathname.replace(/\/+$/, '')}` : null;
  } catch {
    return null;
  }
}
