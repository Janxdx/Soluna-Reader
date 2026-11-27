import {
  percentToLocus, locusToPercent, wordsBetween, wordsPerHour, remaining, findMatch,
  countsPages, clampPage, paperPercent, pagesIn, paperRemaining, validPages,
  type Locus,
} from '../src/engine/device.ts';

let fails = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { fails++; console.log(`FAIL ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }
  else console.log(`ok   ${name}`);
};
const near = (name: string, got: number, want: number, tol = 1e-9) => {
  const ok = Math.abs(got - want) <= tol;
  if (!ok) { fails++; console.log(`FAIL ${name}: got ${got} want ~${want}`); }
  else console.log(`ok   ${name}`);
};
const ok = (name: string, cond: boolean, detail = '') => {
  if (!cond) { fails++; console.log(`FAIL ${name}${detail ? ': ' + detail : ''}`); }
  else console.log(`ok   ${name}`);
};

/* ── positions ─────────────────────────────────────────────────────

   Three chapters, 30k / 40k / 30k words. Every position in this file is a
   place in that text, never a page: there are no page numbers left in this
   module to test, which is the point of the rewrite. */

const spine = [
  { idref: 'a', href: 'a', linear: true, words: 30_000 },
  { idref: 'b', href: 'b', linear: true, words: 40_000 },
  { idref: 'c', href: 'c', linear: true, words: 30_000 },
];

eq('the start of the book', percentToLocus(spine, 0), { spineIndex: 0, wordIndex: 0, percent: 0 });
eq('a third of the way in lands in chapter two',
  percentToLocus(spine, 1 / 3).spineIndex, 1);
eq('and at the right word of it',
  percentToLocus(spine, 0.5).spineIndex === 1 && percentToLocus(spine, 0.5).wordIndex === 20_000,
  true);
eq('the very end stays inside the last chapter',
  percentToLocus(spine, 1), { spineIndex: 2, wordIndex: 29_999, percent: 1 });
eq('past the end is clamped', percentToLocus(spine, 4).percent, 1);
eq('before the start is clamped', percentToLocus(spine, -2).percent, 0);
eq('a book with no words has a position anyway',
  percentToLocus([], 0.5), { spineIndex: 0, wordIndex: 0, percent: 0.5 });

near('a locus reads back as the fraction it came from',
  locusToPercent(spine, 1, 20_000), 0.5);
near('the first word of the second chapter', locusToPercent(spine, 1, 0), 0.3);
eq('a spine index past the end does not throw', locusToPercent(spine, 99, 0) <= 1, true);

/* round trip */
for (const p of [0, 0.17, 0.5, 0.83]) {
  const l = percentToLocus(spine, p);
  near(`round trip at ${p}`, locusToPercent(spine, l.spineIndex, l.wordIndex), p, 1e-6);
}

/* ── the distance between two scans ────────────────────────────────

   The only exact measurement of reading the app has. Everything that used to
   be `pages read × assumed words per page` is this now. */

const at = (percent: number): Locus => ({ ...percentToLocus(spine, percent), percent });

eq('words between two positions', wordsBetween(100_000, at(0.2), at(0.35)), 15_000);
eq('a session that went backwards is worth nothing, not a negative',
  wordsBetween(100_000, at(0.5), at(0.4)), 0);
eq('no end scan means no words', wordsBetween(100_000, at(0.2), undefined), 0);
eq('no start scan means no words', wordsBetween(100_000, undefined, at(0.2)), 0);
eq('an unlinked book has no length to measure against',
  wordsBetween(0, at(0.2), at(0.35)), 0);

/* ── pace ──────────────────────────────────────────────────────────── */

const HOUR = 3_600_000;
const DAY = 86_400_000;
const session = (daysAgo: number, ms: number, words: number) =>
  ({ ms, words, start: Date.now() - daysAgo * DAY });

eq('no sessions, no pace', wordsPerHour([]), 0);
eq('a session too short to mean anything is ignored',
  wordsPerHour([session(0, 30_000, 500)]), 0);
eq('a session with no words is ignored',
  wordsPerHour([session(0, HOUR, 0)]), 0);
near('one honest hour reads back as itself',
  wordsPerHour([session(0, HOUR, 12_000)]), 12_000, 1);

/* recency: two equal-length sessions a fortnight apart, the newer one twice
   as fast. The half-life is 14 days, so the older counts half as much and
   the answer sits two thirds of the way towards the newer one. */
near('recent reading weighs more',
  wordsPerHour([session(0, HOUR, 12_000), session(14, HOUR, 6_000)]),
  (12_000 + 6_000 * 0.5) / 1.5, 2);

/* ── what's left ───────────────────────────────────────────────────── */

{
  const r = remaining(100_000, 0.4, [session(0, HOUR, 12_000)]);
  eq('words left', r.words, 60_000);
  ok('and how long that takes', r.ms != null && Math.abs(r.ms - 5 * HOUR) < HOUR / 60, String(r.ms));
}
{
  const r = remaining(100_000, 0.4, []);
  eq('without a pace it still knows how much is left', r.words, 60_000);
  eq('but refuses to say how long', r.ms, null);
  eq('and refuses to name a date', r.finishAt, null);
}
{
  const r = remaining(undefined, 0.4, [session(0, HOUR, 12_000)]);
  eq('an unlinked book has nothing left to count', r.words, 0);
  eq('and says so rather than guessing a length', r.ms, null);
}
{
  /* a fortnight of an hour a day: the finish date is real */
  const habit = [0, 1, 2, 3, 4, 5, 6].map((d) => session(d, HOUR, 12_000));
  const r = remaining(100_000, 0.5, habit);
  ok('a steady habit yields a finishing date', r.finishAt != null);
  ok('and it is in the future', (r.finishAt ?? 0) > Date.now());
}

/* ── matching a reader card to a library book ─────────────────────── */

const lib = [
  { id: 'x', title: 'The Dispossessed: An Ambiguous Utopia', author: 'Le Guin, Ursula K.' },
  { id: 'y', title: 'A Wizard of Earthsea', author: 'Ursula K. Le Guin' },
  { id: 'z', title: 'Solaris', author: 'Stanisław Lem' },
];

eq('subtitle dropped', findMatch({ title: 'The Dispossessed', author: 'Ursula K. Le Guin' }, lib), 'x');
eq('surname order does not matter', findMatch({ title: 'A Wizard of Earthsea', author: 'Le Guin' }, lib), 'y');
eq('accents folded', findMatch({ title: 'Solaris', author: 'Stanislaw Lem' }, lib), 'z');
eq('a different author is a different book',
  findMatch({ title: 'Solaris', author: 'Tarkovsky' }, lib), null);
eq('two candidates is no match',
  findMatch({ title: 'Solaris', author: '' }, [...lib, { id: 'w', title: 'Solaris', author: '' }]), null);
eq('a title too short to be sure about', findMatch({ title: 'It', author: '' }, lib), null);
eq('smith vs hammersmith',
  findMatch({ title: 'Book One', author: 'Smith' }, [{ id: 'q', title: 'Book One', author: 'Jane Hammersmith' }]), null);
eq('missing author on one side still links',
  findMatch({ title: 'The Dispossessed', author: '' }, lib), 'x');


/* ── paper, in its own pages ───────────────────────────────────────
   A paper card is counted in the pages of the copy in hand, and only
   while it has no library book — a link means the scan model applies. */

ok('a page count is a whole number of at least one',
  validPages(320) && !validPages(0) && !validPages(12.5) && !validPages(NaN));
ok('an unlinked card with pages counts pages', countsPages({ paperPages: 320 }));
ok('a linked one never does', !countsPages({ paperPages: 320, bookId: 'x' }));
ok('nor one without a count', !countsPages({}));
eq('a page is clamped into the book', [clampPage(-3, 300), clampPage(450, 300), clampPage(12.4, 300)], [0, 300, 12]);
near('fraction through', paperPercent({ paperPages: 400, paperPage: 100 }), 0.25);
eq('turning back reads zero pages, not negative', pagesIn({ ms: 1, start: 0, paperFrom: 80, paperTo: 60 }), 0);

const hour = 3_600_000;
const paced = paperRemaining({ paperPages: 300, paperPage: 100 }, [
  { ms: hour, start: Date.now() - 86_400_000, paperFrom: 60, paperTo: 100 },
]);
eq('pages left', paced.pages, 200);
near('pace from this book alone', paced.pagesPerHour, 40, 1);
near('and the time the rest takes', paced.ms ?? 0, 5 * hour, 0.2 * hour);
eq('no sessions, no projection', paperRemaining({ paperPages: 300 }, []).ms, null);

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILURES`);
process.exit(fails ? 1 : 0);
