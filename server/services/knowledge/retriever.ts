import { db } from '../../db/database';
import { LLMClient } from '../../../lib/core/llmClient';
import { KnowledgeKind } from '../../../src/types';
import { RetrievedKnowledgeSnippet } from './types';
import { logger } from '../../../lib/core/logger';
import { reindexClientKnowledge } from './embedder';

// Knowledge saved while the old embedding model was dead has no vector. Repair it
// once per client in the background; keyword search covers the meantime.
const repairedClients = new Set<string>();
function repairMissingVectors(clientId: string): void {
  if (repairedClients.has(clientId)) return;
  repairedClients.add(clientId);
  void reindexClientKnowledge(clientId).catch((err: any) => {
    repairedClients.delete(clientId);
    logger.warn({ err: err?.message, clientId }, 'Could not rebuild knowledge vectors');
  });
}

export interface RetrieveOptions {
  kinds?: KnowledgeKind[];
  topK?: number;
  minScoreThreshold?: number;
}

const RRF_K = 60; // Standard Reciprocal Rank Fusion constant

/**
 * Hybrid retrieval engine combining dense vector search and BM25-style lexical keyword matching
 * via Reciprocal Rank Fusion (RRF). Scoped strictly to the authenticated tenant clientId.
 */
export async function retrieveRelevantKnowledge(
  clientId: string,
  query: string,
  options?: RetrieveOptions
): Promise<RetrievedKnowledgeSnippet[]> {
  if (!clientId || !query.trim()) {
    return [];
  }

  const topK = options?.topK || 5;
  const kinds = options?.kinds;
  const minScore = options?.minScoreThreshold ?? 0.01;

  // 1. Compute query vector embedding
  let queryEmbedding: number[] = [];
  try {
    const embeddings = await LLMClient.embed('knowledge_retriever', [query], 'query');
    if (embeddings.length > 0) {
      queryEmbedding = embeddings[0];
      repairMissingVectors(clientId);
    }
  } catch (err: any) {
    logger.warn({ err: err.message, clientId }, 'Query embedding generation failed; proceeding with keyword-only retrieval');
  }

  // 2. Perform parallel vector and keyword retrieval
  const [vectorMatches, keywordMatches] = await Promise.all([
    queryEmbedding.length > 0
      ? db.searchKnowledgeVector(clientId, queryEmbedding, topK * 2, kinds)
      : Promise.resolve([]),
    db.searchKnowledgeKeyword(clientId, query, topK * 2, kinds),
  ]);

  // 3. Reciprocal Rank Fusion (RRF)
  const rrfScores = new Map<string, { item: any; score: number }>();

  // Add vector ranks
  vectorMatches.forEach((match, rank) => {
    const rrf = 1 / (RRF_K + (rank + 1));
    const existing = rrfScores.get(match.id);
    if (existing) {
      existing.score += rrf;
    } else {
      rrfScores.set(match.id, { item: match, score: rrf });
    }
  });

  // Add keyword ranks
  keywordMatches.forEach((match, rank) => {
    const rrf = 1 / (RRF_K + (rank + 1));
    const existing = rrfScores.get(match.id);
    if (existing) {
      existing.score += rrf;
    } else {
      rrfScores.set(match.id, { item: match, score: rrf });
    }
  });

  // 4. Sort by merged RRF score and format output
  const merged = Array.from(rrfScores.values())
    .sort((a, b) => b.score - a.score)
    .filter((entry) => entry.score >= minScore)
    .slice(0, topK);

  return merged.map(({ item, score }) => ({
    id: item.id,
    clientId: item.clientId,
    kind: item.kind,
    title: item.title,
    body: item.body,
    structured: item.structured,
    score,
    sourceType: item.sourceType,
  }));
}
