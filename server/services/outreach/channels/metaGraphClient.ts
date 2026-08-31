import { logger } from '../../../../lib/core/logger';

export interface MetaGraphRequestOptions {
  accessToken: string;
  endpoint: string; // e.g. '123456789/messages'
  method?: 'GET' | 'POST' | 'DELETE';
  body?: Record<string, any>;
  timeoutMs?: number;
}

export interface MetaGraphResponse<T = any> {
  ok: boolean;
  status: number;
  data?: T;
  error?: {
    message: string;
    type: string;
    code: number;
    error_subcode?: number;
    fbtrace_id?: string;
  };
}

const META_GRAPH_VERSION = process.env.META_GRAPH_API_VERSION || 'v21.0';
const META_GRAPH_BASE_URL = `https://graph.facebook.com/${META_GRAPH_VERSION}`;

/**
 * Unified HTTP client for Meta Graph API calls across WhatsApp, Instagram, and Messenger.
 */
export async function callMetaGraphApi<T = any>(
  options: MetaGraphRequestOptions
): Promise<MetaGraphResponse<T>> {
  const { accessToken, endpoint, method = 'POST', body, timeoutMs = 15000 } = options;
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint.slice(1) : endpoint;
  const url = `${META_GRAPH_BASE_URL}/${cleanEndpoint}`;

  let attempt = 0;
  while (attempt < 3) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };

    const res = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    const json = (await res.json()) as any;

    if (!res.ok) {
      const errInfo = json?.error || { message: `Meta Graph API error (${res.status})`, code: res.status, type: 'OAuthException' };
      logger.warn(
        {
          status: res.status,
          code: errInfo.code,
          subcode: errInfo.error_subcode,
          message: errInfo.message,
          endpoint: cleanEndpoint,
        },
        'Meta Graph API request error'
      );
      const retryable = [4, 80007, 130429].includes(Number(errInfo.code)) || res.status >= 500;
      if (retryable && attempt < 2) { attempt++; await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt)); continue; }
      return {
        ok: false,
        status: res.status,
        error: errInfo,
      };
    }

    return {
      ok: true,
      status: res.status,
      data: json as T,
    };
  } catch (err: any) {
    const isTimeout = err.name === 'AbortError' || err.message?.includes('aborted');
    const msg = isTimeout ? `Meta Graph API request timed out after ${timeoutMs}ms` : err.message || String(err);
    logger.error({ err: msg, endpoint: cleanEndpoint }, 'Meta Graph API network failure');
    return {
      ok: false,
      status: isTimeout ? 408 : 500,
      error: {
        message: msg,
        type: isTimeout ? 'TimeoutException' : 'NetworkException',
        code: isTimeout ? 408 : 500,
      },
    };
  } finally {
    clearTimeout(timeout);
  }
  }
  return { ok: false, status: 500, error: { message: 'Meta request failed', type: 'NetworkException', code: 500 } };
}
