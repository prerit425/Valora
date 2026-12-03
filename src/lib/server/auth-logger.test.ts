import { afterEach, describe, expect, it, vi } from 'vitest';
import { logAuthEvent } from './auth-logger';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('logAuthEvent', () => {
  it('redacts sensitive fields and never emits password hashes', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const passwordHash = 'scrypt$16384$8$1$salt$supersecrethash';

    logAuthEvent('error', 'test.auth_event', {
      passwordHash,
      password: 'hunter2',
      email: 'student@college.ac.in',
      otp: '123456',
      otpHash: 'a'.repeat(64),
      reason: 'invalid_password',
    });

    const output = error.mock.calls[0]?.[0];
    expect(String(output)).toContain('"scope":"valora-auth"');
    expect(String(output)).toContain('"reason":"invalid_password"');
    expect(String(output)).not.toContain(passwordHash);
    expect(String(output)).not.toContain('hunter2');
    expect(String(output)).not.toContain('student@college.ac.in');
    expect(String(output)).not.toContain('123456');
    expect(String(output)).not.toContain('a'.repeat(64));
  });
});
