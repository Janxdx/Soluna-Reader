/* The reader shelf: books read on a physical e-reader, the timer you run
   while reading them, and the machinery that folds that reading back into
   the library.

   Three rules govern the folding, and they are the whole design:

     1. A reader session becomes a library session, so every statistic in
        the app counts the reading you did away from it. One mirrored row
        per logged session, keyed by uid, so editing never duplicates.
     2. Position comes from a scan and from nothing else. Where the two
        shelves disagree, the later statement wins — not the further one.
     3. Linking is by exact normalised title, done silently, and pinned the
        moment you touch it by hand — automatic behaviour should never
        overrule a decision you made deliberately.

   Rule 2 used to read "progress only moves forward", which was a defence
   against a position nobody could trust: derived from a hand-typed page
   count, it was as likely to be wrong as right, so the safest thing to do
   with it was to let it move only in the direction that could not lose
   reading you had done. A scan needs no such defence. It is a deliberate
   act — you point the camera at the page in front of you — and it is exact,
   so the honest rule is the simple one: whoever spoke last is right. Which
   also means turning back to re-read a chapter finally does what it says,
   instead of being quietly refused as a rewind. */

import { create } from 'zustand';
import {
  db,
  deleteDeviceBook,
  newUid,
  type DeviceBookRecord,
  type DeviceSessionRecord,
} from '../db';
import {
  clampPage,
  countsPages,
  findMatch,
  percentToLocus,
  validPages,
  wordsBetween,
  type Locus,
} from '../engine/device';
import type { Session } from '../engine/stats';
import { useLibrary } from './library';
import { sessionEnded } from '../sync/signal';

const changed = (): void => {
  dispatchEvent(new CustomEvent('soluna:changed'));
};

const TIMER_KEY = 'device.timer';

/** A running timer, kept in the database rather than in memory so that
    closing the app — or Safari discarding the tab, which it will — does not
    lose a session you are in the middle of. Elapsed time is derived from
    wall-clock stamps, never from a counter we increment. */
export interface TimerState {
  deviceBookId: string;
  /** when the timer was first started */
  startedAt: number;
  /** active ms banked before the current run */
  accumulatedMs: number;
  /** when the current run began; null while paused */
  runningSince: number | null;
  /** where the book stood when the timer started, if it stood anywhere */
  from?: Locus;
  /** the page it stood on, for a card counted in paper pages */
  paperFrom?: number;
}

export const elapsedOf = (t: TimerState | null, now = Date.now()): number =>
  !t ? 0 : t.accumulatedMs + (t.runningSince ? now - t.runningSince : 0);

const uid = (): string => newUid();

interface DeviceState {
  books: DeviceBookRecord[];
  sessions: DeviceSessionRecord[];
  timer: TimerState | null;
  loaded: boolean;
  /** what the last finished session did to the library, for the receipt */
  lastSync: { title: string; from: number; to: number; moved: boolean } | null;

  load(): Promise<void>;
  addBook(
    input: Pick<DeviceBookRecord, 'title' | 'author'> & Partial<DeviceBookRecord>
  ): Promise<string>;
  updateBook(id: string, patch: Partial<DeviceBookRecord>): Promise<void>;
  removeBook(id: string): Promise<void>;
  /** link by hand — pins the choice against future auto-matching */
  link(id: string, bookId: string | null): Promise<void>;
  /** run the matcher over every unpinned, unlinked book */
  autoLink(): Promise<number>;
  /** redo the whole library↔shelf reconciliation by hand */
  reconcile(): Promise<{ linked: number; moved: number }>;

  /** say where you are, from a scan. The one way a position is ever set. */
  setPosition(id: string, locus: Locus): Promise<void>;
  /** say which page you are on — only for a card counted in paper pages,
      and only ever on that card: see `countsPages` in engine/device.ts */
  setPage(id: string, page: number): Promise<void>;

  start(deviceBookId: string): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  discard(): Promise<void>;
  /** `to` is the scan that ended the session; without one the session is
      time only, which is a real and common thing for it to be */
  finish(to?: Locus, note?: string, paperTo?: number): Promise<void>;

  /** backfill a session you forgot to time */
  logManual(input: {
    deviceBookId: string;
    start: number;
    ms: number;
    from?: Locus;
    to?: Locus;
    paperFrom?: number;
    paperTo?: number;
    note?: string;
  }): Promise<void>;
  removeSession(id: number): Promise<void>;
  clearReceipt(): void;

  /** push the library's own reading position into any linked reader card.
      Called from the library store as you read in the app; later statement
      wins, same rule as the push in the other direction. */
  pullFromLibrary(bookId: string, locus: Locus, at: number): Promise<void>;
}

export const useDevice = create<DeviceState>((set, get) => ({
  books: [],
  sessions: [],
  timer: null,
  loaded: false,
  lastSync: null,

  async load() {
    const [books, sessions, timerRow] = await Promise.all([
      db.deviceBooks.orderBy('addedAt').reverse().toArray(),
      db.deviceSessions.toArray(),
      db.settings.get(TIMER_KEY),
    ]);
    set({
      books,
      sessions: sessions.sort((a, b) => b.start - a.start),
      timer: (timerRow?.value as TimerState) ?? null,
      loaded: true,
    });
  },

  async addBook(input) {
    const now = Date.now();
    const id = uid();
    const record: DeviceBookRecord = {
      id,
      title: input.title.trim(),
      author: (input.author ?? '').trim(),
      device: input.device?.trim() || undefined,
      addedAt: now,
      updatedAt: now,
      hue: Math.floor(Math.random() * 360),
      ...(input.isbn ? { isbn: input.isbn } : {}),
    };

    if (!input.bookId && validPages(input.paperPages)) {
      /* Counted in its own pages, so it is not looked for in the library:
         a paperback you have chosen to track by page number is not the
         EPUB of the same title, and linking it would silently swap the
         pages you asked for for a scan you did not. */
      record.paperPages = input.paperPages;
      record.paperPage = clampPage(input.paperPage ?? 0, input.paperPages);
    } else if (input.bookId) {
      record.bookId = input.bookId;
      if (input.linkPinned) record.linkPinned = true;
    } else {
      // link on the way in, so the first scan already knows what to search
      const match = findMatch(record, libraryCandidates());
      if (match) record.bookId = match;
    }

    await db.deviceBooks.put(record);

    /* You do not add a card for a book you have never opened — the usual
       reason is that you have been reading it in the app and are carrying on
       with it on paper. So it starts where the app left off, and the first
       scan replaces that with something measured. */
    if (record.bookId) {
      await adoptPosition(record);
      await recomputeBook(id);
    }
    await get().load();
    await useLibrary.getState().load();
    changed();
    return id;
  },

  async updateBook(id, patch) {
    const prev = await db.deviceBooks.get(id);
    if (!prev) return;

    await db.deviceBooks.update(id, { ...patch, updatedAt: Date.now() });

    /* Only a link or a position can change what the library should think.
       Everything else on a card — its title, which device it lives on — is
       a label, and relabelling something is not news about where you are. */
    if (patch.bookId !== undefined || patch.locus !== undefined) {
      await recomputeBook(id);
      await useLibrary.getState().load();
    }
    await get().load();
    changed();
  },

  async setPosition(id, locus) {
    await db.deviceBooks.update(id, {
      locus,
      locusAt: Date.now(),
      updatedAt: Date.now(),
      ...(locus.percent >= FINISHED ? { finishedAt: Date.now() } : {}),
    });
    await recomputeBook(id);
    await get().load();
    await useLibrary.getState().load();
    changed();
  },

  async setPage(id, page) {
    const book = await db.deviceBooks.get(id);
    if (!book || !countsPages(book)) return;
    const pages = book.paperPages as number;
    const paperPage = clampPage(page, pages);
    await db.deviceBooks.update(id, {
      paperPage,
      // the page is this card's position, and is stamped like one
      locusAt: Date.now(),
      updatedAt: Date.now(),
      ...(paperPage >= pages ? { finishedAt: Date.now() } : {}),
    });
    await get().load();
    changed();
  },

  async removeBook(id) {
    await deleteDeviceBook(id);
    if (get().timer?.deviceBookId === id) await writeTimer(null);
    await get().load();
    await useLibrary.getState().load();
    changed();
  },

  async link(id, bookId) {
    const before = await db.deviceBooks.get(id);
    await db.deviceBooks.update(id, {
      bookId: bookId ?? undefined,
      linkPinned: true,
      updatedAt: Date.now(),
      /* a paper card's stamp dates its page, which a linked card ignores;
         left in place it would make the app's own position look older */
      ...(before && !before.locus ? { locusAt: undefined } : {}),
    });
    const linked = await db.deviceBooks.get(id);
    if (linked) await adoptPosition(linked);
    await recomputeBook(id);
    await get().load();
    await useLibrary.getState().load();
    changed();
  },

  async autoLink() {
    const candidates = libraryCandidates();
    const books = await db.deviceBooks.toArray();
    let linked = 0;
    for (const b of books) {
      if (b.bookId || b.linkPinned || countsPages(b)) continue;
      const match = findMatch(b, candidates);
      if (!match) continue;
      await db.deviceBooks.update(b.id, { bookId: match, updatedAt: Date.now() });
      await adoptPosition({ ...b, bookId: match });
      await recomputeBook(b.id);
      linked++;
    }
    if (linked) {
      await get().load();
      await useLibrary.getState().load();
      changed();
    }
    return linked;
  },

  /**
   * Everything the automatic reconciliation does, on demand.
   *
   * The two shelves keep each other up to date at the moments where it is
   * obvious they should: a scan is taken, a session is logged, a chapter is
   * read in the app. That covers the cases anyone thought of. It does not
   * cover a book imported on one device and a card added on another, or a
   * sync that landed while a sheet was open — and when it doesn't, there is
   * otherwise nothing to press.
   *
   * Safe to run at any time and safe to run twice: every step it takes is
   * one the app would have taken itself.
   */
  async reconcile() {
    const linked = await get().autoLink();

    let moved = 0;
    for (const book of await db.deviceBooks.toArray()) {
      if (!book.bookId) continue;
      if (await adoptPosition(book)) moved++;
      const receipt = await recomputeBook(book.id);
      if (receipt?.moved) moved++;
    }

    await get().load();
    await useLibrary.getState().load();
    changed();
    return { linked, moved };
  },

  /* ── timer ───────────────────────────────────────────────────── */

  async start(deviceBookId) {
    const book = get().books.find((b) => b.id === deviceBookId);
    const now = Date.now();
    const timer: TimerState = {
      deviceBookId,
      startedAt: now,
      accumulatedMs: 0,
      runningSince: now,
      /* Where the book stands *now*, captured rather than looked up at the
         end: a session measures the distance you covered during it, and if
         another device moves the card while you are reading, the distance
         is still the one you actually read. */
      from: book?.locus,
      ...(book && countsPages(book) ? { paperFrom: book.paperPage ?? 0 } : {}),
    };
    await writeTimer(timer);
    set({ timer, lastSync: null });
  },

  async pause() {
    const t = get().timer;
    if (!t?.runningSince) return;
    const paused: TimerState = { ...t, accumulatedMs: elapsedOf(t), runningSince: null };
    await writeTimer(paused);
    set({ timer: paused });
  },

  async resume() {
    const t = get().timer;
    if (!t || t.runningSince) return;
    const running: TimerState = { ...t, runningSince: Date.now() };
    await writeTimer(running);
    set({ timer: running });
  },

  async discard() {
    await writeTimer(null);
    set({ timer: null });
  },

  async finish(to, note, paperTo) {
    const t = get().timer;
    if (!t) return;
    const ms = elapsedOf(t);
    await writeTimer(null);
    set({ timer: null });
    await get().logManual({
      deviceBookId: t.deviceBookId,
      start: t.startedAt,
      ms,
      from: t.from,
      to,
      ...(paperTo != null ? { paperFrom: t.paperFrom ?? 0, paperTo } : {}),
      note,
    });
  },

  /* ── recording ───────────────────────────────────────────────── */

  async logManual({ deviceBookId, start, ms, from, to, paperFrom, paperTo, note }) {
    const book = await db.deviceBooks.get(deviceBookId);
    if (!book) return;

    const paged = countsPages(book) && paperTo != null;
    const pages = book.paperPages ?? 0;

    const record: DeviceSessionRecord = {
      uid: uid(),
      deviceBookId,
      start,
      end: start + Math.max(0, ms),
      ms: Math.max(0, Math.round(ms)),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(paged
        ? {
            paperFrom: clampPage(paperFrom ?? book.paperPage ?? 0, pages),
            paperTo: clampPage(paperTo, pages),
          }
        : {}),
      words: 0, // filled by the reconciler, which knows the linked book
      note: note?.trim() || undefined,
      updatedAt: Date.now(),
    };
    await db.deviceSessions.add(record);

    /* The scan that ended the session is a statement of where you are, and
       is treated like any other: latest wins.

       Latest by *when the reading happened*, not by when you typed it in.
       A session backfilled this evening for last Tuesday says where you were
       last Tuesday, and must not displace a scan you took this morning —
       which it would if the stamp were `Date.now()`. Clamped so that a
       mistyped date in the future cannot win for ever. */
    const statedAt = Math.min(record.end, Date.now());
    if (to && (book.locusAt ?? 0) <= statedAt) {
      await db.deviceBooks.update(deviceBookId, {
        locus: to,
        locusAt: statedAt,
        updatedAt: record.updatedAt,
        ...(to.percent >= FINISHED ? { finishedAt: Date.now() } : {}),
      });
    }

    /* The page a session ended on is where you are — unless a session
       that ended later already said otherwise. Backfilling last Tuesday
       must not wind the bookmark back from where you are tonight. */
    if (paged && record.paperTo != null && (book.locusAt ?? 0) <= statedAt) {
      const later = await db.deviceSessions
        .where('deviceBookId')
        .equals(deviceBookId)
        .filter((s) => s.uid !== record.uid && s.paperTo != null && s.end > record.end)
        .count();
      if (!later) {
        await db.deviceBooks.update(deviceBookId, {
          paperPage: record.paperTo,
          locusAt: statedAt,
          updatedAt: Date.now(),
          ...(record.paperTo >= pages ? { finishedAt: Date.now() } : {}),
        });
      }
    }

    const receipt = await recomputeBook(deviceBookId);
    await get().load();
    await useLibrary.getState().load();
    set({
      lastSync: receipt && {
        title: book.title,
        from: receipt.before,
        to: receipt.after,
        moved: receipt.moved,
      },
    });
    changed();
    sessionEnded();
  },

  async pullFromLibrary(bookId, locus, at) {
    const linked = await db.deviceBooks.where('bookId').equals(bookId).toArray();
    if (!linked.length) return;

    let moved = false;
    for (const book of linked) moved = (await carryOver(book, locus, at)) || moved;
    if (moved) {
      await get().load();
      changed();
    }
  },

  async removeSession(id) {
    const row = await db.deviceSessions.get(id);
    if (!row) return;
    if (row.mirrorUid) {
      const mirror = await db.sessions.where('uid').equals(row.mirrorUid).first();
      if (mirror?.id != null) await db.sessions.delete(mirror.id);
    }
    await db.deviceSessions.delete(id);
    if (row.uid) {
      await db.tombstones.put({
        key: `device_sessions:${row.uid}`,
        table: 'device_sessions',
        uid: row.uid,
        at: Date.now(),
      });
    }
    await recomputeBook(row.deviceBookId);
    await get().load();
    await useLibrary.getState().load();
    changed();
  },

  clearReceipt() {
    set({ lastSync: null });
  },
}));

/* ── helpers ───────────────────────────────────────────────────── */

/** Close enough to the end to call it finished. A scan lands on a word, and
    the last few hundred words of a novel are acknowledgements as often as
    they are the last paragraph. */
const FINISHED = 0.985;

async function writeTimer(t: TimerState | null): Promise<void> {
  if (t) await db.settings.put({ key: TIMER_KEY, value: t });
  else await db.settings.delete(TIMER_KEY);
}

const libraryCandidates = () =>
  useLibrary.getState().books.map((b) => ({
    id: b.id,
    title: b.meta.title ?? '',
    author: b.meta.author ?? '',
  }));

/**
 * Put a library position onto a card, if it is the later of the two.
 *
 * The mirror of `recomputeBook`'s push in the other direction, and the same
 * rule: both shelves may speak, and the one that spoke last is believed.
 */
async function carryOver(book: DeviceBookRecord, locus: Locus, at: number): Promise<boolean> {
  if (at <= (book.locusAt ?? 0)) return false;
  if (book.locus && Math.abs(book.locus.percent - locus.percent) < 0.0005) return false;
  await db.deviceBooks.update(book.id, {
    locus,
    locusAt: at,
    updatedAt: Date.now(),
    ...(locus.percent >= FINISHED ? { finishedAt: Date.now() } : {}),
  });
  return true;
}

/** Start a newly linked card wherever the app had already got to. */
async function adoptPosition(book: DeviceBookRecord): Promise<boolean> {
  if (!book.bookId) return false;
  const p = await db.progress.get(book.bookId);
  if (!p) return false;
  return carryOver(
    book,
    { spineIndex: p.spineIndex, wordIndex: p.wordIndex, percent: p.percent },
    p.updatedAt
  );
}

export interface Receipt {
  /** library percent before this reconciliation */
  before: number;
  after: number;
  /** false when the library already knew, and kept its place */
  moved: boolean;
}

/**
 * Rebuild everything derived from one reader card: the word value of each
 * session, its mirror in the library's history, and the reading position.
 *
 * Written as a full recompute rather than an incremental update because the
 * inputs are editable — links get changed, sessions get deleted — and a
 * derivation you can re-run from scratch can never drift out of step with
 * what it was derived from.
 */
export async function recomputeBook(deviceBookId: string): Promise<Receipt | null> {
  const book = await db.deviceBooks.get(deviceBookId);
  if (!book) return null;

  const sessions = await db.deviceSessions.where('deviceBookId').equals(deviceBookId).toArray();
  const linked = book.bookId ? await db.books.get(book.bookId) : undefined;
  const totalWords = linked?.totalWords ?? 0;

  /* 1 ─ word value of each session, and its mirror in library history.

     Measured, not estimated. The distance between two scans is a count of
     real words, where the old page arithmetic could only ever multiply a
     guessed page span by a guessed words-per-page. A session with no scan at
     either end is worth no words at all, and that is the honest answer
     rather than a gap to fill in: the time still counts everywhere time is
     counted. */
  for (const s of sessions) {
    const words = wordsBetween(totalWords, s.from, s.to);
    const mirror: Session = {
      uid: s.mirrorUid ?? s.uid ?? newUid(),
      bookId: book.bookId ?? '',
      start: s.start,
      end: s.end,
      ms: s.ms,
      words,
      pacedMs: 0,
      source: 'device',
    };

    if (s.words !== words || !s.mirrorUid) {
      await db.deviceSessions.update(s.id as number, {
        words,
        mirrorUid: mirror.uid,
        updatedAt: Date.now(),
      });
    }

    const existing = await db.sessions.where('uid').equals(mirror.uid as string).first();
    if (!book.bookId) {
      /* unlinked: the session is real reading and belongs in your totals,
         but it has no book to attach to. Keep it under a stable synthetic
         id so time and streaks still count. */
      mirror.bookId = `device:${book.id}`;
    }
    if (existing?.id != null) await db.sessions.update(existing.id, mirror);
    else await db.sessions.add(mirror);
  }

  /* 2 ─ position */
  if (!book.bookId || !linked || !book.locus) return null;

  const current = await db.progress.get(book.bookId);
  const before = current?.percent ?? 0;

  /* Whoever spoke last. `locusAt` is the moment the scan was taken (or the
     moment a library position was carried over), `progress.updatedAt` the
     moment the app last moved — so this compares two statements about where
     you are, not two claims about how far. Equal stamps leave the library
     alone: the app is where the reading happens, and a tie is not news. */
  if (current && current.updatedAt >= (book.locusAt ?? 0)) {
    return { before, after: before, moved: false };
  }
  if (Math.abs(book.locus.percent - before) <= 0.0005) {
    return { before, after: before, moved: false };
  }

  /* The scan's own chapter and word when it has them, which it does whenever
     it came from `locatePassage`; a position carried over from a migrated
     page count knows only its fraction, so place it in the spine. */
  const locus =
    book.locus.spineIndex > 0 || book.locus.wordIndex > 0
      ? book.locus
      : percentToLocus(linked.spine, book.locus.percent);

  await db.progress.put({
    bookId: book.bookId,
    spineIndex: locus.spineIndex,
    wordIndex: locus.wordIndex,
    percent: book.locus.percent,
    updatedAt: book.locusAt ?? Date.now(),
  });

  if (book.locus.percent >= FINISHED && !linked.finishedAt) {
    const at = Date.now();
    await db.books.update(linked.id, { finishedAt: at, updatedAt: at });
  }

  return { before, after: book.locus.percent, moved: true };
}
