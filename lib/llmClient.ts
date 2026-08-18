import { GoogleGenAI } from '@google/genai';
import { geminiRateLimiter } from './rateLimiter';

let geminiClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  if (!geminiClient) {
    const apiKey = process.env.GEMINI_API_KEY || '';
    geminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return geminiClient;
}

export type RateLimitNotifier = (agentName: string, waitTimeMs: number, reason?: string) => void;

export interface LLMGenerateOptions {
  model?: string;
  systemInstruction?: string;
  temperature?: number;
  responseSchema?: Record<string, unknown>;
  onRateLimit?: RateLimitNotifier;
}

/**
 * Executes a function with exponential backoff specifically for 429 / RESOURCE_EXHAUSTED rate limit responses.
 * This is an independent safety net that does NOT consume the agent validation retry budget.
 */
async function callWithBackoff<T>(
  fn: () => Promise<T>,
  maxAttempts = 4,
  onRetry?: (attempt: number, backoffMs: number, err: any) => void
): Promise<T> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      const errMsg = err?.message || String(err);
      const isRateLimit =
        err?.status === 429 ||
        err?.statusCode === 429 ||
        errMsg.includes('429') ||
        errMsg.includes('RESOURCE_EXHAUSTED') ||
        errMsg.includes('quota') ||
        errMsg.includes('rate limit');

      if (!isRateLimit || attempt === maxAttempts - 1) {
        throw err;
      }

      const backoffMs = Math.min(2000 * 2 ** attempt, 20000) + Math.random() * 500; // exponential + jitter
      if (onRetry) {
        onRetry(attempt + 1, backoffMs, err);
      }
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
  throw new Error('callWithBackoff exhausted all retry attempts');
}

export class LLMClient {
  private static provider: 'gemini' | 'luna' | 'groq' = 'gemini';
  private static rateLimitNotifier: RateLimitNotifier | null = null;

  static setProvider(provider: 'gemini' | 'luna' | 'groq') {
    this.provider = provider;
  }

  static getProvider(): string {
    return this.provider;
  }

  /**
   * Register a global listener for rate-limiting events to broadcast SSE trace messages.
   */
  static setRateLimitNotifier(notifier: RateLimitNotifier | null) {
    this.rateLimitNotifier = notifier;
  }

  /**
   * Primary provider-abstracted method for generating structured JSON from any agent.
   * Proactively throttled via a sliding-window limiter (12 RPM) with backoff retry on 429s.
   *
   * @param agentName Identifier of the calling agent (e.g. 'enrichment', 'scoring', 'arbiter', 'drafting')
   * @param prompt The complete prompt content
   * @param schema Optional JSON schema or descriptor for Gemini structured output
   * @param options Additional generation parameters
   */
  static async generate<T = any>(
    agentName: string,
    prompt: string,
    schema?: Record<string, unknown>,
    options?: LLMGenerateOptions
  ): Promise<T> {
    const model = options?.model || process.env.GEMINI_MODEL || 'gemini-3.5-flash';
    const systemInstruction =
      options?.systemInstruction ||
      `You are the ${agentName.toUpperCase()} agent in a multi-agent business development orchestration system named Prospera. Always respond with strictly valid JSON matching the requested schema. Do not output markdown code blocks or explanations outside the JSON.`;

    const ai = getGeminiClient();

    // 1. Proactive Rate Limiting (waits gracefully if at capacity, prevents 429s)
    await geminiRateLimiter.acquire((waitTimeMs) => {
      console.info(
        `[LLMClient:${agentName}] Rate limit window capacity reached. Waiting ${Math.ceil(waitTimeMs / 1000)}s for RPM quota...`
      );
      if (options?.onRateLimit) {
        options.onRateLimit(agentName, waitTimeMs, 'Sliding window RPM pacing');
      }
      if (LLMClient.rateLimitNotifier) {
        LLMClient.rateLimitNotifier(agentName, waitTimeMs, 'Sliding window RPM pacing');
      }
    });

    // 2. Call Gemini API with backoff retry on any 429 / RESOURCE_EXHAUSTED errors
    return await callWithBackoff<T>(
      async () => {
        const config: any = {
          systemInstruction,
          responseMimeType: 'application/json',
          temperature: options?.temperature ?? 0.2,
        };

        if (schema) {
          config.responseSchema = schema;
        }

        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config,
        });

        const text = response.text?.trim();
        if (!text) {
          throw new Error(`[LLMClient:${agentName}] Empty response from Gemini API.`);
        }

        let cleanJson = text;
        if (cleanJson.startsWith('```json')) {
          cleanJson = cleanJson.replace(/^```json\s*/, '').replace(/\s*```$/, '');
        } else if (cleanJson.startsWith('```')) {
          cleanJson = cleanJson.replace(/^```\s*/, '').replace(/\s*```$/, '');
        }

        const parsed = JSON.parse(cleanJson);
        return parsed as T;
      },
      4,
      (attempt, backoffMs, err) => {
        console.warn(
          `[LLMClient:${agentName}] 429 Rate limit response (attempt ${attempt}/4: ${err.message || err}). Backing off for ${Math.round(backoffMs)}ms...`
        );
        if (options?.onRateLimit) {
          options.onRateLimit(agentName, backoffMs, `API 429 response backoff (attempt ${attempt})`);
        }
        if (LLMClient.rateLimitNotifier) {
          LLMClient.rateLimitNotifier(agentName, backoffMs, `API 429 response backoff (attempt ${attempt})`);
        }
      }
    );
  }

  /**
   * Dedicated method for OpenAI GPT generation, strictly reserved for the Drafting Agent.
   * Conserves credits by ensuring no other pipeline agent touches this API.
   */
  static async generateWithOpenAI<T = any>(
    agentName: string,
    prompt: string,
    options?: LLMGenerateOptions
  ): Promise<T> {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error('OPENAI_API_KEY is not configured');
    }

    const model = options?.model || process.env.OPENAI_DRAFTING_MODEL || 'gpt-4o-mini';
    const systemInstruction =
      options?.systemInstruction ||
      `You are the ${agentName.toUpperCase()} agent in a multi-agent business development system named Prospera. Always respond with strictly valid JSON.`;

    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: prompt },
        ],
        response_format: { type: 'json_object' },
        temperature: options?.temperature ?? 0.35,
      }),
    });

    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`OpenAI API error (${res.status}): ${errBody}`);
    }

    const data = (await res.json()) as any;
    const content = data.choices?.[0]?.message?.content?.trim();
    if (!content) {
      throw new Error('OpenAI returned empty message content');
    }

    let cleanJson = content;
    if (cleanJson.startsWith('```json')) {
      cleanJson = cleanJson.replace(/^```json\s*/, '').replace(/\s*```$/, '');
    } else if (cleanJson.startsWith('```')) {
      cleanJson = cleanJson.replace(/^```\s*/, '').replace(/\s*```$/, '');
    }

    return JSON.parse(cleanJson) as T;
  }
}
