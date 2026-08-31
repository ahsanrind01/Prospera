import { Type } from '@google/genai';
import { fetchTavilySearch } from '../../webSearchFinder';
import { LLMClient } from '../../../lib/core/llmClient';
import { safePromptData } from '../../enrichment/lib/untrustedContent';
import type { RawLeadData } from '../../../src/types';

export interface DecisionMakerResearch {
  name: string;
  role: string;
  confidence: number;
  evidence: string;
  sourceUrl: string | null;
  observedAt: string;
}

export async function researchDecisionMaker(lead: RawLeadData): Promise<DecisionMakerResearch | null> {
  if (process.env.DECISION_MAKER_RESEARCH_ENABLED !== 'true') return null;
  const query = `"${lead.name}" "${lead.city || lead.address || ''}" (owner OR founder OR CEO OR director OR "managing director")`;
  const response = await fetchTavilySearch(query);
  const results = response.status === 'success' ? response.results : [];
  if (!results.length) return null;
  const evidence = results.slice(0, 5).map((result: any, index: number) => `[${index + 1}] ${result.title} — ${result.snippet} — ${result.url}`).join('\n');
  const schema = {
    type: Type.OBJECT,
    properties: {
      name: { type: Type.STRING },
      role: { type: Type.STRING },
      confidence: { type: Type.INTEGER },
      evidence: { type: Type.STRING },
      sourceIndex: { type: Type.INTEGER },
    },
    required: ['name', 'role', 'confidence', 'evidence', 'sourceIndex'],
  };
  const result = await LLMClient.generate<{ name: string; role: string; confidence: number; evidence: string; sourceIndex: number }>('decision_maker_research', `Extract a named business decision-maker only when a result explicitly names that person and role. Never guess or infer a name.\nBusiness: ${safePromptData('business_name', lead.name)}\nSearch evidence:\n${safePromptData('search_evidence', evidence)}`, schema, { temperature: 0 });
  const name = String(result.name || '').trim();
  const role = String(result.role || '').trim();
  const sourceIndex = Number(result.sourceIndex);
  const source = results[sourceIndex - 1] as any;
  const sourceText = `${source?.title || ''} ${source?.snippet || ''}`.toLowerCase();
  const nameTokens = name.toLowerCase().split(/[^a-z\u0600-\u06ff]+/i).filter((token) => token.length >= 2);
  if (nameTokens.length < 2 || !nameTokens.every((token) => sourceText.includes(token)) || !role || !source?.url) return null;
  return { name, role, confidence: Math.max(0, Math.min(100, Number(result.confidence) || 0)), evidence: String(result.evidence || source.snippet || '').slice(0, 500), sourceUrl: String(source.url), observedAt: new Date().toISOString() };
}
