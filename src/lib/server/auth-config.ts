export const AUTH_ENV_KEYS = [
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_REDIRECT_URI',
  'APP_URL',
  'SESSION_SECRET',
] as const;

export type AuthEnvKey = (typeof AUTH_ENV_KEYS)[number];
export type AuthEnvCheck =
  | 'ok'
  | 'missing'
  | 'invalid'
  | 'insecure'
  | 'path-mismatch'
  | 'origin-mismatch'
  | 'too-short'
  | 'placeholder';

type SessionSecretIssue = 'missing' | 'too-short' | 'placeholder';

export interface AuthEnvReadiness {
  configured: boolean;
  ready: boolean;
  missing: AuthEnvKey[];
  issues: string[];
  checks: Record<AuthEnvKey, AuthEnvCheck>;
}

interface UrlParseOptions {
  requireOrigin?: boolean;
  requireHttps?: boolean;
  allowedPath?: string;
  defaultProtocol?: 'http' | 'https';
}

const CALLBACK_PATH = '/api/auth/google/callback';
const SESSION_SECRET_MIN_LENGTH = 32;
const SESSION_SECRET_PLACEHOLDER = 'replace-with-at-least-32-random-characters';
const ZERO_WIDTH_CHARACTERS = /[\u200B-\u200D\uFEFF]/g;

export function isAuthProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

export function getAuthStorageKind(): 'mongodb' | 'sqlite' {
  return process.env.MONGODB_URI?.trim() ? 'mongodb' : 'sqlite';
}

/**
 * Normalizes common copy/paste artifacts from environment values without
 * guessing at the value's meaning. Markdown links use their target, and
 * wrapping quotes/backticks/brackets are removed one layer at a time.
 */
export function sanitizeEnvValue(raw: string | undefined | null): string {
  if (!raw) return '';
  let value = raw.replace(ZERO_WIDTH_CHARACTERS, '').trim();

  for (let pass = 0; pass < 6; pass += 1) {
    const previous = value;
    const markdownLink = value.match(/^!?\[[^\]]*\]\(\s*<?([^)>]+)>?\s*\)$/);
    if (markdownLink) {
      value = markdownLink[1].trim();
      continue;
    }

    const autolink = value.match(/^<\s*([^<>]+?)\s*>$/);
    if (autolink) {
      value = autolink[1].trim();
      continue;
    }

    const pairs: Array<[string, string]> = [
      ['"', '"'],
      ["'", "'"],
      ['`', '`'],
      ['[', ']'],
      ['(', ')'],
      ['{', '}'],
    ];
    const pair = pairs.find(
      ([open, close]) => value.length > 2 && value.startsWith(open) && value.endsWith(close),
    );
    if (pair) {
      value = value.slice(1, -1).trim();
      continue;
    }

    if (value === previous) break;
  }

  return value;
}

/** Parses an http(s) URL or bare host. Never throws on malformed input. */
export function parseSafeUrl(raw: string | undefined | null, options: UrlParseOptions = {}): URL | null {
  const value = sanitizeEnvValue(raw);
  if (!value) return null;

  const bareValue = value.startsWith('//') ? value.slice(2) : value;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(bareValue)
    ? bareValue
    : `${options.defaultProtocol ?? 'https'}://${bareValue}`;

  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname || url.username || url.password) return null;
    if (options.requireOrigin && (url.pathname !== '/' || url.search || url.hash)) return null;
    if (options.allowedPath && (url.pathname !== options.allowedPath || url.search || url.hash)) return null;
    if (options.requireHttps && url.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
}

function getSessionSecretIssueValue(raw: string | undefined | null): SessionSecretIssue | 'ok' {
  const secret = sanitizeEnvValue(raw);
  if (!secret) return 'missing';
  if (secret === SESSION_SECRET_PLACEHOLDER) return 'placeholder';
  if (secret.length < SESSION_SECRET_MIN_LENGTH) return 'too-short';
  return 'ok';
}

export function getSessionSecretIssue(): SessionSecretIssue | null {
  const issue = getSessionSecretIssueValue(process.env.SESSION_SECRET);
  return issue === 'ok' ? null : issue;
}

export function readSessionSecret(): string | null {
  return getSessionSecretIssue() === null ? sanitizeEnvValue(process.env.SESSION_SECRET) : null;
}

const LOCAL_DEVELOPMENT_SESSION_SECRET = 'valora-local-development-secret-change-before-production-2026';

/**
 * Returns the configured signing secret, or a development-only fallback.
 * Production intentionally throws so sessions and OTP hashes never use a
 * well-known default.
 */
export function readSigningSecret(): string {
  const configured = readSessionSecret();
  if (configured) return configured;

  const issue = getSessionSecretIssue();
  if (isAuthProduction()) {
    throw new Error(`SESSION_SECRET_${String(issue).toUpperCase().replace(/-/g, '_')}`);
  }
  return LOCAL_DEVELOPMENT_SESSION_SECRET;
}

function inspectUrl(
  raw: string | undefined | null,
  options: UrlParseOptions,
): { check: AuthEnvCheck; url: URL | null } {
  const value = sanitizeEnvValue(raw);
  if (!value) return { check: 'missing', url: null };

  const url = parseSafeUrl(raw, { ...options, requireHttps: false, allowedPath: undefined });
  if (!url) return { check: 'invalid', url: null };
  if (options.requireOrigin && (url.pathname !== '/' || url.search || url.hash)) {
    return { check: 'invalid', url: null };
  }
  if (options.allowedPath && (url.pathname !== options.allowedPath || url.search || url.hash)) {
    return { check: 'path-mismatch', url: null };
  }
  if (options.requireHttps && !isAuthProduction() && url.protocol === 'http:') {
    // Local development may intentionally use http://localhost.
    return { check: 'ok', url };
  }
  if (options.requireHttps && url.protocol !== 'https:') return { check: 'insecure', url: null };
  return { check: 'ok', url };
}

function safeRequestOrigin(request: Request): string | null {
  try {
    return new URL(request.url).origin;
  } catch {
    return null;
  }
}

function normalizeForwardedHost(raw: string | undefined | null): string | null {
  const value = sanitizeEnvValue(raw);
  if (!value) return null;
  const first = value.split(',')[0]?.trim() ?? '';
  if (!first) return null;

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(first)) {
    return parseSafeUrl(first)?.host ?? null;
  }
  if (/[\s/?#@]/.test(first)) return null;
  return first;
}

function forwardedProtocol(raw: string | undefined | null): 'http' | 'https' {
  const value = sanitizeEnvValue(raw).split(',')[0]?.trim().toLowerCase();
  if (value === 'http' && !isAuthProduction()) return 'http';
  return 'https';
}

/**
 * Resolves the canonical app origin in priority order:
 * APP_URL -> forwarded proxy headers -> request URL -> VERCEL_URL.
 * VERCEL_URL is only a last resort so preview deployment hostnames cannot
 * replace the canonical production origin in OAuth redirects.
 */
export function resolveAppOrigin(request: Request): URL | null {
  const requireHttps = isAuthProduction();
  const forwardedHost = normalizeForwardedHost(request.headers.get('x-forwarded-host'));

  const candidates: Array<{ value: string | null; options: UrlParseOptions }> = [
    {
      value: process.env.APP_URL ?? null,
      options: { requireOrigin: true, requireHttps },
    },
    {
      value: forwardedHost ? `${forwardedProtocol(request.headers.get('x-forwarded-proto'))}://${forwardedHost}` : null,
      options: { requireOrigin: true, requireHttps },
    },
    {
      value: safeRequestOrigin(request),
      options: { requireOrigin: true, requireHttps },
    },
    {
      value: process.env.VERCEL_URL ?? null,
      options: { requireOrigin: true, requireHttps: true, defaultProtocol: 'https' },
    },
  ];

  for (const candidate of candidates) {
    const url = parseSafeUrl(candidate.value, candidate.options);
    if (url) return url;
  }
  return null;
}

export function getGoogleRedirectUri(request: Request): string | null {
  const configured = parseSafeUrl(process.env.GOOGLE_REDIRECT_URI, {
    requireHttps: isAuthProduction(),
    allowedPath: CALLBACK_PATH,
  });
  const canonicalOrigin = resolveAppOrigin(request);

  if (configured && (!canonicalOrigin || configured.origin === canonicalOrigin.origin)) {
    return configured.toString();
  }
  if (canonicalOrigin) return new URL(CALLBACK_PATH, canonicalOrigin).toString();
  return configured?.toString() ?? null;
}

export function getAuthEnvReadiness(request?: Request): AuthEnvReadiness {
  const checks: Record<AuthEnvKey, AuthEnvCheck> = {
    GOOGLE_CLIENT_ID: sanitizeEnvValue(process.env.GOOGLE_CLIENT_ID) ? 'ok' : 'missing',
    GOOGLE_CLIENT_SECRET: sanitizeEnvValue(process.env.GOOGLE_CLIENT_SECRET) ? 'ok' : 'missing',
    GOOGLE_REDIRECT_URI: 'ok',
    APP_URL: 'ok',
    SESSION_SECRET: getSessionSecretIssueValue(process.env.SESSION_SECRET),
  };

  const requireHttps = isAuthProduction();
  const redirect = inspectUrl(process.env.GOOGLE_REDIRECT_URI, {
    requireHttps,
    allowedPath: CALLBACK_PATH,
  });
  const appUrl = inspectUrl(process.env.APP_URL, { requireOrigin: true, requireHttps });
  checks.GOOGLE_REDIRECT_URI = redirect.check;
  checks.APP_URL = appUrl.check;

  const canonicalOrigin = appUrl.url?.origin ?? (request ? resolveAppOrigin(request)?.origin : undefined);
  if (redirect.url && canonicalOrigin && redirect.url.origin !== canonicalOrigin) {
    checks.GOOGLE_REDIRECT_URI = 'origin-mismatch';
  }

  const issues = AUTH_ENV_KEYS.flatMap((key) =>
    checks[key] === 'ok' ? [] : [`${key}_${checks[key].replace(/-/g, '_').toUpperCase()}`],
  );
  const missing = AUTH_ENV_KEYS.filter((key) => checks[key] !== 'ok');
  const ready = issues.length === 0;

  return { configured: ready, ready, missing, issues, checks };
}
