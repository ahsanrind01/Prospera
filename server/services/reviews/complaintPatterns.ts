import { ReviewTheme } from '../../../src/types';

/**
 * Finds complaints in one customer review. English only: searches are limited
 * to the US and UK. Every pattern describes the problem itself, because a topic
 * word alone ("appointment", "price") says nothing about whether it went wrong.
 */
type Theme = ReviewTheme['theme'];

const NEG = String.raw`(?:never|not|no ?one|nobody|didn'?t|did not|doesn'?t|does not|don'?t|do not|won'?t|will not|wouldn'?t|would not|hasn'?t|haven'?t|failed to|fails? to|refus(?:ed?|es|ing) to)(?!\s+(?:have|had|need|needed|want|wanted)\s+to\b)`;
const CANT = String.raw`(?:can'?t|cannot|can not|couldn'?t|could not|unable to|impossible to|hard to|difficult to|no way to|never able to|(?:trouble|difficulty|problems?) (?:in )?)`;
const FEW = String.raw`(?:\w+\s+){0,3}`;
/** Physical places, so "hard to reach places" from a cleaner or tree crew is not a phone problem. */
const NOT_A_PLACE = String.raw`(?!\s+(?:\w+\s+)?(?:places?|areas?|spots?|spaces?|branch(?:es)?|limbs?|corners?|windows?|gutters?|parts?|trees?|shelves|vents?))`;
const any = (...parts: string[]) => new RegExp(parts.map((part) => `(?:${part})`).join('|'), 'i');

const UNREACHABLE = any(
  String.raw`\b${NEG}\s+${FEW}(?:answer(?:s|ed|ing)?(?!\s+${FEW}questions?)|pick(?:s|ed|ing)?\s+up|respon(?:ds?|ded|ding)(?!\s+(?:\w+\s+)?to\s+(?:the\s+)?(?:treatment|medication|therapy|groomer|commands?))|repl(?:y|ied|ies|ying)|call(?:s|ed|ing)?\s+(?:\w+\s+){0,2}back|return(?:s|ed|ing)?\s+${FEW}(?:calls?|emails?|messages?|texts?|voice\s?mails?)|(?:get|got|getting)\s+back\s+to|hear(?:d)?\s+(?:back|from|anything|a (?:thing|word)))\b`,
  String.raw`\b(?:calls?|emails?|messages?|voice\s?mails?|texts?|phone)\s+(?:\w+\s+){0,2}(?:never|not)\s+(?:been\s+)?(?:returned|answered)\b`,
  String.raw`\b(?:never|didn'?t|did not|failed to|not)\s+${FEW}(?:sen[dt]|gave?|give|got|get|received?|provided?|email(?:ed)?)\s+${FEW}(?:quote|estimate|call\s?back)\b`,
  String.raw`\b${CANT}\s*${FEW}(?:reach(?:ing)?${NOT_A_PLACE}|get(?:ting)?\s+(?:a\s?)?hold\s+of|get(?:ting)?\s+through|contact(?:ing)?|(?:speak|speaking|talk|talking)\s+(?:to|with)\s+(?:anyone|anybody|someone|a (?:person|human)))\b`,
  String.raw`\b(?:never|can'?t|cannot|couldn'?t|could not)\s+(?:\w+\s+)?(?:get|got|reach(?:ed)?)\s+(?:anyone|anybody|someone|a (?:person|human))\s+on the (?:phone|line)\b`,
  String.raw`\b(?:trying|tried) to (?:reach|contact|call|phone|ring|get hold of)\b[^.!?]{0,60}\b(?:no luck|no answer|nothing|never|still|for (?:\w+\s+)?(?:days|weeks|months))\b`,
  String.raw`\bif (?:they|he|she|someone|somebody|anyone)\s+(?:\w+\s+){0,2}(?:answer(?:ed)?|pick(?:ed)? up|repl(?:y|ied)|return(?:ed)? (?:my |your |their )?calls?|called back)\b`,
  String.raw`\btook\s+(?:\w+\s+){0,4}(?:hours?|days?|weeks?|months?|forever|ages)\s+(?:for \w+ )?to\s+(?:respond|reply|answer|call|get back|return)\b`,
  String.raw`\b(?:to|got|get|getting|just|only)\s+(?:\w+\s+){0,2}(?:voice\s?mail|answer\s?phone|answer(?:ing)? machine)\b`,
  String.raw`\b(?:heard|hear) nothing\b|\bwaiting to hear\b`,
  String.raw`\bvoice\s?mail(?:\s?box)?\s+(?:is|was|always)\s+(?:always\s+)?full\b`,
  String.raw`\bleft\s+(?:\w+\s+){0,4}(?:voice\s?mails?|messages?)\b[^.!?]{0,60}\b(?:no|never|nobody|no one|nothing|still|didn'?t|haven'?t|without)\b`,
  String.raw`\b(?:no|zero|without (?:a|any))\s+(?:\w+\s+)?(?:answer|reply|response|call\s?back|return call|follow[- ]?up)\b(?!\s+(?:needed|required|necessary|appointments?|visits?))`,
  String.raw`\bwaiting\s+(?:for|on)\s+${FEW}(?:call(?:\s?back)?|reply|response|quote|estimate|email|answer)\b`,
  String.raw`\bghost(?:ed|ing)\b`,
  String.raw`\b(?:phone|line)\s+(?:just\s+)?(?:rings|rang|ringing)\b`,
  String.raw`\b(?:call(?:ed)?|phoned|rang|e-?mailed|texted|messaged|contacted)\s+${FEW}(?:times|twice)\b[^.!?]{0,80}\b(?:no|never|nobody|no one|without|still|nothing|voice\s?mail|ignored|didn'?t|did not)\b`,
  String.raw`\b(?:left|kept|been|was|were)\s+${FEW}on hold\b|\bon hold for\b`,
  String.raw`\bignor(?:ed?|es|ing)\s+(?:my|our|all|me|us|every|multiple|several)\b`,
  String.raw`\b(?:unreachable|unresponsive|non[- ]?responsive|radio silence)\b`,
);

/** "Was told someone would call me back. No one did." needs both sentences. */
const BROKEN_PROMISE = /\b(?:said|told|promised)\b[^.!?]{0,80}\bwould\s+(?:\w+\s+)?(?:call|phone|ring|get back|e-?mail|text|send|contact)\b[^.!?]{0,40}[.!?,;]*\s*(?:but\s+|and\s+)?(?:they\s+|he\s+|she\s+)?(?:no ?one|nobody|never|didn'?t|did not|still)\b/i;

const RULES: Array<{ theme: Theme; pattern: RegExp }> = [
  { theme: 'customer_reported_unreachable', pattern: UNREACHABLE },
  { theme: 'booking_friction', pattern: any(
    String.raw`\b${CANT}\s*${FEW}(?:book|schedule|(?:make|get) an appointment)\b`,
    String.raw`\b(?:booking|scheduling)\s+(?:system|process|page|site|link|form|app)\b[^.!?]{0,40}\b(?:broken|terrible|awful|confusing|difficult|useless|down|nightmare|(?:doesn'?t|does not|didn'?t|did not|not) work)`,
    String.raw`\bno online (?:booking|scheduling|appointments?)\b`,
    String.raw`\b(?:weeks|months)\s+(?:\w+\s+){0,2}(?:to get|for) an? appointment\b`,
  ) },
  { theme: 'outdated_website', pattern: any(
    String.raw`\b(?:website|web site|web ?page|online form|contact form|web form)\b[^.!?]{0,40}\b(?:broken|down|outdated|out of date|wrong|useless|confusing|no longer|(?:doesn'?t|does not|didn'?t|did not|not) work)`,
    String.raw`\b(?:wrong|outdated|incorrect|old)\s+(?:hours|information|info|number|phone number|address)\s+(?:\w+\s+){0,3}(?:online|website|google)\b`,
  ) },
  { theme: 'online_ordering', pattern: any(
    String.raw`\b${CANT}\s*${FEW}order\s+(?:\w+\s+){0,2}online\b`,
    String.raw`\bonline order(?:ing)?\b[^.!?]{0,40}\b(?:broken|down|wrong|confusing|(?:doesn'?t|does not|didn'?t|not) work)`,
  ) },
  { theme: 'customer_service', pattern: any(
    String.raw`\b(?:poor|bad|terrible|horrible|awful|lack of|zero|worst)\s+(?:\w+\s+){0,2}(?:communication|customer service)\b`,
    String.raw`\bno communication\b|\bcommunication\s+(?:was|is)\s+(?:poor|bad|terrible|lacking|awful|horrible|non-?existent)\b`,
    String.raw`\b(?:rude|unprofessional|dismissive)\b`,
  ) },
  { theme: 'availability', pattern: any(
    String.raw`\b(?:fully|always|completely) booked\b`,
    String.raw`\bno (?:openings|availability|appointments)\b`,
    String.raw`\b(?:never|not) available\b`,
  ) },
  { theme: 'pricing_clarity', pattern: any(
    String.raw`\b(?:hidden|surprise|unexpected|extra)\s+(?:fees?|charges?|costs?)\b|\bovercharged\b`,
    String.raw`\b(?:quote|price|estimate)\b[^.!?]{0,30}\b(?:doubled|tripled|went up|higher than|changed)\b`,
  ) },
  { theme: 'wait_time', pattern: any(
    String.raw`\bwait(?:ed|ing)?\s+${FEW}(?:hours?|days|weeks|months)\b`,
    String.raw`\b(?:hours?|days|weeks) late\b`,
  ) },
];

/** The customer is describing someone else, usually before praising this business. */
const ABOUT_A_COMPETITOR = /\b(?:other|another|previous|different|every other|few|several|two|three|four|five)\s+(?:\w+\s+){0,2}(?:compan(?:y|ies)|contractors?|businesses|shops?|places|firms?|guys|providers?|trades(?:men|people))\b/i;
/** Words that turn the sentence into praise: "never had trouble getting hold of them". */
const PRAISES_REPLY = /\b(?:never|no|without|not)\s+(?:\w+\s+){0,2}(?:trouble|problems?|issues?|difficulty)\b|\b(?:answered|picked up|responded|replied|called (?:me |us )?back)\s+(?:\w+\s+){0,2}(?:right away|immediately|straight away|quickly|promptly|within)\b/i;
const PRAISE = /\b(?:great|excellent|amazing|fantastic|wonderful|highly recommend|best|love|perfect|professional)\b/i;

export interface Complaint { theme: Theme; sentence: string }

/**
 * Returns at most one complaint per theme, with the sentence that says it.
 * Five-star reviews are skipped: there, "nobody answered" is about a competitor.
 * Without a rating, a review that also praises the business is skipped.
 */
export function findComplaints(text: string, rating?: number | null): Complaint[] {
  if (typeof rating === 'number' && rating >= 4.5) return [];
  if (typeof rating !== 'number' && PRAISE.test(text)) return [];
  const sentences = text.replace(/[\u2018\u2019]/g, "'").match(/[^.!?\n]+[.!?]*/g) || [];
  const found = new Map<Theme, string>();
  sentences.forEach((raw, index) => {
    const sentence = raw.replace(/\s+/g, ' ').trim();
    if (!sentence || ABOUT_A_COMPETITOR.test(sentence) || PRAISES_REPLY.test(sentence)) return;
    for (const { theme, pattern } of RULES) if (!found.has(theme) && pattern.test(sentence)) found.set(theme, sentence.slice(0, 280));
    const withNext = `${sentence} ${(sentences[index + 1] || '').replace(/\s+/g, ' ').trim()}`.trim();
    if (!found.has('customer_reported_unreachable') && BROKEN_PROMISE.test(withNext)) found.set('customer_reported_unreachable', withNext.slice(0, 280));
  });
  return [...found].map(([theme, sentence]) => ({ theme, sentence }));
}
