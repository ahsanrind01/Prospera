import { db } from '../../db/database';
import { LLMClient } from '../../../lib/core/llmClient';
import { safePromptData } from '../../../agents/enrichment';
import { logger } from '../../../lib/core/logger';

export interface DraftReviewResponseOptions {
  clientId: string;
  reviewRating: number;
  reviewText: string;
  externalReviewId?: string;
}

/**
 * Drafts empathetic, compliant owner responses for Google reviews.
 * Invariant: Drafted responses require human operator review and approval before posting.
 */
export async function draftReviewResponse(options: DraftReviewResponseOptions): Promise<any> {
  const { clientId, reviewRating, reviewText, externalReviewId } = options;

  const client = await db.getClient(clientId);
  if (!client) {
    throw new Error(`Client ${clientId} not found.`);
  }

  const systemInstruction = `You are a professional reputation manager writing an official owner response for "${client.businessName}", a ${client.category} in ${client.city}.
Guidelines:
1. Never admit legal liability, discuss medical specifics, invent facts about the visit, or offer a discount.
2. Keep the response under 50 words, professional, and in the reviewer's language.
3. Acknowledge only what the review itself says and invite offline resolution when appropriate.`;

  const prompt = `Review Rating: ${reviewRating} / 5 Stars
Customer Review:
${safePromptData('Review Text', reviewText)}`;

  const draftResponse = await LLMClient.generateRawText(
    'review_response_drafter',
    prompt,
    { systemInstruction, temperature: 0.3, tier: 'CHAT' }
  );

  const cleaned = draftResponse.trim().replace(/\s+/g, ' ');
  const forbidden = /\b(liability|negligence|diagnosis|medication|discount|coupon|refund guaranteed)\b/i;
  const safeDraft = !cleaned || cleaned.split(/\s+/).length > 50 || forbidden.test(cleaned)
    ? 'Thank you for sharing your feedback. We appreciate you taking the time to tell us about your experience and would be glad to discuss it directly.'
    : cleaned;

  const record = await db.createReviewResponse(clientId, {
    externalReviewId,
    reviewRating,
    reviewText,
    draftResponse: safeDraft,
    status: 'drafted',
    postMethod: 'manual',
  });

  logger.info({ clientId, reviewResponseId: record.id, reviewRating }, 'Drafted review response for approval');
  return record;
}

export async function approveReviewResponse(clientId: string, responseId: string, approvedBy: string): Promise<any> {
  const now = new Date().toISOString();
  return await db.updateReviewResponse(clientId, responseId, {
    status: 'approved',
    approvedBy,
    approvedAt: now,
    postedAt: null,
    postMethod: 'manual',
  });
}

export async function rejectReviewResponse(clientId: string, responseId: string): Promise<any> {
  return await db.updateReviewResponse(clientId, responseId, {
    status: 'rejected',
  });
}
