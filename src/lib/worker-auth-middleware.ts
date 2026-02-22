/**
 * Worker auth middleware — injected into every deployed CF Worker.
 * Handles SIWS (Sign In With Solana) auth flow with Ed25519 verification.
 * Exported as a string constant to be embedded in the worker script.
 */

export const WORKER_AUTH_MIDDLEWARE = `
// --- BSF Auth Middleware (auto-injected) ---

const AUTH_SCHEMA = \`
CREATE TABLE IF NOT EXISTS _auth_users (public_key TEXT PRIMARY KEY, created_at INTEGER);
CREATE TABLE IF NOT EXISTS _auth_sessions (token_hash TEXT PRIMARY KEY, public_key TEXT, created_at INTEGER, expires_at INTEGER);
CREATE TABLE IF NOT EXISTS _auth_nonces (nonce TEXT, domain TEXT, created_at INTEGER, expires_at INTEGER, PRIMARY KEY(nonce, domain));
\`;

let _authSchemaReady = false;
async function ensureAuthSchema(db) {
  if (_authSchemaReady) return;
  const stmts = AUTH_SCHEMA.trim().split(';').filter(s => s.trim());
  for (const s of stmts) {
    await db.prepare(s).run();
  }
  _authSchemaReady = true;
}

function randomHex(len) {
  const buf = new Uint8Array(len / 2);
  crypto.getRandomValues(buf);
  return Array.from(buf).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256hex(text) {
  const buf = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Base58 decode (for Solana public keys)
const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58decode(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    const idx = B58_ALPHABET.indexOf(str[i]);
    if (idx < 0) throw new Error('Invalid base58 character');
    let carry = idx;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (let i = 0; i < str.length && str[i] === '1'; i++) bytes.push(0);
  return new Uint8Array(bytes.reverse());
}

function parseSIWS(message) {
  const lines = message.split('\\n');
  const result = {};
  // First line: "{domain} wants you to sign in with your Solana account:"
  const domainMatch = lines[0].match(/^(.+) wants you to sign in with your Solana account:$/);
  if (!domainMatch) throw new Error('Invalid SIWS: missing domain line');
  result.domain = domainMatch[1];
  // Second line: address
  result.address = lines[1].trim();
  // Parse key-value fields
  for (const line of lines) {
    const kv = line.match(/^(URI|Version|Nonce|Issued At|Expiration Time|Not Before):\\s*(.+)$/);
    if (kv) {
      const key = kv[1].toLowerCase().replace(/ /g, '_');
      result[key] = kv[2].trim();
    }
  }
  return result;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
  });
}

async function handleAuthRoute(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const db = env.DB;
  await ensureAuthSchema(db);
  const now = Math.floor(Date.now() / 1000);

  // GET /api/auth/nonce
  if (path === '/api/auth/nonce' && request.method === 'GET') {
    const nonce = randomHex(32);
    const domain = url.host;
    const expiresAt = now + 600; // 10 min
    await db.prepare('INSERT INTO _auth_nonces (nonce, domain, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .bind(nonce, domain, now, expiresAt).run();
    return jsonResponse({ nonce });
  }

  // POST /api/auth/verify
  if (path === '/api/auth/verify' && request.method === 'POST') {
    let body;
    try { body = await request.json(); } catch { return jsonResponse({ error: 'Invalid JSON' }, 400); }
    const { message, signature, publicKey } = body;
    if (!message || !signature || !publicKey) return jsonResponse({ error: 'Missing fields' }, 400);

    // Parse SIWS
    let siws;
    try { siws = parseSIWS(message); } catch (e) { return jsonResponse({ error: 'Malformed SIWS: ' + e.message }, 400); }

    // Validate domain
    if (siws.domain !== url.host) return jsonResponse({ error: 'Domain mismatch' }, 403);

    // Validate URI origin
    if (siws.uri) {
      try {
        const uriOrigin = new URL(siws.uri).origin;
        const reqOrigin = new URL(request.url).origin;
        if (uriOrigin !== reqOrigin) return jsonResponse({ error: 'URI origin mismatch' }, 403);
      } catch { return jsonResponse({ error: 'Invalid SIWS URI' }, 400); }
    } else {
      return jsonResponse({ error: 'Missing SIWS URI' }, 400);
    }

    // Validate timestamps
    if (siws.issued_at) {
      const issued = Math.floor(new Date(siws.issued_at).getTime() / 1000);
      if (issued > now + 60) return jsonResponse({ error: 'Issued in the future' }, 403);
    }
    if (siws.expiration_time) {
      const expires = Math.floor(new Date(siws.expiration_time).getTime() / 1000);
      if (expires < now) return jsonResponse({ error: 'SIWS message expired' }, 403);
    }

    // Atomically consume nonce
    if (!siws.nonce) return jsonResponse({ error: 'Missing nonce' }, 400);
    const nonceResult = await db.prepare(
      'DELETE FROM _auth_nonces WHERE nonce = ? AND domain = ? AND expires_at > ? RETURNING nonce'
    ).bind(siws.nonce, url.host, now).first();
    if (!nonceResult) return jsonResponse({ error: 'Invalid or expired nonce' }, 403);

    // Validate address matches publicKey
    try {
      const addrBytes = base58decode(siws.address);
      const keyBytes = base58decode(publicKey);
      if (addrBytes.length !== keyBytes.length) return jsonResponse({ error: 'Address/key mismatch' }, 403);
      for (let i = 0; i < addrBytes.length; i++) {
        if (addrBytes[i] !== keyBytes[i]) return jsonResponse({ error: 'Address/key mismatch' }, 403);
      }
    } catch { return jsonResponse({ error: 'Invalid base58 key' }, 400); }

    // Verify Ed25519 signature
    try {
      const keyBytes = base58decode(publicKey);
      const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'Ed25519' }, false, ['verify']);
      // Signature is base64-encoded
      const sigBytes = Uint8Array.from(atob(signature), c => c.charCodeAt(0));
      const msgBytes = new TextEncoder().encode(message);
      const valid = await crypto.subtle.verify('Ed25519', key, sigBytes, msgBytes);
      if (!valid) return jsonResponse({ error: 'Invalid signature' }, 403);
    } catch (e) {
      return jsonResponse({ error: 'Signature verification failed: ' + e.message }, 403);
    }

    // Create session
    const token = randomHex(64);
    const tokenHash = await sha256hex(token);
    const sessionExpires = now + 7 * 24 * 60 * 60; // 7 days

    // Upsert user
    await db.prepare('INSERT OR IGNORE INTO _auth_users (public_key, created_at) VALUES (?, ?)')
      .bind(publicKey, now).run();

    // Store hashed token
    await db.prepare('INSERT INTO _auth_sessions (token_hash, public_key, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .bind(tokenHash, publicKey, now, sessionExpires).run();

    return jsonResponse({ token, publicKey });
  }

  // GET /api/auth/me
  if (path === '/api/auth/me' && request.method === 'GET') {
    const auth = request.headers.get('authorization');
    if (!auth || !auth.startsWith('Bearer ')) return jsonResponse({ error: 'No token' }, 401);
    const tokenHash = await sha256hex(auth.slice(7));
    const session = await db.prepare(
      'SELECT public_key FROM _auth_sessions WHERE token_hash = ? AND expires_at > ?'
    ).bind(tokenHash, now).first();
    if (!session) return jsonResponse({ error: 'Invalid session' }, 401);
    return jsonResponse({ publicKey: session.public_key });
  }

  // POST /api/auth/logout
  if (path === '/api/auth/logout' && request.method === 'POST') {
    const auth = request.headers.get('authorization');
    if (auth && auth.startsWith('Bearer ')) {
      const tokenHash = await sha256hex(auth.slice(7));
      await db.prepare('DELETE FROM _auth_sessions WHERE token_hash = ?').bind(tokenHash).run();
    }
    return jsonResponse({ ok: true });
  }

  return null; // Not an auth route
}

// Resolve AUTH_USER from bearer token
async function resolveAuthUser(request, env) {
  const auth = request.headers.get('authorization');
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const db = env.DB;
  await ensureAuthSchema(db);
  const now = Math.floor(Date.now() / 1000);
  const tokenHash = await sha256hex(auth.slice(7));
  const session = await db.prepare(
    'SELECT public_key FROM _auth_sessions WHERE token_hash = ? AND expires_at > ?'
  ).bind(tokenHash, now).first();
  if (!session) return null;
  return { publicKey: session.public_key };
}

// --- End BSF Auth Middleware ---
`;
