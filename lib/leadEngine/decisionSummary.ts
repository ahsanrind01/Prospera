import type { DecisionSummary, HarvestedSignal, RawLeadData, SignalHarvestOutput } from '../../src/types';
import { signalLabel } from '../signals/signalList';
import type { LeadDecision } from './leadDecision';
import { MONTHLY_FEE_USD } from './leadGenModes';
import { priceOf, serviceById } from './services';
import { findTrade, JOB_VALUE_USD } from './trades';

function customerQuote(signal: HarvestedSignal): string | null {
  const text = String((signal.value as { topQuote?: string } | null)?.topQuote || '').replace(/\s+/g, ' ').trim();
  return text ? `"${text.length > 180 ? `${text.slice(0, 177)}...` : text}"` : null;
}

/** The few lines that the user reads before anything else. Facts only, and what is our own estimate says so. */
export function buildDecisionSummary(decision: LeadDecision, raw: RawLeadData, harvest: SignalHarvestOutput): DecisionSummary {
  const { topProblem, hint, topDemand } = decision;
  const name = (signal: HarvestedSignal) => signalLabel(signal.type) || signal.detail;
  const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
  const others = harvest.signals.filter((signal) => signal.kind === 'pain' && signal !== topProblem && signal !== hint).map(name);
  const change = harvest.signals.find((signal) => signal.kind === 'change');
  const jobValue = (findTrade(raw.category) || findTrade(raw.requestedCategory))?.jobValue;
  // Without a clue the message asks about calls, so the summary does the same.
  const service = decision.service || serviceById('assistant')!;
  const fee = `${service.name}: ${priceOf(service)} on your website${service.id === 'assistant' ? `, $${MONTHLY_FEE_USD.from} to $${MONTHLY_FEE_USD.to} a month in your plan for missed calls` : ''}.`;
  return {
    service: decision.service?.id ?? null,
    door: topProblem ? name(topProblem) : hint ? `Only a hint: ${lower(name(hint))}` : 'No clear problem found',
    doorQuote: topProblem ? customerQuote(topProblem) || topProblem.detail : `Ask: "${service.question}"`,
    moneyProof: topDemand ? topDemand.detail : 'We found no sign of many customers.',
    painEvidence: others.length ? `${others.join('. ')}.` : 'Nothing else.',
    contactabilityRung: decision.contactability,
    whyNow: change ? change.detail : 'Nothing new since the last check.',
    oneExtraCustomerMath: jobValue
      ? `Our own estimate: one job in this trade is worth about $${JOB_VALUE_USD[jobValue].toLocaleString('en-US')}. ${fee} Ask the owner for the real number.`
      : `We do not know what one job is worth in this trade. ${fee} Ask the owner.`,
  };
}
