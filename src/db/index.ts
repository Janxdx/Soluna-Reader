import Dexie, { type Table } from 'dexie';
import type { BookMeta, SpineEntry, TocEntry } from '../engine/types';
import type { Session } from '../engine/stats';
import type { RatingRecord } from '../engine/rating';
import type { PackedPassageIndex } from '../engine/passageStore';
import type { EditionData } from '../engine/edition';
import type { Locus } from '../engine/device';

export interface BookRecord {
  id: string;
  meta: BookMeta;
  spine: SpineEntry[];
  toc: TocEntry[];
  totalWords: number;
  addedAt: number;
  /** stable gradient seed for the fallback cover */
  hue: number;
  finishedAt?: number;
  /** last local edit, epoch ms — drives last-write-wins during sync */
  updatedAt?: number;
  /** storage object path once the EPUB has been uploaded */
  filePath?: string;
  coverPath?: string;
  /** true when the row came from the server but the file isn't downloaded yet */
  fileMissing?: boolean;
}

export interface FileRecord {
  bookId: string;
  data: ArrayBuffer;
  size: number;
}

/* Covers are held as raw bytes, never as a Blob.

   Storing a Blob in IndexedDB is legal on paper and unreliable in practice:
   the browser has to hand the blob's backing file to the object store, and
   when that backing is still owned by something else — a fetch response that
   hasn't fully settled, or a view into a buffer being written in the same
   transaction — Chromium aborts the whole write with

     UnknownError: Error preparing Blob/File data to be stored in object store

   which takes the enclosing sync transaction down with it. An ArrayBuffer is
   plain structured-clone data with no such handshake, so it always lands. */
export interface CoverRecord {
  bookId: string;
  data: ArrayBuffer;
  /** image mime type, needed to rebuild a displayable Blob */
  type: string;
  /** rows written by earlier builds, which stored a Blob directly */
  blob?: Blob;
}

/** A cover as something the DOM can show, whichever way the row was written. */
export const coverToBlob = (c: CoverRecord): Blob =>
  c.blob ?? new Blob([c.data], { type: c.type || 'image/jpeg' });

export interface ProgressRecord {
  bookId: string;
  spineIndex: number;
  wordIndex: number;
  /** 0–1, computed from words read across the whole spine */
  percent: number;
  updatedAt: number;
}

export interface BookmarkRecord {
  id?: number;
  /** stable cross-device identity; the numeric `id` is local to this browser */
  uid?: string;
  bookId: string;
  spineIndex: number;
  wordIndex: number;
  excerpt: string;
  createdAt: number;
  updatedAt?: number;
}

export interface SettingsRecord {
  key: string;
  value: unknown;
}

/* ── the device shelf ──────────────────────────────────────────────
   Books read on a physical e-ink reader. They have no EPUB here and no
   word positions of their own — only a page count, which is the single
   number that lets a session logged on the reader be translated into the
   percentage this app speaks in. */

export interface DeviceBookRecord {
  id: string;
  title: string;
  author: string;
  /** linked book in the library. Without one there is no text for a scan to
      match against, so an unlinked card measures time and nothing else. */
  bookId?: string;
  /** true once a link has been confirmed or deliberately broken by hand,
      so auto-matching never overrules a decision you already made */
  linkPinned?: boolean;
  /** e.g. "Kobo Libra", shown on the card */
  device?: string;
  addedAt: number;
  updatedAt: number;
  finishedAt?: number;
  /** stable gradient seed, same idea as BookRecord.hue */
  hue: number;

  /** Where you are — the only statement of position this shelf holds, and it
      comes from a scan. There is no page count, no start page and no current
      page any more: see the header of `engine/device.ts` for why proportions
      derived from hand-typed page numbers were abandoned. Absent until the
      first scan, which is an honest state and is shown as one. */
  locus?: Locus;
  /** when `locus` was last stated, epoch ms. Its own stamp rather than
      `updatedAt`, because renaming a card must not make its position look
      newer than a chapter you read in the app since. This is the whole of
      the merge rule between the two shelves: the later statement wins.

      On a paper card it dates `paperPage` instead, which is that card's
      position. Sync merges the position by this stamp and the rest of the
      card by `updatedAt`, so a device that only relabels a stale copy
      cannot wind back where you are (see `mergeCard` in sync/sync.ts). */
  locusAt?: number;

  /** A printed book's own page count, typed in when the card was added.
      Only ever used on a card with no library book behind it — paper read
      as paper, measured in its own pages and never translated into a
      position in the app's text. That translation is what the locus model
      above replaced, and it stays replaced: these numbers do not cross.

      0 means the count was removed on purpose; absent means this device
      has never been told, and sync fills it in from one that has. */
  paperPages?: number;
  /** the page you are on, out of `paperPages` */
  paperPage?: number;
  /** ISBN-13 of the copy, when it was added by ISBN. Synced so that every
      device can fetch the same cover and facts from the server's cache —
      the edition row itself never leaves the device that looked it up. */
  isbn?: string;
}

export interface DeviceSessionRecord {
  id?: number;
  /** stable across devices */
  uid?: string;
  deviceBookId: string;
  start: number;
  end: number;
  /** active time, pauses excluded */
  ms: number;
  /** Where the session began and ended. Both are scan matches (or, for the
      opening one, wherever the card already stood), and the distance between
      them is the only exact measurement of reading this app has ever had.
      Either may be absent: time on an unlinked book still counts. */
  from?: Locus;
  to?: Locus;
  /** Page numbers at either end, for a card counted in paper pages — see
      `DeviceBookRecord.paperPages`. Independent of `from`/`to`. */
  paperFrom?: number;
  paperTo?: number;
  /** words between the two, 0 when there is no book to measure against */
  words: number;
  /** uid of the mirrored library session, so an edit updates rather than duplicates */
  mirrorUid?: string;
  note?: string;
  updatedAt: number;
}

/* ── the passage index ─────────────────────────────────────────────
   Derived data: everything here can be rebuilt from the EPUB, which is why
   it never syncs and why it is safe to evict. It is cached only because
   building it costs about a second of CPU and a scan should feel instant
   the second time you use it on the same book. */

export interface PassageIndexRecord {
  bookId: string;
  /** `packIndex` output — typed arrays only, so IndexedDB stores it flat */
  packed: PackedPassageIndex;
  /** bytes, approximately — what the eviction policy sorts on */
  size: number;
  builtAt: number;
  /** last scan that used it, for LRU eviction */
  usedAt: number;
}

/* ── editions ──────────────────────────────────────────────────────
   What a book looks like in the world: publisher, page count, and the
   year. No cover image lives here any more — that is always the EPUB's
   own, read straight from `covers` below.

   Derived public data, so it sits beside `passages` rather than beside the
   reading tables — outside sync and outside tombstones. Not because it is
   cheap to rebuild (it costs a network round trip, unlike a passage index)
   but because rebuilding it is *free to the user*: the server caches every
   answer in `edition_cache` for good, so a second iPad asking for the same
   key gets it from D1 without any catalogue being troubled. Syncing rows
   would move the same bytes through more machinery for the same result.

   Keyed by `editionKey(title, author)`, not by book id, which is what lets
   one row serve the library shelf, the device shelf, and a rating whose
   book was deleted years ago. */

export interface EditionRecord {
  /** `editionKey(title, author)` from engine/edition.ts */
  key: string;
  /** Which build of the client wrote this row — see `EXTRACT_VERSION` in
      meta/editions.ts. A cached row is only as good as the code that made
      it, and the palette extractor has already shipped one bug that made
      every vivid cover come back with no colours at all. Because this
      table is a cache and nothing else, a row from an older extractor can
      simply be treated as absent and fetched again; the alternative is a
      fix that only helps books rated after it. */
  v?: number;
  data: EditionData;
  /** cover bytes, held raw for the reason spelled out on CoverRecord above */
  cover?: ArrayBuffer;
  coverType?: string;
  fetchedAt: number;
  /** last time a shelf asked for it, for LRU eviction */
  usedAt: number;
  /** approximate bytes, what the eviction policy sorts on */
  size: number;
}

/** A record deleted locally, kept until the deletion has reached the server. */
export interface TombstoneRecord {
  /** `${table}:${uid}` */
  key: string;
  table: 'books' | 'bookmarks' | 'device_books' | 'device_sessions' | 'ratings';
  uid: string;
  at: number;
}

export const newUid = (): string =>
  crypto.randomUUID?.() ?? `u${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;

class SolunaDB extends Dexie {
  books!: Table<BookRecord, string>;
  files!: Table<FileRecord, string>;
  covers!: Table<CoverRecord, string>;
  progress!: Table<ProgressRecord, string>;
  sessions!: Table<Session, number>;
  bookmarks!: Table<BookmarkRecord, number>;
  settings!: Table<SettingsRecord, string>;
  tombstones!: Table<TombstoneRecord, string>;
  deviceBooks!: Table<DeviceBookRecord, string>;
  deviceSessions!: Table<DeviceSessionRecord, number>;
  ratings!: Table<RatingRecord, string>;
  passages!: Table<PassageIndexRecord, string>;
  editions!: Table<EditionRecord, string>;

  constructor() {
    super('soluna');
    this.version(1).stores({
      books: 'id, addedAt, finishedAt',
      files: 'bookId',
      covers: 'bookId',
      progress: 'bookId, updatedAt',
      sessions: '++id, bookId, start',
      bookmarks: '++id, bookId, createdAt',
      settings: 'key',
    });

    /* v2 adds what sync needs: a stable uid on the two auto-increment tables
       (an auto-increment number means different things on different devices),
       change stamps, and tombstones so a delete propagates instead of the
       row simply reappearing on the next pull. */
    this.version(2)
      .stores({
        books: 'id, addedAt, finishedAt, updatedAt',
        files: 'bookId',
        covers: 'bookId',
        progress: 'bookId, updatedAt',
        sessions: '++id, bookId, start, &uid',
        bookmarks: '++id, bookId, createdAt, &uid, updatedAt',
        settings: 'key',
        tombstones: 'key, at',
      })
      .upgrade(async (tx) => {
        await tx
          .table('books')
          .toCollection()
          .modify((b: BookRecord) => {
            b.updatedAt ??= b.addedAt || Date.now();
          });
        await tx
          .table('sessions')
          .toCollection()
          .modify((s: Session) => {
            s.uid ??= newUid();
          });
        await tx
          .table('bookmarks')
          .toCollection()
          .modify((m: BookmarkRecord) => {
            m.uid ??= newUid();
            m.updatedAt ??= m.createdAt;
          });
      });

    /* v3 adds the device shelf. No existing table changes shape, so there is
       no upgrade body — Dexie creates the two new stores and leaves the rest. */
    this.version(3).stores({
      books: 'id, addedAt, finishedAt, updatedAt',
      files: 'bookId',
      covers: 'bookId',
      progress: 'bookId, updatedAt',
      sessions: '++id, bookId, start, &uid',
      bookmarks: '++id, bookId, createdAt, &uid, updatedAt',
      settings: 'key',
      tombstones: 'key, at',
      deviceBooks: 'id, addedAt, updatedAt, bookId',
      deviceSessions: '++id, deviceBookId, start, &uid, updatedAt',
    });

    /* v4 adds ratings. The primary key is client-generated rather than
       auto-incremented, like books and device books, because a rating has
       to be the same row on every device — and unlike bookmarks it does not
       need a separate uid, since it never had a local numeric identity to
       be stuck with. `bookId` and `deviceBookId` are indexed so the two
       shelves can ask "is this one rated?" without a table scan per cover. */
    this.version(4).stores({
      books: 'id, addedAt, finishedAt, updatedAt',
      files: 'bookId',
      covers: 'bookId',
      progress: 'bookId, updatedAt',
      sessions: '++id, bookId, start, &uid',
      bookmarks: '++id, bookId, createdAt, &uid, updatedAt',
      settings: 'key',
      tombstones: 'key, at',
      deviceBooks: 'id, addedAt, updatedAt, bookId',
      deviceSessions: '++id, deviceBookId, start, &uid, updatedAt',
      ratings: 'id, bookId, deviceBookId, ratedAt, overall, updatedAt',
    });

    /* v5 adds the passage index cache. Nothing else changes shape. It is the
       first table in this database that holds no user data at all — only a
       restatement of the EPUB — so it is deliberately outside sync and
       outside the tombstone machinery: dropping a row loses nothing but a
       second of CPU. */
    this.version(5).stores({
      books: 'id, addedAt, finishedAt, updatedAt',
      files: 'bookId',
      covers: 'bookId',
      progress: 'bookId, updatedAt',
      sessions: '++id, bookId, start, &uid',
      bookmarks: '++id, bookId, createdAt, &uid, updatedAt',
      settings: 'key',
      tombstones: 'key, at',
      deviceBooks: 'id, addedAt, updatedAt, bookId',
      deviceSessions: '++id, deviceBookId, start, &uid, updatedAt',
      ratings: 'id, bookId, deviceBookId, ratedAt, overall, updatedAt',
      passages: 'bookId, usedAt',
    });

    /* v6 adds the edition cache — publishers, page counts and (at the
       time) covers, keyed by title-and-author rather than by book id.
       Second table in this database holding no user data, and outside
       sync for the same reason as `passages`: see the note on
       EditionRecord. Nothing else changes shape, so there is no upgrade
       body. Covers stopped being fetched or stored here from
       EXTRACT_VERSION 4 on; see meta/editions.ts. */
    this.version(6).stores({
      books: 'id, addedAt, finishedAt, updatedAt',
      files: 'bookId',
      covers: 'bookId',
      progress: 'bookId, updatedAt',
      sessions: '++id, bookId, start, &uid',
      bookmarks: '++id, bookId, createdAt, &uid, updatedAt',
      settings: 'key',
      tombstones: 'key, at',
      deviceBooks: 'id, addedAt, updatedAt, bookId',
      deviceSessions: '++id, deviceBookId, start, &uid, updatedAt',
      ratings: 'id, bookId, deviceBookId, ratedAt, overall, updatedAt',
      passages: 'bookId, usedAt',
      editions: 'key, usedAt, fetchedAt',
    });

    /* v7 takes the page numbers out of the reader shelf.

       Position used to be `currentPage` out of `pages`, with `startPage` to
       discount the front matter, and everything downstream was a proportion
       of three numbers typed in by hand. It is a scan match now — see the
       header of `engine/device.ts` for why — so a card holds a `locus` and
       the stamp it was taken at, and a session holds the two loci it ran
       between plus the words that lie between them.

       The old numbers are converted once rather than discarded. A page
       count you entered was your best guess at the shape of the book, and
       the proportion it implies is a fair place to stand until the next
       scan replaces it with a real one: `locusAt` is backdated to the row's
       own `updatedAt`, so anything the app has done since correctly counts
       as the later statement. Sessions keep their time and their word
       count, which were already the two things worth keeping; their page
       span is dropped, because a span of pages whose length nobody trusts
       is exactly what this is a migration away from. */
    this.version(7)
      .stores({
        books: 'id, addedAt, finishedAt, updatedAt',
        files: 'bookId',
        covers: 'bookId',
        progress: 'bookId, updatedAt',
        sessions: '++id, bookId, start, &uid',
        bookmarks: '++id, bookId, createdAt, &uid, updatedAt',
        settings: 'key',
        tombstones: 'key, at',
        deviceBooks: 'id, addedAt, updatedAt, bookId',
        deviceSessions: '++id, deviceBookId, start, &uid, updatedAt',
        ratings: 'id, bookId, deviceBookId, ratedAt, overall, updatedAt',
        passages: 'bookId, usedAt',
        editions: 'key, usedAt, fetchedAt',
      })
      .upgrade(async (tx) => {
        await tx
          .table('deviceBooks')
          .toCollection()
          .modify((b: Record<string, unknown>) => {
            const exact = b.currentLocus as Locus | undefined;
            const percent = exact?.percent ?? pageFraction(b);

            if (percent != null) {
              b.locus = exact ?? { spineIndex: 0, wordIndex: 0, percent };
              b.locusAt = (b.updatedAt as number) ?? (b.addedAt as number) ?? 0;
            }
            delete b.pages;
            delete b.startPage;
            delete b.currentPage;
            delete b.currentLocus;
          });

        await tx
          .table('deviceSessions')
          .toCollection()
          .modify((s: Record<string, unknown>) => {
            const spineIndex = s.toSpineIndex as number | undefined;
            const wordIndex = s.toWordIndex as number | undefined;
            const percent = s.toPercent as number | undefined;
            if (percent != null) {
              s.to = { spineIndex: spineIndex ?? 0, wordIndex: wordIndex ?? 0, percent };
            }
            delete s.fromPage;
            delete s.toPage;
            delete s.pages;
            delete s.toSpineIndex;
            delete s.toWordIndex;
            delete s.toPercent;
          });
      });
  }
}

/**
 * The fraction of a book an old page-based card had reached, or null when
 * its numbers never said anything — a card added and never read from.
 *
 * A local copy of arithmetic that no longer exists anywhere else, which is
 * as it should be: a migration is the one place the old shape is still real,
 * and importing it from `engine/device.ts` would mean keeping it alive there
 * for the sake of code that runs once per device, for ever.
 */
function pageFraction(b: Record<string, unknown>): number | null {
  const pages = Number(b.pages);
  const startPage = Number(b.startPage);
  const currentPage = Number(b.currentPage);
  if (!Number.isFinite(pages) || pages < 1) return null;
  if (!Number.isFinite(currentPage) || currentPage <= 0) return null;

  const start = Number.isFinite(startPage) ? Math.max(1, startPage) : 1;
  const body = Math.max(1, pages - start + 1);
  const p = (currentPage - start + 1) / body;
  return p <= 0 ? null : p > 1 ? 1 : p;
}

export const db = new SolunaDB();

/** Ask Safari not to evict the library. Only granted for installed PWAs. */
export async function requestPersistence(): Promise<boolean> {
  if (!navigator.storage?.persist) return false;
  if (await navigator.storage.persisted?.()) return true;
  try {
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function estimateUsage(): Promise<{ used: number; quota: number }> {
  const e = await navigator.storage?.estimate?.();
  return { used: e?.usage ?? 0, quota: e?.quota ?? 0 };
}

export async function deleteBook(bookId: string): Promise<void> {
  await db.transaction(
    'rw',
    [
      db.books,
      db.files,
      db.covers,
      db.progress,
      db.bookmarks,
      db.ratings,
      db.tombstones,
      db.passages,
    ],
    async () => {
      /* The rating stays. It carries its own title and author precisely so
         that removing a 4 MB EPUB to free space does not also remove what
         you thought of it — but the pointer has to go, or the shelf would
         keep asking for a cover that isn't there. */
      await db.ratings
        .where('bookId')
        .equals(bookId)
        .modify((r) => {
          delete r.bookId;
          r.updatedAt = Date.now();
        });

      const marks = await db.bookmarks.where('bookId').equals(bookId).toArray();
      const now = Date.now();

      await db.books.delete(bookId);
      await db.files.delete(bookId);
      await db.covers.delete(bookId);
      await db.progress.delete(bookId);
      await db.passages.delete(bookId);
      await db.bookmarks.where('bookId').equals(bookId).delete();

      // remember the deletion so the next sync removes it server-side too,
      // instead of the book coming straight back on the following pull
      await db.tombstones.bulkPut([
        { key: `books:${bookId}`, table: 'books', uid: bookId, at: now },
        ...marks
          .filter((m) => m.uid)
          .map((m) => ({
            key: `bookmarks:${m.uid}`,
            table: 'bookmarks' as const,
            uid: m.uid as string,
            at: now,
          })),
      ]);
    }
  );
  // sessions are deliberately kept: deleting a book shouldn't rewrite history
}

/** Remove a tracked reader book and every session logged against it.
    Unlike the library, history goes with it: these sessions exist only as
    something you typed in, so keeping orphans would be keeping guesses. */
export async function deleteDeviceBook(id: string): Promise<void> {
  await db.transaction(
    'rw',
    [db.deviceBooks, db.deviceSessions, db.sessions, db.ratings, db.tombstones],
    async () => {
      const logged = await db.deviceSessions.where('deviceBookId').equals(id).toArray();
      const now = Date.now();

      // as with the library: the verdict outlives the book it was about
      await db.ratings
        .where('deviceBookId')
        .equals(id)
        .modify((r) => {
          delete r.deviceBookId;
          r.updatedAt = now;
        });

      // the mirrored library sessions go too, or the stats would double-count
      // reading that no longer has a book behind it
      const mirrors = logged.map((s) => s.mirrorUid).filter(Boolean) as string[];
      for (const uid of mirrors) {
        const mirror = await db.sessions.where('uid').equals(uid).first();
        if (mirror?.id != null) await db.sessions.delete(mirror.id);
      }

      await db.deviceBooks.delete(id);
      await db.deviceSessions.where('deviceBookId').equals(id).delete();

      await db.tombstones.bulkPut([
        { key: `device_books:${id}`, table: 'device_books', uid: id, at: now },
        ...logged
          .filter((s) => s.uid)
          .map((s) => ({
            key: `device_sessions:${s.uid}`,
            table: 'device_sessions' as const,
            uid: s.uid as string,
            at: now,
          })),
      ]);
    }
  );
}

/** Remove a rating, leaving a tombstone so the deletion reaches the server. */
export async function deleteRating(id: string): Promise<void> {
  await db.transaction('rw', [db.ratings, db.tombstones], async () => {
    await db.ratings.delete(id);
    await db.tombstones.put({
      key: `ratings:${id}`,
      table: 'ratings',
      uid: id,
      at: Date.now(),
    });
  });
}

/** Free the local EPUB but keep the book in the library (it lives in the cloud). */
export async function evictFile(bookId: string): Promise<void> {
  await db.transaction('rw', [db.files, db.books, db.passages], async () => {
    await db.files.delete(bookId);
    await db.books.update(bookId, { fileMissing: true });
    // the index is a restatement of a file that is no longer here
    await db.passages.delete(bookId);
  });
}

/** Total bytes held by cached passage indexes, above which the least
    recently used are dropped. Three or four novels' worth — enough that
    the books you actually scan stay warm, small enough that the cache
    never becomes the reason you run out of space. */
export const PASSAGE_CACHE_BUDGET = 24 * 1024 * 1024;

/** Drop least-recently-used indexes until the cache fits its budget.
    Called after a build, never on a read path. */
export async function trimPassageCache(
  budget = PASSAGE_CACHE_BUDGET
): Promise<void> {
  const rows = await db.passages.orderBy('usedAt').toArray(); // oldest first
  let total = rows.reduce((a, r) => a + r.size, 0);
  for (const row of rows) {
    if (total <= budget) break;
    await db.passages.delete(row.bookId);
    total -= row.size;
  }
}

/** Bytes held by cached editions. A cover is 60–200 kB and a shelf is a few
    hundred books at the outside, so this is generous by design: the shelf
    is the screen these are for, and evicting one means it draws a grey
    rectangle where a book used to be. */
export const EDITION_CACHE_BUDGET = 48 * 1024 * 1024;

/** Drop least-recently-used editions until the cache fits its budget. */
export async function trimEditionCache(
  budget = EDITION_CACHE_BUDGET
): Promise<void> {
  const rows = await db.editions.orderBy('usedAt').toArray(); // oldest first
  let total = rows.reduce((a, r) => a + r.size, 0);
  for (const row of rows) {
    if (total <= budget) break;
    await db.editions.delete(row.key);
    total -= row.size;
  }
}
