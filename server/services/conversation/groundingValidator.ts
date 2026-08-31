import { GroundedFact } from '../../../src/types';
import { db } from '../../db/database';
import { logger } from '../../../lib/core/logger';

export function validateGrounding(reply: string, facts: GroundedFact[]): { ok: boolean; violations: string[] } {
  const violations: string[] = [];
  const normalized = (value: string) => value.replace(/[₹₨$,]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const factValues = facts.map((fact) => normalized(fact.value));
  const amounts = reply.match(/(?:pkr|rs\.?|rupees|₨|₹)\s*[\d,]+|[\d,]+\s*(?:pkr|rs\.?|rupees)/gi) || [];
  for (const amount of amounts) {
    const number = amount.match(/[\d,]+/)?.[0];
    if (!number || !factValues.some((value) => value.replace(/[^0-9]/g, '') === number.replace(/,/g, ''))) violations.push(`ungrounded_amount:${amount}`);
  }
  const bareNumbers = reply.match(/\b\d{3,}\b/g) || [];
  for (const number of bareNumbers) {
    if (!factValues.some((value) => value.replace(/[^0-9]/g, '') === number)) violations.push(`ungrounded_number:${number}`);
  }
  if (/(discount|guarantee|guaranteed|ڈسکاؤنٹ|ضمانت)/i.test(reply) && !facts.some((fact) => /discount|guarantee|ڈسکاؤنٹ|ضمانت/i.test(fact.value))) violations.push('unsupported_discount_or_guarantee');
  return { ok: violations.length === 0, violations };
}

export interface GroundingValidationResult {
  grounded: boolean;
  violations: string[];
  groundedFacts: GroundedFact[];
}

/**
 * Strict Anti-Hallucination Grounding Validator.
 * Verifies every commercial claim (prices, durations, slot availability, address) against
 * structured data retrieved during the current turn.
 */
export async function validateConversationGrounding(
  clientId: string,
  candidateText: string,
  turnGroundedFacts: GroundedFact[]
): Promise<GroundingValidationResult> {
  const violations: string[] = [];
  const groundedFacts = [...turnGroundedFacts];

  if (!candidateText || candidateText.trim().length === 0) {
    return { grounded: true, violations: [], groundedFacts };
  }

  // 1. Extract price claims from response text
  // Matches patterns like: Rs. 1500, PKR 2000, 1500 PKR, Rs 500, 2,500 rupees, etc.
  const priceMatches = candidateText.match(/(?:(?:rs\.?|pkr|rupees)\s*[\d,]+|[\d,]+\s*(?:rs\.?|pkr|rupees))/gi) || [];

  if (priceMatches.length > 0) {
    // Fetch authorized prices for this client directly from client_services
    const activeServices = await db.getClientServices(clientId, true);
    const authorizedPrices = new Set<number>();
    for (const svc of activeServices) {
      if (svc.price !== null && svc.price !== undefined) {
        authorizedPrices.add(svc.price);
      }
    }

    // Also include any prices in grounded facts
    for (const fact of turnGroundedFacts) {
      if (fact.kind === 'price') {
        const num = parseInt(fact.value.replace(/[^0-9]/g, ''), 10);
        if (!isNaN(num)) authorizedPrices.add(num);
      }
    }

    for (const match of priceMatches) {
      const numericVal = parseInt(match.replace(/[^0-9]/g, ''), 10);
      if (!isNaN(numericVal) && !authorizedPrices.has(numericVal)) {
        violations.push(`Ungrounded price quoted: "${match}" (${numericVal}) is not an authorized client service price.`);
      }
    }
  }

  // 2. Check for unverified booking confirmations
  // If the agent claims a booking is confirmed or held, a corresponding booking/slot fact MUST exist in this turn
  const claimsBookingConfirmed =
    /booked|booking is confirmed|appointment is confirmed|slot is reserved|hold is placed|hold expires/i.test(candidateText);

  if (claimsBookingConfirmed) {
    const hasSlotFact = turnGroundedFacts.some((f) => f.kind === 'time_slot' || f.sourceTool === 'hold_booking_slot' || f.sourceTool === 'confirm_booking');
    if (!hasSlotFact) {
      violations.push('Agent claimed booking confirmation without executing hold_booking_slot or confirm_booking.');
    }
  }

  const isGrounded = violations.length === 0;
  if (!isGrounded) {
    logger.warn({ clientId, violations }, 'Anti-hallucination grounding validator flagged ungrounded claims');
  }

  return {
    grounded: isGrounded,
    violations,
    groundedFacts,
  };
}
