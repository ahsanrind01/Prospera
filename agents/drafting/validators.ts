/**
 * Checks on a message before the user sees it. A cold email is only worth
 * sending when every fact in it is true, so anything that is not in the facts
 * of the lead stops the text.
 */
export function normalizeWords(value: string): string[] {
  return value.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((word) => word.length > 2);
}

export function wordCount(value: string): number {
  return value.trim().split(/\s+/).filter(Boolean).length;
}

export function meaningfulOverlap(left: string, right: string): number {
  const rightWords = new Set(normalizeWords(right));
  return new Set(normalizeWords(left).filter((word) => rightWords.has(word))).size;
}

export function containsUnsupportedClaim(message: string, evidenceCorpus: string): boolean {
  if (!message) return true;
  if (/\[[^\]]+\]|\b(?:your name|company name|insert|placeholder)\b/i.test(message)) return true;
  if (/\b(?:guarantee|will definitely|\d+%|\d+x|\d+ times|\$\s?\d+|revenue|customers? (?:gained|lost)|competitors?|most customers?|many customers?)\b/i.test(message)) return true;
  const namedAddress = message.match(/\b(?:hi|hello|dear|owner|doctor|mr\.?|mrs\.?|ms\.?)\s+([A-Z][a-z]{2,})\b/);
  if (namedAddress && !evidenceCorpus.includes(namedAddress[1].toLowerCase()) && !/\b(?:there|team)\b/i.test(namedAddress[1])) return true;
  const requiredEvidence: Array<[RegExp, RegExp]> = [
    [/\b(?:booking|appointment|schedule|reserve|checkout|order online)\b/i, /\b(?:booking|appointment|schedule|reserve|checkout|order|conversion)\b/i],
    [/\b(?:mobile|responsive|viewport|phone)\b/i, /\b(?:mobile|responsive|viewport|phone)\b/i],
    [/\b(?:ssl|https|secure|insecure|http-only)\b/i, /\b(?:ssl|https|secure|insecure|http-only)\b/i],
    [/\b(?:instagram|facebook|social media)\b/i, /\b(?:instagram|facebook|social)\b/i],
    [/\b(?:competitor|competitors|lost customers?|lost leads?|wasted ad spend|revenue)\b/i, /\b(?:competitor|lost|wasted|revenue)\b/i],
  ];
  if (requiredEvidence.some(([claimPattern, evidencePattern]) => claimPattern.test(message) && !evidencePattern.test(evidenceCorpus))) return true;
  return false;
}

export function hasGenericSpamLanguage(message: string): boolean {
  return /\b(?:hope this email finds you well|hope you(?:'re| are) (?:well|having)|i came across your business|i wanted to reach out|just following up|just checking in|revolutioni[sz]e your business|take your business to the next level|unlock your potential|game[- ]changing|quick question|streamline|leverage|synerg\w+|cutting[- ]edge|world[- ]class)\b/i.test(message);
}

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const QUOTE = /["“]([^"“”]{8,})["”]/g;

/** Words with a capital letter inside a sentence: names of people, places, months and brands. */
function namesIn(text: string): string[] {
  return [...text.matchAll(/(?<=[a-z0-9,;:)]\s)(?!I\b)\p{Lu}[\p{L}'-]*/gu)].map((match) => match[0].replace(/'s$/, ''));
}

/**
 * Everything that is wrong with one message, in words that the model can act
 * on. `facts` is all that we know, `mention` the fact that it must be about.
 */
export function messageFaults(message: string, check: { facts: string; mention?: string | null; maxWords: number }): string[] {
  const faults: string[] = [];
  const facts = ` ${plain(check.facts)} `;
  const words = wordCount(message);
  if (words < 8) faults.push('The message is empty or far too short.');
  if (words > check.maxWords) faults.push(`The message has ${words} words. The limit is ${check.maxWords}.`);
  if (hasGenericSpamLanguage(message)) faults.push('It uses a phrase from mass emails.');
  if (/https?:|www\./i.test(message)) faults.push('It holds a link. Links are added later.');
  if (!message.trim().split(/\n+/).pop()!.includes('?')) faults.push('It must end with one easy question.');

  // A quote is checked word for word, so a number or a strong word inside it is the customer's, not ours.
  let own = message;
  const customers = [...check.facts.matchAll(/["“]([^"“”]+)["”]/g)].map(([, words]) => ` ${plain(words)} `);
  for (const [whole, quote] of message.matchAll(QUOTE)) {
    if (customers.some((words) => words.includes(` ${plain(quote)} `))) own = own.replace(whole, ' ');
    else if (facts.includes(` ${plain(quote)} `)) faults.push(`"${quote.slice(0, 60)}" stands in quotation marks, but no customer wrote it.`);
    else faults.push(`The quote "${quote.slice(0, 60)}" is not word for word.`);
  }
  const unknown = [...new Set([...(own.match(/\d+(?:[.,]\d+)?/g) || []), ...namesIn(own)])].filter((item) => !facts.includes(` ${plain(item)} `));
  if (unknown.length) faults.push(`These are not in the facts: ${unknown.join(', ')}.`);
  if (containsUnsupportedClaim(own, check.facts.toLowerCase())) faults.push('It makes a claim or a promise that is not in the facts.');

  if (check.mention) {
    const quoted = check.mention.match(/"([^"]+)"/)?.[1];
    const said = quoted ? ` ${plain(message)} `.includes(` ${plain(quoted)} `) : meaningfulOverlap(message, check.mention) >= Math.min(3, normalizeWords(check.mention).length);
    if (!said) faults.push(`It does not say the main fact: ${check.mention}`);
  }
  return faults;
}
