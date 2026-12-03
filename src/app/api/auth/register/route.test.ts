// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, EmailVerificationOtpRecord } from '@/lib/server/auth-db-types';
import { hashOtp } from '@/lib/server/otp';

const mocks = vi.hoisted(() => ({
  findUserByEmail: vi.fn(),
  findUserById: vi.fn(),
  findEmailVerificationOtpByEmail: vi.fn(),
  saveEmailVerificationOtp: vi.fn(),
  deleteEmailVerificationOtp: vi.fn(),
  sendVerificationOtpEmail: vi.fn(),
  logAuthEvent: vi.fn(),
}));

vi.mock('@/lib/server/auth-db', () => ({
  findUserByEmail: mocks.findUserByEmail,
  findUserById: mocks.findUserById,
  findEmailVerificationOtpByEmail: mocks.findEmailVerificationOtpByEmail,
  saveEmailVerificationOtp: mocks.saveEmailVerificationOtp,
  deleteEmailVerificationOtp: mocks.deleteEmailVerificationOtp,
}));
vi.mock('@/lib/server/mailer', () => ({
  sendVerificationOtpEmail: mocks.sendVerificationOtpEmail,
}));
vi.mock('@/lib/server/auth-logger', () => ({
  logAuthEvent: mocks.logAuthEvent,
}));

import { POST } from './route';

function makeRequest(body: unknown): Request {
  return new Request('http://localhost:3000/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 'user-1',
    email: 'person@example.com',
    name: 'Person',
    passwordHash: null,
    googleSub: null,
    authProviders: ['password'],
    emailVerified: true,
    emailVerifiedAt: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makePending(overrides: Partial<EmailVerificationOtpRecord> = {}): EmailVerificationOtpRecord {
  return {
    email: 'person@example.com',
    name: 'Person',
    passwordHash: 'scrypt$pending',
    otpHash: 'a'.repeat(64),
    expiresAt: Date.now() + 10 * 60 * 1000,
    attempts: 0,
    resendAvailableAt: Date.now() + 45 * 1000,
    createdAt: Date.now(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('APP_URL', 'http://localhost:3000');
  vi.stubEnv('SESSION_SECRET', 'x'.repeat(40));
  mocks.findUserByEmail.mockResolvedValue(null);
  mocks.findEmailVerificationOtpByEmail.mockResolvedValue(null);
  mocks.saveEmailVerificationOtp.mockResolvedValue(undefined);
  mocks.deleteEmailVerificationOtp.mockResolvedValue(undefined);
  mocks.sendVerificationOtpEmail.mockResolvedValue('sent');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/auth/register', () => {
  it('validates name, email syntax, and password length before touching storage', async () => {
    const response = await POST(makeRequest({ name: '  ', email: 'person@example.com', password: 'long-enough' }));
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('INVALID_NAME');
    expect(mocks.findUserByEmail).not.toHaveBeenCalled();

    const shortPassword = await POST(makeRequest({ name: 'Person', email: 'person@example.com', password: 'short' }));
    expect(shortPassword.status).toBe(400);
    expect((await shortPassword.json()).code).toBe('INVALID_PASSWORD');
  });

  it('returns 409 for an existing password account without sending a code', async () => {
    mocks.findUserByEmail.mockResolvedValue(makeUser({ passwordHash: 'scrypt$existing$hash' }));

    const response = await POST(makeRequest({
      name: 'Person',
      email: 'person@example.com',
      password: 'new-password-123',
    }));

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('ACCOUNT_EXISTS');
    expect(mocks.sendVerificationOtpEmail).not.toHaveBeenCalled();
    expect(JSON.stringify(mocks.logAuthEvent.mock.calls)).not.toContain('scrypt$existing$hash');
  });

  it('stores a pending registration with only an OTP hash and returns no session', async () => {
    let saved: Record<string, unknown> | undefined;
    let sentOtp = '';
    mocks.saveEmailVerificationOtp.mockImplementation(async (input: Record<string, unknown>) => {
      saved = input;
    });
    mocks.sendVerificationOtpEmail.mockImplementation(async (input: { otp: string }) => {
      sentOtp = input.otp;
      return 'sent' as const;
    });

    const response = await POST(makeRequest({
      name: 'New Person',
      email: 'New@Example.com',
      password: 'correct-password-123',
    }));
    const body = await response.json() as {
      requiresOtp?: boolean;
      email?: string;
      resendAfterSeconds?: number;
      otp?: string;
    };

    expect(response.status).toBe(202);
    expect(body.requiresOtp).toBe(true);
    expect(body.email).toBe('new@example.com');
    expect(body.resendAfterSeconds).toBe(45);
    expect(body.otp).toBeUndefined();
    expect(response.headers.get('set-cookie')).toBeNull();

    expect(sentOtp).toMatch(/^\d{6}$/);
    expect(saved?.email).toBe('new@example.com');
    expect(saved?.otpHash).toBe(hashOtp('new@example.com', sentOtp));
    expect(saved?.passwordHash).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(JSON.stringify(saved)).not.toContain(sentOtp);
    expect(JSON.stringify(body)).not.toContain(sentOtp);
    expect(JSON.stringify(mocks.logAuthEvent.mock.calls)).not.toContain(sentOtp);
  });

  it('issues an OTP instead of immediately linking a password to a Google-only account', async () => {
    mocks.findUserByEmail.mockResolvedValue(makeUser({
      email: 'student@college.ac.in',
      passwordHash: null,
      googleSub: 'google-sub-1',
      authProviders: ['google'],
    }));

    const response = await POST(makeRequest({
      name: 'Student',
      email: 'Student@College.ac.in',
      password: 'new-password-123',
    }));
    const body = await response.json() as { requiresOtp?: boolean; email?: string };

    expect(response.status).toBe(202);
    expect(body.requiresOtp).toBe(true);
    expect(body.email).toBe('student@college.ac.in');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(mocks.saveEmailVerificationOtp).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'student@college.ac.in', name: 'Student' }),
    );
  });

  it('enforces the resend cooldown before storing or sending another code', async () => {
    mocks.findEmailVerificationOtpByEmail.mockResolvedValue(makePending({
      resendAvailableAt: Date.now() + 30_000,
    }));

    const response = await POST(makeRequest({
      name: 'Person',
      email: 'person@example.com',
      password: 'correct-password-123',
    }));
    const body = await response.json() as { code?: string; retryAfterSeconds?: number };

    expect(response.status).toBe(429);
    expect(body.code).toBe('OTP_RATE_LIMITED');
    expect(body.retryAfterSeconds).toBeGreaterThan(0);
    expect(mocks.saveEmailVerificationOtp).not.toHaveBeenCalled();
    expect(mocks.sendVerificationOtpEmail).not.toHaveBeenCalled();
  });

  it('removes the pending registration when email delivery fails', async () => {
    mocks.sendVerificationOtpEmail.mockRejectedValue(new Error('EMAIL_PROVIDER_NOT_CONFIGURED'));

    const response = await POST(makeRequest({
      name: 'Person',
      email: 'person@example.com',
      password: 'correct-password-123',
    }));

    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe('EMAIL_NOT_CONFIGURED');
    expect(mocks.deleteEmailVerificationOtp).toHaveBeenCalledWith('person@example.com');
  });
});
