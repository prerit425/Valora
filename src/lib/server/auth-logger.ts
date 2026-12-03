type AuthLogLevel = 'info' | 'warn' | 'error';

const SENSITIVE_KEY = /(secret|password|hash|credential|token|otp|verificationcode|state|nonce|cookie|authorization|email|clientid|client_id|redirecturi|redirect_uri|url|uri|message|stack)/i;

function safeValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(/[\r\n\t]+/g, ' ').slice(0, 160);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.replace(/[\r\n\t]+/g, ' ').slice(0, 80) : item))
      .slice(0, 12);
  }
  return undefined;
}

/**
 * Emits one JSON line per auth event. Callers pass reason codes and metadata
 * only; secrets, tokens, OAuth codes, cookies, and raw provider payloads must
 * never be included.
 */
export function logAuthEvent(
  level: AuthLogLevel,
  event: string,
  fields: Record<string, unknown> = {},
): void {
  const safeFields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SENSITIVE_KEY.test(key)) {
      safeFields[key] = '[REDACTED]';
      continue;
    }
    const sanitized = safeValue(value);
    if (sanitized !== undefined) safeFields[key] = sanitized;
  }

  const entry = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    scope: 'valora-auth',
    event,
    ...safeFields,
  });

  if (level === 'error') console.error(entry);
  else if (level === 'warn') console.warn(entry);
  else console.info(entry);
}
