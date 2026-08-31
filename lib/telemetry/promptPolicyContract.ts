import { SCORING_POLICY, SCORING_POLICY_PROMPT } from '../../agents/scoring/lib/scoringGuardrails';

export function getPromptPolicyContractStatus() {
  const requiredValues = [
    SCORING_POLICY.governmentOrEnterprise.maxServiceFit,
    SCORING_POLICY.governmentOrEnterprise.maxDecisionMakerAccess,
    SCORING_POLICY.governmentOrEnterprise.maxTotalScore,
    SCORING_POLICY.modernExcellentWebsite.maxWebsiteOpportunity,
    SCORING_POLICY.modernExcellentWebsite.maxTotalScore,
  ];
  const text = SCORING_POLICY_PROMPT;
  const checks = requiredValues.map((value) => ({ value, present: text.includes(String(value)) }));
  return { ok: checks.every((check) => check.present), checks, source: 'SCORING_POLICY_PROMPT', note: 'Scoring and Arbiter import the shared policy prompt. Prompt-specific wording still requires review when a model rubric changes.' };
}

