/* The reader shelf.

   A second library for books you read on an e-ink reader or on paper. It
   used to ask you for three numbers — how long the book is, where the body
   starts, what page you stopped on — and derive everything on this screen
   from them. It asks for none of them now. You point the camera at the page
   in front of you, `engine/passage.ts` finds those words in the book, and
   the position that comes back is a place rather than a proportion.

   What that changes here is mostly subtraction. There are no page fields in
   the add sheet or the edit sheet, no page numbers on the cards, no
   words-per-page density, and no pace in pages an hour — all of which were
   arithmetic on numbers nobody could check. What is left is what is either
   measured or told: the time you read, the words between two scans, and how
   far through you are.

   The one thing it adds is a state this screen has to be honest about. A
   card that is not linked to a book in your library has no text to match a
   scan against, so it can measure time and nothing else. That is said
   plainly wherever it applies rather than papered over with an estimate. */

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { elapsedOf, useDevice } from '../store/device';
import { useLibrary } from '../store/library';
import { useSync } from '../sync/sync';
import { BookCover } from './BookCover';
import { Sheet } from './Sheet';
import {
  IconCheck,
  IconImage,
  IconLink,
  IconPause,
  IconPlay,
  IconSync,
  IconPlus,
  IconStop,
  IconTimer,
  IconTrash,
} from './Icons';
import { ScanPanel } from './ScanSheet';
import { formatCount, formatDuration, formatEta, relativeDate, wpm } from '../engine/stats';
import {
  clampPage,
  countsPages,
  pagesIn,
  paperPercent,
  paperRemaining,
  remaining,
  validPages,
  wordsBetween,
  type Locus,
} from '../engine/device';
import type { BookRecord, DeviceBookRecord, DeviceSessionRecord, EditionRecord } from '../db';
import { useEditionCovers, useEditions } from '../store/editions';
import { editionKey } from '../engine/edition';
import { lookupIsbn } from '../meta/editions';
import { useSettings } from '../store/settings';

/* ── small pieces ─────────────────────────────────────────────────── */

type LogInput = {
  start: number;
  ms: number;
  from?: Locus;
  to?: Locus;
  paperFrom?: number;
  paperTo?: number;
  note?: string;
};

const clock = (ms: number): string => {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
};

const dateInput = (t: number): string => {
  const d = new Date(t - d0(t));
  return d.toISOString().slice(0, 16);
};
const d0 = (t: number) => new Date(t).getTimezoneOffset() * 60_000;

/** A position, as a sentence. The only unit this screen speaks in now. */
const pct = (l: Locus | undefined): string =>
  l ? `${Math.round(l.percent * 100)}%` : 'not scanned yet';

/** A paper card's place, as a sentence. */
const pageOf = (b: { paperPage?: number; paperPages?: number }): string =>
  `p. ${b.paperPage ?? 0} of ${b.paperPages}`;

/** Digits only, as a number — or undefined for an empty box. */
const pageInput = (raw: string): number | undefined => {
  const digits = raw.replace(/\D/g, '');
  return digits ? Number(digits) : undefined;
};

/** Whether a card can be scanned at all: the match runs against the EPUB's
    own words, so it needs the EPUB to be linked and on this device. */
const scannable = (linked: BookRecord | null | undefined): linked is BookRecord =>
  !!linked && !linked.fileMissing;

function Field({
  label,
  hint,
  ...input
}: { label: string; hint?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="field">
      <span>{label}</span>
      <input {...input} />
      {hint && (
        <em
          style={{
            fontStyle: 'normal',
            fontSize: 11.5,
            color: 'var(--ink-3)',
            marginTop: 4,
            display: 'block',
          }}
        >
          {hint}
        </em>
      )}
    </label>
  );
}

function DeviceCover({ book, url }: { book: DeviceBookRecord; url?: string }) {
  /* A cover found by ISBN when the book was added — the only picture a
     book read entirely outside the app can have. */
  if (url) return <img src={url} alt="" loading="lazy" />;
  return (
    <div
      className="cover-fallback"
      style={
        {
          '--c1': `hsl(${book.hue} 22% 38%)`,
          '--c2': `hsl(${(book.hue + 38) % 360} 18% 20%)`,
        } as CSSProperties
      }
    >
      <div className="t">{book.title}</div>
      <div className="a">{book.author || 'Unknown'}</div>
    </div>
  );
}

/** Publisher, year, length, language and ISBN — what a catalogue says
    about one printing, as one quiet line. Empty when it says nothing. */
function printingLine(d: EditionRecord['data']): string {
  return [
    d.publisher,
    d.year,
    d.pageCount ? `${d.pageCount} pages` : '',
    d.language ? d.language.toUpperCase() : '',
    d.isbn ? `ISBN ${d.isbn}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The same line for a paper card, in its own pages. */
function paperLeftLine(left: ReturnType<typeof paperRemaining>): string {
  if (left.pages === 0) return 'finished';
  if (left.ms != null) return `${formatEta(left.ms)} left`;
  return `${left.pages} ${left.pages === 1 ? 'page' : 'pages'} left`;
}

/** The line under a card, and the reason it is three different lines: an
    unlinked card genuinely cannot say how much is left, and saying so is
    better than the confident nonsense a guessed length used to produce. */
function leftToRead(
  left: ReturnType<typeof remaining>,
  linked: boolean,
  positioned: boolean
): string {
  if (!linked) return 'time only — not in your library';
  if (!positioned) return 'scan a page to place it';
  if (left.ms != null) return `${formatEta(left.ms)} left`;
  return `${formatCount(left.words)} words left`;
}

/* ── screen ───────────────────────────────────────────────────────── */

export function Device() {
  const {
    books,
    sessions,
    timer,
    lastSync,
    load,
    loaded,
    start,
    pause,
    resume,
    discard,
    finish,
    addBook,
    updateBook,
    removeBook,
    link,
    logManual,
    removeSession,
    clearReceipt,
    reconcile,
    setPosition,
    setPage,
  } = useDevice();
  const library = useLibrary((s) => s.books);
  const progress = useLibrary((s) => s.progress);
  const covers = useLibrary((s) => s.covers);
  const editionsByKey = useEditions((s) => s.byKey);
  const adoptEdition = useEditions((s) => s.adopt);
  const refreshEdition = useEditions((s) => s.refresh);
  const editionsLoaded = useEditions((s) => s.loaded);
  const lookupOnline = useSettings((s) => s.lookupCoversOnline);
  const editionCovers = useEditionCovers(editionsByKey);
  const editionCoverOf = (b: DeviceBookRecord) => editionCovers[editionKey(b.title, b.author)];

  const [adding, setAdding] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [, tick] = useState(0);
  /* null while idle, then the sentence describing what the last manual
     reconciliation actually did — including when the answer is "nothing",
     which is the one the button most needs to be able to say */
  const [reconciled, setReconciled] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState(false);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  /* The cover of a book added by ISBN, on every device.

     The edition row — cover bytes and all — lives in this device's Dexie
     and never syncs; the card's ISBN does. So a device that has the card
     but not the row asks for it by ISBN. That costs one round trip to our
     own Worker: the answer, and the cover in R2, were cached the first
     time, and no catalogue is asked again.

     And the other way round: a card added before the ISBN travelled with
     it has none, but the device that added it still holds the row that
     names it. Copy it onto the card so the next sync carries it.

     And when neither device has done that yet, the server still knows: the
     ISBN lookup also wrote its answer under the book's title and author.
     So a card with no ISBN and no cover asks for that row once — a cache
     hit on our own Worker — and the branch above then copies the ISBN
     onto the card from what came back. */
  const askedIsbn = useRef(new Set<string>());
  useEffect(() => {
    if (!loaded || !editionsLoaded) return;
    void (async () => {
      for (const b of books) {
        if (b.bookId) continue;
        const key = editionKey(b.title, b.author);
        const row = editionsByKey[key];
        if (!b.isbn) {
          if (row?.data.isbn && row.data.coverPath?.startsWith('isbn-')) {
            await updateBook(b.id, { isbn: row.data.isbn });
          } else if (!row?.cover && lookupOnline && !askedIsbn.current.has(b.id)) {
            askedIsbn.current.add(b.id);
            await refreshEdition({ title: b.title, author: b.author });
          }
          continue;
        }
        if (row?.cover || askedIsbn.current.has(b.id)) continue;
        askedIsbn.current.add(b.id);
        const result = await lookupIsbn(b.isbn);
        if ('record' in result) await adoptEdition(result.record, b.title, b.author);
      }
    })();
  }, [loaded, editionsLoaded, lookupOnline, books, editionsByKey, updateBook, adoptEdition, refreshEdition]);

  /* one repaint a second while a session runs, and none at all otherwise */
  useEffect(() => {
    if (!timer?.runningSince) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [timer?.runningSince]);

  useEffect(() => {
    if (!lastSync) return;
    const id = window.setTimeout(clearReceipt, 6000);
    return () => window.clearTimeout(id);
  }, [lastSync, clearReceipt]);

  useEffect(() => {
    if (!reconciled) return;
    const id = window.setTimeout(() => setReconciled(null), 6000);
    return () => window.clearTimeout(id);
  }, [reconciled]);

  const syncWithLibrary = async (): Promise<void> => {
    setReconciling(true);
    try {
      const { linked, moved } = await reconcile();
      const parts: string[] = [];
      if (linked) parts.push(`${linked} ${linked === 1 ? 'book' : 'books'} linked`);
      if (moved) parts.push(`${moved} ${moved === 1 ? 'position' : 'positions'} caught up`);
      setReconciled(parts.length ? parts.join(' · ') : 'Already in step with your library.');
      /* and, if this account syncs, ask the server too — the shelf being out
         of date with the library and the device being out of date with the
         account look identical from here, and the button should fix both */
      void useSync.getState().syncNow();
    } finally {
      setReconciling(false);
    }
  };

  const byBook = useMemo(() => {
    const map: Record<string, DeviceSessionRecord[]> = {};
    for (const s of sessions) (map[s.deviceBookId] ??= []).push(s);
    return map;
  }, [sessions]);

  const totalMs = sessions.reduce((a, s) => a + s.ms, 0);
  const totalWords = sessions.reduce((a, s) => a + s.words, 0);
  const timerBook = books.find((b) => b.id === timer?.deviceBookId) ?? null;
  const detail = books.find((b) => b.id === detailId) ?? null;
  const linkedOf = (b: DeviceBookRecord | null) =>
    (b?.bookId && library.find((x) => x.id === b.bookId)) || null;

  return (
    <div className="scroller">
      <div className="wrap">
        <div className="lib-head">
          <div>
            <div className="eyebrow">E-Reader</div>
            <h1 className="display" style={{ marginTop: 6 }}>
              {books.length === 0
                ? 'Nothing tracked yet'
                : `${formatDuration(totalMs, true)} off-app`}
            </h1>
            {books.length > 0 && (
              <p className="muted" style={{ fontSize: 13, marginTop: 8 }}>
                {formatCount(totalWords)} words across {sessions.length}{' '}
                {sessions.length === 1 ? 'session' : 'sessions'} · counted in your statistics
              </p>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              className="btn ghost"
              onClick={() => void syncWithLibrary()}
              disabled={reconciling}
              title="Re-link reader books to your library and carry both sides' positions across"
            >
              <IconSync size={16} /> {reconciling ? 'Syncing…' : 'Sync with library'}
            </button>
            <button className="btn primary" onClick={() => setAdding(true)}>
              <IconPlus size={17} /> Track a book
            </button>
          </div>
        </div>

        {reconciled && (
          <div className="scan-note" style={{ marginTop: 12 }}>
            {reconciled}
          </div>
        )}

        {/* ── the running session ─────────────────────────────── */}
        {timer && timerBook && (
          <div className="timer-card">
            <div className="timer-meta">
              <div className="eyebrow">{timer.runningSince ? 'Reading now' : 'Paused'}</div>
              <h2 className="display" style={{ fontSize: 'clamp(19px,2.4vw,25px)', marginTop: 6 }}>
                {timerBook.title}
              </h2>
              <p className="muted" style={{ fontSize: 12.5, marginTop: 6 }}>
                {countsPages(timerBook)
                  ? `started on p. ${timer.paperFrom ?? timerBook.paperPage ?? 0} · note the page you stop on`
                  : timer.from
                    ? `started at ${pct(timer.from)} · scan the page you stop on`
                    : 'scan the page you stop on to place it'}
              </p>
            </div>

            <div className={`timer-clock${timer.runningSince ? ' live' : ''}`}>
              {clock(elapsedOf(timer))}
            </div>

            <div className="timer-actions">
              {timer.runningSince ? (
                <button className="icon-btn" onClick={() => void pause()} aria-label="Pause">
                  <IconPause size={18} />
                </button>
              ) : (
                <button className="icon-btn on" onClick={() => void resume()} aria-label="Resume">
                  <IconPlay size={18} />
                </button>
              )}
              <button className="btn primary" onClick={() => setFinishing(true)}>
                <IconStop size={14} /> Finish
              </button>
              <button className="btn ghost" onClick={() => void discard()}>
                Discard
              </button>
            </div>
          </div>
        )}

        {/* ── the shelf ───────────────────────────────────────── */}
        {books.length === 0 ? (
          <div className="empty">
            <p style={{ fontFamily: 'var(--font-read)', fontSize: 20, color: 'var(--ink-2)' }}>
              Reading somewhere else
            </p>
            <p style={{ fontSize: 13, marginTop: 8, maxWidth: 460, marginInline: 'auto' }}>
              Add a book you're reading on your e-reader or on paper. Time a session,
              scan the line you stopped on, and it lands in your statistics — and at the
              same place in the same book here, if you have it.
            </p>
          </div>
        ) : (
          <div className="shelf">
            {books.map((b, i) => {
              const own = byBook[b.id] ?? [];
              const linked = linkedOf(b);
              /* Same projection the book's own sheet shows, on the shelf
                 itself: how long is left is the thing you want to know
                 while choosing what to pick up, not after opening it. */
              const left = remaining(linked?.totalWords, b.locus?.percent ?? 0, own);
              const paper = countsPages(b);
              const paperLeft = paper ? paperRemaining(b, own) : null;
              return (
                <div
                  key={b.id}
                  className="book"
                  style={{ animationDelay: `${Math.min(i, 12) * 28}ms` }}
                >
                  <button
                    style={{ display: 'block', width: '100%' }}
                    onClick={() => setDetailId(b.id)}
                  >
                    <div className="cover">
                      {linked ? (
                        <BookCover book={linked} url={covers[linked.id]} />
                      ) : (
                        <DeviceCover book={b} url={editionCoverOf(b)} />
                      )}
                      {linked && (
                        <span className="cloud-badge" title={`Linked to ${linked.meta.title}`}>
                          <IconLink size={13} />
                        </span>
                      )}
                    </div>
                    <div className="meta">
                      <div className="t">{b.title}</div>
                      <div className="a">
                        {paper
                          ? `${pageOf(b)} · ${Math.round(paperPercent(b) * 100)}%`
                          : b.locus
                            ? `${pct(b.locus)} through`
                            : 'no position yet'}
                      </div>
                      <div className="progress-rail">
                        <i
                          style={{
                            width: `${(paper ? paperPercent(b) : (b.locus?.percent ?? 0)) * 100}%`,
                          }}
                        />
                      </div>
                      <div className="a" style={{ marginTop: 4 }}>
                        {paperLeft
                          ? paperLeftLine(paperLeft)
                          : leftToRead(left, !!linked, !!b.locus)}
                      </div>
                    </div>
                  </button>
                  {!timer && (
                    <button
                      className="btn ghost"
                      style={{ height: 28, padding: '0 10px', fontSize: 11.5, marginTop: 6 }}
                      onClick={() => void start(b.id)}
                    >
                      <IconTimer size={13} /> Start
                    </button>
                  )}
                  {own.length > 0 && (
                    <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>
                      {formatDuration(own.reduce((a, s) => a + s.ms, 0))} ·{' '}
                      {relativeDate(Math.max(...own.map((s) => s.start)))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {lastSync && (
        <div className="toast" onClick={clearReceipt}>
          {lastSync.moved
            ? `${lastSync.title} moved to ${Math.round(lastSync.to * 100)}% in your library`
            : `${lastSync.title} logged — your place in the app was already up to date`}
        </div>
      )}

      {/* ── sheets ─────────────────────────────────────────────── */}
      <AddSheet
        open={adding}
        onClose={() => setAdding(false)}
        onAdd={async ({ edition, ...input }) => {
          if (edition) await adoptEdition(edition, input.title, input.author);
          await addBook({ ...input, ...(edition?.data.isbn ? { isbn: edition.data.isbn } : {}) });
          setAdding(false);
        }}
      />

      <FinishSheet
        open={finishing && !!timer && !!timerBook}
        book={timerBook}
        linkedBook={linkedOf(timerBook)}
        from={timer?.from}
        paperFrom={timer?.paperFrom}
        ms={elapsedOf(timer)}
        onClose={() => setFinishing(false)}
        onFinish={async (to, note, paperTo) => {
          await finish(to, note, paperTo);
          setFinishing(false);
        }}
      />

      <Sheet open={!!detail} onClose={() => setDetailId(null)}>
        {detail && (
          <BookDetail
            book={detail}
            sessions={byBook[detail.id] ?? []}
            libraryPercent={detail.bookId ? progress[detail.bookId]?.percent ?? 0 : null}
            libraryTitle={library.find((b) => b.id === detail.bookId)?.meta.title ?? null}
            linkedBook={linkedOf(detail)}
            coverUrl={detail.bookId ? covers[detail.bookId] : editionCoverOf(detail)}
            candidates={library.map((b) => ({
              id: b.id,
              label: `${b.meta.title}${b.meta.author ? ` — ${b.meta.author}` : ''}`,
            }))}
            timerRunning={!!timer}
            onStart={() => {
              void start(detail.id);
              setDetailId(null);
            }}
            onUpdate={(patch) => void updateBook(detail.id, patch)}
            onScanned={(locus) => void setPosition(detail.id, locus)}
            onPage={(page) => void setPage(detail.id, page)}
            onLink={(bookId) => void link(detail.id, bookId)}
            onLog={(input) => void logManual({ deviceBookId: detail.id, ...input })}
            onRemoveSession={(id) => void removeSession(id)}
            onRemove={() => {
              void removeBook(detail.id);
              setDetailId(null);
            }}
          />
        )}
      </Sheet>
    </div>
  );
}

/* ── add ──────────────────────────────────────────────────────────── */

function AddSheet({
  open,
  onClose,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (input: {
    title: string;
    author: string;
    device?: string;
    bookId?: string;
    linkPinned?: boolean;
    /** the printing found by ISBN, when one was */
    edition?: EditionRecord;
    paperPages?: number;
    paperPage?: number;
  }) => Promise<void>;
}) {
  const library = useLibrary((s) => s.books);
  const [mode, setMode] = useState<'custom' | 'library'>('custom');
  const [libraryId, setLibraryId] = useState('');
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [device, setDevice] = useState('');
  const [isbn, setIsbn] = useState('');
  const [looking, setLooking] = useState(false);
  const [found, setFound] = useState<EditionRecord | null>(null);
  const [isbnError, setIsbnError] = useState('');
  const [pages, setPages] = useState('');
  const [page, setPage] = useState('');
  const foundRows = useMemo(() => (found ? { [found.key]: found } : {}), [found]);
  const foundCover = useEditionCovers(foundRows);

  const clearIsbn = () => {
    setIsbn('');
    setFound(null);
    setIsbnError('');
    setPages('');
    setPage('');
  };

  useEffect(() => {
    if (!open) return;
    setMode(library.length > 0 ? 'library' : 'custom');
    setLibraryId('');
    setTitle('');
    setAuthor('');
    clearIsbn();
  }, [open, library.length]);

  /* The ISBN fills the boxes rather than replacing them: a catalogue's
     title is sometimes "Der Process" or carries a series in the subtitle,
     and the reader may know better. What they type wins; the printing's
     facts and cover come along under whatever they settle on. */
  const runLookup = async () => {
    setLooking(true);
    setIsbnError('');
    setFound(null);
    const result = await lookupIsbn(isbn);
    setLooking(false);
    if ('error' in result) {
      setIsbnError(result.error);
      return;
    }
    setFound(result.record);
    setTitle(result.record.data.title ?? '');
    setAuthor(result.record.data.author ?? '');
    /* The catalogue's page count is the printing's, so it is a good first
       guess — but only a guess for the copy in hand, and only filled into
       an empty box. */
    if (!pages && result.record.data.pageCount) setPages(String(result.record.data.pageCount));
  };

  // picking a library book fixes the title/author and pins the link;
  // switching back to custom clears both so nothing is linked silently
  const pickLibraryBook = (id: string) => {
    setLibraryId(id);
    const b = library.find((x) => x.id === id);
    if (b) {
      setTitle(b.meta.title ?? '');
      setAuthor(b.meta.author ?? '');
    }
  };

  const pageCount = pageInput(pages);
  const pagesOk = !pages || validPages(pageCount);
  const valid = title.trim().length > 1 && (mode === 'custom' || libraryId !== '') && pagesOk;

  return (
    <Sheet open={open} onClose={onClose}>
      <div style={{ maxWidth: 520, margin: '0 auto' }}>
        <h2 className="display" style={{ fontSize: 24 }}>
          Track a book
        </h2>
        <p className="muted" style={{ fontSize: 13, marginTop: 8 }}>
          Nothing about the book's length is needed. Position comes from scanning a
          line of the page you're on — so what matters is whether the same book is in
          your library, because that is what a scan is matched against.
        </p>

        {library.length > 0 && (
          <div className="segment" style={{ marginTop: 18 }}>
            <button
              className={mode === 'library' ? 'on' : ''}
              onClick={() => setMode('library')}
            >
              From your library
            </button>
            <button
              className={mode === 'custom' ? 'on' : ''}
              onClick={() => {
                setMode('custom');
                setLibraryId('');
                setTitle('');
                setAuthor('');
                clearIsbn();
              }}
            >
              Not in my library
            </button>
          </div>
        )}

        {mode === 'library' && library.length > 0 && (
          <div style={{ marginTop: 18 }}>
            <label className="field">
              <span>Library book</span>
              <select value={libraryId} onChange={(e) => pickLibraryBook(e.currentTarget.value)}>
                <option value="">Choose a book…</option>
                {library.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.meta.title}
                    {b.meta.author ? ` — ${b.meta.author}` : ''}
                  </option>
                ))}
              </select>
            </label>
            <p className="muted" style={{ fontSize: 12.5, marginTop: 6 }}>
              Links the two right away instead of waiting for the title and author to
              match automatically — and makes scanning work from the first session.
            </p>
          </div>
        )}

        <div className="auth-form" style={{ marginTop: 18 }}>
          {mode === 'custom' && (
            <>
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Field
                    label="ISBN (optional)"
                    value={isbn}
                    autoFocus
                    inputMode="numeric"
                    autoComplete="off"
                    onChange={(e) => {
                      setIsbn(e.currentTarget.value);
                      setIsbnError('');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && isbn.trim() && !looking) void runLookup();
                    }}
                    placeholder="978-3-596-90531-7"
                  />
                </div>
                <button
                  className="btn"
                  disabled={!isbn.trim() || looking}
                  onClick={() => void runLookup()}
                  style={{ marginBottom: 2 }}
                >
                  {looking ? 'Looking…' : 'Look up'}
                </button>
              </div>
              {isbnError ? (
                <p className="acct-status error" style={{ marginTop: -4 }}>
                  {isbnError}
                </p>
              ) : found ? (
                <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  {foundCover[found.key] && (
                    <img
                      src={foundCover[found.key]}
                      alt=""
                      style={{ width: 44, aspectRatio: '2/3', objectFit: 'cover', borderRadius: 3, boxShadow: 'var(--shadow-1)' }}
                    />
                  )}
                  <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
                    {printingLine(found.data) || 'Found — no further details listed.'}
                  </p>
                </div>
              ) : (
                <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
                  Fills in title, author, publisher, year, page count and the cover.
                  On an iPad, the keyboard's Scan Text reads it straight off the back.
                </p>
              )}
              <Field
                label="Title"
                value={title}
                onChange={(e) => setTitle(e.currentTarget.value)}
                placeholder="The Dispossessed"
              />
              <Field
                label="Author"
                value={author}
                onChange={(e) => setAuthor(e.currentTarget.value)}
                placeholder="Ursula K. Le Guin"
                hint="Matched against your library, so importing the EPUB later links the two by itself."
              />
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 12 }}>
                <Field
                  label="Pages (optional)"
                  inputMode="numeric"
                  value={pages}
                  onChange={(e) => setPages(e.currentTarget.value.replace(/\D/g, ''))}
                  placeholder="320"
                />
                <Field
                  label="Page you're on"
                  inputMode="numeric"
                  value={page}
                  disabled={!validPages(pageCount)}
                  onChange={(e) => setPage(e.currentTarget.value.replace(/\D/g, ''))}
                  placeholder="0"
                />
              </div>
              <div className="scan-note">
                {validPages(pageCount)
                  ? 'Progress is counted in this copy\'s own pages: say which page you stopped on after each session. These pages stay on this card — they are not carried over to a book in the app.'
                  : 'Without a page count, or the book in your library to scan against, this entry tracks your reading time and leaves progress blank.'}
              </div>
            </>
          )}
          <Field
            label="Device"
            value={device}
            onChange={(e) => setDevice(e.currentTarget.value)}
            placeholder="Kobo Libra, paperback, …"
          />
        </div>

        <button
          className="auth-submit"
          disabled={!valid}
          style={{ marginTop: 18 }}
          onClick={() =>
            void onAdd({
              title,
              author,
              device: device || undefined,
              ...(mode === 'library' && libraryId
                ? { bookId: libraryId, linkPinned: true }
                : {}),
              ...(mode === 'custom' && found ? { edition: found } : {}),
              ...(mode === 'custom' && validPages(pageCount)
                ? { paperPages: pageCount, paperPage: clampPage(pageInput(page) ?? 0, pageCount) }
                : {}),
            })
          }
        >
          Add to shelf
        </button>
      </div>
    </Sheet>
  );
}

/* ── finish a timed session ───────────────────────────────────────── */

function FinishSheet({
  open,
  book,
  linkedBook,
  from,
  ms,
  onClose,
  onFinish,
  paperFrom,
}: {
  open: boolean;
  book: DeviceBookRecord | null;
  /** the same book in the library, when there is one and its EPUB is here */
  linkedBook: BookRecord | null;
  from?: Locus;
  ms: number;
  onClose: () => void;
  onFinish: (to?: Locus, note?: string, paperTo?: number) => Promise<void>;
  /** the page the session started on, for a paper card */
  paperFrom?: number;
}) {
  const [note, setNote] = useState('');
  const [to, setTo] = useState<Locus | null>(null);
  const [stopPage, setStopPage] = useState('');
  /* The scan comes first and takes the whole sheet, because it is the only
     thing here the app cannot work out for itself. Everything after it —
     the words, the pace, the note — is a summary you confirm. */
  const [step, setStep] = useState<'scan' | 'confirm'>('scan');

  const canScan = scannable(linkedBook);

  useEffect(() => {
    if (!open) return;
    setNote('');
    setTo(null);
    setStopPage('');
    setStep(canScan ? 'scan' : 'confirm');
  }, [open, canScan]);

  if (!book) return null;

  if (countsPages(book)) {
    const pages = book.paperPages as number;
    const start = paperFrom ?? book.paperPage ?? 0;
    const typed = pageInput(stopPage);
    const end = typed != null ? clampPage(typed, pages) : undefined;
    const read = end != null ? Math.max(0, end - start) : 0;
    return (
      <Sheet open={open} onClose={onClose}>
        <div style={{ maxWidth: 480, margin: '0 auto' }}>
          <div className="eyebrow">Session finished</div>
          <h2 className="display" style={{ fontSize: 26, marginTop: 6 }}>
            {formatDuration(ms, true)} on {book.title}
          </h2>
          <div className="auth-form" style={{ marginTop: 16 }}>
            <Field
              label={`Page you stopped on (of ${pages})`}
              inputMode="numeric"
              autoFocus
              value={stopPage}
              onChange={(e) => setStopPage(e.currentTarget.value.replace(/\D/g, ''))}
              placeholder={String(start)}
            />
            <div className="scan-note">
              {end != null
                ? `p. ${start} → ${end} · ${read} ${read === 1 ? 'page' : 'pages'}${
                    read > 0 && ms > 60_000 ? ` · ${Math.round(read / (ms / 3_600_000))} pages/h` : ''
                  }`
                : 'Leave it empty to save the time on its own and keep your page where it was.'}
            </div>
            <Field
              label="Note"
              value={note}
              onChange={(e) => setNote(e.currentTarget.value)}
              placeholder="optional"
            />
          </div>
          <button
            className="auth-submit"
            style={{ marginTop: 18 }}
            onClick={() => void onFinish(undefined, note, end)}
          >
            <IconCheck size={16} /> Save session
          </button>
        </div>
      </Sheet>
    );
  }

  if (step === 'scan' && canScan) {
    return (
      <Sheet open={open} onClose={onClose}>
        <ScanPanel
          open
          onClose={() => setStep('confirm')}
          bookId={linkedBook.id}
          spine={linkedBook.spine}
          title={book.title}
          action="That's where I stopped"
          cancelLabel="Skip — just save the time"
          describe={(l) => `${Math.round(l.percent * 100)}% through the book`}
          onLocated={(l) => {
            setTo(l);
            setStep('confirm');
          }}
        />
      </Sheet>
    );
  }

  const words = wordsBetween(linkedBook?.totalWords ?? 0, from, to ?? undefined);

  return (
    <Sheet open={open} onClose={onClose}>
      <div style={{ maxWidth: 480, margin: '0 auto' }}>
        <div className="eyebrow">Session finished</div>
        <h2 className="display" style={{ fontSize: 26, marginTop: 6 }}>
          {formatDuration(ms, true)} on {book.title}
        </h2>

        <div className="scan-note" style={{ marginTop: 14 }}>
          {to
            ? from
              ? `${pct(from)} → ${pct(to)} · ${formatCount(words)} words`
              : `You're at ${pct(to)}. The first scan places you; from the next one on, this says how far you read.`
            : canScan
              ? 'No page scanned, so this session counts its time and leaves your position where it was.'
              : 'This book is not linked to your library, so there is nothing to scan against — the time still counts everywhere time is counted.'}
        </div>

        <div className="auth-form" style={{ marginTop: 16 }}>
          {canScan && (
            <button
              className="btn ghost"
              style={{ justifyContent: 'center' }}
              onClick={() => setStep('scan')}
            >
              <IconImage size={15} /> {to ? 'Scan again' : 'Scan the page after all'}
            </button>
          )}

          <Field
            label="Note"
            value={note}
            onChange={(e) => setNote(e.currentTarget.value)}
            placeholder="optional"
          />
        </div>

        {words > 0 && (
          <div className="row" style={{ marginTop: 16 }}>
            <div>
              <div className="label">This session</div>
              <div className="hint">
                {formatCount(words)} words · {wpm(words, ms) || '—'} wpm
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div className="label">Book</div>
              <div className="hint">{pct(to ?? undefined)} read</div>
            </div>
          </div>
        )}

        <button
          className="auth-submit"
          style={{ marginTop: 18 }}
          onClick={() => void onFinish(to ?? undefined, note)}
        >
          <IconCheck size={16} /> Save session
        </button>
      </div>
    </Sheet>
  );
}

/* ── book detail ──────────────────────────────────────────────────── */

function BookDetail({
  book,
  sessions,
  libraryPercent,
  libraryTitle,
  linkedBook,
  coverUrl,
  candidates,
  timerRunning,
  onStart,
  onUpdate,
  onScanned,
  onPage,
  onLink,
  onLog,
  onRemoveSession,
  onRemove,
}: {
  book: DeviceBookRecord;
  sessions: DeviceSessionRecord[];
  libraryPercent: number | null;
  libraryTitle: string | null;
  linkedBook: BookRecord | null;
  coverUrl?: string;
  candidates: { id: string; label: string }[];
  timerRunning: boolean;
  onStart: () => void;
  onUpdate: (patch: Partial<DeviceBookRecord>) => void;
  onScanned: (locus: Locus) => void;
  onPage: (page: number) => void;
  onLink: (bookId: string | null) => void;
  onLog: (input: LogInput) => void;
  onRemoveSession: (id: number) => void;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [logging, setLogging] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [paging, setPaging] = useState(false);
  const [pageBox, setPageBox] = useState('');

  const canScan = scannable(linkedBook);
  const paper = countsPages(book);
  const paperLeft = paper ? paperRemaining(book, sessions) : null;
  const pagesRead = sessions.reduce((a, s) => a + pagesIn(s), 0);
  const pagedMs = sessions.filter((s) => pagesIn(s) > 0).reduce((a, s) => a + s.ms, 0);
  const edition = useEditions((s) => s.byKey[editionKey(book.title, book.author)]);
  const printing = edition ? printingLine(edition.data) : '';
  const percent = paper ? paperPercent(book) : (book.locus?.percent ?? 0);
  const ms = sessions.reduce((a, s) => a + s.ms, 0);
  const words = sessions.reduce((a, s) => a + s.words, 0);
  const left = remaining(linkedBook?.totalWords, percent, sessions);

  /* The panel takes over the whole sheet rather than appearing below the
     statistics: reading a page off a camera wants the screen, and the
     numbers will still be here — corrected — when it hands back. */
  if (scanning && linkedBook) {
    return (
      <ScanPanel
        open
        onClose={() => setScanning(false)}
        bookId={linkedBook.id}
        spine={linkedBook.spine}
        title={book.title}
        action="That's where I am"
        cancelLabel="Back"
        describe={(locus) => `${Math.round(locus.percent * 100)}% through the book`}
        onLocated={(locus) => {
          onScanned(locus);
          setScanning(false);
        }}
      />
    );
  }

  return (
    <div style={{ maxWidth: 620, margin: '0 auto' }}>
      <div style={{ display: 'flex', gap: 20 }}>
        <div
          className="cover"
          style={{
            width: 92,
            flex: 'none',
            aspectRatio: '2/3',
            borderRadius: '3px 8px 8px 3px',
            overflow: 'hidden',
            position: 'relative',
            boxShadow: 'var(--shadow-2)',
          }}
        >
          {linkedBook ? <BookCover book={linkedBook} url={coverUrl} /> : <DeviceCover book={book} url={coverUrl} />}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <h2 className="display" style={{ fontSize: 23 }}>
            {book.title}
          </h2>
          <p className="muted" style={{ fontSize: 13, marginTop: 6 }}>
            {book.author || 'Unknown author'}
            {book.device ? ` · ${book.device}` : ''}
          </p>
          {printing && (
            <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
              {printing}
            </p>
          )}
          <div className="progress-rail" style={{ marginTop: 12 }}>
            <i style={{ width: `${percent * 100}%` }} />
          </div>
          <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
            {paper
              ? `${pageOf(book)} · ${Math.round(percent * 100)}% through`
              : book.locus
              ? `${pct(book.locus)} through${book.locusAt ? ` · placed ${relativeDate(book.locusAt)}` : ''}`
              : canScan
                ? 'No position yet — scan a page to place it'
                : 'No position — this book is not in your library'}
          </p>
        </div>
      </div>

      {/* what the app knows about the same book */}
      <div className={`link-strip${book.bookId ? ' on' : ''}`}>
        <IconLink size={15} />
        {book.bookId ? (
          <span>
            Synced with <b>{libraryTitle}</b> — {Math.round((libraryPercent ?? 0) * 100)}% in
            the app
            {libraryPercent != null && Math.abs(libraryPercent - percent) > 0.01 && (
              <em style={{ fontStyle: 'normal', color: 'var(--ink-3)' }}>
                {' '}· {percent > libraryPercent ? 'reader is ahead' : 'app is ahead'}
              </em>
            )}
          </span>
        ) : paper ? (
          <span>
            Counted in this copy's own pages — kept on this card, not carried over to
            the app.
          </span>
        ) : (
          <span>
            Not linked to a book in your library — time counts, progress can't be
            measured. Import the EPUB and it links itself.
          </span>
        )}
      </div>

      <div className="stat-grid" style={{ marginTop: 18 }}>
        <div className="card">
          <div className="k">Time on this book</div>
          <div className="v num">{formatDuration(ms)}</div>
          <div className="sub">
            {sessions.length} {sessions.length === 1 ? 'session' : 'sessions'} ·{' '}
            {paper ? `${pagesRead} pages` : `${formatCount(words)} words`}
          </div>
        </div>
        <div className="card">
          <div className="k">Pace</div>
          {paper ? (
            <>
              <div className="v num">
                {pagedMs > 60_000 ? Math.round(pagesRead / (pagedMs / 3_600_000)) : '—'}
                <small>pages/h</small>
              </div>
              <div className="sub">
                {pagesRead > 0 ? 'from the pages you noted' : 'note a page after a session'}
              </div>
            </>
          ) : (
            <>
              <div className="v num">
                {wpm(words, ms) || '—'}
                <small>wpm</small>
              </div>
              <div className="sub">
                {words > 0 ? 'measured between scans' : 'scan two sessions apart'}
              </div>
            </>
          )}
        </div>
        <div className="card">
          <div className="k">Left to read</div>
          <div className="v num" style={{ fontSize: 22 }}>
            {paperLeft ? paperLeft.pages : linkedBook ? formatCount(left.words) : '—'}
          </div>
          <div className="sub">
            {paperLeft
              ? paperLeft.ms != null
                ? `pages · about ${formatDuration(paperLeft.ms, true)}`
                : 'pages'
              : !linkedBook
              ? 'not in your library'
              : left.ms != null
                ? `words · about ${formatDuration(left.ms, true)}`
                : 'words'}
          </div>
        </div>
        <div className="card">
          <div className="k">Finishing</div>
          <div className="v num" style={{ fontSize: 22 }}>
            {(paperLeft ? paperLeft.finishAt : left.finishAt)
              ? new Date((paperLeft ? paperLeft.finishAt : left.finishAt) as number).toLocaleDateString(undefined, {
                  month: 'short',
                  day: 'numeric',
                })
              : '—'}
          </div>
          <div className="sub">
            {(paperLeft ? paperLeft.finishAt : left.finishAt) ? 'at your recent habit' : 'log a few sessions'}
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 10, marginTop: 18, flexWrap: 'wrap' }}>
        {!timerRunning && (
          <button className="btn primary" onClick={onStart}>
            <IconTimer size={15} /> Start session
          </button>
        )}
        <button className="btn" onClick={() => setLogging((v) => !v)}>
          <IconPlus size={15} /> Log past session
        </button>
        {canScan && (
          <button className="btn" onClick={() => setScanning(true)}>
            <IconImage size={15} /> Scan my page
          </button>
        )}
        {paper && (
          <button
            className="btn"
            onClick={() => {
              setPageBox(String(book.paperPage ?? 0));
              setPaging((v) => !v);
            }}
          >
            Set my page
          </button>
        )}
        <button className="btn ghost" onClick={() => setEditing((v) => !v)}>
          Edit details
        </button>
      </div>

      {paging && paper && (
        <div className="panel" style={{ marginTop: 16 }}>
          <h3>Which page are you on?</h3>
          <div className="auth-form">
            <Field
              label={`Page (of ${book.paperPages})`}
              inputMode="numeric"
              autoFocus
              value={pageBox}
              onChange={(e) => setPageBox(e.currentTarget.value.replace(/\D/g, ''))}
            />
          </div>
          <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
            <button
              className="btn primary"
              disabled={pageInput(pageBox) == null}
              onClick={() => {
                onPage(pageInput(pageBox) ?? 0);
                setPaging(false);
              }}
            >
              <IconCheck size={15} /> Save
            </button>
            <button className="btn ghost" onClick={() => setPaging(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {logging && (
        <ManualForm
          book={book}
          linkedBook={linkedBook}
          onCancel={() => setLogging(false)}
          onSubmit={(input) => {
            onLog(input);
            setLogging(false);
          }}
        />
      )}

      {editing && (
        <EditForm
          book={book}
          candidates={candidates}
          onLink={onLink}
          onSubmit={(patch) => {
            onUpdate(patch);
            setEditing(false);
          }}
        />
      )}

      {/* history */}
      {sessions.length > 0 && (
        <div className="panel" style={{ marginTop: 22 }}>
          <h3>
            Sessions <span>{sessions.length}</span>
          </h3>
          {sessions
            .slice()
            .sort((a, b) => b.start - a.start)
            .map((s) => (
              <div className="row" key={s.id ?? s.start}>
                <div>
                  <div className="label">
                    {new Date(s.start).toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                    })}
                    {s.paperTo != null
                      ? ` · p. ${s.paperFrom ?? 0} → ${s.paperTo}`
                      : s.to
                        ? ` · ${s.from ? `${pct(s.from)} → ` : ''}${pct(s.to)}`
                        : ''}
                  </div>
                  <div className="hint">
                    {formatDuration(s.ms)}
                    {s.words > 0 ? ` · ${formatCount(s.words)} words · ${wpm(s.words, s.ms) || '—'} wpm` : ''}
                    {s.note ? ` · ${s.note}` : ''}
                  </div>
                </div>
                {s.id != null && (
                  <button
                    className="btn ghost"
                    style={{ height: 28, padding: '0 8px' }}
                    onClick={() => onRemoveSession(s.id as number)}
                    aria-label="Delete session"
                  >
                    <IconTrash size={14} />
                  </button>
                )}
              </div>
            ))}
        </div>
      )}

      <div style={{ marginTop: 22, textAlign: 'right' }}>
        {confirmRemove ? (
          <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
            <span className="muted" style={{ fontSize: 12.5 }}>
              Delete this book and its {sessions.length} sessions?
            </span>
            <button className="btn" onClick={onRemove}>
              Delete
            </button>
            <button className="btn ghost" onClick={() => setConfirmRemove(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button className="btn ghost" onClick={() => setConfirmRemove(true)}>
            <IconTrash size={14} /> Remove from shelf
          </button>
        )}
      </div>
    </div>
  );
}

/* ── forms ────────────────────────────────────────────────────────── */

function ManualForm({
  book,
  linkedBook,
  onCancel,
  onSubmit,
}: {
  book: DeviceBookRecord;
  linkedBook: BookRecord | null;
  onCancel: () => void;
  onSubmit: (input: LogInput) => void;
}) {
  const [when, setWhen] = useState(dateInput(Date.now() - 3_600_000));
  const [minutes, setMinutes] = useState('30');
  const paper = countsPages(book);
  const [fromBox, setFromBox] = useState(String(book.paperPage ?? 0));
  const [toBox, setToBox] = useState('');
  const [to, setTo] = useState<Locus | null>(null);
  const [scanning, setScanning] = useState(false);

  const canScan = scannable(linkedBook);
  const valid = Number(minutes) > 0;

  if (scanning && linkedBook) {
    return (
      <div className="panel" style={{ marginTop: 16 }}>
        <ScanPanel
          open
          onClose={() => setScanning(false)}
          bookId={linkedBook.id}
          spine={linkedBook.spine}
          title={book.title}
          action="That's where I stopped"
          cancelLabel="Back"
          describe={(l) => `${Math.round(l.percent * 100)}% through the book`}
          onLocated={(l) => {
            setTo(l);
            setScanning(false);
          }}
        />
      </div>
    );
  }

  return (
    <div className="panel" style={{ marginTop: 16 }}>
      <h3>Log a session you didn't time</h3>
      <div className="auth-form">
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 12 }}>
          <Field
            label="Started"
            type="datetime-local"
            value={when}
            onChange={(e) => setWhen(e.currentTarget.value)}
          />
          <Field
            label="Minutes read"
            inputMode="numeric"
            value={minutes}
            onChange={(e) => setMinutes(e.currentTarget.value.replace(/\D/g, ''))}
          />
        </div>

        {paper && (
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 12 }}>
            <Field
              label="From page"
              inputMode="numeric"
              value={fromBox}
              onChange={(e) => setFromBox(e.currentTarget.value.replace(/\D/g, ''))}
            />
            <Field
              label={`To page (of ${book.paperPages})`}
              inputMode="numeric"
              value={toBox}
              onChange={(e) => setToBox(e.currentTarget.value.replace(/\D/g, ''))}
              placeholder="optional"
            />
          </div>
        )}

        {/* The session runs from wherever the book already stood to wherever
            you say you got to. There is nothing to type: the near end is
            already known and the far end is a scan or nothing. */}
        {!paper && (
        <div className="scan-note">
          {to
            ? `${book.locus ? `${pct(book.locus)} → ` : ''}${pct(to)}${
                linkedBook
                  ? ` · ${formatCount(wordsBetween(linkedBook.totalWords, book.locus, to))} words`
                  : ''
              }`
            : canScan
              ? 'Scan where you stopped to count the words too, or save the time on its own.'
              : 'This book is not in your library, so the session records its time.'}
        </div>
        )}

        {canScan && (
          <button
            className="btn ghost"
            style={{ justifyContent: 'center' }}
            onClick={() => setScanning(true)}
          >
            <IconImage size={15} /> {to ? 'Scan again' : 'Scan where you stopped'}
          </button>
        )}
      </div>
      <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
        <button
          className="btn primary"
          disabled={!valid}
          onClick={() =>
            onSubmit({
              start: new Date(when).getTime(),
              ms: Number(minutes) * 60_000,
              from: book.locus,
              to: to ?? undefined,
              ...(paper && pageInput(toBox) != null
                ? { paperFrom: pageInput(fromBox) ?? 0, paperTo: pageInput(toBox) }
                : {}),
            })
          }
        >
          <IconCheck size={15} /> Save session
        </button>
        <button className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function EditForm({
  book,
  candidates,
  onLink,
  onSubmit,
}: {
  book: DeviceBookRecord;
  candidates: { id: string; label: string }[];
  onLink: (bookId: string | null) => void;
  onSubmit: (patch: Partial<DeviceBookRecord>) => void;
}) {
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author);
  const [device, setDevice] = useState(book.device ?? '');
  const [pages, setPages] = useState(book.paperPages ? String(book.paperPages) : '');
  const pageCount = pageInput(pages);

  return (
    <div className="panel" style={{ marginTop: 16 }}>
      <h3>Details</h3>
      <div className="auth-form">
        <Field label="Title" value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
        <Field label="Author" value={author} onChange={(e) => setAuthor(e.currentTarget.value)} />
        <Field
          label="Device"
          value={device}
          onChange={(e) => setDevice(e.currentTarget.value)}
          placeholder="Kobo Libra, paperback, …"
        />
        {!book.bookId && (
          <Field
            label="Pages"
            inputMode="numeric"
            value={pages}
            onChange={(e) => setPages(e.currentTarget.value.replace(/\D/g, ''))}
            placeholder="empty — track time only"
            hint="Count progress in this copy's own pages. Stays on this card."
          />
        )}

        <label className="field">
          <span>Linked library book</span>
          <select
            value={book.bookId ?? ''}
            onChange={(e) => onLink(e.currentTarget.value || null)}
          >
            <option value="">Not linked</option>
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
          <em
            style={{
              fontStyle: 'normal',
              fontSize: 11.5,
              color: 'var(--ink-3)',
              marginTop: 4,
              display: 'block',
            }}
          >
            The link is what a scan is matched against — without it this entry can only
            keep time.
          </em>
        </label>
      </div>

      <button
        className="btn primary"
        style={{ marginTop: 14 }}
        onClick={() =>
          onSubmit({
            title: title.trim(),
            author: author.trim(),
            device: device.trim() || undefined,
            ...(!book.bookId
              ? validPages(pageCount)
                ? {
                    paperPages: pageCount,
                    paperPage: clampPage(book.paperPage ?? 0, pageCount),
                  }
                : /* 0, not undefined: an absent field means "this device
                     doesn't know", and sync fills it in from one that does */
                  book.paperPages
                  ? { paperPages: 0 }
                  : {}
              : {}),
          })
        }
        disabled={!!pages && !validPages(pageCount)}
      >
        Save details
      </button>
    </div>
  );
}
