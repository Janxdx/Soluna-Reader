/* Row shapes on the wire, and the translation to and from local records.

   Kept apart from the sync loop so the loop reads as pull → merge → push
   without twenty field assignments in the middle of it, and so that swapping
   the backend later means rewriting one small file. */

import type {
  BookRecord,
  BookmarkRecord,
  DeviceBookRecord,
  DeviceSessionRecord,
  ProgressRecord,
} from '../db';
import type { Session } from '../engine/stats';
import type { AxisKey, MoodKey, RatingRecord } from '../engine/rating';
import type { BookMeta, SpineEntry, TocEntry } from '../engine/types';

export interface BookRow {
  user_id: string;
  id: string;
  title: string;
  author: string;
  meta: BookMeta;
  spine: SpineEntry[];
  toc: TocEntry[];
  total_words: number;
  hue: number;
  added_at: number;
  finished_at: number | null;
  file_path: string | null;
  file_size: number | null;
  cover_path: string | null;
  updated_at: number;
  deleted: boolean;
  synced_at?: string;
}

export interface ProgressRow {
  user_id: string;
  book_id: string;
  spine_index: number;
  word_index: number;
  percent: number;
  updated_at: number;
  synced_at?: string;
}

export interface SessionRow {
  user_id: string;
  uid: string;
  book_id: string;
  start_at: number;
  end_at: number;
  ms: number;
  words: number;
  pages: number;
  paced_ms: number;
  /** 'app' or 'device' — reading logged from an e-reader is still reading */
  source?: string;
  synced_at?: string;
}

export interface BookmarkRow {
  user_id: string;
  uid: string;
  book_id: string;
  spine_index: number;
  word_index: number;
  excerpt: string;
  created_at: number;
  updated_at: number;
  deleted: boolean;
  synced_at?: string;
}

export interface SettingsRow {
  user_id: string;
  data: Record<string, unknown>;
  updated_at: number;
  synced_at?: string;
}

export interface DeviceBookRow {
  user_id: string;
  id: string;
  title: string;
  author: string;
  book_id: string | null;
  link_pinned: boolean;
  device: string | null;
  added_at: number;
  finished_at: number | null;
  hue: number;
  /* The position, and the moment it was stated. Null together: a card that
     has never been scanned and never been linked to anything you have read
     has no position, which is a state worth carrying across devices rather
     than flattening to zero. */
  locus_spine: number | null;
  locus_word: number | null;
  locus_percent: number | null;
  locus_at: number | null;
  /* A paper card's own page count and page, kept server-side in a side
     table (worker/schema.sql). Optional on the wire: a tombstone carries
     neither, and the server leaves the side row alone when they are absent. */
  paper_pages?: number | null;
  paper_page?: number | null;
  /* the copy's ISBN, likewise in a side table and likewise optional */
  isbn?: string | null;
  updated_at: number;
  deleted: boolean;
  synced_at?: string;
}

export interface DeviceSessionRow {
  user_id: string;
  uid: string;
  device_book_id: string;
  start_at: number;
  end_at: number;
  ms: number;
  /* the two scans the session ran between; either end may be absent */
  from_spine: number | null;
  from_word: number | null;
  from_percent: number | null;
  to_spine: number | null;
  to_word: number | null;
  to_percent: number | null;
  words: number;
  /* page numbers at either end, for a paper card; see DeviceBookRow */
  paper_from?: number | null;
  paper_to?: number | null;
  mirror_uid: string | null;
  note: string | null;
  updated_at: number;
  deleted: boolean;
  synced_at?: string;
}

export interface RatingRow {
  user_id: string;
  id: string;
  /* Both nullable, and both may be null at once — that is a rating of a
     book this account no longer holds a copy of, which is a state the shelf
     is designed to keep rather than an inconsistency to repair. */
  book_id: string | null;
  device_book_id: string | null;
  title: string;
  author: string;
  overall: number;
  /** the five sub-scores; an axis that was never judged is simply absent */
  axes: Partial<Record<AxisKey, number>>;
  mood: string | null;
  note: string | null;
  favourite: boolean;
  words: number | null;
  rated_at: number;
  updated_at: number;
  deleted: boolean;
  synced_at?: string;
}

/* ── books ─────────────────────────────────────────────────────── */

export const bookToRow = (b: BookRecord, userId: string): BookRow => ({
  user_id: userId,
  id: b.id,
  title: b.meta.title ?? '',
  author: b.meta.author ?? '',
  meta: b.meta,
  spine: b.spine,
  toc: b.toc,
  total_words: b.totalWords,
  hue: b.hue,
  added_at: b.addedAt,
  finished_at: b.finishedAt ?? null,
  file_path: b.filePath ?? null,
  file_size: null,
  cover_path: b.coverPath ?? null,
  updated_at: b.updatedAt ?? b.addedAt,
  deleted: false,
});

export const rowToBook = (r: BookRow): BookRecord => ({
  id: r.id,
  meta: r.meta,
  spine: r.spine ?? [],
  toc: r.toc ?? [],
  totalWords: r.total_words,
  addedAt: r.added_at,
  hue: r.hue,
  ...(r.finished_at ? { finishedAt: r.finished_at } : {}),
  updatedAt: r.updated_at,
  ...(r.file_path ? { filePath: r.file_path } : {}),
  ...(r.cover_path ? { coverPath: r.cover_path } : {}),
});

/* ── progress ──────────────────────────────────────────────────── */

export const progressToRow = (p: ProgressRecord, userId: string): ProgressRow => ({
  user_id: userId,
  book_id: p.bookId,
  spine_index: p.spineIndex,
  word_index: p.wordIndex,
  percent: p.percent,
  updated_at: p.updatedAt,
});

export const rowToProgress = (r: ProgressRow): ProgressRecord => ({
  bookId: r.book_id,
  spineIndex: r.spine_index,
  wordIndex: r.word_index,
  percent: r.percent,
  updatedAt: r.updated_at,
});

/* ── sessions ──────────────────────────────────────────────────── */

export const sessionToRow = (s: Session, userId: string): SessionRow => ({
  user_id: userId,
  uid: s.uid as string,
  book_id: s.bookId,
  start_at: s.start,
  end_at: s.end,
  ms: Math.round(s.ms),
  words: Math.round(s.words),
  /* The column outlives the field. `pages` meant screenfuls for app reading
     and paper pages for reading elsewhere, which is two different things
     under one name, so nothing counts it any more — but the D1 column is
     `not null`, and dropping a column is the one schema change this file's
     idempotence cannot express. Zero, for ever. */
  pages: 0,
  paced_ms: Math.round(s.pacedMs),
  source: s.source ?? 'app',
});

export const rowToSession = (r: SessionRow): Session => ({
  uid: r.uid,
  bookId: r.book_id,
  start: r.start_at,
  end: r.end_at,
  ms: r.ms,
  words: r.words,
  pacedMs: r.paced_ms,
  source: r.source === 'device' ? 'device' : 'app',
});

/* ── device shelf ──────────────────────────────────────────────── */

export const deviceBookToRow = (b: DeviceBookRecord, userId: string): DeviceBookRow => ({
  user_id: userId,
  id: b.id,
  title: b.title,
  author: b.author,
  book_id: b.bookId ?? null,
  link_pinned: b.linkPinned ?? false,
  device: b.device ?? null,
  added_at: b.addedAt,
  finished_at: b.finishedAt ?? null,
  hue: b.hue,
  locus_spine: b.locus?.spineIndex ?? null,
  locus_word: b.locus?.wordIndex ?? null,
  locus_percent: b.locus?.percent ?? null,
  locus_at: b.locusAt ?? null,
  paper_pages: b.paperPages ?? null,
  paper_page: b.paperPage ?? null,
  isbn: b.isbn ?? null,
  updated_at: b.updatedAt,
  deleted: false,
});

export const rowToDeviceBook = (r: DeviceBookRow): DeviceBookRecord => ({
  id: r.id,
  title: r.title,
  author: r.author,
  ...(r.book_id ? { bookId: r.book_id } : {}),
  ...(r.link_pinned ? { linkPinned: true } : {}),
  ...(r.device ? { device: r.device } : {}),
  addedAt: r.added_at,
  ...(r.finished_at ? { finishedAt: r.finished_at } : {}),
  hue: r.hue,
  ...(r.locus_percent != null
    ? {
        locus: {
          spineIndex: r.locus_spine ?? 0,
          wordIndex: r.locus_word ?? 0,
          percent: r.locus_percent,
        },
        locusAt: r.locus_at ?? r.updated_at,
      }
    : r.locus_at != null
      ? { locusAt: r.locus_at } // a paper card's page, which has no locus
      : {}),
  ...(r.paper_pages != null ? { paperPages: r.paper_pages, paperPage: r.paper_page ?? 0 } : {}),
  ...(r.isbn ? { isbn: r.isbn } : {}),
  updatedAt: r.updated_at,
});

export const deviceSessionToRow = (
  s: DeviceSessionRecord,
  userId: string
): DeviceSessionRow => ({
  user_id: userId,
  uid: s.uid as string,
  device_book_id: s.deviceBookId,
  start_at: s.start,
  end_at: s.end,
  ms: Math.round(s.ms),
  from_spine: s.from?.spineIndex ?? null,
  from_word: s.from?.wordIndex ?? null,
  from_percent: s.from?.percent ?? null,
  to_spine: s.to?.spineIndex ?? null,
  to_word: s.to?.wordIndex ?? null,
  to_percent: s.to?.percent ?? null,
  words: Math.round(s.words),
  paper_from: s.paperFrom ?? null,
  paper_to: s.paperTo ?? null,
  mirror_uid: s.mirrorUid ?? null,
  note: s.note ?? null,
  updated_at: s.updatedAt,
  deleted: false,
});

export const rowToDeviceSession = (r: DeviceSessionRow): DeviceSessionRecord => ({
  uid: r.uid,
  deviceBookId: r.device_book_id,
  start: r.start_at,
  end: r.end_at,
  ms: r.ms,
  ...(r.from_percent != null
    ? { from: { spineIndex: r.from_spine ?? 0, wordIndex: r.from_word ?? 0, percent: r.from_percent } }
    : {}),
  ...(r.to_percent != null
    ? { to: { spineIndex: r.to_spine ?? 0, wordIndex: r.to_word ?? 0, percent: r.to_percent } }
    : {}),
  words: r.words,
  ...(r.paper_to != null ? { paperFrom: r.paper_from ?? 0, paperTo: r.paper_to } : {}),
  ...(r.mirror_uid ? { mirrorUid: r.mirror_uid } : {}),
  ...(r.note ? { note: r.note } : {}),
  updatedAt: r.updated_at,
});

/* ── ratings ───────────────────────────────────────────────────── */

export const ratingToRow = (r: RatingRecord, userId: string): RatingRow => ({
  user_id: userId,
  id: r.id,
  book_id: r.bookId ?? null,
  device_book_id: r.deviceBookId ?? null,
  title: r.title,
  author: r.author,
  overall: r.overall,
  axes: r.axes ?? {},
  mood: r.mood ?? null,
  note: r.note ?? null,
  favourite: r.favourite ?? false,
  words: r.words ?? null,
  rated_at: r.ratedAt,
  updated_at: r.updatedAt,
  deleted: false,
});

export const rowToRating = (r: RatingRow): RatingRecord => ({
  id: r.id,
  ...(r.book_id ? { bookId: r.book_id } : {}),
  ...(r.device_book_id ? { deviceBookId: r.device_book_id } : {}),
  title: r.title ?? '',
  author: r.author ?? '',
  overall: Number(r.overall ?? 0),
  axes: (r.axes ?? {}) as Partial<Record<AxisKey, number>>,
  ...(r.mood ? { mood: r.mood as MoodKey } : {}),
  ...(r.note ? { note: r.note } : {}),
  ...(r.favourite ? { favourite: true } : {}),
  ...(r.words ? { words: r.words } : {}),
  ratedAt: r.rated_at,
  updatedAt: r.updated_at,
});

/* ── bookmarks ─────────────────────────────────────────────────── */

export const bookmarkToRow = (m: BookmarkRecord, userId: string): BookmarkRow => ({
  user_id: userId,
  uid: m.uid as string,
  book_id: m.bookId,
  spine_index: m.spineIndex,
  word_index: m.wordIndex,
  excerpt: m.excerpt,
  created_at: m.createdAt,
  updated_at: m.updatedAt ?? m.createdAt,
  deleted: false,
});

export const rowToBookmark = (r: BookmarkRow): BookmarkRecord => ({
  uid: r.uid,
  bookId: r.book_id,
  spineIndex: r.spine_index,
  wordIndex: r.word_index,
  excerpt: r.excerpt,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
