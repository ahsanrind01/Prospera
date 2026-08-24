import { db } from '../../server/db/database';
import { ClientKnowledgeRecord, KnowledgeKind } from '../../src/types';

export async function listKnowledge(clientId: string, filters?: { kind?: KnowledgeKind; activeOnly?: boolean }) {
  return db.getClientKnowledgeList(clientId, filters);
}

export async function getKnowledge(clientId: string, knowledgeId: string) {
  return db.getClientKnowledge(clientId, knowledgeId);
}

export async function createKnowledge(clientId: string, data: Omit<ClientKnowledgeRecord, 'id' | 'clientId' | 'version' | 'createdAt' | 'updatedAt'> & { id?: string; version?: number }) {
  return db.createClientKnowledge(clientId, data);
}

export async function updateKnowledge(clientId: string, knowledgeId: string, data: Partial<ClientKnowledgeRecord>) {
  const existing = await db.getClientKnowledge(clientId, knowledgeId);
  if (!existing) return null;
  const bodyChanged = data.body !== undefined && data.body !== existing.body;
  return db.updateClientKnowledge(clientId, knowledgeId, bodyChanged ? { ...data, embedding: null, embeddingModel: null } : data);
}

export async function deactivateKnowledge(clientId: string, knowledgeId: string) {
  return db.deactivateClientKnowledge(clientId, knowledgeId);
}
