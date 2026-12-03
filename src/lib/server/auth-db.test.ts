// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publicAuthUser } from './auth-db-types';
import { hashPassword } from './password';

type AuthDb = typeof import('./auth-db');

let directory: string;
let authDb: AuthDb;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'valora-auth-db-'));
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('MONGODB_URI', '');
  vi.stubEnv('VALORA_DATABASE_PATH', join(directory, 'auth.sqlite'));
  vi.resetModules();
  authDb = await import('./auth-db');
}, 30_000);

afterEach(() => {
  const database = (globalThis as typeof globalThis & {
    valoraAuthDatabase?: { close?: () => void };
  }).valoraAuthDatabase;
  database?.close?.();
  (globalThis as typeof globalThis & { valoraAuthDatabase?: unknown }).valoraAuthDatabase = undefined;
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

describe('local auth repository', () => {
  it('normalizes email and records password-only provider metadata', async () => {
    const user = await authDb.createPasswordUser({
      email: '  Person@Example.COM ',
      name: '  Person  ',
      passwordHash: 'hash-value',
    });

    expect(user.email).toBe('person@example.com');
    expect(user.name).toBe('  Person  ');
    expect(user.authProviders).toEqual(['password']);
    expect(user.emailVerified).toBe(true);
    expect(user.emailVerifiedAt).toBeTypeOf('number');
    expect(user.updatedAt).toBeTypeOf('number');
  });

  it('rejects duplicate emails case-insensitively', async () => {
    await authDb.createPasswordUser({
      email: 'duplicate@example.com',
      name: 'First',
      passwordHash: 'hash-one',
    });

    await expect(
      authDb.createPasswordUser({
        email: 'DUPLICATE@example.com',
        name: 'Second',
        passwordHash: 'hash-two',
      }),
    ).rejects.toThrow('EMAIL_ALREADY_EXISTS');
  });

  it('stores pending OTP registrations with a normalized email and only a code hash', async () => {
    const expiresAt = Date.now() + 10 * 60 * 1000;
    const resendAvailableAt = Date.now() + 45 * 1000;
    const otpHash = 'b'.repeat(64);

    await authDb.saveEmailVerificationOtp({
      email: ' Person@Example.COM ',
      name: 'Person',
      passwordHash: 'scrypt$pending$hash',
      otpHash,
      expiresAt,
      resendAvailableAt,
    });

    const pending = await authDb.findEmailVerificationOtpByEmail('person@example.com');
    expect(pending).toEqual({
      email: 'person@example.com',
      name: 'Person',
      passwordHash: 'scrypt$pending$hash',
      otpHash,
      expiresAt,
      attempts: 0,
      resendAvailableAt,
      createdAt: expect.any(Number),
    });
    expect(JSON.stringify(pending)).not.toContain('123456');

    expect(await authDb.incrementEmailVerificationOtpAttempts('PERSON@example.com')).toBe(1);
    const consumed = await authDb.consumeEmailVerificationOtp('person@example.com', otpHash);
    expect(consumed?.attempts).toBe(1);
    expect(await authDb.findEmailVerificationOtpByEmail('person@example.com')).toBeNull();
  });

  it('rejects consumption of an expired OTP without returning its payload', async () => {
    const otpHash = 'c'.repeat(64);
    await authDb.saveEmailVerificationOtp({
      email: 'expired@example.com',
      name: 'Expired',
      passwordHash: 'scrypt$pending$hash',
      otpHash,
      expiresAt: Date.now() - 1,
      resendAvailableAt: Date.now() - 45_000,
    });

    await expect(
      authDb.consumeEmailVerificationOtp('expired@example.com', otpHash),
    ).resolves.toBeNull();
  });

  it('activates a verified password from a pending OTP registration', async () => {
    const passwordHash = await hashPassword('new-password-123');
    const otpHash = 'd'.repeat(64);
    await authDb.saveEmailVerificationOtp({
      email: 'new@example.com',
      name: 'New Person',
      passwordHash,
      otpHash,
      expiresAt: Date.now() + 60_000,
      resendAvailableAt: Date.now() + 45_000,
    });

    const pending = await authDb.consumeEmailVerificationOtp('new@example.com', otpHash);
    expect(pending).not.toBeNull();

    const user = await authDb.activatePasswordUser({
      email: pending!.email,
      name: pending!.name,
      passwordHash: pending!.passwordHash,
    });

    expect(user.email).toBe('new@example.com');
    expect(user.name).toBe('New Person');
    expect(user.passwordHash).toBe(passwordHash);
    expect(user.authProviders).toEqual(['password']);
    expect(user.emailVerified).toBe(true);
    expect(JSON.stringify(publicAuthUser(user))).not.toContain(passwordHash);
  });

  it('links an OTP-verified password to an existing Google-only account', async () => {
    const googleUser = await authDb.findOrCreateGoogleUser({
      email: 'student@college.ac.in',
      name: 'Student',
      googleSub: 'google-sub-otp',
    });
    const passwordHash = await hashPassword('new-password-123');
    const linked = await authDb.activatePasswordUser({
      email: googleUser.email,
      name: googleUser.name,
      passwordHash,
    });

    expect(linked.id).toBe(googleUser.id);
    expect(linked.authProviders).toEqual(['google', 'password']);
    expect(linked.passwordHash).toBe(passwordHash);
    expect(linked.emailVerified).toBe(true);
  });

  it('links a verified password to an existing Google-only account', async () => {
    const googleUser = await authDb.findOrCreateGoogleUser({
      email: 'Student@College.ac.in',
      name: 'Student',
      googleSub: 'google-sub-123',
    });
    expect(googleUser.email).toBe('student@college.ac.in');
    expect(googleUser.authProviders).toEqual(['google']);
    expect(googleUser.passwordHash).toBeNull();

    await authDb.replacePendingRegistration({
      email: googleUser.email,
      name: googleUser.name,
      tokenHash: 'token-hash',
      expiresAt: Date.now() + 60_000,
    });
    const passwordHash = await hashPassword('new-password-123');
    const linked = await authDb.consumeVerificationToken('token-hash', passwordHash);

    expect(linked?.authProviders).toEqual(['google', 'password']);
    expect(linked?.passwordHash).toBe(passwordHash);
    expect(publicAuthUser(linked!)).toEqual({
      id: linked!.id,
      email: 'student@college.ac.in',
      name: 'Student',
      authProviders: ['google', 'password'],
      emailVerified: true,
    });
    expect(JSON.stringify(publicAuthUser(linked!))).not.toContain(passwordHash);
  });
});
