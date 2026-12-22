/* A reading year: how many books, which ones, and from when to when.
 *
 * Two shelves feed it — the library (books read in the app) and the reader
 * shelf (books read on paper or another device) — and the one thing this
 * file has to get right is that a book read on both is still one book. A
 * reader card linked to a library book is folded into it; only an unlinked
 * card stands on its own.
 *
 * "When did I start" is not stored anywhere, and it does not need to be: it
 * is the first session for that book. Every session lands in the library's
 * history, including the mirrors of reader-card sessions (under the library
 * id when linked, `device:<card id>` when not), so one pass over that list
 * answers it for both shelves. A reader card with no session yet falls back
 * to when it was added — nobody adds a card for a book they have not begun.
 *
 * Framework-free, like the rest of `engine/`.
 */

export interface GoalBookInput {
  id: string;
  title: string;
  author: string;
  addedAt: number;
  finishedAt?: number;
  hue: number;
}

export interface GoalCardInput extends GoalBookInput {
  /** linked library book, when there is one */
  bookId?: string;
  /** 0–1, from a scan or from paper pages */
  percent: number;
}

export interface GoalSessionInput {
  bookId: string;
  start: number;
  end: number;
  ms: number;
}

export interface ReadEntry {
  /** library id, or `device:<card id>` for a card read only off-app */
  key: string;
  title: string;
  author: string;
  hue: number;
  /** library book id, when the book is in the library */
  bookId?: string;
  /** reader card id, when there is one */
  cardId?: string;
  /** first session, or when the card was added; null when never begun */
  startedAt: number | null;
  finishedAt: number | null;
  /** last session, for ordering what is in progress */
  lastReadAt: number | null;
  percent: number;
  ms: number;
}

/** Every book that has been begun, from both shelves, each exactly once. */
export function readingLog(
  books: (GoalBookInput & { percent: number })[],
  cards: GoalCardInput[],
  sessions: GoalSessionInput[]
): ReadEntry[] {
  const span = new Map<string, { first: number; last: number; ms: number }>();
  for (const s of sessions) {
    const e = span.get(s.bookId);
    if (!e) span.set(s.bookId, { first: s.start, last: s.end, ms: s.ms });
    else {
      e.first = Math.min(e.first, s.start);
      e.last = Math.max(e.last, s.end);
      e.ms += s.ms;
    }
  }

  const out = new Map<string, ReadEntry>();

  for (const b of books) {
    const sp = span.get(b.id);
    out.set(b.id, {
      key: b.id,
      title: b.title,
      author: b.author,
      hue: b.hue,
      bookId: b.id,
      startedAt: sp?.first ?? null,
      finishedAt: b.finishedAt ?? null,
      lastReadAt: sp?.last ?? null,
      percent: b.percent,
      ms: sp?.ms ?? 0,
    });
  }

  for (const c of cards) {
    const linked = c.bookId ? out.get(c.bookId) : undefined;
    if (linked) {
      /* One book. Either shelf may be the one that finished it — the card
         when the last chapter was read on paper — so the earlier finish
         date and the further position win. */
      linked.cardId = c.id;
      linked.startedAt ??= c.addedAt;
      if (c.finishedAt && (!linked.finishedAt || c.finishedAt < linked.finishedAt)) {
        linked.finishedAt = c.finishedAt;
      }
      linked.percent = Math.max(linked.percent, c.percent);
      continue;
    }
    const key = `device:${c.id}`;
    const sp = span.get(key);
    out.set(key, {
      key,
      title: c.title,
      author: c.author,
      hue: c.hue,
      cardId: c.id,
      startedAt: sp?.first ?? c.addedAt,
      finishedAt: c.finishedAt ?? null,
      lastReadAt: sp?.last ?? null,
      percent: c.percent,
      ms: sp?.ms ?? 0,
    });
  }

  /* A finished book was necessarily begun, even if every session it had
     was deleted — start it no later than it ended. */
  for (const e of out.values()) {
    if (e.finishedAt && (e.startedAt == null || e.startedAt > e.finishedAt)) {
      e.startedAt = e.finishedAt;
    }
  }

  return [...out.values()].filter((e) => e.startedAt != null || e.finishedAt != null);
}

const yearStart = (year: number): number => new Date(year, 0, 1).getTime();
const yearEnd = (year: number): number => new Date(year + 1, 0, 1).getTime();

export const yearOf = (t: number): number => new Date(t).getFullYear();

export interface YearSummary {
  year: number;
  goal: number;
  /** finished in this year, earliest first */
  finished: ReadEntry[];
  /** begun and not finished by the year's end, touched in the year — most
      recent first. For a past year, what was carried over into the next. */
  reading: ReadEntry[];
  /** how many the goal asks for by `now` at an even pace (fractional) */
  expected: number;
  /** finished minus expected, rounded to whole books */
  ahead: number;
  /** days per book needed from here to meet the goal; null when met or over */
  daysPerBook: number | null;
  /** finished per month, Jan..Dec */
  byMonth: number[];
}

export function yearSummary(
  log: ReadEntry[],
  year: number,
  goal: number,
  now = Date.now()
): YearSummary {
  const from = yearStart(year);
  const to = yearEnd(year);

  const finished = log
    .filter((e) => e.finishedAt != null && e.finishedAt >= from && e.finishedAt < to)
    .sort((a, b) => (a.finishedAt as number) - (b.finishedAt as number));

  const reading = log
    .filter(
      (e) =>
        (e.finishedAt == null || e.finishedAt >= to) &&
        (e.startedAt ?? 0) < to &&
        Math.max(e.lastReadAt ?? 0, e.startedAt ?? 0) >= from
    )
    .sort(
      (a, b) =>
        Math.max(b.lastReadAt ?? 0, b.startedAt ?? 0) - Math.max(a.lastReadAt ?? 0, a.startedAt ?? 0)
    );

  const byMonth = Array.from({ length: 12 }, () => 0);
  for (const e of finished) byMonth[new Date(e.finishedAt as number).getMonth()]++;

  const clampedNow = Math.min(Math.max(now, from), to);
  const elapsed = (clampedNow - from) / (to - from);
  const expected = goal * elapsed;
  const left = goal - finished.length;
  const daysLeft = (to - clampedNow) / 86_400_000;

  return {
    year,
    goal,
    finished,
    reading,
    expected,
    ahead: Math.round(finished.length - expected),
    daysPerBook: left > 0 && daysLeft > 0 ? daysLeft / left : null,
    byMonth,
  };
}

/** Where a span sits on a year's axis, as fractions 0–1, or null when it
    does not touch the year. An open span runs to `now`. */
export function spanInYear(
  startedAt: number,
  finishedAt: number | null,
  year: number,
  now = Date.now()
): { left: number; width: number; openStart: boolean; openEnd: boolean } | null {
  const from = yearStart(year);
  const to = yearEnd(year);
  const end = finishedAt ?? Math.min(now, to);
  if (end < from || startedAt >= to) return null;
  const a = Math.max(startedAt, from);
  const b = Math.min(end, to);
  const total = to - from;
  return {
    left: (a - from) / total,
    width: Math.max((b - a) / total, 0.004),
    openStart: startedAt < from,
    openEnd: finishedAt == null || finishedAt >= to,
  };
}
