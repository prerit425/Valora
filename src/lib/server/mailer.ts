import nodemailer from 'nodemailer';

export interface VerificationOtpEmail {
  to: string;
  name: string;
  otp: string;
}

export type VerificationOtpTransport = (input: VerificationOtpEmail) => Promise<void>;

let injectedTransport: VerificationOtpTransport | null = null;

/**
 * Replaces the SMTP transport for deterministic offline tests. Pass null to
 * restore normal delivery.
 */
export function setVerificationOtpTransportForTesting(
  transport: VerificationOtpTransport | null,
): void {
  injectedTransport = transport;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function buildMessage(input: VerificationOtpEmail, from: string) {
  const safeName = escapeHtml(input.name);
  const safeOtp = escapeHtml(input.otp);

  return {
    from,
    to: input.to,
    subject: 'Your VALORA verification code',
    text: `Hi ${input.name},\n\nYour VALORA verification code is ${input.otp}.\n\nEnter this code to finish creating your account. The code expires in 10 minutes. If you did not request this account, you can ignore this email.`,
    html: `<!doctype html><html><body style="margin:0;background:#0b0d12;color:#eae6df;font-family:Arial,sans-serif;padding:32px"><div style="max-width:520px;margin:0 auto;background:#13161f;border:1px solid #232838;border-radius:16px;padding:32px"><p style="letter-spacing:4px;font-weight:700">VALORA</p><h1 style="font-size:24px">Verify your email</h1><p style="color:#b7bdc7">Hi ${safeName}, enter this one-time code to finish creating your VALORA account.</p><p style="margin:28px 0;font-size:32px;letter-spacing:10px;font-weight:700;color:#a78bfa">${safeOtp}</p><p style="font-size:13px;color:#949ba8">This code expires in 10 minutes. If you did not request this account, you can ignore this email.</p></div></body></html>`,
  };
}

/**
 * Sends a six-digit verification code through Gmail SMTP. Missing credentials
 * fail closed in production and use a local-only development mock otherwise.
 */
export async function sendVerificationOtpEmail(
  input: VerificationOtpEmail,
): Promise<'sent' | 'development'> {
  if (injectedTransport) {
    await injectedTransport(input);
    return 'sent';
  }

  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();

  if (!user || !pass) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('EMAIL_PROVIDER_NOT_CONFIGURED');
    }
    // Development-only fallback so a local checkout can complete the flow
    // without real SMTP credentials. Auth logs and API responses never include it.
    console.info(`[VALORA DEV] Email verification code for ${input.to}: ${input.otp}`);
    return 'development';
  }

  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user, pass },
  });

  try {
    await transporter.sendMail(buildMessage(input, `VALORA <${user}>`));
    return 'sent';
  } catch (error) {
    console.error('SMTP email delivery failed:', error instanceof Error ? error.name : 'UnknownError');
    throw new Error('EMAIL_DELIVERY_FAILED');
  } finally {
    transporter.close();
  }
}
