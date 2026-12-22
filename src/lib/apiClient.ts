import { z } from 'zod';

export class ApiError extends Error {
  status: number;
  payload: unknown;
  code?: string;
  requestId?: string;
  isConflict: boolean;
  isAuthError: boolean;
  isNotFound: boolean;
  isTimeout: boolean;
  isSchemaValidationError: boolean;
  validationIssues?: string[];

  constructor(
    message: string,
    optionsOrStatus?: number | {
      status?: number;
      payload?: unknown;
      code?: string;
      requestId?: string;
      validationIssues?: string[];
    },
    payload?: unknown,
    requestId?: string
  ) {
    super(message);
    this.name = 'ApiError';
    if (typeof optionsOrStatus === 'number') {
      this.status = optionsOrStatus;
      this.payload = payload;
      this.requestId = requestId;
    } else {
      const options = optionsOrStatus || {};
      this.status = options.status || 500;
      this.payload = options.payload;
      this.code = options.code;
      this.requestId = options.requestId;
      this.validationIssues = options.validationIssues;
    }
    this.isConflict = this.status === 409;
    this.isAuthError = this.status === 401 || this.status === 403;
    this.isNotFound = this.status === 404;
    this.isTimeout = this.status === 408 || this.code === 'TIMEOUT';
    this.isSchemaValidationError = this.code === 'SCHEMA_VALIDATION_ERROR';
  }
}

export class TimeoutError extends Error {
  name = 'TimeoutError';
  constructor(message = 'The operation timed out') {
    super(message);
  }
}

export interface RequestOptions extends RequestInit {
  timeoutMs?: number;
  schema?: z.ZodType<any>;
  requestId?: string;
}

export interface CombinedSignalResult {
  signal: AbortSignal;
  cleanup: () => void;
  isTimedOut: () => boolean;
}

/**
 * Combines an internal timeout with an optional external caller AbortSignal.
 * Uses AbortSignal.any() when available with a safe fallback.
 */
export function combineSignals(
  timeoutMs: number,
  callerSignal?: AbortSignal | null
): CombinedSignalResult {
  let timedOut = false;
  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => {
    timedOut = true;
    timeoutController.abort(new TimeoutError(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  if (!callerSignal) {
    return {
      signal: timeoutController.signal,
      cleanup: () => clearTimeout(timeoutId),
      isTimedOut: () => timedOut,
    };
  }

  if (callerSignal.aborted) {
    clearTimeout(timeoutId);
    return {
      signal: callerSignal,
      cleanup: () => {},
      isTimedOut: () => false,
    };
  }

  // Use standard AbortSignal.any if supported
  if (typeof (AbortSignal as any).any === 'function') {
    try {
      const combined = (AbortSignal as any).any([callerSignal, timeoutController.signal]);
      return {
        signal: combined,
        cleanup: () => clearTimeout(timeoutId),
        isTimedOut: () => timedOut || combined.reason instanceof TimeoutError || timeoutController.signal.aborted,
      };
    } catch {
      // fallback if any() throws
    }
  }

  // Safe fallback for environments without AbortSignal.any
  const combinedController = new AbortController();
  const onCallerAbort = () => {
    clearTimeout(timeoutId);
    combinedController.abort(callerSignal.reason);
  };
  const onTimeoutAbort = () => {
    timedOut = true;
    combinedController.abort(timeoutController.signal.reason);
  };

  callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  timeoutController.signal.addEventListener('abort', onTimeoutAbort, { once: true });

  const cleanup = () => {
    clearTimeout(timeoutId);
    callerSignal.removeEventListener('abort', onCallerAbort);
    timeoutController.signal.removeEventListener('abort', onTimeoutAbort);
  };

  return {
    signal: combinedController.signal,
    cleanup,
    isTimedOut: () => timedOut || combinedController.signal.reason instanceof TimeoutError,
  };
}

// Default contract when a caller passes no schema: any JSON object or array.
// List endpoints (clients, conversations, pending messages...) return arrays.
const jsonPayload = z.union([z.object({}).passthrough(), z.array(z.any())]);

export async function requestJson<T>(
  input: RequestInfo | URL,
  init?: RequestOptions,
  fallbackSchema?: z.ZodType<T>
): Promise<T> {
  const schema = init?.schema || fallbackSchema || (jsonPayload as unknown as z.ZodType<T>);
  const timeoutMs = init?.timeoutMs ?? 30000;
  const requestId = init?.requestId || `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const { signal, cleanup, isTimedOut } = combineSignals(timeoutMs, init?.signal);

  const headers = new Headers(init?.headers || {});
  headers.set('X-Request-Id', requestId);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(input, {
      credentials: 'same-origin',
      ...init,
      headers,
      signal,
    });
  } catch (err: any) {
    cleanup();
    if (isTimedOut() || err instanceof TimeoutError || err?.name === 'TimeoutError') {
      throw new ApiError(`Request timed out after ${timeoutMs}ms`, { status: 408, requestId, code: 'TIMEOUT' });
    }
    if (err?.name === 'AbortError' || init?.signal?.aborted) {
      const abortReason = init?.signal?.reason || err?.message || 'Operation aborted by caller';
      throw new ApiError(
        typeof abortReason === 'string' ? abortReason : abortReason?.message || 'Operation aborted by caller',
        { status: 0, requestId, code: 'ABORTED' }
      );
    }
    throw new ApiError(err?.message || 'Network connection failed', { status: 0, requestId, code: 'NETWORK_ERROR' });
  } finally {
    cleanup();
  }

  let payload: unknown = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
  } else {
    try {
      const text = await response.text();
      try {
        payload = JSON.parse(text);
      } catch {
        payload = text;
      }
    } catch {
      payload = null;
    }
  }

  const serverRequestId = response.headers.get('x-request-id') || requestId;

  if (!response.ok) {
    let message = `Request failed with status ${response.status}`;
    let code: string | undefined;

    if (payload && typeof payload === 'object') {
      const p = payload as Record<string, unknown>;
      if (typeof p.error === 'string') message = p.error;
      else if (typeof p.message === 'string') message = p.message;
      if (typeof p.code === 'string') code = p.code;
    } else if (typeof payload === 'string' && payload.length > 0 && payload.length < 200) {
      message = payload;
    }

    if (response.status === 401) message = 'Authentication required. Please sign in or provide credentials.';
    if (response.status === 403) message = 'Access denied. You do not have permission for this action.';
    if (response.status === 404 && !payload) message = 'Resource not found or session expired.';
    if (response.status === 409) message = (payload as any)?.error || 'Conflict: This lead has been modified by another operator. Please refresh.';

    throw new ApiError(message, { status: response.status, payload, code, requestId: serverRequestId });
  }

  // Runtime schema validation
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`);
    const summary = issues.slice(0, 3).join('; ');
    throw new ApiError(`Invalid API data contract: ${summary}`, {
      status: response.status,
      payload,
      code: 'SCHEMA_VALIDATION_ERROR',
      requestId: serverRequestId,
      validationIssues: issues,
    });
  }

  return parsed.data as T;
}

// ----------------------------------------------------
// Runtime Schemas for Prospera Entities
// ----------------------------------------------------

export const runSchema = z.object({
  id: z.string(),
  category: z.string().optional(),
  city: z.string().optional(),
  country: z.string().optional(),
  status: z.string().optional(),
  limit: z.number().optional(),
  createdAt: z.string().optional(),
  totalLeadsFound: z.number().optional(),
  leadsProcessed: z.number().optional(),
  isDemoMode: z.boolean().optional(),
}).passthrough();

export const runListEnvelopeSchema = z.object({
  items: z.array(runSchema),
  total: z.number().optional(),
  page: z.number().optional(),
  pageSize: z.number().optional(),
  hasMore: z.boolean().optional(),
}).passthrough();

export const runListSchema = z.array(runSchema).or(runListEnvelopeSchema).or(z.object({ runs: z.array(runSchema) }).passthrough());
export const traceEventsSchema = z.array(z.object({ id: z.string() }).passthrough());
export const authSessionSchema = z.object({ authenticated: z.boolean() }).passthrough();
export const benchmarkResultSchema = z.object({}).passthrough();

export const leadSchema = z.object({
  id: z.string(),
  runId: z.string().optional(),
  status: z.string(),
  raw: z.object({
    name: z.string(),
  }).passthrough(),
  createdAt: z.string().optional(),
  finalScore: z.number().nullable().optional(),
  priority: z.string().nullable().optional(),
  tier: z.string().nullable().optional(),
}).passthrough();

export const leadListEnvelopeSchema = z.object({
  items: z.array(leadSchema),
  total: z.number().optional(),
  page: z.number().optional(),
  pageSize: z.number().optional(),
  hasMore: z.boolean().optional(),
}).passthrough();

export const leadListSchema = z.array(leadSchema).or(leadListEnvelopeSchema);
export const runDetailsSchema = z.object({ run: runSchema, leads: z.array(leadSchema), events: z.array(z.object({ id: z.string() }).passthrough()) }).passthrough();

export const truthClaimSchema = z.object({
  id: z.string(),
  leadId: z.string().optional(),
  predicate: z.string(),
  status: z.string().optional(),
  confidenceLevel: z.string().optional(),
}).passthrough();

export const truthClaimsListSchema = z.object({
  leadId: z.string().optional(),
  claims: z.array(truthClaimSchema),
  total: z.number().optional(),
}).passthrough().or(z.array(truthClaimSchema));

export const reviewPacketSchema = z.object({
  leadId: z.string().optional(),
  lead: leadSchema,
  truthClaims: z.array(truthClaimSchema).optional().default([]),
  statusTransitions: z.array(z.any()).optional().default([]),
  humanReviews: z.array(z.any()).optional().default([]),
  traceEvents: z.array(z.any()).optional().default([]),
  outreachAttempts: z.array(z.any()).optional().default([]),
  outreachControls: z.any().optional(),
  sourceObservations: z.array(z.any()).optional().default([]),
}).passthrough();

export const configStatusSchema = z.object({
  ok: z.boolean().optional(),
  status: z.string().optional(),
  services: z.record(z.string(), z.any()).optional(),
  qualityPolicy: z.object({
    outreachCooldownDays: z.number().optional(),
    routeStalenessDays: z.number().optional(),
    visualAuditEnabled: z.boolean().optional(),
    visualAuditMaxPerRun: z.number().optional(),
    initialReviewEnabled: z.boolean().optional(),
    productionSendingEnabled: z.boolean().optional(),
  }).passthrough().optional(),
}).passthrough();

export const providerBudgetsSchema = z.object({
  providers: z.array(z.object({
    provider: z.string(),
    used: z.number().optional(),
    cap: z.number().optional(),
    resetAt: z.string().optional(),
  }).passthrough()),
}).passthrough();

export const providerHealthSchema = z.object({
  status: z.string().optional(),
  providers: z.record(z.string(), z.any()).optional(),
}).passthrough();

export const outcomeCalibrationSchema = z.object({
  sampleSize: z.number().optional(),
  labeledOutcomes: z.number().optional(),
  recommendedThreshold: z.number().nullable().optional(),
  calibratedAt: z.string().optional(),
  weights: z.record(z.string(), z.number()).optional(),
  metrics: z.record(z.string(), z.any()).optional(),
}).passthrough();

export const temporalMonitorStatusSchema = z.object({
  running: z.boolean().optional(),
  lastRunAt: z.string().nullable().optional(),
  result: z.any().optional(),
}).passthrough();

export const salesMetricsSchema = z.object({
  totalLeads: z.number(),
  qualifiedLeads: z.number(),
  p1Leads: z.number().optional(),
  contacted: z.number().optional(),
  replies: z.number().optional(),
  won: z.number().optional(),
}).passthrough();

export const agentMetricsSchema = z.object({
  agents: z.array(z.object({
    agent: z.string(),
    executions: z.number(),
    successRate: z.number().nullable().optional(),
  }).passthrough()),
}).passthrough();

export const rejectionFeedbackSchema = z.object({
  feedback: z.object({
    total: z.number(),
    withReason: z.number(),
    reasons: z.array(z.object({
      reason: z.string(),
      count: z.number(),
    })),
  }).passthrough().nullable().optional(),
}).passthrough();

export const securityPostureSchema = z.object({
  controls: z.array(z.object({
    control: z.string(),
    status: z.string(),
  }).passthrough()).optional(),
}).passthrough();

export const humanReviewRecordSchema = z.object({
  id: z.string(),
  leadId: z.string().optional(),
  runId: z.string().optional(),
  reviewerId: z.string().optional(),
  startedAt: z.string().optional(),
  completedAt: z.string().nullable().optional(),
  action: z.string().optional(),
  status: z.string().optional(),
}).passthrough();

export const visualScreenshotMetaSchema = z.object({
  leadId: z.string(),
  viewport: z.enum(['desktop', 'mobile']),
  screenshotId: z.string().optional(),
  pageUrl: z.string().optional(),
  filePath: z.string().optional(),
  screenshotPath: z.string().optional(),
  capturedAt: z.string().optional(),
  sha256Hash: z.string().optional(),
  fileSizeBytes: z.number().optional(),
  dimensions: z.object({
    width: z.number(),
    height: z.number(),
  }).optional(),
  storageBackend: z.string().optional(),
  visualAuditVersion: z.string().optional(),
}).passthrough();

export const outreachControlSchema = z.object({
  control: z.object({
    contact: z.string().optional(),
    channel: z.string().optional(),
    suppressed: z.boolean().optional(),
    consentGiven: z.boolean().optional(),
    cooldownUntil: z.string().nullable().optional(),
  }).passthrough().nullable().optional(),
}).passthrough();

// ----------------------------------------------------
// Convenience API Wrapper
// ----------------------------------------------------

export const apiClient = {
  get: <T>(url: string, options?: RequestOptions, schema?: z.ZodType<T>) =>
    requestJson<T>(url, { method: 'GET', ...options }, schema),

  post: <T>(url: string, body?: unknown, options?: RequestOptions, schema?: z.ZodType<T>) => {
    // Keep the JSON content type after applying caller headers. Spreading
    // `options` after this object used to overwrite Content-Type with headers
    // such as only `Idempotency-Key`, causing Express to receive `{}`.
    const { headers: optionHeaders, body: _ignoredBody, ...restOptions } = options || {};
    return requestJson<T>(url, {
      ...restOptions,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(optionHeaders || {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }, schema);
  },

  put: <T>(url: string, body?: unknown, options?: RequestOptions, schema?: z.ZodType<T>) => {
    const { headers: optionHeaders, body: _ignoredBody, ...restOptions } = options || {};
    return requestJson<T>(url, {
      ...restOptions,
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...(optionHeaders || {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }, schema);
  },

  delete: <T>(url: string, options?: RequestOptions, schema?: z.ZodType<T>) =>
    requestJson<T>(url, { method: 'DELETE', ...options }, schema),
};
