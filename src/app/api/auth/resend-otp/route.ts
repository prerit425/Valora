import { NextResponse } from 'next/server';
import {
  deleteEmailVerificationOtp,
  findEmailVerificationOtpByEmail,
  saveEmailVerificationOtp,
} from '@/lib/server/auth-db';
import { getAuthStorageKind } from '@/lib/server/auth-config';
import { jsonError } from '@/lib/server/auth-http';
import { logAuthEvent } from '@/lib/server/auth-logger';
import { parseEmail } from '@/lib/server/auth-validation';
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

function secondsUntil(timestamp: number): number {
  return Math.max(1, Math.ceil((timestamp - Date.now()) / 1000));
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError('Enter a valid email address.', 400, 'INVALID_BODY');
  }

  const data = body && typeof body === 'object' ? (body as { email?: unknown }) : {};
  const email = parseEmail(data.email);
  if (!email) return jsonError('Enter a valid email address.', 400, 'INVALID_EMAIL');

  try {
    const pending = await findEmailVerificationOtpByEmail(email);
    if (!pending) {
      return jsonError(
        'No pending verification was found for this email. Create your account again to receive a code.',
        404,
        'OTP_NOT_FOUND',
      );
    }

    if (pending.resendAvailableAt > Date.now()) {
      const seconds = secondsUntil(pending.resendAvailableAt);
      logAuthEvent('warn', 'password.email_otp_resend_rate_limited', { reason: 'cooldown_active' });
      return NextResponse.json(
        {
          error: `Please wait ${seconds} seconds before requesting another code.`,
          code: 'OTP_RATE_LIMITED',
          retryAfterSeconds: seconds,
          resendAfterSeconds: seconds,
        },
        { status: 429 },
      );
    }

    const now = Date.now();
    const otp = generateOtp();
    await saveEmailVerificationOtp({
      email,
      name: pending.name,
      passwordHash: pending.passwordHash,
      otpHash: hashOtp(email, otp),
      expiresAt: now + OTP_TTL_MS,
      resendAvailableAt: now + OTP_RESEND_COOLDOWN_MS,
    });

    let delivery: 'sent' | 'development';
    try {
      delivery = await sendVerificationOtpEmail({ to: email, name: pending.name, otp });
    } catch (error) {
      await deleteEmailVerificationOtp(email).catch(() => undefined);
      const reason =
        error instanceof Error && error.message === 'EMAIL_PROVIDER_NOT_CONFIGURED'
          ? 'email_provider_unavailable'
          : 'delivery_failed';
      logAuthEvent('error', 'password.email_otp_resend_failed', {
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
      return jsonError('We could not send another verification code. Please try again.', 502, 'EMAIL_DELIVERY_FAILED');
    }

    logAuthEvent('info', 'password.email_otp_resent', {
      database: getAuthStorageKind(),
      delivery,
    });

    return NextResponse.json({
      requiresOtp: true,
      email,
      resendAfterSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
      message: `We sent a new 6-digit verification code to ${email}.`,
    });
  } catch (error) {
    logAuthEvent('error', 'password.email_otp_resend_failed', {
      reason: 'storage_error',
      errorName: errorName(error),
      database: getAuthStorageKind(),
    });
    return jsonError('We could not send another verification code. Please try again.', 500);
  }
}
