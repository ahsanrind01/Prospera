import { EventEmitter } from 'events';
import { db } from '../server/db/database';
import { logger } from '../lib/core/logger';
import { LLMClient } from '../lib/core/llmClient';
import { getAgentTelemetryContext } from '../lib/telemetry/agentTelemetry';
import { AgentRole, TraceEvent } from '../src/types';

// Global event bus for broadcasting SSE events in real-time
export const orchestratorEvents = new EventEmitter();
orchestratorEvents.setMaxListeners(100);

export const activeExecutingRunIds = new Set<string>();
export const pendingTraceWrites = new Set<Promise<void>>();

let traceBuffer: TraceEvent[] = [];
let batchFlushTimer: NodeJS.Timeout | null = null;

async function flushBatchNow(): Promise<void> {
  if (batchFlushTimer) {
    clearTimeout(batchFlushTimer);
    batchFlushTimer = null;
  }
  if (traceBuffer.length === 0) return;

  const toFlush = traceBuffer;
  traceBuffer = [];

  const writePromise = db.addTraceEventsBatch(toFlush).catch((err) => {
    logger.error({ err: err.message, count: toFlush.length }, 'Failed to batch persist trace events in database');
  });

  pendingTraceWrites.add(writePromise);
  void writePromise.then(() => pendingTraceWrites.delete(writePromise));
}

export async function flushTraceWrites(): Promise<void> {
  await flushBatchNow();
  await Promise.all(Array.from(pendingTraceWrites));
}

export function emitTrace(event: Omit<TraceEvent, 'id' | 'timestamp'>): TraceEvent {
  const telemetry = getAgentTelemetryContext();
  const fullEvent: TraceEvent = {
    ...event,
    executionId: event.executionId || telemetry?.executionId,
    latencyMs: event.latencyMs ?? (telemetry ? Math.max(0, Date.now() - telemetry.startedMs) : undefined),
    inputTokens: event.inputTokens ?? telemetry?.inputTokens,
    outputTokens: event.outputTokens ?? telemetry?.outputTokens,
    costUsd: event.costUsd ?? telemetry?.costUsd,
    provider: event.provider ?? telemetry?.provider,
    model: event.model ?? telemetry?.model,
    id: `evt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    timestamp: new Date().toISOString(),
  };

  // Buffer for micro-batch write to PostgreSQL
  traceBuffer.push(fullEvent);
  if (traceBuffer.length >= 20) {
    void flushBatchNow();
  } else if (!batchFlushTimer) {
    batchFlushTimer = setTimeout(() => {
      void flushBatchNow();
    }, 200);
    batchFlushTimer.unref?.();
  }

  // Real-time SSE broadcast remains immediate and instant
  orchestratorEvents.emit('trace', fullEvent);
  return fullEvent;
}

// Connect rate limit notification to the live trace feed
LLMClient.setRateLimitNotifier((agentName, waitTimeMs, reason) => {
  for (const activeExecutingRunId of activeExecutingRunIds) {
    const seconds = Math.max(1, Math.ceil(waitTimeMs / 1000));
    emitTrace({
      runId: activeExecutingRunId,
      agent: (agentName as AgentRole) || 'human_gate',
      status: 'rate_limited',
      message: `Pacing LLM calls to stay within free-tier quota (${seconds}s wait · ${reason || 'RPM limiter'}). Execution will resume automatically.`,
      data: { waitTimeMs, reason },
    });
  }
});
