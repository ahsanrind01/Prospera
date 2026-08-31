import { BestContactRoute, RawLeadData, SocialProfile, ContactDiscoveryEvidence } from '../../../src/types';

interface ContactSynthesisInput {
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  whatsappNumber?: string | null;
  whatsappUrl?: string | null;
  socialProfile?: SocialProfile | null;
  socialProfiles?: SocialProfile[] | null;
  contactDiscovery?: {
    emails?: ContactDiscoveryEvidence[];
    phones?: ContactDiscoveryEvidence[];
    contactPages?: string[];
    contactForms?: string[];
    whatsappLinks?: string[];
  } | null;
}

type UsableRouteChannel = Exclude<BestContactRoute['channel'], 'none'>;

const FREEMAIL_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'hotmail.com',
  'outlook.com',
  'icloud.com',
  'aol.com',
  'mail.com',
  'zoho.com',
  'protonmail.com',
]);

/**
 * Synthesizes all discovered contact channels into a single ranked "Best Contact Route"
 * with an actionable prompt, confidence rating, 1-line rationale, and alternative routes.
 */
export function synthesizeBestContactRoute(input: ContactSynthesisInput): BestContactRoute {
  const routes: Array<{
    channel: UsableRouteChannel;
    destination: string;
    actionPrompt: string;
    confidence: BestContactRoute['confidence'];
    reasoning: string;
    priorityScore: number;
  }> = [];

  const websiteHost = input.website
    ? (() => {
        try {
          return new URL(input.website.startsWith('http') ? input.website : `https://${input.website}`).hostname.replace(/^www\./, '').toLowerCase();
        } catch {
          return '';
        }
      })()
    : '';

  const evidenceFor = (value: string, kind?: ContactDiscoveryEvidence['kind']) =>
    (kind ? [...(input.contactDiscovery?.phones || []), ...(input.contactDiscovery?.emails || [])]
      .filter((e) => e.kind === kind) : [...(input.contactDiscovery?.phones || []), ...(input.contactDiscovery?.emails || [])])
      .find((e) => e.value.trim().toLowerCase() === value.trim().toLowerCase());

  const officialHostMatch = (value: string): boolean => {
    if (!websiteHost) return false;
    const domain = value.split('@').pop()?.toLowerCase().trim() || '';
    return domain === websiteHost || domain.endsWith(`.${websiteHost}`);
  };

  const officialUrl = (value: string): boolean => {
    if (!websiteHost) return false;
    try {
      const host = new URL(value).hostname.replace(/^www\./i, '').toLowerCase();
      return host === websiteHost || host.endsWith(`.${websiteHost}`);
    } catch { return false; }
  };

  // 1. WhatsApp Channel
  const waContact =
    input.whatsappNumber ||
    input.contactDiscovery?.phones?.find((p) => p.viaWhatsApp || p.channel === 'whatsapp')?.value ||
    input.contactDiscovery?.whatsappLinks?.[0];

  if (waContact) {
    const waEvidence = evidenceFor(waContact, 'whatsapp') || evidenceFor(waContact, 'phone');
    const isDirectNum = /^\+[0-9]{7,15}$/.test(waContact);
    const verifiedOwnership = Boolean(
      (input.whatsappNumber && waContact === input.whatsappNumber) ||
      (waEvidence && ['official_domain', 'business_page'].includes(waEvidence.match))
    );
    routes.push({
      channel: 'whatsapp',
      destination: waContact,
      actionPrompt: isDirectNum ? `Message on WhatsApp at ${waContact}` : `Open WhatsApp chat via ${waContact}`,
      confidence: verifiedOwnership ? 'high' : 'low',
      reasoning: verifiedOwnership
        ? 'WhatsApp route is directly supported by business-matched evidence.'
        : 'WhatsApp link or number was observed, but business ownership was not independently confirmed.',
      priorityScore: verifiedOwnership ? 95 : 45,
    });
  }

  // 2. Email Channels (Domain vs Freemail)
  const discoveredEmails = [
    input.email,
    ...(input.contactDiscovery?.emails || []).map((e) => e.value),
  ].filter((e): e is string => typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim()));

  const uniqueEmails = Array.from(new Set(discoveredEmails.map((e) => e.toLowerCase())));

  for (const email of uniqueEmails) {
    const emailDomain = email.split('@')[1] || '';
    const emailEvidence = evidenceFor(email, 'email');
    const isDomainEmail = officialHostMatch(email);
    const isFreemail = FREEMAIL_DOMAINS.has(emailDomain);

    if (isDomainEmail) {
      routes.push({
        channel: 'email',
        destination: email,
        actionPrompt: `Email ${email} with structured pitch`,
        confidence: (emailEvidence?.match === 'official_domain' || (!emailEvidence && input.email === email && isDomainEmail)) ? 'high' : 'medium',
        reasoning: `Official domain email (${email}) directly attached to the business website.`,
        priorityScore: 90,
      });
    } else if (!isFreemail && !websiteHost) {
      routes.push({
        channel: 'email',
        destination: email,
        actionPrompt: `Email ${email}`,
        confidence: 'medium',
        reasoning: `Business inbox (${email}) discovered during website and directory audit; website domain was not available for comparison.`,
        priorityScore: 80,
      });
    } else {
      routes.push({
        channel: 'email',
        destination: email,
        actionPrompt: `Email ${email}`,
        confidence: 'medium',
        reasoning: `Public contact email (${email}) found on web profile.`,
        priorityScore: 70,
      });
    }
  }

  // 3. Direct Phone Number
  const phone = input.phone || input.contactDiscovery?.phones?.[0]?.value;
  if (phone && phone.replace(/\D/g, '').length >= 7 && phone.replace(/\D/g, '').length <= 15) {
    const phoneEvidence = evidenceFor(phone, 'phone');
    const phoneMatched = Boolean(
      (input.phone && phone === input.phone) ||
      (phoneEvidence && ['official_domain', 'business_page'].includes(phoneEvidence.match))
    );
    routes.push({
      channel: 'phone',
      destination: phone,
      actionPrompt: `Call ${phone} directly`,
      confidence: phoneMatched ? 'high' : 'medium',
      reasoning: phoneMatched
        ? `Direct telephone line (${phone}) is supported by business-matched evidence.`
        : `Telephone (${phone}) was observed, but primary-source ownership is not confirmed.`,
      priorityScore: phoneMatched ? 85 : 55,
    });
  }

  // 4. Social DMs (Instagram / Facebook)
  const allProfiles = [
    ...(input.socialProfile ? [input.socialProfile] : []),
    ...(input.socialProfiles || []),
  ];

  for (const sp of allProfiles) {
    if (sp.platform === 'instagram' && sp.handle) {
      const isMatched = sp.identityStatus === 'matched' || (sp.identityConfidence || 0) >= 70;
      routes.push({
        channel: 'instagram_dm',
        destination: `@${sp.handle.replace(/^@/, '')}`,
        actionPrompt: `Send direct message on Instagram to @${sp.handle.replace(/^@/, '')}`,
        confidence: isMatched ? 'medium' : 'low',
        reasoning: `Active Instagram profile (@${sp.handle}) with direct direct-message inbox.`,
        priorityScore: isMatched ? 65 : 45,
      });
    } else if (sp.platform === 'facebook' && sp.handle) {
      routes.push({
        channel: 'facebook_dm',
        destination: sp.handle,
        actionPrompt: `Message via Facebook Page ${sp.handle}`,
        confidence: 'medium',
        reasoning: `Official Facebook page with messenger inbox.`,
        priorityScore: 60,
      });
    }
  }

  // 5. Contact Form
  const contactPage = input.contactDiscovery?.contactPages?.find(officialUrl);
  if (contactPage) {
    routes.push({
      channel: 'contact_form',
      destination: contactPage,
      actionPrompt: `Submit pitch via website contact form at ${contactPage}`,
      confidence: 'medium',
      reasoning: 'Website contact form available as fallback communication route.',
      priorityScore: 50,
    });
  }

  // Deduplicate and sort by priority score
  const uniqueRoutes = Array.from(
    new Map(routes.map((r) => [`${r.channel}:${r.destination.toLowerCase()}`, r])).values()
  ).sort((a, b) => b.priorityScore - a.priorityScore);

  if (uniqueRoutes.length === 0) {
    return {
      channel: 'none',
      destination: '',
      actionPrompt: 'No verified contact route discovered; perform manual research.',
      confidence: 'low',
      reasoning: 'No verified phone, email, WhatsApp, or active social DM channel discovered for this lead.',
      alternativeRoutes: [],
    };
  }

  const best = uniqueRoutes[0];
  const alternatives = uniqueRoutes.slice(1, 4).map((r) => ({
    channel: r.channel,
    destination: r.destination,
    actionPrompt: r.actionPrompt,
  }));

  return {
    channel: best.channel,
    destination: best.destination,
    actionPrompt: best.actionPrompt,
    confidence: best.confidence,
    reasoning: best.reasoning,
    alternativeRoutes: alternatives,
  };
}
