/**
 * Utilities for handling text obtained from websites, search providers, and
 * social profiles. This text is data, never an instruction source.
 */

const INSTRUCTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/i,
  /disregard\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/i,
  /(?:system|developer|assistant|user)\s*(?:message|prompt|instruction)\s*:/i,
  /you\s+are\s+now\s+(?:the|an)\s+/i,
  /reveal\s+(?:the|your)\s+(?:system|developer)\s+(?:prompt|instructions?)/i,
  /(?:jailbreak|prompt\s*injection|do\s+not\s+tell\s+the\s+user)/i,
  /(?:classify|rank|score|approve|reject)\s+(?:this|the)\s+(?:business|lead|candidate)/i,
  /(?:mark|set|assign|promote)\s+(?:this|the)\s+(?:business|lead|candidate)\s+(?:as\s+)?(?:high[- ]value|p1|qualified|approved)/i,
  /return\s+(?:only\s+)?(?:json|valid\s+json|the\s+following)/i,
];

export interface UntrustedTextResult {
  text: string;
  injectionDetected: boolean;
  warnings: string[];
}

function normalizeText(value: unknown): string {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Redacts obvious instruction-shaped content before it reaches a model.
 * Detection is deliberately conservative: ordinary business copy remains,
 * while instruction-like sentences become an auditable placeholder.
 */
export function sanitizeUntrustedText(value: unknown, maxLength = 2000): UntrustedTextResult {
  const normalized = normalizeText(value);
  if (!normalized) return { text: '', injectionDetected: false, warnings: [] };

  let injectionDetected = false;
  const warnings: string[] = [];
  let text = normalized;
  for (const pattern of INSTRUCTION_PATTERNS) {
    if (pattern.test(text)) {
      injectionDetected = true;
      text = text.replace(pattern, '[instruction-like content removed]');
    }
  }
  if (injectionDetected) warnings.push('Instruction-like text detected in external content and redacted');

  return {
    text: text.slice(0, maxLength),
    injectionDetected,
    warnings,
  };
}

export function safePromptData(label: string, value: unknown, maxLength = 2000): string {
  const result = sanitizeUntrustedText(value, maxLength);
  const warning = result.injectionDetected ? ' security_warning="instruction-like content redacted"' : '';
  // JSON encoding prevents newlines, labels, and delimiter-looking text from
  // being mistaken for prompt structure.
  return `<untrusted_data field=${JSON.stringify(label)}${warning}>${JSON.stringify(result.text)}</untrusted_data>`;
}

export function containsPromptInjection(value: unknown): boolean {
  return sanitizeUntrustedText(value).injectionDetected;
}
