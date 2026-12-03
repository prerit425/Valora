export type AuthProvider = 'google' | 'password';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  passwordHash: string | null;
  googleSub: string | null;
  authProviders: AuthProvider[];
  emailVerified: boolean;
  emailVerifiedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface EmailVerificationOtpRecord {
  email: string;
  name: string;
  passwordHash: string;
  otpHash: string;
  expiresAt: number;
  attempts: number;
  resendAvailableAt: number;
  createdAt: number;
}

const PROVIDER_ORDER: AuthProvider[] = ['google', 'password'];

/**
 * Derives providers from stored values so pre-existing records remain correct
 * even when they predate the authProviders field.
 */
export function normalizeAuthProviders(input: {
  providers?: readonly (string | null | undefined)[] | null;
  passwordHash?: string | null;
  googleSub?: string | null;
}): AuthProvider[] {
  const providers = new Set<AuthProvider>();

  for (const provider of input.providers ?? []) {
    if (provider === 'google' || provider === 'password') providers.add(provider);
  }
  if (input.passwordHash) providers.add('password');
  if (input.googleSub) providers.add('google');

  return PROVIDER_ORDER.filter((provider) => providers.has(provider));
}

export function hasAuthProvider(
  user: Pick<AuthUser, 'authProviders' | 'passwordHash' | 'googleSub'>,
  provider: AuthProvider,
): boolean {
  return normalizeAuthProviders(user).includes(provider);
}

/** Public user shape for API responses; never includes passwordHash. */
export function publicAuthUser(user: AuthUser) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    authProviders: user.authProviders,
    emailVerified: user.emailVerified,
  };
}
