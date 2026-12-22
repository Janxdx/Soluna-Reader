/* The reading year: one log from two shelves, and how a year is counted. */

import { readingLog, spanInYear, yearSummary } from '../src/engine/goals.ts';

let fails = 0;
const ok = (name: string, cond: boolean, detail = '') => {
  if (!cond) { fails++; console.log(`FAIL ${name}${detail ? ': ' + detail : ''}`); }
  else console.log(`ok   ${name}`);
};

const t = (y: number, m: number, d: number) => new Date(y, m - 1, d).getTime();

const log = readingLog(
  [
    // read in the app, finished in March
    { id: 'lib1', title: 'Solaris', author: 'Lem', addedAt: t(2025, 12, 1), finishedAt: t(2026, 3, 20), hue: 1, percent: 1 },
    // imported, never opened
    { id: 'lib2', title: 'Unopened', author: 'X', addedAt: t(2026, 1, 5), hue: 2, percent: 0 },
    // started in the app, finished on paper via the linked card
    { id: 'lib3', title: 'Stoner', author: 'Williams', addedAt: t(2026, 2, 1), hue: 3, percent: 0.4 },
  ],
  [
    { id: 'c1', title: 'Stoner', author: 'Williams', addedAt: t(2026, 4, 1), finishedAt: t(2026, 5, 2), hue: 3, bookId: 'lib3', percent: 1 },
    // paper only, in progress, added without a session
    { id: 'c2', title: 'Middlemarch', author: 'Eliot', addedAt: t(2026, 6, 10), hue: 4, percent: 0.3 },
  ],
  [
    { bookId: 'lib1', start: t(2025, 12, 28), end: t(2025, 12, 28) + 3_600_000, ms: 3_600_000 },
    { bookId: 'lib1', start: t(2026, 3, 19), end: t(2026, 3, 19) + 3_600_000, ms: 3_600_000 },
    { bookId: 'lib3', start: t(2026, 2, 10), end: t(2026, 2, 10) + 1_800_000, ms: 1_800_000 },
  ]
);

ok('one entry per book — a linked card folds into its library book', log.length === 3, String(log.map((e) => e.key)));
ok('an unopened import is not on the log', !log.some((e) => e.key === 'lib2'));
const solaris = log.find((e) => e.key === 'lib1')!;
ok('started at the first session', solaris.startedAt === t(2025, 12, 28));
ok('time summed over sessions', solaris.ms === 7_200_000);
const stoner = log.find((e) => e.key === 'lib3')!;
ok('finished by the card counts for the book', stoner.finishedAt === t(2026, 5, 2));
ok('and remembers both shelves', stoner.cardId === 'c1' && stoner.bookId === 'lib3');
const mm = log.find((e) => e.key === 'device:c2')!;
ok('a paper card without sessions starts when added', mm.startedAt === t(2026, 6, 10));

const s = yearSummary(log, 2026, 12, t(2026, 7, 1));
ok('two finished in 2026, in order', s.finished.map((e) => e.key).join() === 'lib1,lib3');
ok('the one in progress is reading now', s.reading.map((e) => e.key).join() === 'device:c2');
ok('by month', s.byMonth[2] === 1 && s.byMonth[4] === 1 && s.byMonth.reduce((a, b) => a + b) === 2);
ok('half a year in, an even pace says ~6', Math.abs(s.expected - 6) < 0.1, String(s.expected));
ok('so two is four behind', s.ahead === -4, String(s.ahead));
ok('and ten books in ~184 days is one every ~18', Math.round(s.daysPerBook ?? 0) === 18, String(s.daysPerBook));

const last = yearSummary(log, 2025, 10, t(2026, 7, 1));
ok('nothing finished in 2025', last.finished.length === 0);
ok('a book finished next year was still being read at the end of this one',
  last.reading.map((e) => e.key).join() === 'lib1', String(last.reading.map((e) => e.key)));

const span = spanInYear(t(2025, 12, 28), t(2026, 3, 20), 2026)!;
ok('a book begun last year starts at the left edge', span.left === 0 && span.openStart);
ok('a span outside the year is not drawn', spanInYear(t(2024, 1, 1), t(2024, 2, 1), 2026) === null);
const open = spanInYear(t(2026, 6, 10), null, 2026, t(2026, 7, 1))!;
ok('an open span runs to now', open.openEnd && Math.abs(open.left + open.width - (t(2026, 7, 1) - t(2026, 1, 1)) / (t(2027, 1, 1) - t(2026, 1, 1))) < 1e-9);

console.log(fails ? `\n${fails} failing` : '\nall passing');
if (fails) process.exit(1);
