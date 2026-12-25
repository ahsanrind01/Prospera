import { db } from '../../server/db/database';
import { AgentFailureType, AgentTelemetryRecord } from '../../src/types';
import { AsyncLocalStorage } from 'node:async_hooks';
import { logger } from '../core/logger';

const telemetryContext = new AsyncLocalStorage<AgentTelemetryContext>();

export interface AgentTelemetryContext {
  executionId: string;
  agent: string;
  attempt: number;
  maxAttempts: number;
  runId?: string;
  leadId?: string;
  startedAt: string;
  startedMs: number;
  provider?: string | null;
  model?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  costUsd?: number | null;
}

export function runInAgentTelemetryContext<T>(context: AgentTelemetryContext, action: () => Promise<T>): Promise<T> {
  return telemetryContext.run(context, action);
}

export function getAgentTelemetryContext(): AgentTelemetryContext | undefined {
  return telemetryContext.getStore();
}

export function recordProviderUsage(usage: { provider: string; model: string; inputTokens?: number; outputTokens?: number; costUsd?: number | null }): void {
  const context = telemetryContext.getStore();
  if (!context) return;
  context.provider = usage.provider;
  context.model = usage.model;
  context.inputTokens = usage.inputTokens ?? null;
  context.outputTokens = usage.outputTokens ?? null;
  context.costUsd = usage.costUsd ?? null;
}

export function classifyAgentFailure(error: unknown): AgentFailureType {
  const message = String((error as any)?.message || error || '').toLowerCase();
  if (/json|malformed|parse|empty response|schema validation|expected .*field|invalid enum/.test(message)) return 'malformed_output';
  if (/timeout|timed out|etimedout|aborterror|aborted/.test(message)) return 'timeout';
  if (/429|rate limit|quota|resource_exhausted/.test(message)) return 'rate_limit';
  if (/provider|api|http [45]\d\d|network|fetch failed|connection/.test(message)) return 'provider_error';
  if (/validation|invalid|unsupported/.test(message)) return 'validation';
  return 'unknown';
}

export function beginAgentTelemetry(agent: string, attempt: number, maxAttempts: number, runId?: string, leadId?: string, executionId?: string): AgentTelemetryContext {
  return { executionId: executionId || `exec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, agent, attempt, maxAttempts, runId, leadId, startedAt: new Date().toISOString(), startedMs: Date.now() };
}

export function finishAgentTelemetry(context: AgentTelemetryContext, outcome: 'success' | 'failure', error?: unknown): void {
  const completedAt = new Date().toISOString();
  const record: AgentTelemetryRecord = {
    id: `tel_${context.startedMs}_${Math.random().toString(36).slice(2, 9)}`,
    executionId: context.executionId,
    agent: context.agent,
    runId: context.runId || null,
    leadId: context.leadId || null,
    attempt: context.attempt,
    maxAttempts: context.maxAttempts,
    outcome,
    failureType: outcome === 'failure' ? classifyAgentFailure(error) : null,
    durationMs: Math.max(0, Date.now() - context.startedMs),
    // Provider usage is intentionally null until the provider returns usage
    // metadata. We do not invent token or cost estimates.
    costUsd: context.costUsd ?? null,
    inputTokens: context.inputTokens ?? null,
    outputTokens: context.outputTokens ?? null,
    provider: context.provider ?? null,
    model: context.model ?? null,
    startedAt: context.startedAt,
    completedAt,
    errorMessage: outcome === 'failure' ? String((error as any)?.message || error || 'Unknown agent failure') : null,
  };
  logger.info({
    event: 'agent_execution_finished',
    executionId: record.executionId,
    agent: record.agent,
    telemetryScope: record.runId ? 'pipeline' : 'standalone_test_or_background',
    runId: record.runId,
    leadId: record.leadId,
    attempt: record.attempt,
    outcome: record.outcome,
    failureType: record.failureType,
    latencyMs: record.durationMs,
    inputTokens: record.inputTokens,
    outputTokens: record.outputTokens,
    costUsd: record.costUsd,
  }, 'Agent execution finished');
  void db.recordAgentTelemetry(record).catch(() => undefined);
}

/** Runs one step of the pipeline and records how long it took, what it cost and if it failed. */
export async function withAgentTelemetry<T>(agent: string, ids: { runId?: string; leadId?: string }, work: () => Promise<T>): Promise<T> {
  const context = beginAgentTelemetry(agent, 1, 1, ids.runId, ids.leadId);
  try {
    const result = await runInAgentTelemetryContext(context, work);
    finishAgentTelemetry(context, 'success');
    return result;
  } catch (error) {
    finishAgentTelemetry(context, 'failure', error);
    throw error;
  }
}

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

export function summarizeAgentTelemetry(records: AgentTelemetryRecord[]) {
  const grouped = new Map<string, AgentTelemetryRecord[]>();
  for (const record of records) grouped.set(record.agent, [...(grouped.get(record.agent) || []), record]);
  return Array.from(grouped.entries()).map(([agent, rows]) => {
    const executions = Array.from(new Map(rows.map((row) => [row.executionId, rows.filter((candidate) => candidate.executionId === row.executionId)])).values());
    const successes = executions.filter((attempts) => attempts.some((row) => row.outcome === 'success')).length;
    const failures = executions.length - successes;
    const retries = executions.filter((attempts) => attempts.some((row) => row.attempt > 1)).length;
    const durations = rows.map((row) => row.durationMs);
    const costs = rows.map((row) => row.costUsd).filter((cost): cost is number => typeof cost === 'number');
    const malformed = rows.filter((row) => row.failureType === 'malformed_output').length;
    const timeouts = rows.filter((row) => row.failureType === 'timeout').length;
    return {
      agent,
      executions: executions.length,
      attempts: rows.length,
      successRate: executions.length ? successes / executions.length : null,
      failureRate: executions.length ? failures / executions.length : null,
      retryRate: executions.length ? retries / executions.length : null,
      malformedOutputRate: rows.length ? malformed / rows.length : null,
      timeoutRate: rows.length ? timeouts / rows.length : null,
      averageLatencyMs: durations.length ? durations.reduce((sum, value) => sum + value, 0) / durations.length : null,
      p95LatencyMs: percentile(durations, 95),
      averageCostUsd: costs.length ? costs.reduce((sum, value) => sum + value, 0) / costs.length : null,
      costCoverage: rows.length ? costs.length / rows.length : 0,
    };
  });
}
