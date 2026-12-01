# Ourviyo: Phase 4 plan, daily photo capture and submission (PROPOSAL for owner review; NOT approved, nothing implemented)

Written 2026-12-02 after Phase 3 closed. Product decisions (D4 photos, D5 retention, D6 pre-reveal visibility, D8 limits, D17 history) are unchanged. Tags: **[Needs decision]**, **[Needs approval]** (dependency, hosted change or cost), **[Verify]** (a fact to confirm in the first spike, on a real iPhone). **Out of scope:** the highlight story, manifests, finalization and reveal viewing (Phase 5), push notifications and reminders (Phase 6), Android device testing (deferred pre-beta gate).

## 1. What already exists (deployed and tested; Phase 4 builds on it, with no new database design needed unless noted)
- **Submission RPCs:** `get_submission_options` (per circle: applicable story date, window, photo limit, used, remaining), `begin_submission` (pending post, request-time expiry, idempotent per `request_id`, capacity, replacement without a free slot, returns immutable paths `{circle}/{date}/{user}/{post}/{display|thumb}.webp` and an expiry 30 minutes ahead), `commit_submission` (rechecks membership, window, expiry, objects exist; deadline read after the locks, no grace), `remove_submission` (before the deadline), `delete_contribution` (any time, also for former members).
- **Private `photos` bucket:** 1 MiB limit, WebP only, no client DELETE; Storage policies: INSERT or overwrite only for the author's matching pending post, unexpired, window open, current member; SELECT for the author (own non-deleted posts while the circle and account are alive) or, for others, only ready posts of a finalized, revealed story. 52 SQL-level policy assertions exist; **real Storage-API denial tests are the mandatory Phase 4 gate** (section 7).
- **Cleanup queue:** every deleted or expired post enqueues its two object paths (`storage_cleanup_queue`); **no consumer exists yet.**

## 2. Verified facts and open questions from the SDK 58 docs and this project
- `expo-image-manipulator` (SDK 58) lists `SaveFormat.WEBP` for Android, iOS and tvOS, with `resize`, `crop`, `rotate`, `compress` (0 to 1) and `maxWidth/maxHeight` load options that decode downsampled (important for memory on 12 to 48 MP phone photos). **[Verify on the iPhone]** that iOS really writes WebP (historically iOS could not). **Contingency:** if it cannot, add a small migration that also allows `image/jpeg` in the bucket and derives the object extension from the format (paths are `.webp` today), and tests for it.
- Re-encoding through the manipulator is expected to drop EXIF and GPS, but **the requirement is to prove it**: a unit test over the real output bytes (no `Exif` marker or EXIF chunk, no GPS) on a device-produced file is a hard acceptance gate (ARCHITECTURE section 5).
- **Storage capacity (important):** the Supabase Free plan includes about 1 GB of file storage **[Verify in the dashboard Usage page]**. A photo is stored once per destination circle (D: independent per-circle records), at roughly 200 KB (display) plus 30 KB (thumb). A rough beta estimate: 12 people x 4 photos x 2 circles = 96 photos a day, about 22 MB a day, so **roughly 45 days to fill 1 GB**, and photos are kept permanently (D5). **[Needs decision]** before real use: lower the display target to about 120 KB (about 2x longer), monitor usage weekly, and plan the upgrade point (a paid plan is outside current approvals; nothing will be purchased without approval).

## 3. Scope
1. **Capture:** camera (`expo-camera`) and gallery (`expo-image-picker`) with permission rationale text; one capture flow: take or pick, preview, optional caption (at most 100 characters **[Default]**), choose destination circles.
2. **On-device processing (once per photo):** auto-rotate, resize to about 1080 px long edge as `display` and 320 px as `thumb`, WebP, target about 120 to 200 KB, EXIF and GPS removed, original never uploaded.
3. **Destination picker:** every circle I am in, each with its applicable deadline shown in my local time and remaining capacity from `get_submission_options` (deadlines can differ per circle after a time-zone change); circles with `has_window = false`, a full day or no open window are shown disabled with the reason.
4. **Per-circle independent submission** (no cross-circle transaction): for each selected circle, `begin_submission` with a **new request id per circle**, upload `display` then `thumb` to that circle's returned paths, then `commit_submission`; a retry reuses the same request id; partial success is reported per circle ("Sent to Family, couldn't send to Friends: retry").
5. **My photos today:** per circle, my submitted photos (thumbnails via short-lived signed URLs for my own objects only), slot status, remaining capacity, deadline countdown; **never** another member's photo before reveal (and none exist to show until Phase 5).
6. **Replace, remove, delete:** replace a ready photo (the backend allows it even at the limit), remove before the deadline, delete any time (confirmation, calm wording, permanent-deletion styling), per-circle independence preserved (deleting in one circle never touches another).
7. **Failure handling:** pending expiry (30 minutes) and late-commit messages in plain words; offline or interrupted upload resumes by repeating the same steps (idempotent); no half-visible states; clear "deadline passed" message (server clock only, no grace).
8. **Storage cleanup consumer (mandatory before photos ship):** a Supabase **Edge Function** that drains `storage_cleanup_queue` through the Storage API with the service role (a key that lives only in Edge Function secrets), idempotent (a missing object counts as done), bounded retries and back-off, never logs paths or tokens; driven by the existing per-minute pg_cron tick through `pg_net` using a **purpose-limited scheduler token** held in Vault (never a service key, per CLAUDE.md). It must also cover avatar paths if avatars ever exist. **[Needs approval]** (hosted changes): deploy the function, set its secrets, create the Vault token, add the cron call (a reviewed migration); also reopens the pg_net exposure review scheduled for Phase 7 as a prerequisite note.
9. **Signed URLs** for viewing my own photos: the client signs with its own JWT, so Storage RLS stays the single enforcement point; **[Needs decision, D14]** the TTL is chosen by the caller, so the server cannot enforce the 300 s default. Recommendation: keep client signing with a 300 s request for Phase 4 (own photos only, low risk), document the residual risk, and move signing into an Edge Function with a fixed TTL before Phase 5 reveals other members' photos.

## 4. Dependencies and hosted changes (all need your approval)
| Item | Why |
|---|---|
| `expo-camera` | live capture |
| `expo-image-picker` | gallery selection |
| `expo-image-manipulator` | resize, rotate, WebP, EXIF removal |
| possibly `expo-file-system` | read the processed file as bytes for upload **[Verify]** whether `fetch(uri).arrayBuffer()` with the existing client suffices (preferred: no extra package) |
| Edge Function deploy, secrets, Vault token, `pg_net` cron call | the cleanup consumer (section 3.8) |
| Optional migration 13 | JPEG fallback if iOS cannot write WebP (section 2) |
App config additions: camera and photo-library permission strings (iOS `NSCameraUsageDescription`, `NSPhotoLibraryUsageDescription`; Android permissions) via the config plugins.

## 5. Architecture
`src/features/submissions/` with `api.ts` (the only Supabase calls: options, begin, commit, remove, delete, upload, sign), pure modules with unit tests (image sizing and budget math, request-id handling per circle, per-circle upload state machine, deadline and capacity wording, caption validation, EXIF-absence checker over bytes), hooks, components; thin routes under `src/app/(app)/`. State per submission (`idle`, `processing`, `begun`, `uploading`, `committing`, `done`, `failed:<reason>`) is explicit and retryable per circle. No module-level caches; clear on sign-out. Reduced-motion and accessibility rules unchanged. No changes to the First Light design system beyond camera and thumbnail components.

## 6. Security requirements
Upload paths come only from `begin_submission` (never constructed by the client); the client never supplies user, circle-membership or time for authorization; no EXIF or GPS leaves the device (tested on real output); captions length-checked on the client and server; no photo, path or token in logs; signed URLs short-lived and never stored; capture permissions requested just in time with an honest rationale; failed or abandoned uploads leave the previous photo untouched (backend guarantee, tested); the cleanup function holds the only service credential and is itself denied to clients; `anon` and `authenticated` still cannot delete Storage objects; an independent `security-reviewer` pass on the submission layer, the Edge Function and the Storage-API tests before deployment.

## 7. Tests (mandatory acceptance gates marked **G**)
- **AUTO (Node):** sizing and budget math, request-id per circle, upload state machine transitions and retry, deadline and capacity text, caption rules, **EXIF/GPS-absence checker run on real device output (G)**.
- **SQL:** unchanged 633 stay green; any new migration gets tests first.
- **API integration (owner-run script extended), real Storage REST (G):** begin, upload, commit by the author; the author reads their own object; **other member before reveal: list, download and createSignedUrl all denied (G)**; late joiner; rejoiner for gap dates; former and removed member; author after circle deletion and after an account-deletion request; a deleted post's objects; upload outside the window, after expiry and for another user's path denied; overwrite after commit denied; client DELETE denied; wrong MIME and over-size refused; cross-circle independence (delete in one circle leaves the other). Positive reveal access for other members is a **Phase 5 gate** (no finalized story can exist yet).
- **Concurrency:** existing submission scenarios re-run; plus parallel per-circle submissions of one photo.
- **DEVICE (iPhone, manual, G):** camera and gallery permission flows (grant, deny, revoke), capture and pick, WebP and size on device, multi-circle send with one circle failing, offline mid-upload then resume, deadline passed, replace, remove, delete, dark mode, large text, VoiceOver. **Android remains a deferred pre-beta gate.**
- **Cleanup consumer:** queue drained end to end in the hosted project (synthetic objects), idempotent re-run, failure back-off, account deletion queues and then removes a user's objects (the Phase 3 gap closed), nothing silently discarded.

## 8. Sequence and effort (about 10 to 13 working days)
| Step | Work | Days |
|---|---|---|
| 4.0 | Your decisions and approvals (section 9) | owner |
| 4.1 | Spike on a real iPhone: install the three packages; WebP write, EXIF removal, bytes upload via the existing client, signed URL | 1 |
| 4.2 | (If needed) migration 13 JPEG fallback with tests and review | 1 |
| 4.3 | Cleanup consumer: Edge Function, Vault token, cron call, tests, review, deploy | 2 to 3 |
| 4.4 | Processing and submission engine (pure modules and API layer) with unit tests | 2 |
| 4.5 | Screens: capture, preview and caption, destination picker, My photos today, replace, remove, delete | 3 |
| 4.6 | Storage-API integration tests (G), concurrency additions, iPhone test plan and run, docs, security review, commit | 2 to 3 |

## 9. Decisions needed from you
1. Approve the three packages (and `expo-file-system` only if the spike proves it necessary).
2. Approve the Edge Function, its secrets, the Vault scheduler token and the cron call (hosted changes), and the pg_net note.
3. **Storage capacity plan:** display-size target (recommend about 120 KB), weekly usage check, and what happens at about 80 percent of the 1 GB (no purchase is made without your approval).
4. D14 signed-URL approach for Phase 4 (recommend client signing at 300 s for own photos only; Edge-Function signing before Phase 5).
5. Caption length (keep 100), and whether captions are shown in "My photos today".
6. If iOS cannot write WebP: approve the JPEG fallback migration (recommended).
7. Gallery photos: confirm the policy that any photo (including an old one) may be submitted, with capture time clamped into the window (already the backend rule).
8. Permission rationale wording (I will draft it for your review).

## 10. Acceptance criteria
A member can capture or pick a photo, add an optional caption, choose circles, and see it sent independently to each (with per-circle failure shown and retryable); the same photo is processed once (WebP or approved fallback, within the size budget, EXIF and GPS proven absent on real output); limits, deadlines and capacity come only from the server and are shown per circle in local time; replace, remove and delete behave per the backend rules with confirmation; nothing of another member's is ever shown; every Storage-API denial test passes (G); the cleanup consumer drains the queue end to end and account deletion removes the user's objects (G); all existing 633 database assertions, 60 unit tests, 61 API assertions and 12 concurrency scenarios stay green and are extended; lint, typecheck and both bundles pass; iPhone checklist run and recorded honestly; Android recorded as a deferred gate; docs updated; independent security review has no unresolved blockers; clean pushed tree.

## 11. Deferred to later phases
Highlight story, manifests, finalization, reveal and viewing others' photos (5); reminders and notifications, quiet hours (6); Android device testing, D13 deliverables, store submission, captcha and abuse limits, pg_net exposure review, build-time secret-key check, production project (7).
