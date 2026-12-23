// sign-images: the ONLY way a client obtains a URL for a private photo (docs/PHASE4_PLAN.md section 0, docs/ARCHITECTURE.md section 5).
//   1. The gateway verifies the caller's JWT (verify_jwt = true).
//   2. This function calls public.authorize_image_access() with the CALLER's own Authorization header, so the database
//      derives auth.uid(); the client never supplies a user, circle or path.
//   3. Only for the paths the database returned, and only if they match the exact expected shape, it signs them for a fixed
//      300 seconds with the service credential from the Edge runtime environment.
// A revocation between steps 2 and 3 can still yield a URL valid for at most 300 s. Nothing here logs URLs, paths, ids,
// tokens or captions: only counts and error classes.
import { createClient } from '@supabase/supabase-js';
import { defaultApiKey } from '../_shared/keys.ts';
import { withCors } from './cors.ts';

const MAX_BODY_BYTES = 4096;
const MAX_IDS = 50;
const TTL_SECONDS = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PATH = /^[0-9a-f-]{36}\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/(display|thumb)\.(webp|jpg)$/;

type Variant = 'display' | 'thumb';
type Request = { kind: 'photos'; postIds: string[]; variant: Variant } | { kind: 'avatars'; userIds: string[] };
const AVATAR_PATH = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.webp$/;

function reply(status: number, body: Record<string, unknown>, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra },
  });
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// Reads at most MAX_BODY_BYTES; returns null when the body is larger.
async function readBounded(req: globalThis.Request): Promise<string | null> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

function parseRequest(text: string): Request | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(json)) return null;
  if (Array.isArray(json.user_ids)) {   // profile pictures: the database decides which of these people the caller may see
    if (json.variant !== 'avatar' || json.user_ids.length < 1 || json.user_ids.length > MAX_IDS) return null;
    const userIds: string[] = [];
    for (const id of json.user_ids) {
      if (typeof id !== 'string' || !UUID.test(id)) return null;
      userIds.push(id);
    }
    return { kind: 'avatars', userIds: [...new Set(userIds)] };
  }
  const { post_ids: ids, variant } = json;
  if (variant !== 'display' && variant !== 'thumb') return null;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_IDS) return null;
  const postIds: string[] = [];
  for (const id of ids) {
    if (typeof id !== 'string' || !UUID.test(id)) return null;
    postIds.push(id);
  }
  return { kind: 'photos', postIds: [...new Set(postIds)], variant };
}

function parseRows(data: unknown): { postId: string; path: string }[] | null {
  if (!Array.isArray(data)) return null;
  const rows: { postId: string; path: string }[] = [];
  for (const row of data) {
    if (!isRecord(row) || typeof row.post_id !== 'string' || typeof row.path !== 'string') return null;
    if (UUID.test(row.post_id) && PATH.test(row.path)) rows.push({ postId: row.post_id, path: row.path });
  }
  return rows;
}

async function signAvatars(data: unknown, url: string, serviceKey: string): Promise<Response> {
  if (!Array.isArray(data)) return reply(500, { error: 'server_error' });
  const rows: { userId: string; path: string }[] = [];
  for (const row of data) {
    if (!isRecord(row) || typeof row.user_id !== 'string' || typeof row.path !== 'string') return reply(500, { error: 'server_error' });
    if (UUID.test(row.user_id) && AVATAR_PATH.test(row.path)) rows.push({ userId: row.user_id, path: row.path });
  }
  if (rows.length === 0) return reply(200, { urls: {} });
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const signed = await admin.storage.from('avatars').createSignedUrls(rows.map((r) => r.path), TTL_SECONDS);
  if (signed.error || !signed.data) {
    console.error('sign-images: error_class=sign_failed');
    return reply(500, { error: 'server_error' });
  }
  const byPath = new Map<string, string>();
  for (const s of signed.data) if (!s.error && typeof s.path === 'string' && typeof s.signedUrl === 'string') byPath.set(s.path, s.signedUrl);
  const urls: Record<string, string> = {};
  for (const r of rows) {
    const u = byPath.get(r.path);
    if (u) urls[r.userId] = u;
  }
  console.log(`sign-images: avatars authorized=${rows.length} signed=${Object.keys(urls).length}`);
  return reply(200, { urls, expires_in: TTL_SECONDS });
}

async function handle(req: globalThis.Request): Promise<Response> {
  if (req.method !== 'POST') return reply(405, { error: 'method_not_allowed' }, { Allow: 'POST' });

  const auth = req.headers.get('Authorization') ?? '';
  if (!/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(auth)) return reply(401, { error: 'unauthorized' });

  const text = await readBounded(req);
  if (text === null) return reply(413, { error: 'payload_too_large' });
  const parsed = parseRequest(text);
  if (!parsed) return reply(400, { error: 'invalid_request' });

  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = defaultApiKey(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS'), 'sb_publishable_');
  const serviceKey = defaultApiKey(Deno.env.get('SUPABASE_SECRET_KEYS'), 'sb_secret_');
  if (!url || !anonKey || !serviceKey) {
    console.error('sign-images: error_class=config_missing');
    return reply(500, { error: 'server_error' });
  }

  // Authorization runs as the caller: the database reads auth.uid() from this token.
  const asCaller = createClient(url, anonKey, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = parsed.kind === 'avatars'
    ? await asCaller.rpc('authorize_avatar_access', { p_users: parsed.userIds })
    : await asCaller.rpc('authorize_image_access', { p_post_ids: parsed.postIds, p_variant: parsed.variant });
  if (error) {
    const message = error.message ?? '';
    if (message.includes('rate_limited')) {
      console.error('sign-images: error_class=rate_limited');
      return reply(429, { error: 'rate_limited' }, { 'Retry-After': '60' });
    }
    if (error.code === '42501' || message.includes('not_authorized')) return reply(403, { error: 'forbidden' });
    if (error.code === '28000' || error.code === 'PGRST301' || error.code === 'PGRST303') return reply(401, { error: 'unauthorized' });
    if (error.code === '22023') return reply(400, { error: 'invalid_request' });
    console.error(`sign-images: error_class=authorize_failed code=${error.code ?? 'none'}`);
    return reply(500, { error: 'server_error' });
  }
  if (parsed.kind === 'avatars') return signAvatars(data, url, serviceKey);
  const rows = parseRows(data);
  if (rows === null) {
    console.error('sign-images: error_class=unexpected_authorize_shape');
    return reply(500, { error: 'server_error' });
  }
  if (rows.length === 0) return reply(200, { urls: {} });

  // The service credential is used ONLY to sign the paths the database just returned.
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const signed = await admin.storage.from('photos').createSignedUrls(rows.map((r) => r.path), TTL_SECONDS);
  if (signed.error || !signed.data) {
    console.error('sign-images: error_class=sign_failed');
    return reply(500, { error: 'server_error' });
  }
  const byPath = new Map<string, string>();
  for (const s of signed.data) {
    if (!s.error && typeof s.path === 'string' && typeof s.signedUrl === 'string') byPath.set(s.path, s.signedUrl);
  }
  const urls: Record<string, string> = {};
  for (const r of rows) {
    const u = byPath.get(r.path);
    if (u) urls[r.postId] = u;
  }
  console.log(`sign-images: requested=${parsed.postIds.length} authorized=${rows.length} signed=${Object.keys(urls).length}`);
  return reply(200, { urls, expires_in: TTL_SECONDS });
}

Deno.serve(withCors(handle, () => Deno.env.get('WEB_ALLOWED_ORIGINS')));
