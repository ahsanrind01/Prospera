import { KnowledgeKind } from '../../../src/types';

export interface RawKnowledgeInput {
  kind: KnowledgeKind;
  title?: string;
  body: string;
  structured?: Record<string, unknown>;
  language?: 'ur' | 'en' | 'mixed';
  sourceType?: 'operator' | 'website_crawl' | 'imported';
}

export interface ChunkedKnowledgeItem {
  kind: KnowledgeKind;
  title: string;
  body: string;
  structured?: Record<string, unknown>;
  language: 'ur' | 'en' | 'mixed';
  sourceType: 'operator' | 'website_crawl' | 'imported';
}

/**
 * Normalizes and splits raw knowledge text into discrete semantic chunks for indexing and vector search.
 */
export function chunkKnowledge(input: RawKnowledgeInput, maxChunkLength = 1000): ChunkedKnowledgeItem[] {
  const kind = input.kind;
  const language = input.language || 'ur';
  const sourceType = input.sourceType || 'operator';
  const title = input.title || `${kind.toUpperCase()} entry`;

  // If structured data is provided or body is short, keep as single chunk
  if (input.body.length <= maxChunkLength || input.structured) {
    return [
      {
        kind,
        title,
        body: input.body.trim(),
        structured: input.structured,
        language,
        sourceType,
      },
    ];
  }

  // Split long body text on double newlines or paragraph boundaries
  const paragraphs = input.body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const chunks: ChunkedKnowledgeItem[] = [];
  let currentChunk = '';
  let chunkIdx = 1;

  for (const para of paragraphs) {
    if ((currentChunk + '\n\n' + para).length > maxChunkLength && currentChunk.length > 0) {
      chunks.push({
        kind,
        title: `${title} (Part ${chunkIdx})`,
        body: currentChunk.trim(),
        language,
        sourceType,
      });
      chunkIdx++;
      currentChunk = para;
    } else {
      currentChunk = currentChunk ? `${currentChunk}\n\n${para}` : para;
    }
  }

  if (currentChunk.trim().length > 0) {
    chunks.push({
      kind,
      title: chunks.length > 0 ? `${title} (Part ${chunkIdx})` : title,
      body: currentChunk.trim(),
      language,
      sourceType,
    });
  }

  return chunks;
}
