import { create } from 'zustand';
import {
  coverToBlob,
  db,
  deleteBook,
  newUid,
  requestPersistence,
  type BookRecord,
  type ProgressRecord,
} from '../db';
import { parseEpub } from '../engine/epub/parse';
import type { Session } from '../engine/stats';
import { useDevice } from './device';
import { sessionEnded } from '../sync/signal';

/* Announce a local write. The sync module listens and pushes shortly after;
   going through an event rather than importing it keeps the library store
   unaware that a server exists at all — it still works with sync switched
   off, and there is no import cycle between the two. */
const changed = (): void => {
  dispatchEvent(new CustomEvent('soluna:changed'));
};

interface LibraryState {
  books: BookRecord[];
  progress: Record<string, ProgressRecord>;
  covers: Record<string, string>; // bookId → object URL
  sessions: Session[];
  loading: boolean;
  importing: string | null;

  load(): Promise<void>;
  importFile(file: File): Promise<string>;
  remove(bookId: string): Promise<void>;
  saveProgress(p: ProgressRecord): Promise<void>;
  recordSession(s: Session): Promise<void>;
  /** mark a book finished at a moment, or not finished (null) — the goals
      page's way to count a book the reader closed before the last page */
  setFinished(bookId: string, at: number | null): Promise<void>;
}

const uid = (): string =>
  (crypto.randomUUID?.() ?? `b${Date.now()}${Math.random().toString(36).slice(2)}`);

export const useLibrary = create<LibraryState>((set, get) => ({
  books: [],
  progress: {},
  covers: {},
  sessions: [],
  loading: true,
  importing: null,

  async load() {
    const [books, progressRows, coverRows, sessions] = await Promise.all([
      db.books.orderBy('addedAt').reverse().toArray(),
      db.progress.toArray(),
      db.covers.toArray(),
      db.sessions.toArray(),
    ]);

    const progress: Record<string, ProgressRecord> = {};
    for (const p of progressRows) progress[p.bookId] = p;

    const covers: Record<string, string> = { ...get().covers };
    for (const c of coverRows) {
      if (!covers[c.bookId]) covers[c.bookId] = URL.createObjectURL(coverToBlob(c));
    }

    set({ books, progress, covers, sessions, loading: false });
  },

  async importFile(file) {
    set({ importing: file.name });
    try {
      const data = await file.arrayBuffer();
      const { book } = await parseEpub(data);

      // same title + author already present? replace rather than duplicate
      const existing = get().books.find(
        (b) => b.meta.title === book.meta.title && b.meta.author === book.meta.author
      );
      if (existing) return existing.id;

      const id = uid();
      const record: BookRecord = {
        id,
        meta: book.meta,
        spine: book.spine,
        toc: book.toc,
        totalWords: book.totalWords,
        addedAt: Date.now(),
        hue: Math.floor(Math.random() * 360),
        updatedAt: Date.now(),
      };

      /* Read the cover out to bytes *before* the transaction opens: awaiting a
         non-Dexie promise inside one drops us out of its scope, and a Blob is
         not safe to hand to IndexedDB in the first place (see CoverRecord). */
      const cover = book.coverBlob
        ? { data: await book.coverBlob.arrayBuffer(), type: book.coverBlob.type }
        : null;

      await db.transaction('rw', [db.books, db.files, db.covers], async () => {
        await db.books.put(record);
        await db.files.put({ bookId: id, data, size: file.size });
        if (cover) await db.covers.put({ bookId: id, ...cover });
      });

      void requestPersistence();
      await get().load();
      changed();
      return id;
    } finally {
      set({ importing: null });
    }
  },

  async remove(bookId) {
    const url = get().covers[bookId];
    if (url) URL.revokeObjectURL(url);
    await deleteBook(bookId);
    const covers = { ...get().covers };
    delete covers[bookId];
    set({ covers });
    await get().load();
    changed();
  },

  async setFinished(bookId, at) {
    const now = Date.now();
    await db.books.update(bookId, { finishedAt: at ?? undefined, updatedAt: now });
    set((s) => ({
      books: s.books.map((b) =>
        b.id === bookId ? { ...b, finishedAt: at ?? undefined, updatedAt: now } : b
      ),
    }));
    changed();
  },

  async saveProgress(p) {
    await db.progress.put(p);
    set((s) => ({ progress: { ...s.progress, [p.bookId]: p } }));
    if (p.percent >= 0.985) {
      const book = get().books.find((b) => b.id === p.bookId);
      if (book && !book.finishedAt) {
        const at = Date.now();
        await db.books.update(p.bookId, { finishedAt: at, updatedAt: at });
        set((s) => ({
          books: s.books.map((b) =>
            b.id === p.bookId ? { ...b, finishedAt: at, updatedAt: at } : b
          ),
        }));
      }
    }
    changed();

    /* The reverse of `recomputeBook`'s device→library push: reading further
       in the app should carry a linked reader-book card forward too, not
       just the other way round. `store/device.ts` already imports
       `useLibrary` for the same kind of cross-store reconciliation, so this
       closes the same loop from the other side rather than opening a new
       kind of coupling — safe as a static import because both sides only
       reach for `getState()` inside action bodies, never at module load. */
    void useDevice.getState().pullFromLibrary(
      p.bookId,
      { spineIndex: p.spineIndex, wordIndex: p.wordIndex, percent: p.percent },
      p.updatedAt
    );
  },

  async recordSession(s) {
    if (s.ms < 5000) return; // ignore accidental opens
    const record: Session = { ...s, uid: s.uid ?? newUid() };
    const id = await db.sessions.add(record);
    set((state) => ({ sessions: [...state.sessions, { ...record, id: id as number }] }));
    changed();
    sessionEnded();
  },
}));
