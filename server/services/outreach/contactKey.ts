import { normalizePhone } from '../../../lib/leadEngine/dedupe';
import type { OutreachChannel } from '../../../src/types';

/** An address or a number the way the outreach tables store it, or null when it is not one. */
export function normalizeOutreachContact(value: unknown, channel: OutreachChannel): string | null {
  if (typeof value !== 'string') return null;
  if (channel === 'email') {
    const email = value.trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
  }
  const phone = normalizePhone(value);
  return phone.length >= 7 ? phone : null;
}
