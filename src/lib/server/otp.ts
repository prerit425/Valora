import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { readSigningSecret } from './auth-config';

export const OTP_LENGTH = 6;
export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_RESEND_COOLDOWN_MS = 45 * 1000;
export const OTP_MAX_ATTEMPTS = 5;

const OTP_PATTERN = /^\d{6}$/;
const OTP_HASH_PATTERN = /^[a-f0-9]{64}$/i;

function normalizeOtpEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Generates a uniformly distributed six-digit numeric code. */
export function generateOtp(): string {
  return randomInt(0, 1_000_000).toString().padStart(OTP_LENGTH, '0');
}

/** Accepts only a complete six-digit code; surrounding whitespace is ignored. */
export function parseOtp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const otp = value.trim();
  return OTP_PATTERN.test(otp) ? otp : null;
}

/**
 * Hashes the code with the deployment's signing secret and binds it to the
 * pending email so a hash cannot be replayed for a different address.
 */
export function hashOtp(email: string, otp: string): string {
  return createHmac('sha256', readSigningSecret())
    .update(`${normalizeOtpEmail(email)}:${otp}`)
    .digest('hex');
}

/** Compares a submitted code against a stored hash in constant time. */
export function verifyOtpHash(email: string, otp: string, expectedHash: string): boolean {
  if (!OTP_PATTERN.test(otp) || !OTP_HASH_PATTERN.test(expectedHash)) return false;

  const actual = Buffer.from(hashOtp(email, otp), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
