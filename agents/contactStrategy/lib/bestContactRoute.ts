import { BestContactRoute, SocialProfile, ContactDiscoveryEvidence, EnrichmentOutput, RawLeadData } from '../../../src/types';
import { emailBelongsToBusiness, isOnBusinessDomain } from '../../../lib/leadEngine/emailSanity';

interface ContactSynthesisInput {
  name?: string | null;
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

/** The best route from everything known about a lead right now. */
export function bestContactRouteFor(lead: RawLeadData, found: Pick<EnrichmentOutput, 'detectedEmail' | 'contactDiscovery'>): BestContactRoute {
  const phones = found.contactDiscovery?.phones || [];
  return synthesizeBestContactRoute({
    name: lead.name,
    website: lead.website,
    email: found.detectedEmail || lead.email,
    phone: lead.phone || phones[0]?.value,
    whatsappNumber: phones.find((item) => item.viaWhatsApp)?.value,
    socialProfile: lead.socialProfile,
    socialProfiles: lead.socialProfiles,
    contactDiscovery: found.contactDiscovery,
  });
}

/**
 * Ranks every way to reach the business and picks one. Email comes first: it is
 * the channel used for first contact. WhatsApp comes last, because writing there
 * without permission breaks its rules.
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
      priorityScore: verifiedOwnership ? 40 : 30,
    });
  }

  // 2. Email. The address of another company is not a way to reach this one.
  const discoveredEmails = [input.email, ...(input.contactDiscovery?.emails || []).map((item) => item.value)]
    .filter((value): value is string => typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()))
    .map((value) => value.trim().toLowerCase());
  for (const email of new Set(discoveredEmails)) {
    if (!emailBelongsToBusiness(email, input)) continue;
    const onDomain = isOnBusinessDomain(email, input.website);
    routes.push({
      channel: 'email',
      destination: email,
      actionPrompt: `Email ${email}`,
      confidence: onDomain ? 'high' : 'medium',
      reasoning: onDomain ? `${email} is on the business's own domain.` : `${email} is a mailbox the business published.`,
      priorityScore: onDomain ? 95 : 90,
    });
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
      priorityScore: phoneMatched ? 70 : 55,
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
        priorityScore: isMatched ? 60 : 45,
      });
    } else if (sp.platform === 'facebook' && sp.handle) {
      routes.push({
        channel: 'facebook_dm',
        destination: sp.handle,
        actionPrompt: `Message via Facebook Page ${sp.handle}`,
        confidence: 'medium',
        reasoning: `Official Facebook page with messenger inbox.`,
        priorityScore: 58,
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
      priorityScore: 80,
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
