// cleanup-storage: removes Storage objects whose paths the database queued for deletion (docs/PHASE4_PLAN.md section 7).
// Authentication is NOT a JWT (verify_jwt = false): the scheduler sends a single-use nonce in `x-cleanup-nonce`. This
// function presents it, with the service credential from the Edge runtime environment, to ONE database RPC that consumes
// the nonce and claims a batch atomically. The function can only delete what that RPC hands back: it never chooses paths,
// never touches storage.objects directly and never logs or returns paths, ids, URLs or tokens (counts and error classes only).
// Deletion is idempotent: success and "not found" both count as success. Rows are acknowledged with the claim_id they were
// handed, so a slow worker whose lease expired cannot acknowledge a newer claim.
import { createClient } from '@supabase/supabase-js';
import { defaultApiKey } from '../_shared/keys.ts';

const TIME_BUDGET_MS = 20_000;
const PER_CALL_TIMEOUT_MS = 5_000;
const NONCE = /^[0-9a-f]{64}$/;
// defence in depth: the same immutable path shape the database enforces, re-checked before any deletion
const PATH = /^[0-9a-f-]{36}\/\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/(display|thumb)\.(webp|jpg)$/;

// the bucket follows from the path shape (the database queued only these two shapes, and re-validates them when it hands rows out)
const AVATAR_PATH = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.webp$/;

type Row = { claim_id: string; id: number; path: string };

function reply(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseRows(data: unknown): Row[] | null {
  if (!Array.isArray(data)) return null;
  const rows: Row[] = [];
  for (const r of data) {
    if (!isRecord(r) || typeof r.claim_id !== 'string' || typeof r.id !== 'number' || typeof r.path !== 'string') return null;
    rows.push({ claim_id: r.claim_id, id: r.id, path: r.path });
  }
  return rows;
}

function isNotFound(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const status = error.status ?? error.statusCode;
  if (status === 404 || status === '404') return true;
  return false; // only an HTTP 404 on the object counts; message text such as "Bucket not found" must NOT be treated as success
}

class CallTimeout extends Error {}

function withTimeout<T>(p: PromiseLike<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new CallTimeout('timeout')), ms);
    Promise.resolve(p).then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

Deno.serve(async (req: globalThis.Request): Promise<Response> => {
  if (req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const nonce = req.headers.get('x-cleanup-nonce') ?? '';
  if (!NONCE.test(nonce)) return reply(401, { error: 'unauthorized' });   // the body is never read

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = defaultApiKey(Deno.env.get('SUPABASE_SECRET_KEYS'), 'sb_secret_');
  if (!url || !serviceKey) {
    console.error('cleanup-storage: error_class=config_missing');
    return reply(500, { error: 'server_error' });
  }
  const started = Date.now();
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });

  // consume the nonce and claim the batch (one transaction in the database); a wrong, used or expired nonce is refused
  const claimed = await admin.rpc('claim_cleanup', { p_nonce: nonce });
  if (claimed.error) {
    if (claimed.error.code === '28000' || (claimed.error.message ?? '').includes('invalid_nonce')) return reply(401, { error: 'unauthorized' });
    console.error(`cleanup-storage: error_class=claim_failed code=${claimed.error.code ?? 'none'}`);
    return reply(500, { error: 'server_error' });
  }
  const rows = parseRows(claimed.data);
  if (rows === null) {
    console.error('cleanup-storage: error_class=unexpected_claim_shape');
    return reply(500, { error: 'server_error' });
  }

  let deleted = 0;
  let acknowledged = 0;
  let failed = 0;
  let skipped = 0;
  for (const row of rows) {
    if (Date.now() - started > TIME_BUDGET_MS) { skipped += 1; continue; }   // left leased; reclaimed after the lease expires
    let errorClass: string | null = null;
    if (!PATH.test(row.path) && !AVATAR_PATH.test(row.path)) errorClass = 'invalid_path';
    else try {
      const res = await withTimeout(admin.storage.from(AVATAR_PATH.test(row.path) ? 'avatars' : 'photos').remove([row.path]), PER_CALL_TIMEOUT_MS);   // exactly ONE path per call
      if (res.error && !isNotFound(res.error)) errorClass = 'storage_error';
    } catch (e) {
      errorClass = e instanceof CallTimeout ? 'timeout' : 'storage_exception';
    }
    if (errorClass === null) {
      deleted += 1;
      // acknowledge EACH row immediately, so a worker stopped part-way never leaves finished rows unacknowledged
      const c = await admin.rpc('complete_cleanup', { p_claim: row.claim_id, p_ids: [row.id] });
      if (c.error || typeof c.data !== 'number') console.error('cleanup-storage: error_class=complete_ack_failed');
      else acknowledged += c.data;
    } else {
      failed += 1;
      const f = await admin.rpc('fail_cleanup', { p_claim: row.claim_id, p_id: row.id, p_error_class: errorClass });
      if (f.error) console.error('cleanup-storage: error_class=fail_ack_failed');
    }
  }
  console.log(`cleanup-storage: claimed=${rows.length} deleted=${deleted} acknowledged=${acknowledged} failed=${failed} skipped=${skipped}`);
  return reply(200, { ok: true });   // counts go to the log only: a caller holding a stolen nonce learns nothing about the queue
});
