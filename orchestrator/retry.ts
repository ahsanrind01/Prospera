import { z } from 'zod';
import { logger } from '../lib/logger';

export interface RetryOptions<T> {
  agentName: string;
  maxAttempts?: number;
  schema?: z.ZodSchema<T>;
  validate?: (data: T) => { valid: boolean; error?: string };
  onRetry?: (attempt: number, reason: string) => void;
}

/**
 * Executes an agent function with intelligent retry-with-reason semantics.
 * If validation fails, appends the exact error reason and requests a correction.
 */
export async function withRetryAndReason<T>(
  action: (errorFeedback?: string) => Promise<T>,
  options: RetryOptions<T>
): Promise<T> {
  const { agentName, maxAttempts = 2, schema, validate, onRetry } = options;
  let lastError = '';
  let attempt = 1;

  while (attempt <= maxAttempts) {
    try {
      const feedback = attempt > 1 ? lastError : undefined;
      
      const result = await action(feedback);

      // Validate with Zod if provided
      if (schema) {
        const parsed = schema.safeParse(result);
        if (!parsed.success) {
          const formattedIssues = parsed.error.issues.map((i) => `Field '${i.path.join('.')}': ${i.message}`).join('; ');
          throw new Error(`Schema validation failed: ${formattedIssues}`);
        }
        return parsed.data;
      }

      // Validate with custom validation function if provided
      if (validate) {
        const check = validate(result);
        if (!check.valid) {
          throw new Error(check.error || 'Custom validator failed');
        }
      }

      return result;
    } catch (err: any) {
      lastError = err.message || String(err);
      logger.warn({ agent: agentName, attempt, maxAttempts, err: lastError }, `Attempt failed`);
      
      if (attempt < maxAttempts) {
        if (onRetry) {
          onRetry(attempt + 1, lastError);
        }
      } else {
        throw new Error(`[Agent:${agentName}] Failed after ${maxAttempts} attempts. Final error: ${lastError}`);
      }
      attempt++;
    }
  }

  throw new Error(`[Agent:${agentName}] Failed to execute within ${maxAttempts} attempts.`);
}
