import { NextResponse } from 'next/server';
import {
  deleteEmailVerificationOtp,
  findEmailVerificationOtpByEmail,
  findUserByEmail,
  saveEmailVerificationOtp,
} from '@/lib/server/auth-db';
import { hashPassword } from '@/lib/server/auth';
import { getAuthStorageKind } from '@/lib/server/auth-config';
import { jsonError } from '@/lib/server/auth-http';
import { logAuthEvent } from '@/lib/server/auth-logger';
import { parseEmail, parseName, parsePassword } from '@/lib/server/auth-validation';
import { sendVerificationOtpEmail } from '@/lib/server/mailer';
import {
  generateOtp,
  hashOtp,
  OTP_RESEND_COOLDOWN_MS,
  OTP_TTL_MS,
} from '@/lib/server/otp';

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function mongoErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object' || !('code' in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'number' || typeof code === 'string' ? String(code).slice(0, 32) : null;
}

function secondsUntil(timestamp: number): number {
  return Math.max(1, Math.ceil((timestamp - Date.now()) / 1000));
}

function rateLimited(seconds: number): NextResponse {
  return NextResponse.json(
    {
      error: `A verification code was sent recently. Check your inbox and spam folder, or wait ${seconds} seconds.`,
      code: 'OTP_RATE_LIMITED',
      retryAfterSeconds: seconds,
      resendAfterSeconds: seconds,
    },
    { status: 429 },
  );
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError('Please submit valid form details.', 400, 'INVALID_BODY');
  }

  const data = body && typeof body === 'object'
    ? (body as { name?: unknown; email?: unknown; password?: unknown })
    : {};
  const name = parseName(data.name);
  const email = parseEmail(data.email);
  const password = parsePassword(data.password);

  if (!name) return jsonError('Enter your name (1–80 characters).', 400, 'INVALID_NAME');
  if (!email) return jsonError('Enter a valid email address.', 400, 'INVALID_EMAIL');
  if (!password) return jsonError('Your password must be between 8 and 128 characters.', 400, 'INVALID_PASSWORD');

  try {
    const existing = await findUserByEmail(email);

    if (existing?.passwordHash) {
      logAuthEvent('warn', 'password.registration_duplicate', { reason: 'account_exists' });
      return jsonError('An account already exists with this email. Sign in instead.', 409, 'ACCOUNT_EXISTS');
    }

    const pending = await findEmailVerificationOtpByEmail(email);
    if (pending && pending.resendAvailableAt > Date.now()) {
      const seconds = secondsUntil(pending.resendAvailableAt);
      logAuthEvent('warn', 'password.registration_otp_rate_limited', { reason: 'cooldown_active' });
      return rateLimited(seconds);
    }

    const passwordHash = await hashPassword(password);
    const now = Date.now();
    const otp = generateOtp();
    await saveEmailVerificationOtp({
      email,
      name,
      passwordHash,
      otpHash: hashOtp(email, otp),
      expiresAt: now + OTP_TTL_MS,
      resendAvailableAt: now + OTP_RESEND_COOLDOWN_MS,
    });

    let delivery: 'sent' | 'development';
    try {
      delivery = await sendVerificationOtpEmail({ to: email, name, otp });
    } catch (error) {
      await deleteEmailVerificationOtp(email).catch(() => undefined);
      const reason =
        error instanceof Error && error.message === 'EMAIL_PROVIDER_NOT_CONFIGURED'
          ? 'email_provider_unavailable'
          : 'delivery_failed';
      logAuthEvent('error', 'password.registration_otp_failed', {
        reason,
        errorName: errorName(error),
        database: getAuthStorageKind(),
      });
      if (reason === 'email_provider_unavailable') {
        return jsonError(
          'Email verification is not configured on this server yet.',
          503,
          'EMAIL_NOT_CONFIGURED',
        );
      }
      return jsonError('We could not send the verification email. Please try again.', 502, 'EMAIL_DELIVERY_FAILED');
    }

    logAuthEvent('info', 'password.registration_otp_sent', {
      database: getAuthStorageKind(),
      delivery,
      linkingGoogleAccount: Boolean(existing),
    });

    return NextResponse.json(
      {
        requiresOtp: true,
        email,
        resendAfterSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
        message: `We sent a 6-digit verification code to ${email}.`,
      },
      { status: 202 },
    );
  } catch (error) {
    if (error instanceof Error && error.message === 'EMAIL_ALREADY_EXISTS') {
      logAuthEvent('warn', 'password.registration_duplicate', { reason: 'account_exists' });
      return jsonError('An account already exists with this email. Sign in instead.', 409, 'ACCOUNT_EXISTS');
    }

    logAuthEvent('error', 'password.registration_failed', {
      reason: 'storage_error',
      errorName: errorName(error),
      mongoCode: mongoErrorCode(error),
      database: getAuthStorageKind(),
    });
    return jsonError('We could not create your account. Please try again.', 500);
  }
}
