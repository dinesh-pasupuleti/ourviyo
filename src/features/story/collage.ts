/**
 * Collage rhythm (docs/STORY_DESIGN.md section 8): one section per non-empty chapter; a section of 3 or more photos opens with a
 * feature row (one 2x2 tile beside two stacked tiles, alternating sides by chapter), then rows of three; the last row may hold
 * one or two tiles (nothing is drawn in the gaps: no placeholders). A 1-photo chapter is one 2x2 tile; 2 photos are two
 * half-width tiles. Pure: unit-tested.
 */
import { CHAPTER_KEYS, type ChapterKey, type StoryPost } from './manifest.ts';

export type CollageRow =
  | { kind: 'header'; key: string; chapter: ChapterKey; count: number }
  | { kind: 'feature'; key: string; side: 'left' | 'right'; big: StoryPost; small: StoryPost[] }
  | { kind: 'single'; key: string; post: StoryPost }
  | { kind: 'halves'; key: string; posts: StoryPost[] }
  | { kind: 'triple'; key: string; posts: StoryPost[] };

/** `order`: collage order from the manifest when present (else the posts' server order); unknown ids are ignored. */
export function collageRows(posts: readonly StoryPost[], order: readonly string[] | null): CollageRow[] {
  const byId = new Map(posts.map((p) => [p.id, p]));
  const ordered = order ? order.map((id) => byId.get(id)).filter((p): p is StoryPost => !!p) : [...posts].sort((a, b) => a.order - b.order);
  for (const p of posts) if (!ordered.includes(p)) ordered.push(p);   // never lose a photo the server returned
  const rows: CollageRow[] = [];
  let chapterNo = 0;
  for (const chapter of CHAPTER_KEYS) {
    const list = ordered.filter((p) => p.chapter === chapter);
    if (list.length === 0) continue;
    rows.push({ kind: 'header', key: `h-${chapter}`, chapter, count: list.length });
    if (list.length === 1) rows.push({ kind: 'single', key: `s-${list[0].id}`, post: list[0] });
    else if (list.length === 2) rows.push({ kind: 'halves', key: `p-${list[0].id}`, posts: list });
    else {
      rows.push({ kind: 'feature', key: `f-${list[0].id}`, side: chapterNo % 2 === 0 ? 'left' : 'right', big: list[0], small: list.slice(1, 3) });
      for (let i = 3; i < list.length; i += 3) rows.push({ kind: 'triple', key: `t-${list[i].id}`, posts: list.slice(i, i + 3) });
    }
    chapterNo += 1;
  }
  return rows;
}

/** Collage order of all photos (for the viewer's paging): rows flattened in reading order. */
export function viewerOrder(rows: readonly CollageRow[]): StoryPost[] {
  return rows.flatMap((r) => (r.kind === 'feature' ? [r.big, ...r.small] : r.kind === 'single' ? [r.post] : r.kind === 'halves' || r.kind === 'triple' ? r.posts : []));
}
