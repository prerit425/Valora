import { NextResponse } from 'next/server';
import {
  activatePasswordUser,
  consumeEmailVerificationOtp,
  deleteEmailVerificationOtp,
  findEmailVerificationOtpByEmail,
  incrementEmailVerificationOtpAttempts,
} from '@/lib/server/auth-db';
import { getAuthStorageKind } from '@/lib/server/auth-config';
import { jsonError, publicUser, setSessionCookie } from '@/lib/server/auth-http';
import { logAuthEvent } from '@/lib/server/auth-logger';
import { parseEmail } from '@/lib/server/auth-validation';
import {
  OTP_MAX_ATTEMPTS,
  parseOtp,
  verifyOtpHash,
} from '@/lib/server/otp';

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function expiredOtp(): NextResponse {
  return jsonError(
    'This verification code has expired or was already used. Request a new code.',
    410,
    'OTP_EXPIRED',
  );
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError('Please enter the 6-digit code from your email.', 400, 'INVALID_BODY');
  }

  const data = body && typeof body === 'object'
    ? (body as { email?: unknown; otp?: unknown })
    : {};
  const email = parseEmail(data.email);
  const otp = parseOtp(data.otp);

  if (!email) return jsonError('Enter a valid email address.', 400, 'INVALID_EMAIL');
  if (!otp) return jsonError('Enter the 6-digit code from your email.', 400, 'INVALID_OTP');

  try {
    const pending = await findEmailVerificationOtpByEmail(email);
    if (!pending) {
      logAuthEvent('warn', 'password.email_otp_failed', { reason: 'pending_missing' });
      return expiredOtp();
    }

    if (pending.attempts >= OTP_MAX_ATTEMPTS) {
      // Keep the pending record so registration resend cooldown and expiry still apply.
      logAuthEvent('warn', 'password.email_otp_failed', { reason: 'attempts_exceeded' });
      return NextResponse.json(
        {
          error: 'Too many incorrect verification codes. Request a new code and try again.',
          code: 'OTP_ATTEMPTS_EXCEEDED',
          attemptsRemaining: 0,
        },
        { status: 429 },
      );
    }

    if (pending.expiresAt <= Date.now()) {
      await deleteEmailVerificationOtp(email);
      logAuthEvent('warn', 'password.email_otp_failed', { reason: 'expired' });
      return expiredOtp();
    }

    if (!verifyOtpHash(email, otp, pending.otpHash)) {
      const attempts = await incrementEmailVerificationOtpAttempts(email);
      const attemptsRemaining = Math.max(0, OTP_MAX_ATTEMPTS - attempts);

      logAuthEvent('warn', 'password.email_otp_failed', {
        reason: 'incorrect_code',
        attempts,
      });

      return NextResponse.json(
        {
          error:
            attemptsRemaining === 0
              ? 'Too many incorrect verification codes. Request a new code and try again.'
              : `That code is incorrect. ${attemptsRemaining} ${attemptsRemaining === 1 ? 'attempt' : 'attempts'} remaining.`,
          code: 'INVALID_OTP',
          attemptsRemaining,
        },
        { status: 400 },
      );
    }

    // Re-check and delete in one operation so a code cannot be replayed.
    const consumed = await consumeEmailVerificationOtp(email, pending.otpHash);
    if (!consumed) return expiredOtp();

    let user;
    try {
      user = await activatePasswordUser({
        email: consumed.email,
        name: consumed.name,
        passwordHash: consumed.passwordHash,
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'EMAIL_ALREADY_EXISTS') {
        logAuthEvent('warn', 'password.email_otp_failed', { reason: 'account_exists' });
        return jsonError('An account already exists with this email. Sign in instead.', 409, 'ACCOUNT_EXISTS');
      }
      throw error;
    }

    const response = NextResponse.json({ user: publicUser(user), authenticated: true });
    setSessionCookie(response, user);
    logAuthEvent('info', 'password.email_otp_verified', {
      database: getAuthStorageKind(),
      providerCount: user.authProviders.length,
    });
    return response;
  } catch (error) {
    logAuthEvent('error', 'password.email_otp_failed', {
      reason: 'storage_error',
      errorName: errorName(error),
      database: getAuthStorageKind(),
    });
    return jsonError('We could not verify that code. Please try again.', 500);
  }
}
