/* Translating between a book read somewhere else and this app.

   This module used to be about page numbers. An e-ink reader counts pages,
   the app counts words, and the bridge was a proportion: page 200 of 300 is
   two thirds, two thirds of the words is where you are. It was arithmetic on
   three numbers typed in by hand — the length of the book, the page the body
   starts on, the page you are on — and every one of them was a guess that
   had to be right for the answer to be worth anything.

   They were not right. A reader counts pages by screenful, so the number on
   a Kobo has nothing to do with the number printed in a paperback; a page
   count includes acknowledgements and an index that are not the book; front
   matter had to be measured before the first sum could be done. Correcting
   any of them changed what every past session had meant. What came out the
   far end was a position that was roughly right on a good day and confidently
   wrong on a bad one.

   So it is gone, and what replaces it is the thing the app can actually be
   certain about: **the words on the page in front of you**. Scan a line,
   `engine/passage.ts` finds it in the book, and the result is not a
   proportion but a place — this word, in this chapter. No length to type in,
   no front matter to discount, nothing to correct later, and the same answer
   whichever edition, device or type size you happen to be holding.

   What is left here is the small amount of translation that still has to
   happen: between a position and a fraction of the book, and between a pile
   of past sessions and a guess at when you will finish.

   No React, no browser APIs — this is engine code. */

import type { SpineEntry } from './types';

/** Where you are, in a form that survives a change of edition or type size. */
export interface Locus {
  spineIndex: number;
  wordIndex: number;
  /** 0–1 through the whole book */
  percent: number;
}

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);

/* ── positions ────────────────────────────────────────────────────── */

/**
 * Turn a fraction of a book into a position the reader can open at.
 *
 * Used in one direction only now — carrying a position the *app* holds over
 * to a card — because a scan arrives as a locus already and never needs to
 * be reconstructed from a percentage.
 *
 * `spine[i].words` was counted at import, so walking the spine gives an
 * exact chapter. Within the chapter the position is proportional: we know
 * how many words it holds but not where they land on screen, and screen
 * layout depends on font size and device anyway.
 */
export function percentToLocus(spine: SpineEntry[], percent: number): Locus {
  const p = clamp01(percent);
  const total = spine.reduce((a, s) => a + s.words, 0);
  if (!spine.length || total === 0) return { spineIndex: 0, wordIndex: 0, percent: p };

  const target = p * total;
  let before = 0;
  for (let i = 0; i < spine.length; i++) {
    const words = spine[i].words;
    if (before + words >= target || i === spine.length - 1) {
      const into = Math.max(0, target - before);
      return {
        spineIndex: i,
        // keep one word in hand: landing past the last span would send the
        // reader back to the top of the chapter instead of near the end
        wordIndex: Math.max(0, Math.min(words - 1, Math.round(into))),
        percent: p,
      };
    }
    before += words;
  }
  return { spineIndex: spine.length - 1, wordIndex: 0, percent: p };
}

/** Words before a position — the same arithmetic the reader uses for progress. */
export function locusToPercent(
  spine: SpineEntry[],
  spineIndex: number,
  wordIndex: number
): number {
  const total = spine.reduce((a, s) => a + s.words, 0) || 1;
  let before = 0;
  for (let i = 0; i < spineIndex && i < spine.length; i++) before += spine[i].words;
  return clamp01((before + wordIndex) / total);
}

/**
 * How much of a book lies between two positions, in words.
 *
 * Both ends come from scans, so this is a measurement rather than an
 * estimate — the only one of its kind in the app. A session that ends
 * before it began (you turned back, or the earlier scan was the wrong one)
 * is worth nothing rather than a negative amount: time still counts, words
 * do not go into the red.
 */
export function wordsBetween(
  totalWords: number,
  from: Locus | undefined,
  to: Locus | undefined
): number {
  if (!from || !to || !totalWords) return 0;
  return Math.max(0, Math.round((to.percent - from.percent) * totalWords));
}

/* ── pace and projections ─────────────────────────────────────────── */

export interface PacedSession {
  ms: number;
  words: number;
  start: number;
}

/**
 * Words per hour, weighted towards recent sessions.
 *
 * A book you started slowly and are now racing through should project from
 * the racing, so each session's weight halves every `halfLifeDays`. Sessions
 * too short to mean anything are dropped rather than allowed to swing it.
 */
export function wordsPerHour(sessions: PacedSession[], halfLifeDays = 14): number {
  const usable = sessions.filter((s) => s.ms > 60_000 && s.words > 0);
  if (!usable.length) return 0;

  const now = Date.now();
  let words = 0;
  let hours = 0;
  for (const s of usable) {
    const age = (now - s.start) / 86_400_000;
    const weight = Math.pow(0.5, age / halfLifeDays);
    words += s.words * weight;
    hours += (s.ms / 3_600_000) * weight;
  }
  return hours > 0 ? words / hours : 0;
}

export interface Remaining {
  words: number;
  /** null when there isn't enough history to say anything honest */
  ms: number | null;
  /** epoch ms of the projected finish, at your recent daily rate */
  finishAt: number | null;
  wordsPerHour: number;
}

/**
 * How much of a book is left, and the date you'd finish at your habits.
 *
 * Two different rates are involved and conflating them is the usual mistake:
 * *words per hour* says how long the rest takes to read, while *minutes per
 * day* says how long it takes you to get around to reading them. The finish
 * date needs both.
 *
 * `null` for an unlinked book rather than a number from a guessed length:
 * refusing to answer is the whole point of this rewrite.
 */
export function remaining(
  totalWords: number | undefined,
  percent: number,
  sessions: PacedSession[]
): Remaining {
  const left = totalWords ? Math.max(0, Math.round(totalWords * (1 - clamp01(percent)))) : 0;
  const rate = wordsPerHour(sessions);
  if (!totalWords || rate <= 0) {
    return { words: left, ms: null, finishAt: null, wordsPerHour: rate };
  }

  const ms = Math.round((left / rate) * 3_600_000);

  /* daily habit: active reading time per day over the last four weeks,
     divided by days elapsed rather than days read — skipped days are part
     of how fast you actually finish books */
  const cutoff = Date.now() - 28 * 86_400_000;
  const recent = sessions.filter((s) => s.start >= cutoff);
  const msPerDay = recent.reduce((a, s) => a + s.ms, 0) / 28;

  return {
    words: left,
    ms,
    finishAt: msPerDay > 60_000 ? Date.now() + (ms / msPerDay) * 86_400_000 : null,
    wordsPerHour: rate,
  };
}

/* ── paper, counted in its own pages ──────────────────────────────────
 *
 * The page arithmetic above was abandoned as a *bridge*: three hand-typed
 * numbers turned into a place in the app's text, and wrong in ways nobody
 * could check. A paperback you are reading as a paperback needs no bridge.
 * "Page 120 of 320" is exactly true of the object in your hands, whatever
 * the index and the front matter add to it — the error only appeared when
 * that fraction was laid over somebody else's word count.
 *
 * So a card with no library book may count pages again, and they stay on
 * the card: they never set a locus, never move the library, never count as
 * words. Joining the two shelves up honestly is a separate, unsolved
 * problem, and these helpers deliberately do not attempt it.
 */

export interface PaperBook {
  paperPages?: number;
  paperPage?: number;
}

/** A page count worth believing: a whole number of pages, at least one. */
export const validPages = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= 1 && Math.floor(n) === n;

/** Whether this card is counted in pages. */
export const countsPages = (b: PaperBook & { bookId?: string }): boolean =>
  !b.bookId && validPages(b.paperPages);

/** A typed page clamped into the book: 0 (not started) to the last page. */
export const clampPage = (page: number, pages: number): number =>
  Math.max(0, Math.min(pages, Math.round(Number.isFinite(page) ? page : 0)));

/** Fraction through the book, 0–1. */
export const paperPercent = (b: PaperBook): number =>
  validPages(b.paperPages) ? clamp01((b.paperPage ?? 0) / b.paperPages) : 0;

export interface PagedSession {
  ms: number;
  start: number;
  paperFrom?: number;
  paperTo?: number;
}

/** Pages covered by one session, never negative — turning back to re-read
    is time spent, not reading undone. */
export const pagesIn = (s: PagedSession): number =>
  s.paperFrom != null && s.paperTo != null ? Math.max(0, s.paperTo - s.paperFrom) : 0;

/**
 * Pages left and how long they will take, on this book's own pace.
 *
 * Pace is pages per hour from this book's sessions only — a page of one
 * paperback is not a page of another, so nothing is borrowed from the rest
 * of the shelf. Recency-weighted exactly like `wordsPerHour`, by passing
 * pages through it as if they were words: the arithmetic does not care.
 */
export interface PaperRemaining {
  pages: number;
  ms: number | null;
  finishAt: number | null;
  pagesPerHour: number;
}

export function paperRemaining(b: PaperBook, sessions: PagedSession[]): PaperRemaining {
  const pages = validPages(b.paperPages) ? b.paperPages : 0;
  const projected = remaining(
    pages || undefined,
    paperPercent(b),
    sessions.map((s) => ({ ms: s.ms, start: s.start, words: pagesIn(s) }))
  );
  return {
    pages: Math.max(0, pages - (b.paperPage ?? 0)),
    ms: projected.ms,
    finishAt: projected.finishAt,
    pagesPerHour: projected.wordsPerHour,
  };
}

/* ── matching a reader book to a library book ─────────────────────── */

/** Strip everything that varies between an EPUB's metadata and what you'd
    type in by hand: case, accents, punctuation, articles, subtitles, and
    the "Lastname, Firstname" the OPF so often carries. */
export function normalizeTitle(s: string): string {
  return (s ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[:–—]/)[0] // drop the subtitle
    .replace(/\b(a|an|the|der|die|das|ein|eine|le|la|les|el|il)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function normalizeAuthor(s: string): string {
  const plain = (s ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9,\s]+/g, ' ');
  // "Le Guin, Ursula K." → surname only, which is the part that agrees
  const surname = plain.includes(',') ? plain.split(',')[0] : plain.split(/\s+/).pop() ?? '';
  return surname.replace(/\s+/g, ' ').trim();
}

/**
 * Do two author strings name the same person?
 *
 * The two sides disagree about how much of a compound surname they keep:
 * an OPF often carries "Le Guin, Ursula K." while you'd type "Ursula K. Le
 * Guin", which reduces to "guin". So the shorter surname has to match the
 * end of the longer one — compared as whole words, since "smith" must not
 * match "hammersmith". An empty side agrees with anything: not knowing an
 * author is not evidence against a title that already matches exactly.
 */
export function authorsAgree(a: string, b: string): boolean {
  const x = normalizeAuthor(a).split(' ').filter(Boolean);
  const y = normalizeAuthor(b).split(' ').filter(Boolean);
  if (!x.length || !y.length) return true;
  const n = Math.min(x.length, y.length);
  return x.slice(-n).join(' ') === y.slice(-n).join(' ');
}

export interface Candidate {
  id: string;
  title: string;
  author: string;
}

/**
 * Find the library book a reader book is the same book as.
 *
 * This matters more than it did. A link used to be a convenience — it
 * improved the word counts a card reported. Now it is the whole mechanism:
 * an unlinked card has no text to match a scan against, so it can measure
 * time and nothing else. Which is why the bar to make one is still high —
 * exact normalised title, agreeing surname, and a title matching two books
 * counts as matching none — and why the app says plainly when there is no
 * link rather than quietly carrying on.
 */
export function findMatch(
  probe: { title: string; author: string },
  candidates: Candidate[]
): string | null {
  const title = normalizeTitle(probe.title);
  if (title.length < 3) return null;

  const hits = candidates.filter(
    (c) => normalizeTitle(c.title) === title && authorsAgree(probe.author, c.author)
  );

  return hits.length === 1 ? hits[0].id : null;
}
