// send-notifications: the push dispatcher (docs/PHASE6_PLAN.md). Not a JWT function (verify_jwt = false): the scheduler sends a single-use
// nonce in `x-notify-nonce`. The function can only send what the database hands back from `notify_claim` and `notify_recheck`; it never
// chooses recipients, never reads tables, and never logs tokens, ids, ticket ids, titles or bodies (counts and error classes only).
// Order per run: claim (consumes the nonce) -> recheck IMMEDIATELY before sending (current tokens of that account only) -> send to the
// Expo Push Service -> record the outcome. A claim is released ONLY when Expo provably accepted nothing; an ambiguous outcome is recorded as
// sent and never retried (at most once). Then receipts due are fetched and settled.
// Web Push (docs/PWA.md) is on only when the three WEB_PUSH_* secrets are set. Without them this function calls the same database functions
// and makes the same requests as before. With them it names the transports it can actually send, so it never claims work it cannot deliver.
import { createClient } from '@supabase/supabase-js';

import {
  addOutcome, addWebOutcome, chunk, classifySend, decide, isRecord, MAX_PER_REQUEST, MAX_RECEIPTS_PER_REQUEST, newTotals, buildMessages, CREDENTIAL_ERRORS, parseClaimContent, parseClaims, parseClaimTargets, parseReceipts, parseRecheckRows, SOCIAL_KINDS,
  type SendOutcome,
} from './logic.ts';
import { loadVapid, sendWebPush, type WebOutcome } from './webpush.ts';
import { defaultApiKey } from '../_shared/keys.ts';

const NONCE = /^[0-9a-f]{64}$/;
const SEND_URL = 'https://exp.host/--/api/v2/push/send';
const RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';
const SEND_TIMEOUT_MS = 10_000;
const TIME_BUDGET_MS = 40_000;
const WEB_TIMEOUT_MS = 8_000;
const WEB_CONCURRENCY = 10;

function reply(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

async function expoPost(url: string, accessToken: string, payload: unknown): Promise<{ status: number | null; body: unknown }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${accessToken}` };
  try {
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(SEND_TIMEOUT_MS), redirect: 'error' });
    let body: unknown = null;
    try { body = await res.json(); } catch { body = null; }
    return { status: res.status, body };
  } catch {
    return { status: null, body: null };                                            // no answer: the request may or may not have been processed
  }
}

Deno.serve(async (req: globalThis.Request): Promise<Response> => {
  if (req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const nonce = req.headers.get('x-notify-nonce') ?? '';
  if (!NONCE.test(nonce)) return reply(401, { error: 'unauthorized' });             // the body is never read

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = defaultApiKey(Deno.env.get('SUPABASE_SECRET_KEYS'), 'sb_secret_');
  const accessToken = Deno.env.get('EXPO_ACCESS_TOKEN');                           // enhanced push security: REQUIRED
  const loaded = await loadVapid(Deno.env.get('WEB_PUSH_VAPID_PUBLIC_KEY'), Deno.env.get('WEB_PUSH_VAPID_PRIVATE_KEY'), Deno.env.get('WEB_PUSH_SUBJECT'));
  if (loaded === 'invalid') console.error('send-notifications: error_class=web_config_invalid');
  const vapid = loaded === 'invalid' ? null : loaded;
  if (!url || !serviceKey || (!accessToken && !vapid)) {                            // fail safe: with no credential nothing is claimed or sent
    console.error(`send-notifications: error_class=config_missing credential=${accessToken ? 'present' : 'missing'}`);
    return reply(500, { error: 'server_error' });
  }
  if (!accessToken) console.error('send-notifications: error_class=config_missing credential=missing transports=web');
  const transports = vapid ? (accessToken ? ['expo', 'web'] : ['web']) : null;      // null: Expo only, through the original database functions
  const started = Date.now();
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });

  const claimed = transports
    ? await admin.rpc('notify_claim_transports', { p_nonce: nonce, p_transports: transports })
    : await admin.rpc('notify_claim', { p_nonce: nonce });
  if (claimed.error) {
    if (claimed.error.code === '28000' || (claimed.error.message ?? '').includes('invalid_nonce')) return reply(401, { error: 'unauthorized' });
    console.error(`send-notifications: error_class=claim_failed code=${claimed.error.code ?? 'none'}`);
    return reply(500, { error: 'server_error' });
  }
  const claims = parseClaims(claimed.data);
  if (claims === null) {
    console.error('send-notifications: error_class=unexpected_claim_shape');
    return reply(500, { error: 'server_error' });
  }

  let sent = 0, released = 0, skipped = 0, accepted = 0, ticketErrors = 0, credentialErrors = 0;
  const web: Record<WebOutcome, number> = { ok: 0, gone: 0, not_accepted: 0, credentials: 0, rejected: 0, ambiguous: 0 };
  const webRefusedAccounts = new Set<string>();                                      // in memory for this run only
  for (const group of chunk(claims, 50)) {
    if (Date.now() - started > TIME_BUDGET_MS) break;                                // out of time: the rest stay claimed and are released by the tick (never handed out)
    const re = transports
      ? await admin.rpc('notify_recheck_targets', { p_claims: group.map((c) => c.claim_id), p_transports: transports })
      : await admin.rpc('notify_recheck', { p_claims: group.map((c) => c.claim_id) });
    if (re.error) { console.error('send-notifications: error_class=recheck_failed'); continue; }   // claims stay; the tick closes them as lost after 10 minutes
    const parsed = parseRecheckRows(re.data, transports !== null);
    if (parsed === null) {                                                           // not even a list: none of these tokens was used, so release the whole group
      console.error('send-notifications: error_class=unexpected_recheck_shape');
      for (const c of group) await admin.rpc('notify_release', { p_claim: c.claim_id });
      continue;
    }
    for (const id of parsed.badClaimIds) {                                           // one malformed row never costs the others: release only that claim (nothing was sent)
      console.error('send-notifications: error_class=unexpected_recheck_row');
      await admin.rpc('notify_release', { p_claim: id });
    }
    const rows = parsed.rows;
    // A comment or reply notification says who and where (when one item) or how many, and opens its photo (one photo), the database names all of it, from
    // facts it re-checks now; several photos, or no answer, give the fixed plural text and open Home. A database without `notify_claim_content` still gets targets.
    const socialRows = rows.filter((r) => SOCIAL_KINDS.includes(r.kind));
    if (socialRows.length > 0) {
      const ids = socialRows.map((r) => r.claim_id);
      const kinds = new Map(socialRows.map((r) => [r.claim_id, r.kind] as const));
      const c = await admin.rpc('notify_claim_content', { p_claims: ids });
      if (!c.error) {
        const content = parseClaimContent(c.data, kinds);
        for (const r of socialRows) {
          const hit = content.get(r.claim_id);
          if (!hit) continue;
          if (hit.target) { r.story_id = hit.target.story_id; r.post_id = hit.target.post_id; r.comment_id = hit.target.comment_id; r.item_id = hit.target.item_id; }
          if (hit.text) r.text = hit.text;
        }
      } else {
        console.error('send-notifications: error_class=content_failed');
        const t = await admin.rpc('notify_claim_targets', { p_claims: ids });
        const targets = t.error ? new Map() : parseClaimTargets(t.data);
        for (const r of socialRows) {
          const hit = targets.get(r.claim_id);
          if (hit) { r.story_id = hit.story_id; r.post_id = hit.post_id; r.comment_id = hit.comment_id; r.item_id = hit.item_id; }
        }
      }
    }
    skipped += group.length - rows.length - parsed.badClaimIds.length;               // the database already closed those at the recheck

    type Item = { claimId: string; tokens: string[] };
    const flat = rows.flatMap((r) => buildMessages(r).map((m) => ({ claimId: r.claim_id, message: m })));
    const totals = new Map(rows.map((r) => [r.claim_id, newTotals()]));
    for (const part of chunk(flat, MAX_PER_REQUEST)) {
      let outcome: SendOutcome;
      if (!accessToken || Date.now() - started > TIME_BUDGET_MS) outcome = { kind: 'not_accepted' };   // never sent: provably nothing was accepted, so the claims are released
      else {
        const res = await expoPost(SEND_URL, accessToken, part.map((p) => p.message));
        outcome = classifySend(res.status, res.body, part.length);
        if (res.status === 401 || res.status === 403) credentialErrors += 1;
      }
      // attribute each ticket to its claim and token
      const byClaim = new Map<string, Item>();
      part.forEach((p, i) => {
        const it = byClaim.get(p.claimId) ?? { claimId: p.claimId, tokens: [] };
        it.tokens.push(p.message.to);
        byClaim.set(p.claimId, it);
        if (outcome.kind === 'accepted') {
          const one: SendOutcome = { kind: 'accepted', tickets: [outcome.tickets[i]] };
          addOutcome(totals.get(p.claimId)!, [p.message.to], one);
        }
      });
      if (outcome.kind !== 'accepted') for (const it of byClaim.values()) addOutcome(totals.get(it.claimId)!, it.tokens, outcome);
    }
    if (vapid) {
      const jobs = rows.flatMap((r) => r.web.map((target) => ({ row: r, target })));
      for (const part of chunk(jobs, WEB_CONCURRENCY)) {
        const outcomes: WebOutcome[] = Date.now() - started > TIME_BUDGET_MS
          ? part.map(() => 'not_accepted')                                           // never sent
          : await Promise.all(part.map((j) => sendWebPush(j.target, j.row, vapid, (u, init) => fetch(u, init), WEB_TIMEOUT_MS, Date.now())));
        part.forEach((j, i) => {
          web[outcomes[i]] += 1;
          if (outcomes[i] === 'credentials' && j.row.user_id) webRefusedAccounts.add(j.row.user_id);
          addWebOutcome(totals.get(j.row.claim_id)!, j.target.id, outcomes[i]);
        });
      }
    }

    for (const r of rows) {
      const t = totals.get(r.claim_id)!;
      accepted += t.accepted.length;
      ticketErrors += t.errors.length;
      if (t.credential) credentialErrors += 1;
      const d = decide(t);
      if (d.action === 'release') {
        const rel = await admin.rpc('notify_release', { p_claim: r.claim_id });
        if (rel.error) console.error('send-notifications: error_class=release_failed');
        else released += 1;
      } else {
        const c = await admin.rpc('notify_complete', { p_claim: r.claim_id, p_results: d.results, p_unconfirmed: d.unconfirmed });
        if (c.error) console.error('send-notifications: error_class=complete_failed');
        else sent += 1;
      }
    }
  }

  // receipts: about 15 minutes after sending, settled in batches of up to 1000
  let settled = 0;
  const due = accessToken ? await admin.rpc('notify_receipts_due', { p_limit: MAX_RECEIPTS_PER_REQUEST }) : null;   // Web Push has no receipts
  if (accessToken && due && !due.error && Array.isArray(due.data) && due.data.length > 0 && Date.now() - started < TIME_BUDGET_MS) {
    const rows = due.data.filter((r: unknown): r is { id: string; ticket_id: string } => isRecord(r) && typeof r.id === 'string' && typeof r.ticket_id === 'string');
    const byTicket = new Map(rows.map((r) => [r.ticket_id, r.id]));
    const res = await expoPost(RECEIPTS_URL, accessToken, { ids: rows.map((r) => r.ticket_id) });
    if (res.status === 401 || res.status === 403) credentialErrors += 1;
    const receipts = res.status === 200 ? parseReceipts(res.body, rows.map((r) => r.ticket_id)) : null;
    if (receipts && receipts.some((p) => p.error !== undefined && CREDENTIAL_ERRORS.has(p.error))) credentialErrors += 1;
    if (receipts && receipts.length > 0) {
      const s = await admin.rpc('notify_settle_receipts', { p_results: receipts.map((p) => ({ id: byTicket.get(p.id), status: p.status, error: p.error })) });
      if (s.error) console.error('send-notifications: error_class=settle_failed');
      else settled = typeof s.data === 'number' ? s.data : 0;
    }
  }
  if (webRefusedAccounts.size >= 2 && web.ok === 0) credentialErrors += 1;           // one account can cause 401/403 by itself; several with no success point at our VAPID key
  if (credentialErrors > 0) await admin.rpc('notify_note_credential_error');         // the heartbeat goes red until the credential works again
  const webCounts = vapid ? ` web_ok=${web.ok} web_gone=${web.gone} web_not_accepted=${web.not_accepted} web_refused=${web.credentials + web.rejected} web_ambiguous=${web.ambiguous}` : '';
  console.log(`send-notifications: claims=${claims.length} sent=${sent} released=${released} skipped=${skipped} accepted=${accepted} ticket_errors=${ticketErrors} credential_errors=${credentialErrors} receipts_settled=${settled}${webCounts}`);
  return reply(200, { ok: true });                                                  // counts go to the log only
});
