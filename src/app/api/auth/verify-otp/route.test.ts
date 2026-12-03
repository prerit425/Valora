// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, EmailVerificationOtpRecord } from '@/lib/server/auth-db-types';
import { hashOtp } from '@/lib/server/otp';

const mocks = vi.hoisted(() => ({
  findUserById: vi.fn(),
  findEmailVerificationOtpByEmail: vi.fn(),
  incrementEmailVerificationOtpAttempts: vi.fn(),
  deleteEmailVerificationOtp: vi.fn(),
  consumeEmailVerificationOtp: vi.fn(),
  activatePasswordUser: vi.fn(),
  logAuthEvent: vi.fn(),
}));

vi.mock('@/lib/server/auth-db', () => ({
  findUserById: mocks.findUserById,
  findEmailVerificationOtpByEmail: mocks.findEmailVerificationOtpByEmail,
  incrementEmailVerificationOtpAttempts: mocks.incrementEmailVerificationOtpAttempts,
  deleteEmailVerificationOtp: mocks.deleteEmailVerificationOtp,
  consumeEmailVerificationOtp: mocks.consumeEmailVerificationOtp,
  activatePasswordUser: mocks.activatePasswordUser,
}));
vi.mock('@/lib/server/auth-logger', () => ({
  logAuthEvent: mocks.logAuthEvent,
}));

import { POST } from './route';

const EMAIL = 'person@example.com';
const OTP = '123456';

function makeRequest(body: unknown): Request {
  return new Request('http://localhost:3000/api/auth/verify-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 'user-1',
    email: EMAIL,
    name: 'Person',
    passwordHash: 'scrypt$new$hash',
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
    email: EMAIL,
    name: 'Person',
    passwordHash: 'scrypt$pending$hash',
    otpHash: hashOtp(EMAIL, OTP),
    expiresAt: Date.now() + 10 * 60 * 1000,
    attempts: 0,
    resendAvailableAt: Date.now(),
    createdAt: Date.now(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('SESSION_SECRET', 'y'.repeat(40));
  mocks.findEmailVerificationOtpByEmail.mockResolvedValue(null);
  mocks.incrementEmailVerificationOtpAttempts.mockResolvedValue(1);
  mocks.deleteEmailVerificationOtp.mockResolvedValue(undefined);
  mocks.consumeEmailVerificationOtp.mockResolvedValue(null);
  mocks.activatePasswordUser.mockResolvedValue(makeUser());
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/auth/verify-otp', () => {
  it('verifies the code, consumes it, activates the user, and sets the shared session cookie', async () => {
    const pending = makePending();
    mocks.findEmailVerificationOtpByEmail.mockResolvedValue(pending);
    mocks.consumeEmailVerificationOtp.mockResolvedValue(pending);

    const response = await POST(makeRequest({ email: ' Person@Example.com ', otp: ` ${OTP} ` }));
    const body = await response.json() as {
      user?: Record<string, unknown>;
      authenticated?: boolean;
    };

    expect(response.status).toBe(200);
    expect(body.authenticated).toBe(true);
    expect(body.user).toEqual({
      id: 'user-1',
      email: EMAIL,
      name: 'Person',
      authProviders: ['password'],
      emailVerified: true,
    });
    expect(mocks.consumeEmailVerificationOtp).toHaveBeenCalledWith(EMAIL, pending.otpHash);
    expect(mocks.activatePasswordUser).toHaveBeenCalledWith({
      email: EMAIL,
      name: 'Person',
      passwordHash: 'scrypt$pending$hash',
    });

    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toContain('valora_session=');
    expect(cookie.toLowerCase()).toContain('httponly');
    expect(cookie).toContain('Path=/');
    expect(JSON.stringify(body)).not.toContain(pending.otpHash);
    expect(JSON.stringify(mocks.logAuthEvent.mock.calls)).not.toContain(OTP);
  });

  it('counts a wrong code and reports the remaining attempts', async () => {
    mocks.findEmailVerificationOtpByEmail.mockResolvedValue(makePending());
    mocks.incrementEmailVerificationOtpAttempts.mockResolvedValue(1);

    const response = await POST(makeRequest({ email: EMAIL, otp: '654321' }));
    const body = await response.json() as {
      code?: string;
      attemptsRemaining?: number;
      error?: string;
    };

    expect(response.status).toBe(400);
    expect(body.code).toBe('INVALID_OTP');
    expect(body.attemptsRemaining).toBe(4);
    expect(body.error).toContain('4 attempts remaining');
    expect(mocks.incrementEmailVerificationOtpAttempts).toHaveBeenCalledWith(EMAIL);
    expect(mocks.consumeEmailVerificationOtp).not.toHaveBeenCalled();
    expect(mocks.activatePasswordUser).not.toHaveBeenCalled();
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('keeps the pending record after the final wrong attempt so resend cooldown applies', async () => {
    mocks.findEmailVerificationOtpByEmail.mockResolvedValue(makePending({ attempts: 4 }));
    mocks.incrementEmailVerificationOtpAttempts.mockResolvedValue(5);

    const response = await POST(makeRequest({ email: EMAIL, otp: '654321' }));
    const body = await response.json() as { code?: string; attemptsRemaining?: number };

    expect(response.status).toBe(400);
    expect(body.code).toBe('INVALID_OTP');
    expect(body.attemptsRemaining).toBe(0);
    expect(mocks.deleteEmailVerificationOtp).not.toHaveBeenCalled();
    expect(mocks.consumeEmailVerificationOtp).not.toHaveBeenCalled();
    expect(mocks.activatePasswordUser).not.toHaveBeenCalled();
  });

  it('rejects an expired code and removes it', async () => {
    mocks.findEmailVerificationOtpByEmail.mockResolvedValue(makePending({
      expiresAt: Date.now() - 1,
    }));

    const response = await POST(makeRequest({ email: EMAIL, otp: OTP }));

    expect(response.status).toBe(410);
    expect((await response.json()).code).toBe('OTP_EXPIRED');
    expect(mocks.deleteEmailVerificationOtp).toHaveBeenCalledWith(EMAIL);
    expect(mocks.consumeEmailVerificationOtp).not.toHaveBeenCalled();
  });

  it('rejects a code after the maximum number of failed attempts', async () => {
    mocks.findEmailVerificationOtpByEmail.mockResolvedValue(makePending({ attempts: 5 }));

    const response = await POST(makeRequest({ email: EMAIL, otp: OTP }));
    const body = await response.json() as { code?: string; attemptsRemaining?: number };

    expect(response.status).toBe(429);
    expect(body.code).toBe('OTP_ATTEMPTS_EXCEEDED');
    expect(body.attemptsRemaining).toBe(0);
    expect(mocks.deleteEmailVerificationOtp).not.toHaveBeenCalled();
    expect(mocks.activatePasswordUser).not.toHaveBeenCalled();
  });

  it('rejects a missing or already consumed code without issuing a session', async () => {
    const response = await POST(makeRequest({ email: EMAIL, otp: OTP }));

    expect(response.status).toBe(410);
    expect((await response.json()).code).toBe('OTP_EXPIRED');
    expect(response.headers.get('set-cookie')).toBeNull();
  });
});
