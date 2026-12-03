// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailVerificationOtpRecord } from '@/lib/server/auth-db-types';
import { hashOtp } from '@/lib/server/otp';

const mocks = vi.hoisted(() => ({
  findUserById: vi.fn(),
  findEmailVerificationOtpByEmail: vi.fn(),
  saveEmailVerificationOtp: vi.fn(),
  deleteEmailVerificationOtp: vi.fn(),
  sendVerificationOtpEmail: vi.fn(),
  logAuthEvent: vi.fn(),
}));

vi.mock('@/lib/server/auth-db', () => ({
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

const EMAIL = 'person@example.com';

function makeRequest(body: unknown): Request {
  return new Request('http://localhost:3000/api/auth/resend-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function makePending(overrides: Partial<EmailVerificationOtpRecord> = {}): EmailVerificationOtpRecord {
  return {
    email: EMAIL,
    name: 'Person',
    passwordHash: 'scrypt$pending$hash',
    otpHash: 'a'.repeat(64),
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
  vi.stubEnv('SESSION_SECRET', 'z'.repeat(40));
  mocks.findEmailVerificationOtpByEmail.mockResolvedValue(makePending());
  mocks.saveEmailVerificationOtp.mockResolvedValue(undefined);
  mocks.deleteEmailVerificationOtp.mockResolvedValue(undefined);
  mocks.sendVerificationOtpEmail.mockResolvedValue('sent');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/auth/resend-otp', () => {
  it('respects the resend cooldown without sending another code', async () => {
    mocks.findEmailVerificationOtpByEmail.mockResolvedValue(makePending({
      resendAvailableAt: Date.now() + 30_000,
    }));

    const response = await POST(makeRequest({ email: EMAIL }));
    const body = await response.json() as {
      code?: string;
      retryAfterSeconds?: number;
      resendAfterSeconds?: number;
    };

    expect(response.status).toBe(429);
    expect(body.code).toBe('OTP_RATE_LIMITED');
    expect(body.retryAfterSeconds).toBeGreaterThan(0);
    expect(body.resendAfterSeconds).toBeGreaterThan(0);
    expect(mocks.saveEmailVerificationOtp).not.toHaveBeenCalled();
    expect(mocks.sendVerificationOtpEmail).not.toHaveBeenCalled();
  });

  it('issues a fresh hashed code and restarts the cooldown', async () => {
    let saved: Record<string, unknown> | undefined;
    let sentOtp = '';
    mocks.saveEmailVerificationOtp.mockImplementation(async (input: Record<string, unknown>) => {
      saved = input;
    });
    mocks.sendVerificationOtpEmail.mockImplementation(async (input: { otp: string }) => {
      sentOtp = input.otp;
      return 'sent' as const;
    });

    const response = await POST(makeRequest({ email: ' Person@Example.com ' }));
    const body = await response.json() as {
      requiresOtp?: boolean;
      email?: string;
      resendAfterSeconds?: number;
      otp?: string;
    };

    expect(response.status).toBe(200);
    expect(body.requiresOtp).toBe(true);
    expect(body.email).toBe(EMAIL);
    expect(body.resendAfterSeconds).toBe(45);
    expect(body.otp).toBeUndefined();
    expect(response.headers.get('set-cookie')).toBeNull();

    expect(sentOtp).toMatch(/^\d{6}$/);
    expect(saved?.email).toBe(EMAIL);
    expect(saved?.name).toBe('Person');
    expect(saved?.passwordHash).toBe('scrypt$pending$hash');
    expect(saved?.otpHash).toBe(hashOtp(EMAIL, sentOtp));
    expect(saved?.expiresAt).toBeGreaterThan(Date.now());
    expect(saved?.resendAvailableAt).toBeGreaterThan(Date.now() + 40_000);
    expect(JSON.stringify(body)).not.toContain(sentOtp);
    expect(JSON.stringify(mocks.logAuthEvent.mock.calls)).not.toContain(sentOtp);
  });

  it('returns a clear 404 when no pending registration exists', async () => {
    mocks.findEmailVerificationOtpByEmail.mockResolvedValue(null);

    const response = await POST(makeRequest({ email: EMAIL }));

    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe('OTP_NOT_FOUND');
    expect(mocks.sendVerificationOtpEmail).not.toHaveBeenCalled();
  });

  it('removes the pending registration when the new email cannot be delivered', async () => {
    mocks.sendVerificationOtpEmail.mockRejectedValue(new Error('EMAIL_DELIVERY_FAILED'));

    const response = await POST(makeRequest({ email: EMAIL }));

    expect(response.status).toBe(502);
    expect((await response.json()).code).toBe('EMAIL_DELIVERY_FAILED');
    expect(mocks.deleteEmailVerificationOtp).toHaveBeenCalledWith(EMAIL);
  });
});
