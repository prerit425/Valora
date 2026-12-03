import { randomUUID } from 'node:crypto';
import { MongoClient, type Document, type Db } from 'mongodb';
import {
  normalizeAuthProviders,
  type AuthProvider,
  type AuthUser,
  type EmailVerificationOtpRecord,
} from './auth-db-types';
export type { AuthUser, EmailVerificationOtpRecord } from './auth-db-types';

interface UserDocument extends Document {
  _id: string;
  email: string;
  name: string;
  passwordHash: string | null;
  googleSub: string | null;
  authProviders?: AuthProvider[];
  emailVerified?: boolean;
  emailVerifiedAt: number | null;
  createdAt: number;
  updatedAt?: number;
}

interface PendingRegistrationDocument extends Document {
  email: string;
  name: string;
  tokenHash: string;
  expiresAt: Date;
  createdAt: number;
  lastSentAt?: number;
}

interface EmailVerificationOtpDocument extends Document {
  _id: string;
  email: string;
  name: string;
  passwordHash: string;
  otpHash: string;
  expiresAt: Date;
  attempts: number;
  resendAvailableAt: number;
  createdAt: number;
}

interface LoginAttemptDocument extends Document {
  attemptKey: string;
  attemptedAt: number;
  expiresAt: Date;
}

type MongoGlobal = typeof globalThis & {
  __valoraMongoClientPromise?: Promise<MongoClient>;
  __valoraMongoConnectionKey?: string;
};

const mongoGlobal = globalThis as MongoGlobal;

function getMongoConfig(): { uri: string; databaseName: string } {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    throw new Error('MONGODB_URI is required for the production authentication database.');
  }
  return {
    uri,
    databaseName: process.env.MONGODB_DB_NAME?.trim() || 'valora',
  };
}

async function getMongoDatabase(): Promise<Db> {
  const { uri, databaseName } = getMongoConfig();
  const connectionKey = `${uri}::${databaseName}`;

  if (!mongoGlobal.__valoraMongoClientPromise || mongoGlobal.__valoraMongoConnectionKey !== connectionKey) {
    const client = new MongoClient(uri, {
      maxPoolSize: 5,
      minPoolSize: 0,
      maxIdleTimeMS: 30_000,
      serverSelectionTimeoutMS: 10_000,
    });
    mongoGlobal.__valoraMongoConnectionKey = connectionKey;
    mongoGlobal.__valoraMongoClientPromise = client.connect().catch((error: unknown) => {
      if (mongoGlobal.__valoraMongoConnectionKey === connectionKey) {
        mongoGlobal.__valoraMongoClientPromise = undefined;
        mongoGlobal.__valoraMongoConnectionKey = undefined;
      }
      throw error;
    });
  }

  const client = await mongoGlobal.__valoraMongoClientPromise;
  return client.db(databaseName);
}

async function withLocalDatabase<T>(
  callback: (database: typeof import('./auth-db-sqlite')) => T,
): Promise<T> {
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL) {
    throw new Error('MONGODB_URI is required on Vercel. Connect a MongoDB Atlas database before using authentication.');
  }
  const database = await import('./auth-db-sqlite');
  return callback(database);
}

function shouldUseMongoDB(): boolean {
  return Boolean(process.env.MONGODB_URI?.trim());
}

function mapUser(document: UserDocument | null | undefined): AuthUser | null {
  if (!document) return null;
  const emailVerifiedAt = document.emailVerifiedAt == null ? null : Number(document.emailVerifiedAt);
  return {
    id: document._id,
    email: document.email,
    name: document.name,
    passwordHash: document.passwordHash,
    googleSub: document.googleSub,
    authProviders: normalizeAuthProviders({
      providers: document.authProviders,
      passwordHash: document.passwordHash,
      googleSub: document.googleSub,
    }),
    emailVerified: document.emailVerified ?? emailVerifiedAt != null,
    emailVerifiedAt,
    createdAt: Number(document.createdAt),
    updatedAt: Number(document.updatedAt ?? document.createdAt),
  };
}

async function getCollections() {
  const database = await getMongoDatabase();
  return {
    users: database.collection<UserDocument>('users'),
    pendingRegistrations: database.collection<PendingRegistrationDocument>('pending_registrations'),
    emailVerificationOtps: database.collection<EmailVerificationOtpDocument>('email_verification_otps'),
    loginAttempts: database.collection<LoginAttemptDocument>('login_attempts'),
  };
}

export async function findUserByEmail(email: string): Promise<AuthUser | null> {
  if (!shouldUseMongoDB()) return withLocalDatabase((database) => database.findUserByEmail(email));
  const { users } = await getCollections();
  return mapUser(await users.findOne({ email: email.trim().toLowerCase() }));
}

export async function findUserById(id: string): Promise<AuthUser | null> {
  if (!shouldUseMongoDB()) return withLocalDatabase((database) => database.findUserById(id));
  const { users } = await getCollections();
  return mapUser(await users.findOne({ _id: id }));
}

export async function createPasswordUser(input: {
  email: string;
  name: string;
  passwordHash: string;
}): Promise<AuthUser> {
  if (!shouldUseMongoDB()) return withLocalDatabase((database) => database.createPasswordUser(input));

  const { users } = await getCollections();
  const email = input.email.trim().toLowerCase();
  const now = Date.now();
  const user: UserDocument = {
    _id: randomUUID(),
    email,
    name: input.name,
    passwordHash: input.passwordHash,
    googleSub: null,
    authProviders: ['password'],
    emailVerified: true,
    emailVerifiedAt: now,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await users.insertOne(user);
    return mapUser(user)!;
  } catch (error) {
    if (isDuplicateKeyError(error)) throw new Error('EMAIL_ALREADY_EXISTS');
    throw error;
  }
}

export async function replacePendingRegistration(input: {
  email: string;
  name: string;
  tokenHash: string;
  expiresAt: number;
}): Promise<void> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.replacePendingRegistration(input));
  }
  const { pendingRegistrations } = await getCollections();
  const email = input.email.trim().toLowerCase();
  await pendingRegistrations.updateOne(
    { email },
    {
      $set: {
        email,
        name: input.name,
        tokenHash: input.tokenHash,
        expiresAt: new Date(input.expiresAt),
      },
      $setOnInsert: { createdAt: Date.now() },
    },
    { upsert: true },
  );
}

export async function markPendingRegistrationEmailSent(email: string, sentAt = Date.now()): Promise<void> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.markPendingRegistrationEmailSent(email, sentAt));
  }
  const { pendingRegistrations } = await getCollections();
  await pendingRegistrations.updateOne(
    { email: email.trim().toLowerCase() },
    { $set: { lastSentAt: sentAt } },
  );
}

export async function findPendingRegistrationByTokenHash(tokenHash: string): Promise<boolean> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.findPendingRegistrationByTokenHash(tokenHash));
  }
  const { pendingRegistrations } = await getCollections();
  const pending = await pendingRegistrations.findOne({
    tokenHash,
    expiresAt: { $gt: new Date() },
  });
  return Boolean(pending);
}

export async function findPendingRegistrationByEmail(
  email: string,
): Promise<{ email: string; name: string; createdAt: number; lastSentAt: number | null } | null> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.findPendingRegistrationByEmail(email));
  }
  const { pendingRegistrations } = await getCollections();
  const pending = await pendingRegistrations.findOne({ email: email.trim().toLowerCase() });
  return pending
    ? {
        email: pending.email,
        name: pending.name,
        createdAt: Number(pending.createdAt),
        lastSentAt: pending.lastSentAt == null ? null : Number(pending.lastSentAt),
      }
    : null;
}

async function finishEmailVerification(
  users: Awaited<ReturnType<typeof getCollections>>['users'],
  existing: UserDocument,
  passwordHash: string,
  now: number,
): Promise<AuthUser> {
  const fields: Partial<UserDocument> = {
    updatedAt: now,
    emailVerified: true,
    authProviders: normalizeAuthProviders({
      providers: existing.authProviders,
      passwordHash: existing.passwordHash ?? passwordHash,
      googleSub: existing.googleSub,
    }),
  };
  if (existing.emailVerifiedAt == null) fields.emailVerifiedAt = now;
  if (existing.passwordHash == null) fields.passwordHash = passwordHash;
  await users.updateOne({ _id: existing._id }, { $set: fields });
  const updated = await users.findOne({ _id: existing._id });
  if (!updated) throw new Error('Verified user could not be loaded after update.');
  return mapUser(updated)!;
}

function isDuplicateKeyError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: unknown }).code === 11000,
  );
}

export async function consumeVerificationToken(
  tokenHash: string,
  passwordHash: string,
): Promise<AuthUser | null> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.consumeVerificationToken(tokenHash, passwordHash));
  }

  const { users, pendingRegistrations } = await getCollections();
  const now = Date.now();

  // findOneAndDelete makes verification links single-use even if two requests arrive together.
  const pending = await pendingRegistrations.findOneAndDelete({
    tokenHash,
    expiresAt: { $gt: new Date(now) },
  });
  if (!pending) return null;

  const existing = await users.findOne({ email: pending.email });
  if (existing) return finishEmailVerification(users, existing, passwordHash, now);

  const newUser: UserDocument = {
    _id: randomUUID(),
    email: pending.email,
    name: pending.name,
    passwordHash,
    googleSub: null,
    authProviders: ['password'],
    emailVerified: true,
    emailVerifiedAt: now,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await users.insertOne(newUser);
    return mapUser(newUser)!;
  } catch (error) {
    // A Google sign-in or another verification may have created the same email concurrently.
    if (!isDuplicateKeyError(error)) throw error;
    const concurrentUser = await users.findOne({ email: pending.email });
    if (!concurrentUser) throw error;
    return finishEmailVerification(users, concurrentUser, passwordHash, now);
  }
}

function mapEmailVerificationOtp(
  document: EmailVerificationOtpDocument | null | undefined,
): EmailVerificationOtpRecord | null {
  if (!document) return null;
  return {
    email: document.email,
    name: document.name,
    passwordHash: document.passwordHash,
    otpHash: document.otpHash,
    expiresAt:
      document.expiresAt instanceof Date
        ? document.expiresAt.getTime()
        : Number(document.expiresAt),
    attempts: Number(document.attempts ?? 0),
    resendAvailableAt: Number(document.resendAvailableAt ?? 0),
    createdAt: Number(document.createdAt),
  };
}

export async function findEmailVerificationOtpByEmail(
  email: string,
): Promise<EmailVerificationOtpRecord | null> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.findEmailVerificationOtpByEmail(email));
  }
  const { emailVerificationOtps } = await getCollections();
  return mapEmailVerificationOtp(
    await emailVerificationOtps.findOne({ email: email.trim().toLowerCase() }),
  );
}

export async function saveEmailVerificationOtp(input: {
  email: string;
  name: string;
  passwordHash: string;
  otpHash: string;
  expiresAt: number;
  resendAvailableAt: number;
}): Promise<void> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.saveEmailVerificationOtp(input));
  }

  const { emailVerificationOtps } = await getCollections();
  const email = input.email.trim().toLowerCase();
  await emailVerificationOtps.updateOne(
    { email },
    {
      $set: {
        email,
        name: input.name,
        passwordHash: input.passwordHash,
        otpHash: input.otpHash,
        expiresAt: new Date(input.expiresAt),
        attempts: 0,
        resendAvailableAt: input.resendAvailableAt,
      },
      $setOnInsert: { createdAt: Date.now() },
    },
    { upsert: true },
  );
}

export async function deleteEmailVerificationOtp(email: string): Promise<void> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.deleteEmailVerificationOtp(email));
  }
  const { emailVerificationOtps } = await getCollections();
  await emailVerificationOtps.deleteOne({ email: email.trim().toLowerCase() });
}

export async function incrementEmailVerificationOtpAttempts(email: string): Promise<number> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.incrementEmailVerificationOtpAttempts(email));
  }
  const { emailVerificationOtps } = await getCollections();
  const updated = await emailVerificationOtps.findOneAndUpdate(
    { email: email.trim().toLowerCase() },
    { $inc: { attempts: 1 } },
    { returnDocument: 'after' },
  );
  return updated ? Number(updated.attempts) : 0;
}

export async function consumeEmailVerificationOtp(
  email: string,
  otpHash: string,
): Promise<EmailVerificationOtpRecord | null> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.consumeEmailVerificationOtp(email, otpHash));
  }
  const { emailVerificationOtps } = await getCollections();
  const consumed = await emailVerificationOtps.findOneAndDelete({
    email: email.trim().toLowerCase(),
    otpHash,
    expiresAt: { $gt: new Date() },
    attempts: { $lt: 5 },
  });
  return mapEmailVerificationOtp(consumed);
}

/**
 * Creates a verified password account, or links a verified password to an
 * existing Google-only account after the OTP has proven email ownership.
 */
export async function activatePasswordUser(input: {
  email: string;
  name: string;
  passwordHash: string;
}): Promise<AuthUser> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.activatePasswordUser(input));
  }

  const { users } = await getCollections();
  const email = input.email.trim().toLowerCase();
  const now = Date.now();
  const existing = await users.findOne({ email });

  if (existing) {
    if (existing.passwordHash) throw new Error('EMAIL_ALREADY_EXISTS');
    return finishEmailVerification(users, existing, input.passwordHash, now);
  }

  const newUser: UserDocument = {
    _id: randomUUID(),
    email,
    name: input.name,
    passwordHash: input.passwordHash,
    googleSub: null,
    authProviders: ['password'],
    emailVerified: true,
    emailVerifiedAt: now,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await users.insertOne(newUser);
    return mapUser(newUser)!;
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    const concurrentUser = await users.findOne({ email });
    if (!concurrentUser) throw error;
    if (concurrentUser.passwordHash) throw new Error('EMAIL_ALREADY_EXISTS');
    return finishEmailVerification(users, concurrentUser, input.passwordHash, now);
  }
}

export async function countRecentLoginAttempts(attemptKey: string, since: number): Promise<number> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.countRecentLoginAttempts(attemptKey, since));
  }
  const { loginAttempts } = await getCollections();
  return loginAttempts.countDocuments({ attemptKey, attemptedAt: { $gte: since } });
}

export async function recordFailedLoginAttempt(attemptKey: string): Promise<void> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.recordFailedLoginAttempt(attemptKey));
  }
  const { loginAttempts } = await getCollections();
  const now = Date.now();
  await loginAttempts.insertOne({
    attemptKey,
    attemptedAt: now,
    expiresAt: new Date(now + 24 * 60 * 60 * 1000),
  });
  await loginAttempts.deleteMany({ attemptedAt: { $lt: now - 24 * 60 * 60 * 1000 } });
}

export async function clearLoginAttempts(attemptKey: string): Promise<void> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.clearLoginAttempts(attemptKey));
  }
  const { loginAttempts } = await getCollections();
  await loginAttempts.deleteMany({ attemptKey });
}

async function linkGoogleIdentity(
  users: Awaited<ReturnType<typeof getCollections>>['users'],
  existing: UserDocument,
  googleSub: string,
  now: number,
): Promise<AuthUser> {
  if (existing.googleSub && existing.googleSub !== googleSub) {
    throw new Error('GOOGLE_ACCOUNT_CONFLICT');
  }

  const fields: Partial<UserDocument> = {
    googleSub,
    updatedAt: now,
    emailVerified: true,
    authProviders: normalizeAuthProviders({
      providers: existing.authProviders,
      passwordHash: existing.passwordHash,
      googleSub,
    }),
  };
  if (existing.emailVerifiedAt == null) fields.emailVerifiedAt = now;
  await users.updateOne(
    { _id: existing._id, $or: [{ googleSub: null }, { googleSub }] },
    { $set: fields },
  );

  const linked = await users.findOne({ _id: existing._id });
  if (linked?.googleSub === googleSub) return mapUser(linked)!;

  const linkedByGoogle = await users.findOne({ googleSub });
  if (linkedByGoogle) return mapUser(linkedByGoogle)!;
  throw new Error('GOOGLE_ACCOUNT_CONFLICT');
}

export async function findOrCreateGoogleUser(input: {
  email: string;
  name: string;
  googleSub: string;
}): Promise<AuthUser> {
  if (!shouldUseMongoDB()) {
    return withLocalDatabase((database) => database.findOrCreateGoogleUser(input));
  }

  const { users } = await getCollections();
  const email = input.email.trim().toLowerCase();
  const existingGoogleUser = await users.findOne({ googleSub: input.googleSub });
  if (existingGoogleUser) return mapUser(existingGoogleUser)!;

  const existingEmailUser = await users.findOne({ email });
  if (existingEmailUser) {
    return linkGoogleIdentity(users, existingEmailUser, input.googleSub, Date.now());
  }

  const now = Date.now();
  const newUser: UserDocument = {
    _id: randomUUID(),
    email,
    name: input.name,
    passwordHash: null,
    googleSub: input.googleSub,
    authProviders: ['google'],
    emailVerified: true,
    emailVerifiedAt: now,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await users.insertOne(newUser);
    return mapUser(newUser)!;
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;

    const racedGoogleUser = await users.findOne({ googleSub: input.googleSub });
    if (racedGoogleUser) return mapUser(racedGoogleUser)!;

    const racedEmailUser = await users.findOne({ email });
    if (racedEmailUser) {
      return linkGoogleIdentity(users, racedEmailUser, input.googleSub, Date.now());
    }
    throw new Error('GOOGLE_ACCOUNT_CONFLICT');
  }
}
