import { loadEnvConfig } from '@next/env';
import { MongoClient } from 'mongodb';

async function main() {
  loadEnvConfig(process.cwd());

  const uri = process.env.MONGODB_URI?.trim();
  if (!uri && (process.env.VERCEL || process.env.NODE_ENV === 'production')) {
    throw new Error('MONGODB_URI is required for a Vercel production build. Connect a MongoDB Atlas database before deploying.');
  }
  if (!uri) {
    console.info('[VALORA] MONGODB_URI is not set; skipping MongoDB index setup and using local SQLite for development.');
    return;
  }

  const client = new MongoClient(uri, {
    maxPoolSize: 5,
    serverSelectionTimeoutMS: 10_000,
  });

  try {
    await client.connect();
    const database = client.db(process.env.MONGODB_DB_NAME?.trim() || 'valora');
    const users = database.collection('users');

    // Backfill fields added after the original Google-only schema. These run
    // sequentially so broader fallbacks cannot overwrite a more specific one.
    await users.updateMany(
      { authProviders: { $exists: false }, passwordHash: { $type: 'string' }, googleSub: { $type: 'string' } },
      { $set: { authProviders: ['google', 'password'] } },
    );
    await users.updateMany(
      { authProviders: { $exists: false }, passwordHash: { $type: 'string' } },
      { $set: { authProviders: ['password'] } },
    );
    await users.updateMany(
      { authProviders: { $exists: false }, googleSub: { $type: 'string' } },
      { $set: { authProviders: ['google'] } },
    );
    await users.updateMany({ authProviders: { $exists: false } }, { $set: { authProviders: [] } });
    await users.updateMany(
      { emailVerified: { $exists: false }, emailVerifiedAt: { $type: 'number' } },
      { $set: { emailVerified: true } },
    );
    await users.updateMany({ emailVerified: { $exists: false } }, { $set: { emailVerified: false } });

    await Promise.all([
      users.createIndex(
        { email: 1 },
        { unique: true, name: 'uniq_users_email_ci', collation: { locale: 'en', strength: 2 } },
      ),
      database.collection('users').createIndex(
        { googleSub: 1 },
        {
          unique: true,
          partialFilterExpression: { googleSub: { $type: 'string' } },
          name: 'uniq_users_google_sub',
        },
      ),
      database.collection('pending_registrations').createIndex(
        { email: 1 },
        { unique: true, name: 'uniq_pending_registrations_email' },
      ),
      database.collection('pending_registrations').createIndex(
        { tokenHash: 1 },
        { unique: true, name: 'uniq_pending_registrations_token_hash' },
      ),
      database.collection('pending_registrations').createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0, name: 'ttl_pending_registrations_expires_at' },
      ),
      database.collection('email_verification_otps').createIndex(
        { email: 1 },
        { unique: true, name: 'uniq_email_verification_otps_email' },
      ),
      database.collection('email_verification_otps').createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0, name: 'ttl_email_verification_otps_expires_at' },
      ),
      database.collection('login_attempts').createIndex(
        { attemptKey: 1, attemptedAt: 1 },
        { name: 'idx_login_attempt_key_time' },
      ),
      database.collection('login_attempts').createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0, name: 'ttl_login_attempts_expires_at' },
      ),
    ]);

    console.info(`[VALORA] MongoDB authentication indexes are ready (database: ${database.databaseName}).`);
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  console.error('[VALORA] MongoDB authentication setup failed:', error);
  process.exitCode = 1;
});
