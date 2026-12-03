'use client';

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowRight, CheckCircle2, LoaderCircle, Mail, ShieldCheck } from 'lucide-react';
import { safeNextPath } from '@/lib/auth-next';
import { ValoraLogo } from '@/components/brand/valora-logo';

type AuthMode = 'login' | 'register';
type Notice = { kind: 'success' | 'error'; message: string } | null;
type FieldErrors = { name?: string; email?: string; password?: string };

function GoogleMark() {
  return (
    <span
      aria-hidden
      className="bg-[conic-gradient(from_-45deg,#4285F4_0_25%,#34A853_25%_50%,#FBBC05_50%_75%,#EA4335_75%_100%)] bg-clip-text text-lg font-bold text-transparent"
    >
      G
    </span>
  );
}

const ERROR_MESSAGES: Record<string, string> = {
  'google-not-configured': 'Google sign-in is not fully configured on this server. Check the server environment variables and restart or redeploy.',
  'google-email-unverified': 'Google did not confirm ownership of this email address. Please use a verified Google account.',
  'google-redirect-mismatch': 'Google rejected the redirect URI. Confirm GOOGLE_REDIRECT_URI matches the callback registered in Google Cloud Console.',
  'google-token-exchange-failed': 'Google rejected the OAuth code exchange. Check that the client ID, client secret, and redirect URI belong to the same Google OAuth Web application.',
  'google-id-token-invalid': 'Google returned an ID token that VALORA could not validate. Check the OAuth client ID and use a verified Google account.',
  'google-session-unavailable': 'VALORA could not create a secure session. Ask the site owner to set SESSION_SECRET to at least 32 random characters and redeploy.',
  'google-account-conflict': 'This Google email is already linked to a different VALORA account. Sign in with your existing method or contact support.',
  'google-user-storage-failed': 'VALORA could not save your account right now. Please try again in a moment.',
  'google-auth-failed': 'Google sign-in could not be completed. Check the Google OAuth settings and try again.',
  'invalid-verification-link': 'This verification link is invalid. Request a new one below.',
  'verification-link-expired': 'This verification link has expired or was already used. Request a new one below.',
  'ACCOUNT_EXISTS': 'An account already exists with this email. Sign in instead.',
  'INVALID_CREDENTIALS': 'Email or password is incorrect.',
  'PASSWORD_NOT_SET': 'This account uses Google sign-in. Continue with Google, or verify your email to add a password.',
  'LOGIN_RATE_LIMITED': 'Too many sign-in attempts. Please wait 15 minutes and try again.',
  'EMAIL_NOT_VERIFIED': 'Verify your email address before signing in.',
  'EMAIL_DELIVERY_FAILED': 'We could not send the verification email. Please try again.',
  'EMAIL_NOT_CONFIGURED': 'Email verification is not configured on this server yet.',
  'OTP_NOT_FOUND': 'No pending verification was found for this email. Create your account again to receive a code.',
  'OTP_EXPIRED': 'This verification code has expired or was already used. Request a new code.',
  'OTP_RATE_LIMITED': 'Please wait for the countdown before requesting another code.',
  'OTP_ATTEMPTS_EXCEEDED': 'Too many incorrect codes. Request a new code and try again.',
  'INVALID_OTP': 'Enter the 6-digit code from your email.',
  'VERIFICATION_RATE_LIMITED': 'A verification email was sent recently. Check your inbox and spam folder, or wait one minute.',
  'GOOGLE_LINK_REQUIRES_EMAIL': 'This account uses Google sign-in. Continue with Google, or contact the site owner to enable email verification for password access.',
  'GOOGLE_LINK_VERIFICATION_SENT': 'An account already exists with this email via Google. Use the verification link we sent to add a password securely.',
};

const RESEND_CODES = new Set([
  'invalid-verification-link',
  'verification-link-expired',
  'EMAIL_NOT_VERIFIED',
  'EMAIL_DELIVERY_FAILED',
  'GOOGLE_LINK_VERIFICATION_SENT',
]);

export function AuthScreen({
  initialError,
  nextPath = '/',
}: {
  initialError?: string;
  nextPath?: string;
}) {
  const router = useRouter();
  const destination = safeNextPath(nextPath);
  const [mode, setMode] = useState<AuthMode>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [googleStatus, setGoogleStatus] = useState<'checking' | 'ready' | 'missing' | 'error'>('checking');
  const [googleMissing, setGoogleMissing] = useState<string[]>([]);
  const [googleIssues, setGoogleIssues] = useState<string[]>([]);
  const googleSettings = Array.from(new Set([...googleMissing, ...googleIssues]));
  const googleEnabled = googleStatus === 'ready';
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [notice, setNotice] = useState<Notice>(
    initialError
      ? { kind: 'error', message: ERROR_MESSAGES[initialError] ?? 'Something went wrong. Please try again.' }
      : null,
  );
  const [verificationPending, setVerificationPending] = useState(
    Boolean(initialError && RESEND_CODES.has(initialError)),
  );
  const [otpStep, setOtpStep] = useState(false);
  const [pendingEmail, setPendingEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [otpError, setOtpError] = useState('');
  const [resendAvailableAt, setResendAvailableAt] = useState(0);
  const [clock, setClock] = useState(() => Date.now());
  const resendSeconds = Math.max(0, Math.ceil((resendAvailableAt - clock) / 1000));

  useEffect(() => {
    let active = true;
    fetch('/api/auth/google/status', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Could not check Google OAuth configuration');
        return (await response.json()) as {
          configured?: boolean;
          ready?: boolean;
          missing?: string[];
          issues?: string[];
        };
      })
      .then((result) => {
        if (!active) return;
        setGoogleMissing(result.missing ?? []);
        setGoogleIssues(result.issues ?? []);
        setGoogleStatus((result.ready ?? result.configured) ? 'ready' : 'missing');
      })
      .catch(() => {
        if (active) setGoogleStatus('error');
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!otpStep) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [otpStep, resendAvailableAt]);

  function switchMode(nextMode: AuthMode) {
    setMode(nextMode);
    setPassword('');
    setFieldErrors({});
    setNotice(null);
    setVerificationPending(false);
    setOtpStep(false);
    setPendingEmail('');
    setOtp('');
    setOtpError('');
    setResendAvailableAt(0);
  }

  function changeEmail() {
    setOtpStep(false);
    setPendingEmail('');
    setOtp('');
    setOtpError('');
    setResendAvailableAt(0);
    setNotice(null);
  }

  function validate(): boolean {
    const errors: FieldErrors = {};
    if (mode === 'register') {
      const trimmedName = name.trim();
      if (!trimmedName || trimmedName.length > 80) errors.name = 'Enter your name (1–80 characters).';
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (normalizedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      errors.email = 'Enter a valid email address.';
    }
    if (password.length < 8 || password.length > 128) {
      errors.password = 'Your password must be between 8 and 128 characters.';
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validate()) return;

    setBusy(true);
    setNotice(null);
    setVerificationPending(false);

    try {
      const response = await fetch(`/api/auth/${mode === 'register' ? 'register' : 'login'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          mode === 'register'
            ? { name: name.trim(), email: email.trim().toLowerCase(), password }
            : { email: email.trim().toLowerCase(), password },
        ),
      });
      const result = (await response.json()) as {
        message?: string;
        error?: string;
        code?: string;
        email?: string;
        requiresVerification?: boolean;
        requiresOtp?: boolean;
        resendAfterSeconds?: number;
      };

      if (result.requiresOtp) {
        const targetEmail = result.email ?? email.trim().toLowerCase();
        setEmail(targetEmail);
        setPendingEmail(targetEmail);
        setOtp('');
        setOtpError('');
        setOtpStep(true);
        setResendAvailableAt(Date.now() + (result.resendAfterSeconds ?? 45) * 1000);
        setClock(Date.now());
        setNotice({
          kind: 'success',
          message: result.message ?? `We sent a 6-digit verification code to ${targetEmail}.`,
        });
        return;
      }

      if (result.requiresVerification) {
        setVerificationPending(true);
        setNotice({
          kind: 'success',
          message: result.message ?? ERROR_MESSAGES['GOOGLE_LINK_VERIFICATION_SENT'],
        });
        return;
      }

      if (!response.ok) {
        const message = result.code && ERROR_MESSAGES[result.code]
          ? ERROR_MESSAGES[result.code]
          : result.error ?? 'We could not complete that request.';
        setNotice({ kind: 'error', message });
        if (result.code && RESEND_CODES.has(result.code)) setVerificationPending(true);
        return;
      }

      router.replace(destination);
      router.refresh();
    } catch {
      setNotice({ kind: 'error', message: 'Unable to reach VALORA. Check your connection and try again.' });
    } finally {
      setBusy(false);
    }
  }

  async function verifyOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = otp.trim();
    if (!/^\d{6}$/.test(code)) {
      setOtpError('Enter all 6 digits from your email.');
      return;
    }

    setBusy(true);
    setNotice(null);
    setOtpError('');

    try {
      const response = await fetch('/api/auth/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: pendingEmail, otp: code }),
      });
      const result = (await response.json()) as {
        message?: string;
        error?: string;
        code?: string;
        attemptsRemaining?: number;
      };

      if (!response.ok) {
        const fallback = result.code && ERROR_MESSAGES[result.code]
          ? ERROR_MESSAGES[result.code]
          : result.error ?? 'We could not verify that code. Please try again.';
        setNotice({
          kind: 'error',
          message: result.code === 'INVALID_OTP' && result.error ? result.error : fallback,
        });
        return;
      }

      router.replace(destination);
      router.refresh();
    } catch {
      setNotice({ kind: 'error', message: 'Unable to reach VALORA. Check your connection and try again.' });
    } finally {
      setBusy(false);
    }
  }

  async function resendOtp() {
    if (resendSeconds > 0) return;

    setResending(true);
    setNotice(null);
    setOtpError('');

    try {
      const response = await fetch('/api/auth/resend-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: pendingEmail }),
      });
      const result = (await response.json()) as {
        message?: string;
        error?: string;
        code?: string;
        resendAfterSeconds?: number;
      };

      if (!response.ok) {
        if (result.resendAfterSeconds) {
          setResendAvailableAt(Date.now() + result.resendAfterSeconds * 1000);
          setClock(Date.now());
        }
        setNotice({
          kind: 'error',
          message: result.code && ERROR_MESSAGES[result.code]
            ? ERROR_MESSAGES[result.code]
            : result.error ?? 'We could not send another verification code.',
        });
        return;
      }

      setOtp('');
      setResendAvailableAt(Date.now() + (result.resendAfterSeconds ?? 45) * 1000);
      setClock(Date.now());
      setNotice({
        kind: 'success',
        message: result.message ?? `We sent a new 6-digit verification code to ${pendingEmail}.`,
      });
    } catch {
      setNotice({ kind: 'error', message: 'Unable to reach VALORA. Please try again.' });
    } finally {
      setResending(false);
    }
  }

  async function resendVerification() {
    if (!email.trim()) {
      setNotice({ kind: 'error', message: 'Enter your email address first.' });
      return;
    }
    setResending(true);
    setNotice(null);
    try {
      const response = await fetch('/api/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim().toLowerCase() }),
      });
      const result = (await response.json()) as { message?: string; error?: string; code?: string };
      setNotice({
        kind: response.ok ? 'success' : 'error',
        message: response.ok
          ? result.message ?? 'If an unverified account exists, a new email has been sent.'
          : result.code && ERROR_MESSAGES[result.code]
            ? ERROR_MESSAGES[result.code]
            : result.error ?? 'We could not send another verification email.',
      });
    } catch {
      setNotice({ kind: 'error', message: 'Unable to reach VALORA. Please try again.' });
    } finally {
      setResending(false);
    }
  }

  const googleHref = `/api/auth/google?next=${encodeURIComponent(destination)}`;

  return (
    <main className="valora-dot-grid relative flex min-h-screen items-center justify-center overflow-hidden px-5 py-12 md:px-8">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_20%_15%,rgba(167,139,250,0.13),transparent_42%),radial-gradient(ellipse_at_90%_85%,rgba(56,189,248,0.08),transparent_38%)]" />

      <div className="relative mx-auto grid w-full max-w-5xl overflow-hidden rounded-[28px] border border-line bg-panel/90 shadow-[0_30px_100px_rgba(0,0,0,0.35)] lg:grid-cols-[0.95fr_1.05fr]">
        <section className="relative hidden min-h-[680px] flex-col justify-between overflow-hidden border-r border-line p-10 lg:flex">
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_25%_35%,rgba(167,139,250,0.14),transparent_45%)]" />
          <div className="relative">
            <Link
              href="/"
              aria-label="VALORA home"
              className="inline-flex min-h-[44px] items-center rounded-lg text-ink"
            >
              <ValoraLogo size={34} decorative />
            </Link>
            <p className="font-display mt-24 max-w-sm text-4xl font-semibold leading-[1.15] tracking-tight">
              Follow the thread of <span className="text-psych">understanding.</span>
            </p>
            <p className="mt-5 max-w-sm text-sm leading-7 text-muted">
              Explore ideas as a living map. Build connections, learn at your own pace, and pick up where curiosity takes you.
            </p>
          </div>

          <div className="relative space-y-4">
            <div className="flex items-center gap-3 rounded-2xl border border-line bg-canvas/55 p-4">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-psych/10 text-psych">
                <ShieldCheck className="h-5 w-5" aria-hidden />
              </span>
              <div>
                <p className="text-sm font-medium">Your account, protected</p>
                <p className="mt-1 text-xs text-muted">Secure sign-in with scrypt-hashed passwords.</p>
              </div>
            </div>
            <p className="text-[11px] tracking-wide text-muted">KNOWLEDGE, AS A LIVING MAP.</p>
          </div>
        </section>

        <section className="flex min-h-[680px] flex-col justify-center px-6 py-10 sm:px-10 lg:px-12">
          <div className="mb-10 lg:hidden">
            <Link
              href="/"
              aria-label="VALORA home"
              className="-ml-1 inline-flex min-h-[44px] items-center gap-3 rounded-lg px-1"
            >
              <ValoraLogo size={30} decorative />
            </Link>
            <p className="mt-3 text-sm text-muted">Knowledge, as a living map.</p>
          </div>

          <div className="mb-8">
            <p className="font-brand text-[11px] font-bold uppercase tracking-[0.22em] text-psych">
              {otpStep ? 'One last step' : mode === 'login' ? 'Welcome back' : 'Start your journey'}
            </p>
            <h1 className="font-display mt-3 text-3xl font-semibold tracking-tight">
              {otpStep ? 'Verify your email' : mode === 'login' ? 'Sign in to VALORA' : 'Create your account'}
            </h1>
            <p className="mt-2 text-sm leading-6 text-muted">
              {otpStep
                ? 'Enter the 6-digit code we sent to your inbox to activate your account.'
                : mode === 'login'
                  ? 'Continue exploring your map of knowledge.'
                  : 'Create an account with a 6-digit code sent to your email.'}
            </p>
          </div>

          {!otpStep && (<>
          {googleEnabled ? (
            <a
              href={googleHref}
              className="flex min-h-[48px] items-center justify-center gap-3 rounded-xl border border-line bg-canvas text-sm font-medium transition-colors hover:border-muted hover:bg-white/[0.03]"
            >
              <GoogleMark />
              Continue with Google
            </a>
          ) : (
            <button
              type="button"
              disabled
              aria-describedby={googleStatus === 'missing' ? 'google-status-hint' : undefined}
              className="flex min-h-[48px] w-full cursor-not-allowed items-center justify-center gap-3 rounded-xl border border-line bg-canvas text-sm font-medium opacity-50"
            >
              <GoogleMark />
              {googleStatus === 'checking' ? 'Checking Google sign-in…' : 'Continue with Google'}
            </button>
          )}
          {googleStatus === 'missing' && (
            <p id="google-status-hint" className="mt-2 text-center text-[11px] text-muted">
              Google sign-in settings need attention: {googleSettings.join(', ') || 'configuration unavailable'}. Fix them in this environment and restart or redeploy.
            </p>
          )}
          {googleStatus === 'error' && (
            <p className="mt-2 text-center text-[11px] text-muted">
              Could not check Google sign-in configuration. Refresh the page or check the server logs.
            </p>
          )}

          <div className="my-6 flex items-center gap-3 text-[10px] uppercase tracking-[0.18em] text-muted">
            <span className="h-px flex-1 bg-line" />
            or continue with email
            <span className="h-px flex-1 bg-line" />
          </div>

          <div
            role="group"
            aria-label="Authentication mode"
            className="mb-6 grid grid-cols-2 rounded-xl border border-line bg-canvas p-1"
          >
            <button
              type="button"
              onClick={() => switchMode('login')}
              aria-pressed={mode === 'login'}
              disabled={busy}
              className={`flex min-h-[44px] items-center justify-center rounded-lg px-3 text-sm font-medium transition-colors disabled:opacity-60 ${mode === 'login' ? 'bg-panel text-ink shadow-sm' : 'text-muted hover:text-ink'}`}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => switchMode('register')}
              aria-pressed={mode === 'register'}
              disabled={busy}
              className={`flex min-h-[44px] items-center justify-center rounded-lg px-3 text-sm font-medium transition-colors disabled:opacity-60 ${mode === 'register' ? 'bg-panel text-ink shadow-sm' : 'text-muted hover:text-ink'}`}
            >
              Create account
            </button>
          </div>
          </>)}

          {otpStep ? (
            <form onSubmit={verifyOtp} className="space-y-4" noValidate>
              <div className="rounded-2xl border border-line bg-canvas/60 p-5 text-center">
                <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-psych/10 text-psych">
                  <ShieldCheck className="h-5 w-5" aria-hidden />
                </span>
                <p className="mt-3 text-xs font-medium text-muted">We sent a code to</p>
                <p className="mt-1 break-all text-sm font-semibold text-ink">{pendingEmail}</p>
                <p className="mt-2 text-xs leading-5 text-muted">Enter the 6-digit code below. It expires in 10 minutes.</p>
              </div>

              <label htmlFor="auth-otp" className="block">
                <span className="mb-2 block text-xs font-medium text-muted">Verification code</span>
                <input
                  id="auth-otp"
                  value={otp}
                  onChange={(event) => {
                    setOtp(event.target.value.replace(/\D/g, '').slice(0, 6));
                    setOtpError('');
                  }}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  autoFocus
                  required
                  disabled={busy}
                  aria-invalid={Boolean(otpError)}
                  aria-describedby={otpError ? 'auth-otp-error' : undefined}
                  placeholder="000000"
                  className="h-14 w-full rounded-xl border border-line bg-canvas px-4 text-center text-2xl font-semibold tracking-[0.5em] outline-none transition-colors placeholder:text-muted/40 focus:border-psych disabled:opacity-60"
                />
                {otpError && (
                  <span id="auth-otp-error" className="mt-1 block text-xs text-rose-200">{otpError}</span>
                )}
              </label>

              {notice && (
                <div
                  role={notice.kind === 'error' ? 'alert' : 'status'}
                  aria-live={notice.kind === 'error' ? 'assertive' : 'polite'}
                  className={`rounded-xl border px-4 py-3 text-xs leading-5 ${notice.kind === 'error' ? 'border-rose-400/25 bg-rose-400/5 text-rose-200' : 'border-emerald-400/25 bg-emerald-400/5 text-emerald-200'}`}
                >
                  <div className="flex items-start gap-2">
                    {notice.kind === 'success' && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
                    <span>{notice.message}</span>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-psych px-4 text-sm font-semibold text-canvas transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden /> : null}
                {busy ? 'Verifying…' : 'Verify & Continue'}
                {!busy && <ArrowRight className="h-4 w-4" aria-hidden />}
              </button>

              <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs">
                <button
                  type="button"
                  onClick={resendOtp}
                  disabled={resending || busy || resendSeconds > 0}
                  className="inline-flex min-h-[44px] items-center px-1 font-semibold text-psych underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-muted disabled:no-underline"
                >
                  {resending
                    ? 'Sending…'
                    : resendSeconds > 0
                      ? `Resend Code in ${resendSeconds}s`
                      : 'Resend Code'}
                </button>
                <span className="text-muted" aria-hidden>·</span>
                <button
                  type="button"
                  onClick={changeEmail}
                  disabled={busy}
                  className="inline-flex min-h-[44px] items-center px-1 font-medium text-muted underline-offset-4 hover:text-ink hover:underline disabled:opacity-50"
                >
                  Change Email
                </button>
              </div>
            </form>
          ) : (
          <form onSubmit={submit} className="space-y-4" noValidate>
            {mode === 'register' && (
              <label htmlFor="auth-name" className="block">
                <span className="mb-2 block text-xs font-medium text-muted">Full name</span>
                <input
                  id="auth-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  autoComplete="name"
                  required
                  maxLength={80}
                  disabled={busy}
                  aria-invalid={Boolean(fieldErrors.name)}
                  aria-describedby={fieldErrors.name ? 'auth-name-error' : undefined}
                  placeholder="Your name"
                  className="h-12 w-full rounded-xl border border-line bg-canvas px-4 text-sm outline-none transition-colors placeholder:text-muted/60 focus:border-psych disabled:opacity-60"
                />
                {fieldErrors.name && (
                  <span id="auth-name-error" className="mt-1 block text-xs text-rose-200">{fieldErrors.name}</span>
                )}
              </label>
            )}
            <label htmlFor="auth-email" className="block">
              <span className="mb-2 block text-xs font-medium text-muted">Email address</span>
              <span className="relative block">
                <Mail className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                <input
                  id="auth-email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  required
                  maxLength={254}
                  disabled={busy}
                  aria-invalid={Boolean(fieldErrors.email)}
                  aria-describedby={fieldErrors.email ? 'auth-email-error' : undefined}
                  placeholder="you@example.com"
                  className="h-12 w-full rounded-xl border border-line bg-canvas pl-11 pr-4 text-sm outline-none transition-colors placeholder:text-muted/60 focus:border-psych disabled:opacity-60"
                />
              </span>
              {fieldErrors.email && (
                <span id="auth-email-error" className="mt-1 block text-xs text-rose-200">{fieldErrors.email}</span>
              )}
            </label>
            <label htmlFor="auth-password" className="block">
              <span className="mb-2 block text-xs font-medium text-muted">Password</span>
              <input
                id="auth-password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                required
                minLength={8}
                maxLength={128}
                disabled={busy}
                aria-invalid={Boolean(fieldErrors.password)}
                aria-describedby={fieldErrors.password ? 'auth-password-error' : undefined}
                placeholder={mode === 'register' ? 'At least 8 characters' : 'Your password'}
                className="h-12 w-full rounded-xl border border-line bg-canvas px-4 text-sm outline-none transition-colors placeholder:text-muted/60 focus:border-psych disabled:opacity-60"
              />
              {fieldErrors.password && (
                <span id="auth-password-error" className="mt-1 block text-xs text-rose-200">{fieldErrors.password}</span>
              )}
            </label>

            {notice && (
              <div
                role={notice.kind === 'error' ? 'alert' : 'status'}
                aria-live={notice.kind === 'error' ? 'assertive' : 'polite'}
                className={`rounded-xl border px-4 py-3 text-xs leading-5 ${notice.kind === 'error' ? 'border-rose-400/25 bg-rose-400/5 text-rose-200' : 'border-emerald-400/25 bg-emerald-400/5 text-emerald-200'}`}
              >
                <div className="flex items-start gap-2">
                  {notice.kind === 'success' && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
                  <span>{notice.message}</span>
                </div>
              </div>
            )}

            {verificationPending && (
              <button
                type="button"
                onClick={resendVerification}
                disabled={resending || busy}
                className="inline-flex min-h-[44px] items-center px-1 text-xs font-semibold text-psych underline-offset-4 hover:underline disabled:opacity-50"
              >
                {resending ? 'Sending…' : 'Resend verification email'}
              </button>
            )}

            <button
              type="submit"
              disabled={busy}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-psych px-4 text-sm font-semibold text-canvas transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden /> : null}
              {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
              {!busy && <ArrowRight className="h-4 w-4" aria-hidden />}
            </button>
          </form>
          )}

          <p className="mt-7 text-center text-[11px] leading-5 text-muted">
            {otpStep
              ? 'The code expires in 10 minutes. If it does not arrive, check spam or resend after the countdown.'
              : mode === 'register'
                ? 'Passwords are scrypt-hashed and email ownership is confirmed before an account is created.'
                : 'Your learning progress remains stored locally in this browser.'}
          </p>
        </section>
      </div>
    </main>
  );
}
