// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateOtp, hashOtp, parseOtp, verifyOtpHash } from './otp';

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('SESSION_SECRET', 's'.repeat(40));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('email OTP helpers', () => {
  it('generates a six-digit numeric code', () => {
    for (let index = 0; index < 50; index += 1) {
      expect(generateOtp()).toMatch(/^\d{6}$/);
    }
  });

  it('hashes deterministically with the signing secret and never exposes plaintext', () => {
    const hash = hashOtp(' Person@Example.com ', '123456');

    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).not.toContain('123456');
    expect(hashOtp('person@example.com', '123456')).toBe(hash);
    expect(hashOtp('person@example.com', '654321')).not.toBe(hash);
    expect(hashOtp('other@example.com', '123456')).not.toBe(hash);
  });

  it('verifies codes with a constant-time hash comparison', () => {
    const hash = hashOtp('person@example.com', '123456');

    expect(verifyOtpHash('person@example.com', '123456', hash)).toBe(true);
    expect(verifyOtpHash('Person@Example.com', '123456', hash)).toBe(true);
    expect(verifyOtpHash('person@example.com', '654321', hash)).toBe(false);
    expect(verifyOtpHash('other@example.com', '123456', hash)).toBe(false);
    expect(verifyOtpHash('person@example.com', '123456', 'not-a-hash')).toBe(false);
  });

  it('accepts only complete numeric codes', () => {
    expect(parseOtp(' 123456 ')).toBe('123456');
    expect(parseOtp('12345')).toBeNull();
    expect(parseOtp('1234567')).toBeNull();
    expect(parseOtp('12a456')).toBeNull();
    expect(parseOtp(123456)).toBeNull();
  });
});
