/**
 * Hand-written runtime validation of the story read API (owner decision P5-D10: no validation library). Everything that comes
 * from the backend is `unknown` until it passes these guards. A malformed or unsupported manifest never throws: the story falls
 * back to the collage (manifest null) and the reason is kept for diagnostics (never logged with ids). Pure module: no React
 * Native imports, unit-tested with node:test.
 */

export type ChapterKey = 'morning' | 'afternoon' | 'evening' | 'night';
export const CHAPTER_KEYS: readonly ChapterKey[] = ['morning', 'afternoon', 'evening', 'night'];

export type StoryPost = {
  id: string;
  userId: string;
  width: number;
  height: number;
  caption: string | null;
  chapter: ChapterKey;
  order: number;
};
export type Contributor = { userId: string; displayName: string };
export type Scene = { layout: string; k: number; landscapes: number; variant: number; ms: number; posts: string[] };
export type Chapter = { key: ChapterKey; titleMs: number; scenes: Scene[] };
export type Manifest = {
  manifestVersion: 1;
  generatorVersion: string;
  storyId: string;
  revision: number;
  photoCount: number;
  coverPostId: string;
  durationMs: number;
  chapters: Chapter[];
  collageOrder: string[];
  contentHash: string;
};
export type StoryView = {
  storyId: string;
  circleId: string;
  circleName: string;
  localDate: string;
  /** A weekly rewind: `localDate` is then the Monday of the week. */
  rewind: boolean;
  revision: number;
  updating: boolean;
  revealAtMs: number | null;
  /** null while the server is regenerating, or when the manifest was malformed or of an unsupported version (collage only). */
  manifest: Manifest | null;
  manifestProblem: string | null;
  posts: StoryPost[];
  contributors: Contributor[];
};

export const SUPPORTED_MANIFEST_VERSIONS: readonly number[] = [1];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LAYOUT = /^g([1-6])l([0-6])$/;
export const MAX_STORY_PHOTOS = 120;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isChapter = (v: unknown): v is ChapterKey => typeof v === 'string' && (CHAPTER_KEYS as readonly string[]).includes(v);
const isoMs = (v: unknown): number | null => {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/** Parses a layout id `g<k>l<L>` (k photos, L landscape); null when it is not a known shape. */
export function parseLayout(id: unknown): { k: number; landscapes: number } | null {
  if (typeof id !== 'string') return null;
  const m = LAYOUT.exec(id);
  if (!m) return null;
  const k = Number(m[1]);
  const landscapes = Number(m[2]);
  return landscapes <= k ? { k, landscapes } : null;
}

function parsePost(v: unknown): StoryPost | null {
  if (!isRecord(v)) return null;
  const { id, user_id: userId, width, height, caption, chapter, order } = v;
  if (!isUuid(id) || !isUuid(userId) || !isInt(width, 1, 10000) || !isInt(height, 1, 10000) || !isChapter(chapter) || !isInt(order, 0, MAX_STORY_PHOTOS - 1)) return null;
  if (caption !== null && caption !== undefined && typeof caption !== 'string') return null;
  return { id, userId, width, height, caption: typeof caption === 'string' && caption.length > 0 ? caption : null, chapter, order };
}

/**
 * Validates a manifest document. Strict about shape (unknown version, layout or field: rejected with a reason) and then
 * reconciled with the posts actually returned: a scene photo that is not in `posts` (deleted since, or an author whose account
 * deletion was requested) is removed, and the scene's layout is recomputed from what is left; empty scenes and chapters are
 * dropped. Never produces an empty tile.
 */
export function parseManifest(raw: unknown, posts: readonly StoryPost[], storyId: string): { manifest: Manifest | null; problem: string | null } {
  if (raw === null || raw === undefined) return { manifest: null, problem: null };
  if (!isRecord(raw)) return { manifest: null, problem: 'not_object' };
  if (typeof raw.manifest_version !== 'number' || !SUPPORTED_MANIFEST_VERSIONS.includes(raw.manifest_version)) return { manifest: null, problem: 'unsupported_version' };
  const { generator_version: gen, story_id: sid, revision, photo_count: count, cover_post_id: cover, duration_ms: duration, chapters, collage, content_hash: hash } = raw;
  if (typeof gen !== 'string' || gen.length === 0 || gen.length > 16) return { manifest: null, problem: 'generator' };
  if (sid !== storyId) return { manifest: null, problem: 'story_mismatch' };
  if (!isInt(revision, 1, 1_000_000) || !isInt(count, 1, MAX_STORY_PHOTOS) || !isUuid(cover) || !isInt(duration, 1, 600_000)) return { manifest: null, problem: 'header' };
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return { manifest: null, problem: 'hash' };
  if (!Array.isArray(chapters) || chapters.length < 1 || chapters.length > 4) return { manifest: null, problem: 'chapters' };
  if (!isRecord(collage) || !Array.isArray(collage.order) || !collage.order.every(isUuid)) return { manifest: null, problem: 'collage' };

  const available = new Map(posts.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const outChapters: Chapter[] = [];
  let lastChapter = -1;
  for (const c of chapters) {
    if (!isRecord(c) || !isChapter(c.key) || !isInt(c.title_ms, 0, 10_000) || !Array.isArray(c.scenes) || c.scenes.length < 1) return { manifest: null, problem: 'chapter' };
    const idx = CHAPTER_KEYS.indexOf(c.key);
    if (idx <= lastChapter) return { manifest: null, problem: 'chapter_order' };
    lastChapter = idx;
    const scenes: Scene[] = [];
    for (const sc of c.scenes) {
      if (!isRecord(sc) || !isInt(sc.variant, 0, 3) || !isInt(sc.ms, 1_000, 20_000) || !Array.isArray(sc.posts)) return { manifest: null, problem: 'scene' };
      const declared = parseLayout(sc.layout);
      if (!declared || sc.posts.length !== declared.k || !sc.posts.every(isUuid)) return { manifest: null, problem: 'layout' };
      for (const id of sc.posts as string[]) {
        if (seen.has(id)) return { manifest: null, problem: 'duplicate_post' };
        seen.add(id);
      }
      const kept = (sc.posts as string[]).filter((id) => available.has(id));
      if (kept.length === 0) continue;                                   // every photo of the scene is gone: skip the scene
      const landscapes = kept.filter((id) => {
        const p = available.get(id);
        return p !== undefined && p.width > p.height;
      }).length;
      scenes.push({ layout: `g${kept.length}l${landscapes}`, k: kept.length, landscapes, variant: sc.variant, ms: sc.ms, posts: kept });
    }
    if (scenes.length > 0) outChapters.push({ key: c.key, titleMs: c.title_ms, scenes });
  }
  if (seen.size !== count) return { manifest: null, problem: 'count' };
  if (outChapters.length === 0) return { manifest: null, problem: 'nothing_left' };
  const order = (collage.order as string[]).filter((id) => available.has(id));
  const coverPostId = available.has(cover) ? cover : order[0];
  if (coverPostId === undefined) return { manifest: null, problem: 'nothing_left' };
  const durationMs = outChapters.reduce((a, c) => a + c.titleMs + c.scenes.reduce((b, s) => b + s.ms, 0), 0);
  return {
    manifest: {
      manifestVersion: 1, generatorVersion: gen, storyId: sid, revision, photoCount: seen.size, coverPostId, durationMs,
      chapters: outChapters, collageOrder: order, contentHash: hash,
    },
    problem: null,
  };
}

/** Validates the `get_story` response. Null when the response itself is unusable (the caller shows "Not available"). */
export function parseStory(raw: unknown): StoryView | null {
  if (!isRecord(raw)) return null;
  const { story_id: storyId, circle_id: circleId, circle_name: circleName, local_date: localDate, revision, updating, reveal_at: revealAt, posts, contributors } = raw;
  if (!isUuid(storyId) || !isUuid(circleId) || typeof circleName !== 'string' || typeof localDate !== 'string' || !DATE.test(localDate)) return null;
  if (!isInt(revision, 0, 1_000_000) || typeof updating !== 'boolean' || !Array.isArray(posts) || !Array.isArray(contributors)) return null;
  if (posts.length > MAX_STORY_PHOTOS || contributors.length > MAX_STORY_PHOTOS) return null;
  const parsedPosts: StoryPost[] = [];
  const seenIds = new Set<string>();
  for (const p of posts) {
    const q = parsePost(p);
    if (q && !seenIds.has(q.id)) {                                      // a malformed or repeated row is dropped, never rendered
      seenIds.add(q.id);
      parsedPosts.push(q);
    }
  }
  parsedPosts.sort((a, b) => a.order - b.order);
  const people: Contributor[] = [];
  for (const c of contributors) {
    if (isRecord(c) && isUuid(c.user_id) && typeof c.display_name === 'string') people.push({ userId: c.user_id, displayName: c.display_name.slice(0, 80) });
  }
  const m = updating ? { manifest: null, problem: null } : parseManifest(raw.manifest, parsedPosts, storyId);
  return {
    storyId, circleId, circleName: circleName.slice(0, 80), localDate, rewind: raw.rewind === true, revision, updating,
    revealAtMs: isoMs(revealAt), manifest: m.manifest, manifestProblem: m.problem, posts: parsedPosts, contributors: people,
  };
}

export type MemoryRow = {
  storyId: string;
  circleId: string;
  circleName: string;
  localDate: string;
  photoCount: number;
  contributorCount: number;
  coverPostId: string | null;
  revealAtMs: number | null;
  isNew: boolean;
  updating: boolean;
};

export function parseMemoryRows(raw: unknown): MemoryRow[] {
  if (!Array.isArray(raw)) return [];
  const out: MemoryRow[] = [];
  for (const r of raw) {
    if (!isRecord(r)) continue;
    const { story_id: s, circle_id: c, circle_name: n, local_date: d, photo_count: pc, contributor_count: cc, cover_post_id: cover } = r;
    if (!isUuid(s) || !isUuid(c) || typeof n !== 'string' || typeof d !== 'string' || !DATE.test(d) || !isInt(pc, 1, MAX_STORY_PHOTOS) || !isInt(cc, 1, MAX_STORY_PHOTOS)) continue;
    out.push({
      storyId: s, circleId: c, circleName: n.slice(0, 80), localDate: d, photoCount: pc, contributorCount: cc,
      coverPostId: isUuid(cover) ? cover : null, revealAtMs: isoMs(r.reveal_at), isNew: r.is_new === true, updating: r.updating === true,
    });
  }
  return out;
}

export type MonthRow = { month: string; stories: number };
export function parseMonthRows(raw: unknown): MonthRow[] {
  if (!Array.isArray(raw)) return [];
  const out: MonthRow[] = [];
  for (const r of raw) if (isRecord(r) && typeof r.month === 'string' && DATE.test(r.month) && isInt(r.stories, 1, 100_000)) out.push({ month: r.month, stories: r.stories });
  return out;
}

export type HighlightStatus =
  | { state: 'ready'; circleId: string; storyId: string; localDate: string; revealAtMs: number | null; coverPostId: string | null }
  | { state: 'arriving'; circleId: string; localDate: string; revealAtMs: number; contributorIds: string[] };

export function parseHighlightRows(raw: unknown): HighlightStatus[] {
  if (!Array.isArray(raw)) return [];
  const out: HighlightStatus[] = [];
  for (const r of raw) {
    if (!isRecord(r) || !isUuid(r.circle_id) || typeof r.local_date !== 'string' || !DATE.test(r.local_date)) continue;
    if (r.state === 'ready' && isUuid(r.story_id)) {
      out.push({ state: 'ready', circleId: r.circle_id, storyId: r.story_id, localDate: r.local_date, revealAtMs: isoMs(r.reveal_at), coverPostId: isUuid(r.cover_post_id) ? r.cover_post_id : null });
    } else if (r.state === 'arriving') {
      const at = isoMs(r.reveal_at);
      const ids = Array.isArray(r.contributor_ids) ? r.contributor_ids.filter(isUuid) : [];
      if (at !== null) out.push({ state: 'arriving', circleId: r.circle_id, localDate: r.local_date, revealAtMs: at, contributorIds: ids });
    }
  }
  return out;
}

/** What changed between two loads of the same story while it is open (requirement 7). */
export type RevisionChange = 'same' | 'updating' | 'photos_removed' | 'regenerated';
export function compareRevisions(before: StoryView, after: StoryView): RevisionChange {
  // removed photos first: a deletion marks the story stale in the same transaction, so "updating" would otherwise hide it (review M3)
  const now = new Set(after.posts.map((p) => p.id));
  if (before.posts.some((p) => !now.has(p.id))) return 'photos_removed';
  if (after.updating || after.manifest === null) return before.updating && after.updating ? 'same' : 'updating';   // still updating: nothing new to react to (review A3)
  if (before.manifest && after.manifest && before.manifest.contentHash === after.manifest.contentHash) return 'same';
  if (after.posts.some((p) => !before.posts.some((q) => q.id === p.id))) return 'regenerated';   // photos came back (an unblock) or were added: a different highlight
  return before.revision === after.revision ? 'same' : 'regenerated';
}
