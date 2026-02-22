# BSF — Vibe-Coding Platform Backend

> Backend for BSF hackathon project. Users create apps via AI chat, apps get deployed as isolated Cloudflare Workers with their own D1 databases.

## Architecture

```
┌──────────────────────────────────────────┐
│  Mobile App (lounah) / Test UI (us)      │
└───────────────┬──────────────────────────┘
                │
┌───────────────▼──────────────────────────┐
│  Our Backend (Vercel, Next.js API routes)│
│                                          │
│  POST /api/auth/connect-wallet           │
│    → verify Solana signature → JWT       │
│                                          │
│  POST /api/chat                          │
│    → Gemini 3 Pro via Vercel AI SDK      │
│    → tools: createFile, updateFile,      │
│      createSchema, readFile, listFiles   │
│    → streams response + tool executions  │
│                                          │
│  POST /api/apps                          │
│    → create app record                   │
│  GET  /api/apps                          │
│    → list user's apps                    │
│  GET  /api/apps/:id                      │
│    → app details + files + deployed_url  │
│  POST /api/apps/:id/deploy              │
│    → CF API: create Worker + D1 + assets │
│    → returns {url}.workers.dev           │
│                                          │
│  Turso DB: users, apps, chat_messages    │
└───────────────┬──────────────────────────┘
                │ CF REST API
┌───────────────▼──────────────────────────┐
│  Per-App: CF Worker with Assets + D1     │
│  {app-id}.{account}.workers.dev          │
│  ├── / → index.html (static)            │
│  ├── /api/* → worker.js (backend logic) │
│  └── D1 binding → app's own SQLite DB   │
└──────────────────────────────────────────┘
```

## Context

### What is this?

A platform where users describe apps in natural language via chat. The AI (Gemini 3 Pro) generates vanilla HTML/CSS/JS apps with a Cloudflare Worker backend and D1 SQLite database. Each generated app is fully isolated and deployed to its own workers.dev URL.

### Team

- **@slapster** — backend (this repo)
- **lounah** — mobile app (Android/Solana Mobile) + publishing service

### Hackathon scope

- 1.5 weeks timeline
- Focus on getting it running fast, minimal viable product
- lounah handles mobile frontend, we handle backend + temporary test UI
- Publishing to Solana dApp Store is out of scope for now

### Key design decisions

1. **Vanilla HTML/CSS/JS** for generated apps (no React). LLMs oneshot these much better, simpler to test and deploy.
2. **Gemini 3 Pro** as the generation model — best for code oneshots, long context window.
3. **Vercel AI SDK with tools** (not Bolt-style XML parsing). Schema-validated file operations, automatic execution, cleaner architecture.
4. **Cloudflare REST API directly** for deploying user apps (no wrangler CLI, no sandbox). Just HTTP calls from our Vercel backend.
5. **Files stored as JSON** in the `apps.files` column in Turso. Simple virtual filesystem for hackathon scope.
6. **Solana wallet auth** — signature verification + JWT. No OAuth, no passwords.

## Tech Stack

| Component | Technology |
|-----------|-----------|
| Runtime | Next.js (App Router) on Vercel |
| AI | Vercel AI SDK (`ai` + `@ai-sdk/google`) + Gemini 3 Pro |
| Database | Turso (libSQL) + Drizzle ORM |
| Deploy target | Cloudflare Workers with Assets + D1 |
| Auth | Solana wallet signature (`tweetnacl`) + JWT (`jose`) |
| Rate limiting | Upstash Redis (`@upstash/ratelimit`) |
| Language | TypeScript |
| Package manager | pnpm |

## Project Structure

```
bsf/backend/
├── src/
│   ├── app/
│   │   ├── api/
│   │   │   ├── auth/
│   │   │   │   └── connect-wallet/route.ts
│   │   │   ├── chat/route.ts
│   │   │   ├── apps/
│   │   │   │   ├── route.ts
│   │   │   │   └── [id]/
│   │   │   │       ├── route.ts
│   │   │   │       └── deploy/route.ts
│   │   │   └── preview/[id]/route.ts
│   │   ├── page.tsx              # Test UI (temporary)
│   │   └── layout.tsx
│   ├── lib/
│   │   ├── db.ts                 # Turso client + Drizzle
│   │   ├── schema.ts             # DB schema
│   │   ├── auth.ts               # Solana sig verify + JWT
│   │   ├── cf-deploy.ts          # Cloudflare API deploy logic
│   │   ├── tools.ts              # AI SDK tool definitions
│   │   └── prompts.ts            # System prompts for Gemini
│   └── middleware.ts
├── .env.local
├── package.json
├── tsconfig.json
├── drizzle.config.ts
└── README.md
```

## Database Schema

```sql
-- users: platform users, identified by Solana wallet
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  wallet_address TEXT UNIQUE NOT NULL,
  created_at INTEGER DEFAULT (unixepoch())
);

-- apps: generated applications
CREATE TABLE apps (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  status TEXT DEFAULT 'draft',          -- draft | deployed
  cf_script_name TEXT,                  -- CF Worker script name
  cf_d1_id TEXT,                        -- CF D1 database UUID
  deployed_url TEXT,                    -- {name}.workers.dev
  files TEXT,                           -- JSON: { "index.html": "...", "worker.js": "..." }
  created_at INTEGER DEFAULT (unixepoch()),
  updated_at INTEGER DEFAULT (unixepoch())
);

-- chat_messages: conversation history per app
CREATE TABLE chat_messages (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  role TEXT NOT NULL,                    -- user | assistant | tool
  content TEXT NOT NULL,
  tool_calls TEXT,                       -- JSON, nullable
  created_at INTEGER DEFAULT (unixepoch())
);
```

## Chat Service — Core Feature

The chat endpoint uses Vercel AI SDK's `streamText()` with tools:

```typescript
const tools = {
  createFile: tool({
    description: 'Create or overwrite a file in the app project',
    parameters: z.object({
      filePath: z.string().describe('File path (e.g. index.html, worker.js, style.css)'),
      content: z.string().describe('Complete file content'),
    }),
    execute: async ({ filePath, content }) => {
      await updateAppFiles(appId, filePath, content);
      return { created: filePath };
    },
  }),

  readFile: tool({
    description: 'Read a file from the app project',
    parameters: z.object({ filePath: z.string() }),
    execute: async ({ filePath }) => {
      const files = await getAppFiles(appId);
      return { content: files[filePath] ?? 'File not found' };
    },
  }),

  createSchema: tool({
    description: 'Define the D1 SQLite schema for this app',
    parameters: z.object({
      sql: z.string().describe('CREATE TABLE statements for the app database'),
    }),
    execute: async ({ sql }) => {
      await updateAppFiles(appId, 'schema.sql', sql);
      return { created: 'schema.sql' };
    },
  }),

  listFiles: tool({
    description: 'List all files in the app project',
    parameters: z.object({}),
    execute: async () => {
      const files = await getAppFiles(appId);
      return { files: Object.keys(files) };
    },
  }),
};
```

System prompt instructs Gemini to:
- Generate vanilla HTML/CSS/JS (no React, no build step)
- Worker backend uses CF Workers format: `export default { async fetch(request, env) {...} }`
- D1 access via `env.DB.prepare(sql).bind(...).run()`
- Static files served by CF Assets automatically
- Keep everything simple — single-file where possible
- `stepCountIs(10)` for multi-tool agentic loops

## Cloudflare Deploy Flow

`POST /api/apps/:id/deploy` triggers:

1. Read app files from DB (`apps.files` JSON)
2. Separate: `worker.js` (Worker script) vs everything else (assets: HTML/CSS/JS)
3. CF API: `POST /accounts/{id}/d1/database` — create D1 database (if not exists)
4. CF API: `POST /accounts/{id}/d1/database/{db_id}/query` — run schema.sql
5. CF API: `POST /accounts/{id}/workers/assets/upload?session=` — 3-phase asset upload:
   a. Start upload session (send manifest with SHA-256 hashes)
   b. Upload asset files
   c. Complete upload, receive assets JWT
6. CF API: `PUT /accounts/{id}/workers/scripts/{name}` — deploy Worker with:
   - Worker code (worker.js)
   - Assets binding (JWT from step 5)
   - D1 binding (`{ type: "d1", name: "DB", id: db_id }`)
7. CF API: Enable `workers.dev` subdomain
8. Update app record: `status=deployed`, `deployed_url`, `cf_script_name`, `cf_d1_id`
9. Return `{ url: "https://{name}.{subdomain}.workers.dev" }`

All via CF REST API — no wrangler CLI, no sandbox needed.

## Auth Flow

```
POST /api/auth/connect-wallet
Body: { walletAddress: string, signature: string, message: string }

1. Verify: nacl.sign.detached.verify(messageBytes, signatureBytes, publicKeyBytes)
2. Upsert user in Turso (wallet_address → user record)
3. Return: { token: JWT } — signed with JWT_SECRET, payload: { sub: user.id, wallet }
```

All protected routes check `Authorization: Bearer <jwt>` via middleware.

## Environment Variables

```bash
# Turso
TURSO_URL=
TURSO_AUTH_TOKEN=

# Gemini
GOOGLE_GENERATIVE_AI_API_KEY=

# Cloudflare
CF_API_TOKEN=           # Permissions: Workers Scripts Edit, D1 Edit
CF_ACCOUNT_ID=

# Auth
JWT_SECRET=             # Random 32+ char secret for JWT signing

# Optional
SOLANA_RPC_URL=https://api.mainnet-beta.solana.com
```

## Test UI

Temporary HTML page at `/` for development/testing until lounah's mobile frontend is ready:
- Text input for wallet address (dev mode — no real signing)
- Chat interface (message list + input)
- File preview panel (shows generated files with syntax highlighting)
- Deploy button → shows deployed URL (tappable)
- Uses `useChat()` from `@ai-sdk/react` for streaming

## Security & Validation

### Ownership checks
Every `/api/apps/:id/*`, `/api/chat`, and `/api/preview/:id` handler must verify `apps.user_id === jwt.sub`. Return 404 on mismatch (not 403, to avoid leaking app existence).

### Dev auth gate
Until Solana wallet auth is built, all mutating routes are gated behind `X-Dev-Key` header check. In dev mode, `X-Dev-Key` maps to a fixed `dev_user_id` — all ownership checks use this identity consistently. This ensures authorization logic works identically in dev and production.

### File validation (tools.ts)
- `filePath`: regex validation — alphanumeric + dots, dashes, slashes only. No `../` traversal.
- Max file size: 500KB per file
- Max files per app: 20
- Max total project size: 5MB

### Rate limiting
Uses Upstash Redis (`@upstash/ratelimit`) for reliable serverless rate limiting:
- `/api/chat`: 20 req/min per user
- `/api/apps/:id/deploy`: 5 req/min per user

### Deploy guards (cf-deploy.ts)
- **Atomic lock:** `UPDATE apps SET status='deploying' WHERE id=? AND status != 'deploying'` — check affected rows === 1, reject if already deploying.
- **Error handling:** Wrap each CF API step in try/catch, log which step failed, don't mark `status=deployed` on partial failure.

### Database indexes (schema.ts)
- Index on `apps.user_id`
- Index on `chat_messages.app_id`

## Known Limitations (post-hackathon)

- Auth lacks nonce/challenge-response (replay risk in production)
- No deploy state machine or rollback
- No audit logging
- No deployments history table
- `schema.sql` runs destructive SQL by design (user's own isolated D1 DB)

## Implementation Order

1. **Scaffold** — Next.js app, dependencies, Turso DB, Drizzle schema
2. **Chat service** — core `/api/chat` with Gemini + tools (THE priority)
3. **Test UI** — minimal chat + file preview to verify end-to-end
4. **App CRUD** — create/list/get apps
5. **CF deploy** — deploy generated apps to Cloudflare
6. **Solana auth** — wallet signature verification + JWT (last — not blocking for dev)

## Related Repos

- Publishing service: [github.com/buildsomethingfun/dapp-publishing-service](https://github.com/buildsomethingfun/dapp-publishing-service)
- Mobile app: lounah's repo (TBD)
