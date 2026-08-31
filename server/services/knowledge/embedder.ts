import { db } from '../../db/database';
import { LLMClient } from '../../../lib/core/llmClient';
import { ChunkedKnowledgeItem, chunkKnowledge, RawKnowledgeInput } from './chunker';
import { ClientKnowledgeRecord } from '../../../src/types';
import { logger } from '../../../lib/core/logger';

export interface IngestKnowledgeResult {
  records: ClientKnowledgeRecord[];
  embeddedCount: number;
}

/**
 * Ingests, chunks, embeds, and persists knowledge records scoped strictly to a single tenant clientId.
 */
export async function ingestClientKnowledge(
  clientId: string,
  items: RawKnowledgeInput[],
  updatedBy?: string
): Promise<IngestKnowledgeResult> {
  const allChunks: ChunkedKnowledgeItem[] = [];
  for (const item of items) {
    allChunks.push(...chunkKnowledge(item));
  }

  if (allChunks.length === 0) {
    return { records: [], embeddedCount: 0 };
  }

  // Generate embedding text representations
  const embeddingTexts = allChunks.map((c) => {
    const header = `[${c.kind.toUpperCase()}] ${c.title}`;
    const body = c.body;
    return `${header}\n${body}`;
  });

  // Call LLMClient.embed
  let embeddings: number[][];
  try {
    embeddings = await LLMClient.embed('knowledge_embedder', embeddingTexts);
  } catch (err: any) {
    logger.warn({ err: err.message, clientId }, 'Failed to compute embeddings; continuing with zero embeddings');
    embeddings = allChunks.map(() => []);
  }

  const createdRecords: ClientKnowledgeRecord[] = [];

  for (let i = 0; i < allChunks.length; i++) {
    const chunk = allChunks[i];
    const embedding = embeddings[i] && embeddings[i].length > 0 ? embeddings[i] : null;

    const record = await db.createClientKnowledge(clientId, {
      kind: chunk.kind,
      title: chunk.title,
      body: chunk.body,
      structured: chunk.structured,
      language: chunk.language,
      isActive: true,
      embedding: embedding || undefined,
      embeddingModel: embedding ? 'text-embedding-004' : undefined,
      sourceType: chunk.sourceType,
      updatedBy: updatedBy || 'system',
    });

    createdRecords.push(record);
  }

  logger.info({ clientId, count: createdRecords.length }, 'Successfully ingested client knowledge items');
  return {
    records: createdRecords,
    embeddedCount: embeddings.filter((e) => e.length > 0).length,
  };
}

/**
 * Re-embeds any existing knowledge records for a client that lack embeddings.
 */
export async function reindexClientKnowledge(clientId: string): Promise<number> {
  const list = await db.getClientKnowledgeList(clientId, { activeOnly: true });
  const missing = list.filter((k) => !k.embedding || k.embedding.length === 0);
  if (missing.length === 0) return 0;

  const texts = missing.map((k) => `[${k.kind.toUpperCase()}] ${k.title || ''}\n${k.body}`);
  const embeddings = await LLMClient.embed('knowledge_reindexer', texts);

  let updatedCount = 0;
  for (let i = 0; i < missing.length; i++) {
    const item = missing[i];
    const embedding = embeddings[i];
    if (embedding && embedding.length > 0) {
      await db.updateClientKnowledge(clientId, item.id, {
        embedding,
        embeddingModel: 'text-embedding-004',
      });
      updatedCount++;
    }
  }

  return updatedCount;
}
