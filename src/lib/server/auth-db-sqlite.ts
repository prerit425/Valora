import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import {
  normalizeAuthProviders,
  type AuthProvider,
  type AuthUser,
  type EmailVerificationOtpRecord,
} from './auth-db-types';

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string | null;
  google_sub: string | null;
  auth_providers: string | null;
  email_verified: number | null;
  email_verified_at: number | null;
  created_at: number;
  updated_at?: number;
}

interface PendingRegistrationRow {
  email: string;
  name: string;
  expires_at: number;
}

interface EmailVerificationOtpRow {
  email: string;
  name: string;
  password_hash: string;
  otp_hash: string;
  expires_at: number;
  attempts: number;
  resend_available_at: number;
  created_at: number;
}

const databasePath = process.env.VALORA_DATABASE_PATH
  ? resolve(process.env.VALORA_DATABASE_PATH)
  : resolve(process.cwd(), '.data', 'valora.sqlite');

mkdirSync(dirname(databasePath), { recursive: true });

const globalDatabase = globalThis as typeof globalThis & { valoraAuthDatabase?: DatabaseSync };
const database =
  globalDatabase.valoraAuthDatabase ?? new DatabaseSync(databasePath, { timeout: 5_000 });
globalDatabase.valoraAuthDatabase = database;

database.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT,
    google_sub TEXT UNIQUE,
    email_verified_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pending_registrations (
    email TEXT PRIMARY KEY COLLATE NOCASE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    last_sent_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_pending_registration_token
    ON pending_registrations(token_hash);

  CREATE TABLE IF NOT EXISTS email_verification_otps (
    email TEXT PRIMARY KEY COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    otp_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    resend_available_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_email_verification_otp_expires
    ON email_verification_otps(expires_at);

  CREATE TABLE IF NOT EXISTS login_attempts (
    attempt_key TEXT NOT NULL,
    attempted_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_login_attempt_key_time
    ON login_attempts(attempt_key, attempted_at);
`);

// Add columns introduced after the original local schema without losing data.
const pendingColumns = database.prepare('PRAGMA table_info(pending_registrations)').all() as Array<{ name: string }>;
if (!pendingColumns.some((column) => column.name === 'last_sent_at')) {
  database.exec('ALTER TABLE pending_registrations ADD COLUMN last_sent_at INTEGER');
}

const userColumns = database.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
if (!userColumns.some((column) => column.name === 'auth_providers')) {
  database.exec('ALTER TABLE users ADD COLUMN auth_providers TEXT');
}
if (!userColumns.some((column) => column.name === 'email_verified')) {
  database.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER');
}
database.exec(
  'UPDATE users SET email_verified = CASE WHEN email_verified_at IS NOT NULL THEN 1 ELSE 0 END WHERE email_verified IS NULL',
);

function readProviders(row: UserRow): string[] | undefined {
  if (!row.auth_providers) return undefined;
  try {
    const parsed = JSON.parse(row.auth_providers) as unknown;
    return Array.isArray(parsed) ? (parsed.filter((item) => typeof item === 'string') as string[]) : undefined;
  } catch {
    return undefined;
  }
}

function mapUser(row: UserRow | undefined): AuthUser | null {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    passwordHash: row.password_hash,
    googleSub: row.google_sub,
    authProviders: normalizeAuthProviders({
      providers: readProviders(row),
      passwordHash: row.password_hash,
      googleSub: row.google_sub,
    }),
    emailVerified: row.email_verified == null ? row.email_verified_at != null : Boolean(row.email_verified),
    emailVerifiedAt: row.email_verified_at,
    createdAt: row.created_at,
    updatedAt: Number(row.updated_at ?? row.created_at),
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : '';
  const message = error instanceof Error ? error.message : '';
  return code.startsWith('SQLITE_CONSTRAINT') || /UNIQUE constraint failed/i.test(message);
}

export function findUserByEmail(email: string): AuthUser | null {
  const row = database
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(email.trim().toLowerCase()) as unknown as UserRow | undefined;
  return mapUser(row);
}

export function findUserById(id: string): AuthUser | null {
  const row = database
    .prepare('SELECT * FROM users WHERE id = ?')
    .get(id) as unknown as UserRow | undefined;
  return mapUser(row);
}

function insertPasswordUser(input: {
  email: string;
  name: string;
  passwordHash: string;
  errorCode: string;
}): AuthUser {
  const now = Date.now();
  const id = randomUUID();
  const providers: AuthProvider[] = ['password'];

  try {
    database
      .prepare(
        `INSERT INTO users
           (id, email, name, password_hash, google_sub, auth_providers, email_verified, email_verified_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, 1, ?, ?, ?)`,
      )
      .run(
        id,
        input.email.trim().toLowerCase(),
        input.name,
        input.passwordHash,
        JSON.stringify(providers),
        now,
        now,
        now,
      );
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new Error(input.errorCode);
    throw error;
  }
  return findUserById(id)!;
}

export function createVerifiedEmailUser(input: { email: string; name: string; passwordHash: string }): AuthUser {
  return insertPasswordUser({ ...input, errorCode: 'EMAIL_ALREADY_EXISTS' });
}

export function createPasswordUser(input: { email: string; name: string; passwordHash: string }): AuthUser {
  return insertPasswordUser({ ...input, errorCode: 'EMAIL_ALREADY_EXISTS' });
}

export function replacePendingRegistration(input: {
  email: string;
  name: string;
  tokenHash: string;
  expiresAt: number;
}): void {
  database
    .prepare(
      `INSERT INTO pending_registrations (email, name, token_hash, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(email) DO UPDATE SET
         name = excluded.name,
         token_hash = excluded.token_hash,
         expires_at = excluded.expires_at`,
    )
    .run(input.email, input.name, input.tokenHash, input.expiresAt, Date.now());
}

export function markPendingRegistrationEmailSent(email: string, sentAt = Date.now()): void {
  database
    .prepare('UPDATE pending_registrations SET last_sent_at = ? WHERE email = ?')
    .run(sentAt, email.trim().toLowerCase());
}

export function findPendingRegistrationByTokenHash(tokenHash: string): boolean {
  const row = database
    .prepare('SELECT 1 AS found FROM pending_registrations WHERE token_hash = ? AND expires_at > ?')
    .get(tokenHash, Date.now());
  return Boolean(row);
}

export function findPendingRegistrationByEmail(
  email: string,
): { email: string; name: string; createdAt: number; lastSentAt: number | null } | null {
  const row = database
    .prepare('SELECT email, name, created_at, last_sent_at FROM pending_registrations WHERE email = ?')
    .get(email) as unknown as { email: string; name: string; created_at: number; last_sent_at: number | null } | undefined;
  return row
    ? { email: row.email, name: row.name, createdAt: row.created_at, lastSentAt: row.last_sent_at }
    : null;
}

export function consumeVerificationToken(tokenHash: string, passwordHash: string): AuthUser | null {
  database.exec('BEGIN IMMEDIATE');
  try {
    const pending = database
      .prepare('SELECT email, name, expires_at FROM pending_registrations WHERE token_hash = ?')
      .get(tokenHash) as unknown as PendingRegistrationRow | undefined;

    if (!pending) {
      database.exec('COMMIT');
      return null;
    }

    database.prepare('DELETE FROM pending_registrations WHERE token_hash = ?').run(tokenHash);
    if (pending.expires_at < Date.now()) {
      database.exec('COMMIT');
      return null;
    }

    const existing = findUserByEmail(pending.email);
    if (existing) {
      const now = Date.now();
      const providers = normalizeAuthProviders({
        providers: existing.authProviders,
        passwordHash: existing.passwordHash ?? passwordHash,
        googleSub: existing.googleSub,
      });
      database
        .prepare(
          `UPDATE users
           SET password_hash = COALESCE(password_hash, ?),
               email_verified = 1,
               email_verified_at = COALESCE(email_verified_at, ?),
               auth_providers = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(passwordHash, now, JSON.stringify(providers), now, existing.id);
      const updated = findUserById(existing.id);
      database.exec('COMMIT');
      return updated;
    }

    const created = createVerifiedEmailUser({ email: pending.email, name: pending.name, passwordHash });
    database.exec('COMMIT');
    return created;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}


function mapEmailVerificationOtp(
  row: EmailVerificationOtpRow | undefined,
): EmailVerificationOtpRecord | null {
  if (!row) return null;
  return {
    email: row.email,
    name: row.name,
    passwordHash: row.password_hash,
    otpHash: row.otp_hash,
    expiresAt: Number(row.expires_at),
    attempts: Number(row.attempts),
    resendAvailableAt: Number(row.resend_available_at),
    createdAt: Number(row.created_at),
  };
}

export function findEmailVerificationOtpByEmail(
  email: string,
): EmailVerificationOtpRecord | null {
  const row = database
    .prepare('SELECT * FROM email_verification_otps WHERE email = ?')
    .get(email.trim().toLowerCase()) as unknown as EmailVerificationOtpRow | undefined;
  return mapEmailVerificationOtp(row);
}

export function saveEmailVerificationOtp(input: {
  email: string;
  name: string;
  passwordHash: string;
  otpHash: string;
  expiresAt: number;
  resendAvailableAt: number;
}): void {
  database
    .prepare(
      `INSERT INTO email_verification_otps
         (email, name, password_hash, otp_hash, expires_at, attempts, resend_available_at, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(email) DO UPDATE SET
         name = excluded.name,
         password_hash = excluded.password_hash,
         otp_hash = excluded.otp_hash,
         expires_at = excluded.expires_at,
         attempts = 0,
         resend_available_at = excluded.resend_available_at`,
    )
    .run(
      input.email.trim().toLowerCase(),
      input.name,
      input.passwordHash,
      input.otpHash,
      input.expiresAt,
      input.resendAvailableAt,
      Date.now(),
    );
}

export function deleteEmailVerificationOtp(email: string): void {
  database
    .prepare('DELETE FROM email_verification_otps WHERE email = ?')
    .run(email.trim().toLowerCase());
}

export function incrementEmailVerificationOtpAttempts(email: string): number {
  const normalizedEmail = email.trim().toLowerCase();
  database
    .prepare('UPDATE email_verification_otps SET attempts = attempts + 1 WHERE email = ?')
    .run(normalizedEmail);
  const row = database
    .prepare('SELECT attempts FROM email_verification_otps WHERE email = ?')
    .get(normalizedEmail) as unknown as { attempts: number } | undefined;
  return row ? Number(row.attempts) : 0;
}

export function consumeEmailVerificationOtp(
  email: string,
  otpHash: string,
): EmailVerificationOtpRecord | null {
  const normalizedEmail = email.trim().toLowerCase();
  database.exec('BEGIN IMMEDIATE');
  try {
    const row = database
      .prepare(
        `SELECT * FROM email_verification_otps
         WHERE email = ? AND otp_hash = ? AND expires_at > ? AND attempts < 5`,
      )
      .get(normalizedEmail, otpHash, Date.now()) as unknown as EmailVerificationOtpRow | undefined;

    if (!row) {
      database.exec('COMMIT');
      return null;
    }

    database
      .prepare('DELETE FROM email_verification_otps WHERE email = ?')
      .run(normalizedEmail);
    database.exec('COMMIT');
    return mapEmailVerificationOtp(row);
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Creates a verified password account, or links a verified password to an
 * existing Google-only account after the OTP has proven email ownership.
 */
export function activatePasswordUser(input: {
  email: string;
  name: string;
  passwordHash: string;
}): AuthUser {
  database.exec('BEGIN IMMEDIATE');
  try {
    const existing = findUserByEmail(input.email);
    if (existing) {
      if (existing.passwordHash) throw new Error('EMAIL_ALREADY_EXISTS');

      const now = Date.now();
      const providers = normalizeAuthProviders({
        providers: existing.authProviders,
        passwordHash: input.passwordHash,
        googleSub: existing.googleSub,
      });
      database
        .prepare(
          `UPDATE users
           SET password_hash = ?,
               email_verified = 1,
               email_verified_at = COALESCE(email_verified_at, ?),
               auth_providers = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(input.passwordHash, now, JSON.stringify(providers), now, existing.id);
      const updated = findUserById(existing.id)!;
      database.exec('COMMIT');
      return updated;
    }

    const created = insertPasswordUser({ ...input, errorCode: 'EMAIL_ALREADY_EXISTS' });
    database.exec('COMMIT');
    return created;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function countRecentLoginAttempts(attemptKey: string, since: number): number {
  const row = database
    .prepare('SELECT COUNT(*) AS count FROM login_attempts WHERE attempt_key = ? AND attempted_at >= ?')
    .get(attemptKey, since) as unknown as { count: number };
  return row.count;
}

export function recordFailedLoginAttempt(attemptKey: string): void {
  const now = Date.now();
  database.prepare('INSERT INTO login_attempts (attempt_key, attempted_at) VALUES (?, ?)').run(attemptKey, now);
  database.prepare('DELETE FROM login_attempts WHERE attempted_at < ?').run(now - 24 * 60 * 60 * 1000);
}

export function clearLoginAttempts(attemptKey: string): void {
  database.prepare('DELETE FROM login_attempts WHERE attempt_key = ?').run(attemptKey);
}

export function findOrCreateGoogleUser(input: {
  email: string;
  name: string;
  googleSub: string;
}): AuthUser {
  const existingGoogleUser = database
    .prepare('SELECT * FROM users WHERE google_sub = ?')
    .get(input.googleSub) as unknown as UserRow | undefined;
  if (existingGoogleUser) return mapUser(existingGoogleUser)!;

  const existingEmailUser = findUserByEmail(input.email);
  const now = Date.now();

  if (existingEmailUser) {
    if (existingEmailUser.googleSub && existingEmailUser.googleSub !== input.googleSub) {
      throw new Error('GOOGLE_ACCOUNT_CONFLICT');
    }
    const providers = normalizeAuthProviders({
      providers: existingEmailUser.authProviders,
      passwordHash: existingEmailUser.passwordHash,
      googleSub: input.googleSub,
    });
    database
      .prepare(
        `UPDATE users
         SET google_sub = ?,
             auth_providers = ?,
             email_verified = 1,
             email_verified_at = COALESCE(email_verified_at, ?),
             updated_at = ?
         WHERE id = ?`,
      )
      .run(input.googleSub, JSON.stringify(providers), now, now, existingEmailUser.id);
    return findUserById(existingEmailUser.id)!;
  }

  const id = randomUUID();
  database
    .prepare(
      `INSERT INTO users
         (id, email, name, google_sub, auth_providers, email_verified, email_verified_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    )
    .run(
      id,
      input.email.trim().toLowerCase(),
      input.name,
      input.googleSub,
      JSON.stringify(['google'] as AuthProvider[]),
      now,
      now,
      now,
    );
  return findUserById(id)!;
}
