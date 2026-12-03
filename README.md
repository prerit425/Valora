# VALORA

VALORA is a deterministic visual knowledge explorer and adaptive learning app. It ships four bundled streams — Psychology, History, Science, and Technology — with interactive graphs, guided reading, and learner state that stays in the browser. User accounts are supported through email/password sign-up with a 6-digit email verification code, Google sign-in, and JWT sessions.

## Highlights

- **Two ways to learn**
  - **Explore:** a full-bleed radial cluster graph with a 420px glass field-notes drawer on desktop and a bottom sheet on mobile.
  - **Deep Dive:** a 50/50 dagre curriculum graph and study reader with progress, bookmarking, paper mode, and **Mark Understood & Next**.
- **Deterministic engine:** local scoring for next concepts, seeded force layout, dagre layout, and a sliding 10-node lookahead buffer.
- **Rich local content:** 8 zod-validated seed packs with summaries, connections, long-form deep dives, key terms, real-world examples, optional Wikimedia metadata, and canonical Wikipedia/YouTube links.
- **Graceful search:** autocomplete over bundled concepts; unknown topics show nearby matches and Surprise Me instead of fabricated placeholders.
- **Persistent progress:** visited nodes, understood nodes, bookmarks, paper preference, active stream/mode, and revealed frontier are saved to `localStorage`.
- **Account security:** email/password sign-up and sign-in with scrypt hashing, a 6-digit email OTP before account creation, optional Google OAuth, login-attempt throttling, and signed JWTs in HTTP-only cookies.
- **Future-ready boundary:** `src/lib/expansion/` isolates the local provider behind an async `expandSubgraph()` API so an LLM-backed provider can be swapped in later without touching the UI.

## Stack

- Next.js 16 App Router (Node.js runtime)
- React 19
- TypeScript
- Tailwind CSS v4
- `@xyflow/react` for the graph canvas
- `dagre` and `d3-force` for deterministic layouts
- `zod` for seed and state validation
- MongoDB Atlas for persistent production accounts on Vercel; local SQLite fallback for development
- `lucide-react` for icons
- Vitest + jsdom and Testing Library for engine, storage, and accessibility component tests
- `tsx` for seed generation/validation scripts

UI type uses Plus Jakarta Sans; long-form reading uses Newsreader.

## Getting started

Use Node.js **22.16 or newer**. Local development can use the built-in `node:sqlite` module; Vercel production uses MongoDB Atlas.

```bash
npm install
cp .env.example .env.local
npm run dev
```

Open http://localhost:3000. Without `MONGODB_URI`, local development creates `.data/valora.sqlite` automatically. If `MONGODB_URI` is present, the app uses MongoDB instead.

### Authentication configuration

Set these values in `.env.local`:

| Variable | Purpose |
| --- | --- |
| `SESSION_SECRET` | Random secret of at least 32 characters used to sign JWT sessions. Required in production for both password and Google sign-in. |
| `APP_URL` | Canonical public app origin. Use `http://localhost:3000` locally and `https://valora-pink.vercel.app` in Vercel Production. |
| `NEXT_PUBLIC_SITE_URL` | Public origin for metadata and social preview images; defaults to `http://localhost:3000`. |
| `MONGODB_URI` | MongoDB Atlas connection string used by Vercel Functions and optional local MongoDB development. |
| `MONGODB_DB_NAME` | MongoDB database name; defaults to `valora`. |
| `VALORA_DATABASE_PATH` | Local SQLite path when `MONGODB_URI` is not set; defaults to `.data/valora.sqlite`. Never use this as Vercel production storage. |
| `SMTP_USER` | Gmail address used to send verification codes. Required in production. |
| `SMTP_PASS` | Gmail App Password for `SMTP_USER`. Required in production; never use the regular account password. |
| `GOOGLE_CLIENT_ID` | Google OAuth 2.0 client ID. |
| `GOOGLE_CLIENT_SECRET` | Google OAuth 2.0 client secret. |
| `GOOGLE_REDIRECT_URI` | Must exactly match the authorized redirect URI in Google Cloud Console. |

Generate a session secret with:

```bash
openssl rand -base64 32
```

Email/password registration starts a pending registration instead of creating an account immediately. VALORA validates the name, normalizes the email to lowercase, scrypt-hashes the password, and sends a random 6-digit code through Gmail SMTP. Only a `SESSION_SECRET`-based HMAC-SHA256 hash of the code is stored. The code expires after 10 minutes, allows at most 5 incorrect attempts, and can be resent after a 45-second cooldown. Registration does not issue a session cookie until `POST /api/auth/verify-otp` succeeds. On success VALORA creates the verified account (or safely links a password to an existing Google-only account) and returns the same signed HTTP-only session cookie used by Google sign-in.

Any domain is accepted, including college (`.ac.in`, `.edu`), Outlook/Microsoft 365, organization, and custom domains. The `/api/auth/me` endpoint reports the current session for both sign-in methods, and `/api/auth/logout` clears it. When `SMTP_USER` and `SMTP_PASS` are absent outside production, VALORA prints the development code in the server terminal instead of sending email; production fails closed if the credentials are missing.

To enable Google sign-in, create an OAuth 2.0 **Web application** client in Google Cloud Console. Add both redirect URIs when testing locally and in production:

```text
http://localhost:3000/api/auth/google/callback
https://valora-pink.vercel.app/api/auth/google/callback
```

Set the client ID, client secret, redirect URI, `APP_URL`, and session secret in the environment where the app is actually running (`.env.local` for local development; Vercel Environment Variables for deployed environments). The login page checks Google configuration at runtime through `/api/auth/google/status`, so changes take effect after restarting the local server or redeploying Vercel. That endpoint returns `configured`/`ready`, `missing`, `issues`, and per-variable `checks` for all five required values; it never returns secret values. `APP_URL` is the canonical origin used for callback redirects, and `VERCEL_URL` is only a last-resort fallback so a preview deployment hostname cannot replace the production domain. For local development, use `GOOGLE_REDIRECT_URI=http://localhost:3000/api/auth/google/callback` and add that exact URI in Google Cloud Console. For Vercel Production, set `GOOGLE_REDIRECT_URI=https://valora-pink.vercel.app/api/auth/google/callback`, add that exact URI in Google Cloud Console, set the variables for the Production environment, and redeploy. If the Google OAuth consent screen is in Testing status, add the Google account you are signing in with under Test users. Google sign-in verifies the ID token's RS256 signature against Google's published keys, then checks its audience, issuer, expiry, nonce, and Google's `email_verified` claim before creating or linking an account.

## Deploying to Vercel (Production)

The deployed app must use a persistent database. Vercel Functions do not provide a durable local filesystem for SQLite, so production authentication uses MongoDB Atlas.

1. Create a MongoDB Atlas cluster, create a database user with read/write access to the VALORA database, and add the network access rule required by your Vercel deployment. For a quick setup, Atlas allows `0.0.0.0/0`; use strong database credentials and restrict access further where your deployment plan supports static egress IPs.
2. In Atlas, choose **Connect → Drivers**, copy the Node.js connection string, and replace the username, password, and cluster placeholders. URL-encode special characters in the password.
3. In Vercel, open the **VALORA** project → **Settings → Environment Variables** and add these values for Production (and Preview if needed):

   - `MONGODB_URI`: the Atlas connection string.
   - `MONGODB_DB_NAME`: `valora` (or your chosen database name).
   - `SESSION_SECRET`: a unique random secret of at least 32 characters (`openssl rand -base64 32`).
   - `APP_URL`: `https://valora-pink.vercel.app`.
   - `SMTP_USER` and `SMTP_PASS`: Gmail address and App Password used to send 6-digit verification codes.
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: your Google OAuth web-client credentials.
   - `GOOGLE_REDIRECT_URI`: `https://valora-pink.vercel.app/api/auth/google/callback`.

4. In Google Cloud Console, add `https://valora-pink.vercel.app/api/auth/google/callback` under **Authorized redirect URIs**. Keep the localhost URI as a separate entry for local development.
5. Redeploy the Vercel project. The `npm run build` script connects to MongoDB and creates the required unique, lookup, and TTL indexes before `next build`. A Vercel production build intentionally fails if `MONGODB_URI` is missing, rather than silently using ephemeral SQLite storage.
6. After deployment, test email/password registration with a real verification code, login, `/api/auth/me`, Google login, Google-only password linking through the OTP flow, and logout on the production domain.

For local development, leave `MONGODB_URI` empty to use SQLite. To test MongoDB locally, add your Atlas connection string to `.env.local` and run `npm run db:migrate` once to create indexes. Never commit `.env.local` or expose database/OAuth secrets in client-side variables.

Production build:

```bash
npm run build
npm start
```

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start the Next.js development server. |
| `npm run build` | Create the required MongoDB indexes (when `MONGODB_URI` is configured), then create an optimized production build. |
| `npm run db:migrate` | Create the authentication collections’ unique, lookup, and TTL indexes in MongoDB. Skips safely for local SQLite development. |
| `npm start` | Serve a production build. |
| `npm run typecheck` | Run TypeScript with no emit. |
| `npm test` | Run the Vitest suite (engine, seed aliases, journey reconciliation, top-pick, storage hardening, keyboard accessibility). |
| `npm run validate:seeds` | Validate all generated seed packs against schema and integrity rules. |
| `npx tsx scripts/generate-seeds.ts` | Regenerate committed JSON packs from the compact authoring modules. |
| `npm run lint` | Run ESLint. |

## Project structure

```text
src/
  app/
    layout.tsx                 Root layout, fonts, provider, metadata
    page.tsx                   Auth-protected dashboard route
    workspace/page.tsx         Auth-protected workspace route
    login/page.tsx             Sign-in and registration screen
    verify-email/page.tsx      Explicit email verification and password setup
    api/auth/                  Registration, login, logout, email and Google OAuth handlers
    globals.css                Theme tokens and global styles
  components/
    auth/                       Sign-in, verification, and sign-out UI
    dashboard/                 Search, stream cards, mode modal, dashboard shell
    workspace/                 React Flow graph, custom nodes, readers, workspace shell
  data/seeds/                  Generated JSON packs and registry/search index
  lib/
    types.ts                   Zod schemas, shared types, theme constants
    engine/                    Recommender, layouts, buffer manager, pure journey/top-pick helpers, tests
    expansion/                 Provider boundary and local deterministic implementation
    store/                     Hardened localStorage layer and React context
    server/                     MongoDB/SQLite auth store, email delivery, password hashing, JWT and OAuth helpers
scripts/
  generate-seeds.ts            Seed pack generator
  validate-seeds.ts            Seed pack validator
  seed-data/                   Compact source modules for seed authoring
```

## Seed data workflow

Generated JSON packs live in `src/data/seeds/`. The committed JSON is the runtime source of truth; the compact authoring modules live in `scripts/seed-data/`.

1. Edit the relevant module in `scripts/seed-data/`.
2. Regenerate packs:

   ```bash
   npx tsx scripts/generate-seeds.ts
   ```

3. Validate them:

   ```bash
   npm run validate:seeds
   ```

The current bundle contains:

| Stream | Mode | Nodes | Edges |
| --- | --- | ---: | ---: |
| Psychology | Deep Dive | 40 | 50 |
| Psychology | Explore | 34 | 52 |
| History | Deep Dive | 40 | 50 |
| History | Explore | 32 | 47 |
| Science | Deep Dive | 40 | 50 |
| Science | Explore | 32 | 48 |
| Technology | Deep Dive | 40 | 49 |
| Technology | Explore | 32 | 45 |

Deep-dive packs are ordered curricula with 6–7 pillars. Explore packs are broader, cross-linked concept maps. Canonical IDs and aliases are shared across modes so progress survives mode switches.

## Engine and expansion boundary

`src/lib/engine/recommender.ts` scores candidates from graph edges, pillar overlap, difficulty distance, curriculum order, familiarity, and visited state. It returns 2–3 `{ nodeId, score, reason }` suggestions and exposes weights as options for deterministic tests.

`BufferManager` hydrates exactly 10 nodes and slides that window as the learner advances. Layouts are computed only for revealed/buffered nodes, keeping the canvas focused and bounded.

`src/lib/expansion/` defines:

```ts
interface ExpansionProvider {
  readonly id: string;
  expand(request: ExpansionRequest): Promise<ExpansionResult>;
}
```

The current `LocalSeedProvider` returns nodes and edges from the bundled packs. A future remote or LLM-backed provider can be registered with `setExpansionProvider()`; callers continue to use `expandSubgraph()`.

## Journey, aliases, and recommendations

URL state is reconciled by pure helpers in `src/lib/engine/journey.ts`: a `?topic=` on the same stream/mode is a focus change (preserving revealed nodes), while a different stream or mode starts a new journey. Unknown topics are canonicalized back to a known target instead of jumping to an unrelated node.

`src/data/seeds/index.ts` exposes scoped alias resolution and known-ID checks. A shared title such as “Quantum Computing” resolves to `science:quantum-computing` or `technology:quantum-computing` depending on the requested pack; unscoped lookups never guess. The same checks prune invalid IDs from persisted state.

`src/lib/engine/recommendation-view.ts` keeps one rule for highlighting: Explore marks exactly one child as **Top Pick** (matching the engine's highest-ranked visible child), while Deep Dive highlights its full ranked set. The graph and both readers read from this single mapping.

## Accessibility

Graph concepts are semantic buttons with descriptive `aria-label`s and visible focus rings; recommendation badges are independently focusable buttons whose tooltips render in a body portal so they are never clipped by the graph canvas. Edges are removed from the tab order; hover/focus highlighting toggles data attributes on the rendered SVG elements instead of rebuilding the edge array. The mode modal is a labelled `dialog` with a focus trap and focus restoration, and search timers are cleared on focus, selection, and unmount. Readers keep a sane heading hierarchy, expose the correct `aria-expanded` state, preserve focus when the field-notes sheet toggles, provide ≥44px targets, and honor reduced-motion preferences throughout. Paper mode sets `color-scheme: light` and uses a muted token that meets 4.5:1 contrast on the paper background.

## Local persistence

Learning progress still lives in the browser and is not synced between devices or accounts. Authentication records are stored separately in the server-side database: SQLite locally or MongoDB Atlas on Vercel.

VALORA writes two browser keys:

| Key | Contents |
| --- | --- |
| `valora:graph:v1` | Active stream, mode, active node, revealed node IDs |
| `valora:learner:v1` | Visited/understood/bookmarked nodes, familiarity, paper preference |

Both keys are parsed with `safeParse`: corrupt JSON or schema mismatches are removed so a bad record cannot wedge the app, while valid records have unknown/duplicate IDs pruned (canonical IDs for learner state; canonical plus virtual stream/cluster IDs for graph state) and the cleaned value is written back. Writes and cross-tab `storage` events notify subscribers only when the snapshot actually changes, avoiding redundant renders.

In local development, authentication data is stored in `.data/valora.sqlite` by default. On Vercel, accounts, pending email-OTP registrations, and login-attempt records are stored in MongoDB Atlas. The session is a seven-day HS256 JWT held in a Secure (production), HTTP-only, same-site cookie; passwords are scrypt-hashed with a random per-user salt, OTP codes are stored only as HMAC-SHA256 hashes, invalid credentials use a timing-safe dummy hash, and password sign-in is throttled after repeated failures. Password hashes and raw OTP codes are never returned by auth endpoints or emitted by structured auth logs.

**Reset journey** and **New journey** clear both keys and return to the dashboard. If storage is unavailable, the app continues with in-memory state.

Media is presented locally: seed nodes include Wikimedia caption/alt metadata plus canonical Wikipedia and YouTube search links, but the app never fetches or embeds remote media at runtime.

## Theme

The canvas uses `#0B0D12` with a 24px `#1A1F2E` dot grid. Panels are `#13161F` with `#232838` borders and `#EAE6DF` text. Muted text is `#949BA8`.

Stream accents:

- Psychology: `#A78BFA`
- History: `#FBBF24`
- Science: `#34D399`
- Technology: `#38BDF8`

The reader supports Paper/Dark mode (`#F7F5F0` / `#1E1D1A`) and constrains long-form prose to `62ch` with 1.7 line height at 16px.

## Verification

The completed MVP 1 verification suite is:

```bash
npm run validate:seeds
npm test
npm run lint
npx tsc --noEmit
npm run build
```

Vitest discovers `src/**/*.test.{ts,tsx}` in a jsdom environment, so the suite covers pure engine helpers as well as component-level keyboard/storage behavior. The `/workspace` route wraps its `useSearchParams()` view in `<Suspense>`, every React Flow wrapper has explicit parent dimensions, and `@xyflow/react/dist/style.css` is imported by the graph component. `npm run build` runs the MongoDB index migration first and requires `MONGODB_URI` in production; for a local compile check without a database, run `npx next build` directly.
