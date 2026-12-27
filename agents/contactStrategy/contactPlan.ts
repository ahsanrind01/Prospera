import type {
  ContactRoute, ContactStrategyChannel, ContactStrategyOutput, HarvestedSignal, ManualOutreachAsset, RawLeadData,
} from '../../src/types';
import type { LeadDecision } from '../../lib/leadEngine/leadDecision';
import { marketOf } from '../../lib/leadEngine/permission';
import { configuredSender, senderIntroduction, senderLines, WEBSITE } from '../../lib/leadEngine/sender';
import { serviceById } from '../../lib/leadEngine/services';
import type { SuppressionCheckResult } from '../../server/services/outreach/suppressionAndOutcomeStore';
import { buildBrief } from '../drafting/talkingPoints';

/** The way to use first comes first: email, then what also reaches the business itself. */
const ORDER: ContactStrategyChannel[] = ['email', 'contact_form', 'phone', 'instagram', 'facebook', 'linkedin', 'whatsapp'];
const LABELS: Partial<Record<ContactStrategyChannel, string>> = {
  email: 'Email', contact_form: 'Contact form', phone: 'Phone call', instagram: 'Instagram message', facebook: 'Facebook message',
  linkedin: 'LinkedIn message', whatsapp: 'WhatsApp message',
};
const HOW: Partial<Record<ContactStrategyChannel, string>> = {
  contact_form: 'Paste the message into the contact form on their website.',
  phone: 'Call them in their opening hours and use the script.',
  instagram: 'Send the message from your own Instagram account.',
  facebook: 'Send the message from your own Facebook account.',
  linkedin: 'Send the message from your own LinkedIn account.',
  whatsapp: 'Ask for permission first, then send the message.',
};

function channelOf(route: ContactRoute): ContactStrategyChannel | null {
  if (route.type === 'social') return (['instagram', 'facebook', 'linkedin'] as const).find((name) => route.value.toLowerCase().includes(name)) || null;
  return ['email', 'phone', 'whatsapp'].includes(route.type) ? route.type as ContactStrategyChannel : route.type.endsWith('_form') ? 'contact_form' : null;
}

/** Who to contact, where and how. It follows from the decision, so it needs no AI and cannot disagree with it. */
export function planContact(input: { raw: RawLeadData; decision: LeadDecision; suppression?: SuppressionCheckResult | null }): ContactStrategyOutput {
  const { raw, decision, suppression } = input;
  const sender = configuredSender();
  const ways = decision.routes
    .map((route) => ({ channel: channelOf(route), route }))
    .filter((way): way is { channel: ContactStrategyChannel; route: ContactRoute } => Boolean(way.channel) && (way.channel !== 'email' || !decision.emailBlockedBy))
    .sort((a, b) => ORDER.indexOf(a.channel) - ORDER.indexOf(b.channel));
  const summary = (way?: (typeof ways)[number]) => way
    ? { channel: way.channel, destination: way.route.value, confidence: way.route.confidence === 'verified' ? 90 : 65, label: LABELS[way.channel] || way.channel }
    : null;
  const blocked = suppression?.isSuppressed ? suppression.reason || 'You asked not to contact this business.' : null;
  const first = blocked || decision.nextStep === 'stop' ? undefined : ways[0];
  const second = first && ways.find((way) => way.channel !== first.channel);
  const owner = raw.decisionMakerResearch;
  const onlyOneEmail = decision.disposition === 'warm';
  const approach = blocked ? 'Do not contact this business now.'
    : {
        write_email: onlyOneEmail ? 'Send one short email. Write again only if they answer.' : 'Send the first email. The next ones follow on day 3, 8 and 15, unless they answer.',
        contact_by_hand: first ? HOW[first.channel] || '' : 'Look for a way to reach them.',
        check_identity: 'Answer the open question first.',
        wait: 'Do nothing now. The app checks this business again later.',
        stop: 'Do not contact this business.',
      }[decision.nextStep];

  return {
    targetRole: owner?.name ? `${owner.name}${owner.role ? `, ${owner.role}` : ''}` : 'Owner or manager',
    targetIdentityConfidence: owner?.name ? owner.confidence : 0,
    recommendedChannel: first?.channel || 'avoid',
    alternativeChannels: [...new Set(ways.map((way) => way.channel))].filter((channel) => channel !== first?.channel),
    channelConfidence: summary(first)?.confidence || 0,
    senderMode: sender.mode,
    senderIdentity: sender.identity,
    approach,
    strongestAngle: buildBrief({ ...raw, pickedService: decision.service?.id }, [decision.topProblem, decision.topDemand].filter((signal): signal is HarvestedSignal => Boolean(signal))).points[0]?.fact || '',
    reason: blocked || decision.reason,
    decision: blocked ? 'avoid_outreach' : decision.nextStep === 'stop' ? 'avoid_outreach' : decision.nextStep === 'wait' ? 'wait' : decision.nextStep === 'check_identity' ? 'research_further' : 'contact',
    researchNeeded: [
      decision.nextStep === 'check_identity' && decision.reason,
      sender.mode === 'not_configured' && 'Your name is missing in the messages. Set OUTREACH_SENDER_MODE and OUTREACH_PERSONAL_NAME in the .env file.',
    ].filter((item): item is string => Boolean(item)),
    risks: [
      decision.emailBlockedBy,
      first?.channel === 'email' && first.route.confidence !== 'verified' && 'Nobody checked this email address yet, so it may not exist.',
      first?.channel === 'email' && marketOf(raw) === 'US' && !process.env.OUTREACH_POSTAL_ADDRESS?.trim() && 'The email has no postal address. US law asks for one in every sales email: set OUTREACH_POSTAL_ADDRESS in the .env file.',
    ].filter((item): item is string => Boolean(item)),
    draftingChannel: first?.channel === 'email' ? 'email' : null,
    primaryRoute: summary(first) || undefined,
    backupRoute: summary(second),
    ...(suppression?.isSuppressed ? { suppressionState: {
      isSuppressed: true, reason: suppression.reason, inCooldown: suppression.inCooldown, doNotContact: suppression.doNotContact, lastContactedAt: suppression.lastContactedAt,
    } } : {}),
  };
}

/** What to say on the phone, or to paste into a contact form or a direct message. It uses the same facts as the email. */
export function manualMessage(raw: RawLeadData, signals: HarvestedSignal[], plan: Pick<ContactStrategyOutput, 'recommendedChannel'>): ManualOutreachAsset | undefined {
  const channel = plan.recommendedChannel;
  if (channel === 'avoid' || channel === 'website' || channel === 'email') return undefined;
  const brief = buildBrief(raw, signals);
  const point = brief.points[0];
  const me = configuredSender().identity;
  const looked = `I looked at what customers find online about ${raw.name}.`;
  const offer = point?.offer || brief.offer;
  // Without a problem there is nothing that could be solved already, so we ask our question instead.
  const problem = point && signals.some((signal) => signal.type === point.type && signal.kind === 'pain');
  const question = problem ? 'Is that still a problem, or have you already solved it?' : brief.question;

  if (channel === 'phone') {
    return {
      type: 'phone_script', channel, title: 'What to say on the phone',
      message: [
        `Hello, this is ${me}. ${brief.firstName ? `Is ${brief.firstName} there?` : 'Can I speak to the owner or the manager?'}`,
        [looked, point?.fact || brief.demand].filter(Boolean).join(' '),
        question,
        `If it is a problem: ${offer} Can I send you a short example? Which email address is best?`,
        'If not: Thank you for telling me. I will not call again.',
      ].join('\n\n'),
      instructions: [
        ...(marketOf(raw) === 'GB' ? ['Check first that the number is not on the TPS or CTPS list. Sales calls to those numbers are not allowed in the UK.'] : []),
        `Ask your question, then listen. You want to learn ${serviceById(brief.service)!.learn}.`,
        'If they give you an email address, they also agreed to your email. Write down both.',
        'Record here what happened.',
      ],
    };
  }
  const form = channel === 'contact_form';
  return {
    type: form ? 'contact_form_message' : 'social_dm', channel, title: form ? 'Message for the contact form' : `${LABELS[channel]}`,
    message: [
      `${brief.firstName ? `Hi ${brief.firstName}` : 'Hello'},`, point?.fact || brief.demand || looked,
      ...(form ? [`${senderIntroduction()} ${offer}`, point ? brief.sample : brief.question, senderLines()] : [question, me]),
    ].join('\n\n'),
    instructions: [
      ...(form ? [
        'Open the contact page, paste the text and give your own email address, so that they can answer.',
        `If the form refuses the link, write ${new URL(WEBSITE).hostname} instead, or leave that line out.`,
      ] : ['Check that the profile belongs to this business, then send the message yourself.']),
      'Record here what happened.',
    ],
  };
}
