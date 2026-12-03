import { createHmac, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { cookies } from 'next/headers';
import { connection } from 'next/server';
import { findUserById, type AuthUser } from './auth-db';
import { readSigningSecret } from './auth-config';
import type { SessionUser } from '../types/auth';

export { hashPassword, verifyPassword, DUMMY_PASSWORD_HASH } from './password';

export const SESSION_COOKIE = 'valora_session';
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;
const SESSION_ISSUER = 'valora';

interface SessionPayload extends SessionUser {
  sub: string;
  iss: string;
  iat: number;
  exp: number;
}

function getSessionSecret(): string {
  return readSigningSecret();
}

function base64Url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

function sign(value: string): string {
  return createHmac('sha256', getSessionSecret()).update(value).digest('base64url');
}

export function createSessionToken(user: Pick<AuthUser, 'id' | 'email' | 'name'>): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64Url(
    JSON.stringify({
      iss: SESSION_ISSUER,
      sub: user.id,
      id: user.id,
      email: user.email,
      name: user.name,
      iat: now,
      exp: now + SESSION_MAX_AGE_SECONDS,
    }),
  );
  const unsigned = `${header}.${payload}`;
  return `${unsigned}.${sign(unsigned)}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [headerPart, payloadPart, signaturePart] = parts;
  try {
    const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8')) as {
      alg?: string;
      typ?: string;
    };
    if (header.alg !== 'HS256' || header.typ !== 'JWT') return null;

    const expected = Buffer.from(sign(`${headerPart}.${payloadPart}`));
    const received = Buffer.from(signaturePart);
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;

    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as SessionPayload;
    const now = Math.floor(Date.now() / 1000);
    if (
      payload.iss !== SESSION_ISSUER ||
      !payload.id ||
      payload.sub !== payload.id ||
      !payload.email ||
      !payload.name ||
      typeof payload.exp !== 'number' ||
      payload.exp <= now
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export async function getCurrentUser(): Promise<SessionUser | null> {
  // Auth checks depend on request cookies and the current time; keep them out of prerendering.
  await connection();
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const payload = verifySessionToken(token);
  if (!payload) return null;

  const user = await findUserById(payload.id);
  if (!user || !user.emailVerified) return null;
  return { id: user.id, email: user.email, name: user.name };
}

export function createVerificationToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    tokenHash: createHash('sha256').update(token).digest('hex'),
  };
}

export function hashVerificationToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
