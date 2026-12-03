// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  sendVerificationOtpEmail,
  setVerificationOtpTransportForTesting,
} from './mailer';

afterEach(() => {
  setVerificationOtpTransportForTesting(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('sendVerificationOtpEmail', () => {
  it('uses the injected offline transport instead of SMTP', async () => {
    const transport = vi.fn().mockResolvedValue(undefined);
    setVerificationOtpTransportForTesting(transport);
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('SMTP_USER', '');
    vi.stubEnv('SMTP_PASS', '');

    const result = await sendVerificationOtpEmail({
      to: 'person@example.com',
      name: 'Person',
      otp: '123456',
    });

    expect(result).toBe('sent');
    expect(transport).toHaveBeenCalledWith({
      to: 'person@example.com',
      name: 'Person',
      otp: '123456',
    });
  });

  it('fails closed in production when SMTP credentials are missing', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SMTP_USER', '');
    vi.stubEnv('SMTP_PASS', '');

    await expect(
      sendVerificationOtpEmail({
        to: 'person@example.com',
        name: 'Person',
        otp: '123456',
      }),
    ).rejects.toThrow('EMAIL_PROVIDER_NOT_CONFIGURED');
  });
});
