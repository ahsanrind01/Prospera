import {
  ContactabilityRung,
  LeadDisposition,
  LeadRecord,
  SalesPriority,
  LeadStatus,
} from '../src/types';

/**
 * Source-of-truth reconciliation for the customer-visible four-field state on
 * a LeadRecord. The four fields are derived once from the post-arbitration
 * inputs and written together so the UI never sees a disagreement.
 *
 * Authoritative mapping:
 *   - REJECT                 → status: rejected,  tier: null,     score: ≤20 (or null)
 *   - P1 + Hot + C1/C2        → status: draftable, tier: S,        score: ≥75
 *   - P1 + Warm               → status: awaiting_approval / verification_required
 *   - P2 + Warm              → status: awaiting_approval / verification_required
 *   - P3 + Warm              → status: verification_required
 *   - P4 + Nurture           → status: nurture
 *   - C0/C5 contactability   → status: verification_required regardless of score
 *
 *   Concretely this fixes bugs like:
 *     - Lead with finalScore=null but P1 Hot displayed simultaneously,
 *     - Leads with a `verification_required` flag and a Hot disposition,
 *     - Leads with mismatched priority x disposition x status.
 */

export interface LeadStateInputs {
  priority: SalesPriority | null;
  disposition: LeadDisposition | null;
  finalScore: number | null;
  contactability: ContactabilityRung | null;
  /** Has the lead completed LLM scoring (or is the disposition only the deterministic baseline)? */
  scoringComplete: boolean;
  /** Does the lead have a real, actionable outreach route? Should be true for `awaiting_approval`. */
  hasActionableRoute: boolean;
  /** Stale evidence or thin review sample may force verification_required even on a Hot lead. */
  freshnessBlocked: boolean;
}

export interface ReconciledLeadState {
  status: LeadStatus;
  priority: SalesPriority;
  disposition: LeadDisposition;
  tier: 'S' | 'A' | 'B' | 'C' | null;
  derivedFinalScore: number | null;
  verificationRequired: boolean;
  reason: string;
}

const PRIORITY_RANK: Record<SalesPriority, number> = {
  P1: 1,
  P2: 2,
  P3: 3,
  P4: 4,
  REJECT: 5,
};

function clampRank(priority: SalesPriority, cap: SalesPriority): SalesPriority {
  return PRIORITY_RANK[priority] < PRIORITY_RANK[cap] ? cap : priority;
}

export function reconcileLeadState(input: LeadStateInputs): ReconciledLeadState {
  const priority = input.priority || 'P4';
  const disposition = input.disposition || 'nurture';
  const contactability = input.contactability || 'C0';

  // REJECT fixup upstream. Treat REJECT as the dominant flag — it must be
  // consistent in disposition, priority, status and tier.
  if (priority === 'REJECT' || disposition === 'reject') {
    return {
      status: 'rejected',
      priority: 'REJECT',
      disposition: 'reject',
      tier: null,
      derivedFinalScore: input.finalScore ?? null,
      verificationRequired: false,
      reason: 'Hard reject path with consistent disposition/priority.',
    };
  }

  // Thin-sample or stale-evidence forces verification regardless of score.
  if (input.freshnessBlocked) {
    return {
      status: 'verification_required',
      priority: clampRank(priority, 'P3'),
      disposition: 'warm',
      tier: tierFromPriority(priority),
      derivedFinalScore: input.finalScore ?? null,
      verificationRequired: true,
      reason: 'Freshness/sample gate forces a verification_required hold.',
    };
  }

  // Cold or absent contact route. Never eligible for `awaiting_approval`.
  const contactable: ContactabilityRung[] = ['C1', 'C2', 'C3'];
  if (!contactable.includes(contactability)) {
    if (priority === 'P1' || priority === 'P2') {
      return {
        status: 'qualified_no_contact',
        priority,
        disposition: 'warm',
        tier: tierFromPriority(priority),
        derivedFinalScore: input.finalScore ?? null,
        verificationRequired: true,
        reason: 'Strong opportunity but contactability is below C3; route cannot drive cold outreach.',
      };
    }
    return {
      status: 'nurture',
      priority: 'P4',
      disposition: 'nurture',
      tier: null,
      derivedFinalScore: input.finalScore ?? null,
      verificationRequired: false,
      reason: 'Real business with no actionable contact route at this priority; deferred to Nurture.',
    };
  }

  // LLM scoring didn't complete: we have only the deterministic baseline.
  if (!input.scoringComplete) {
    return {
      status: 'verification_required',
      priority,
      disposition,
      tier: null,
      derivedFinalScore: null, // explicitly null - never silent half-states
      verificationRequired: true,
      reason: 'Deterministic baseline only; final LLM scoring has not completed.',
    };
  }

  // Hot path
  if (disposition === 'hot' && (priority === 'P1' || priority === 'P2') && input.hasActionableRoute) {
    return {
      status: 'awaiting_approval',
      priority,
      disposition: 'hot',
      tier: priority === 'P1' ? 'S' : 'A',
      derivedFinalScore: input.finalScore,
      verificationRequired: false,
      reason: 'Hot, actionable, complete: ready for human approval.',
    };
  }

  // Warm path
  if (disposition === 'warm' && input.hasActionableRoute) {
    return {
      status: 'awaiting_approval',
      priority,
      disposition: 'warm',
      tier: tierFromPriority(priority),
      derivedFinalScore: input.finalScore,
      verificationRequired: false,
      reason: 'Warm, complete, actionable: ready for human approval.',
    };
  }

  // Furthest verification path
  if (priority === 'P1' || priority === 'P2') {
    return {
      status: 'verification_required',
      priority,
      disposition: 'warm',
      tier: tierFromPriority(priority),
      derivedFinalScore: input.finalScore,
      verificationRequired: true,
      reason: 'High-priority but missing prerequisite (route, evidence, or claim verification).',
    };
  }

  // Default: P3/P4 nurture.
  return {
    status: 'nurture',
    priority: 'P4',
    disposition: 'nurture',
    tier: null,
    derivedFinalScore: input.finalScore,
    verificationRequired: false,
    reason: 'P3/P4 candidate retained for refresh.',
  };
}

function tierFromPriority(priority: SalesPriority): 'S' | 'A' | 'B' | 'C' | null {
  if (priority === 'P1') return 'S';
  if (priority === 'P2') return 'A';
  if (priority === 'P3') return 'B';
  return null;
}

/**
 * Computes the reconciled write-set for a LeadRecord. Use this in preference
 * to manual field-by-field updates in orchestrator code so the four
 * dependent fields stay consistent.
 */
export function reconciledLeadPatch(input: LeadStateInputs): Partial<LeadRecord> {
  const state = reconcileLeadState(input);
  return {
    status: state.status,
    priority: state.priority,
    disposition: state.disposition,
    ...(state.derivedFinalScore !== null ? { finalScore: state.derivedFinalScore } : {}),
    ...(state.tier !== null ? { tier: state.tier } : {}),
  };
}
