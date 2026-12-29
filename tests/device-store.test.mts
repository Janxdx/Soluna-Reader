/* The reader shelf's store, exercised against a real (fake) IndexedDB.

   What is being pinned down here is the rule that replaced "progress only
   moves forward": position comes from a scan, and where the two shelves
   disagree the *later* statement wins rather than the further one. The old
   rule existed because a position derived from a hand-typed page count could
   not be trusted; a scan can, so turning back to re-read now does what it
   says instead of being silently refused. */

import 'fake-indexeddb/auto';
const ROOT = new URL('../src', import.meta.url).pathname;

// zustand stores touch window/localStorage; give them a minimal home
(globalThis as any).window = globalThis;
const events: string[] = [];
(globalThis as any).dispatchEvent = (e: Event) => { events.push(e.type); return true; };
(globalThis as any).addEventListener = () => {};
import { webcrypto } from 'node:crypto';
(globalThis as any).crypto ??= webcrypto;
(globalThis as any).navigator ??= {};

const { db } = await import(`${ROOT}/db/index.ts`);
const { useDevice } = await import(`${ROOT}/store/device.ts`);
const { useLibrary } = await import(`${ROOT}/store/library.ts`);
const { percentToLocus } = await import(`${ROOT}/engine/device.ts`);

let fails = 0;
const check = (name: string, cond: boolean, extra = '') => {
  if (cond) console.log(`ok   ${name}`);
  else { fails++; console.log(`FAIL ${name} ${extra}`); }
};

// a library book: 3 chapters, 100k words
const spine = [
  { idref: 'a', href: 'a', linear: true, words: 30_000 },
  { idref: 'b', href: 'b', linear: true, words: 40_000 },
  { idref: 'c', href: 'c', linear: true, words: 30_000 },
];
const at = (p: number) => ({ ...percentToLocus(spine, p), percent: p });

await db.books.put({
  id: 'lib1',
  meta: { title: 'The Dispossessed', author: 'Ursula K. Le Guin', subjects: [] },
  spine, toc: [], totalWords: 100_000, addedAt: Date.now(), hue: 20, updatedAt: Date.now(),
});
await useLibrary.getState().load();
await useDevice.getState().load();

/* ── 1 ─ a card links itself, and asks for no numbers ─────────────── */

const id = await useDevice.getState().addBook({
  title: 'The Dispossessed: An Ambiguous Utopia',
  author: 'Le Guin, Ursula K.',
});
let book = (await db.deviceBooks.get(id))!;
check('auto-linked on add', book.bookId === 'lib1', String(book.bookId));
check('and starts with no position at all', book.locus === undefined, JSON.stringify(book.locus));

/* ── 2 ─ the timer survives a "reload": state lives in the database ─ */

await useDevice.getState().start(id);
await useDevice.getState().pause();
const saved = (await db.settings.get('device.timer'))!.value as any;
check('timer persisted', saved.deviceBookId === id && saved.runningSince === null);
await useDevice.getState().resume();

/* ── 3 ─ a session is two scans, and the words between them ───────── */

await useDevice.getState().finish(at(0.25));
book = (await db.deviceBooks.get(id))!;
check('the scan places the card', Math.abs((book.locus?.percent ?? 0) - 0.25) < 1e-9);
check('and stamps when it was placed', (book.locusAt ?? 0) > 0);

let prog = await db.progress.get('lib1');
check('the library follows the scan', Math.abs(prog!.percent - 0.25) < 1e-9, String(prog!.percent));
check('landing in the chapter that fraction falls in',
  prog!.spineIndex === 0 && prog!.wordIndex === 25_000,
  `spine ${prog!.spineIndex} word ${prog!.wordIndex}`);

let mirrors = await db.sessions.toArray();
check('one mirrored library session', mirrors.length === 1, String(mirrors.length));
check('attributed to the linked book', mirrors[0].bookId === 'lib1');
check('marked as read elsewhere', mirrors[0].source === 'device');
/* the card had no position when the timer started, so there is no distance
   to measure — the first scan places you, the second one measures you */
check('the first session has no words to claim', mirrors[0].words === 0, String(mirrors[0].words));

await useDevice.getState().start(id);
await useDevice.getState().finish(at(0.4));
mirrors = (await db.sessions.toArray()).sort((a: any, b: any) => a.start - b.start);
check('the second session is measured between the two scans',
  mirrors[1].words === 15_000, String(mirrors[1].words));

/* ── 4 ─ the later statement wins, in both directions ─────────────── */

// the app reads on, after the scan
await new Promise((r) => setTimeout(r, 5));
await useLibrary.getState().saveProgress({
  bookId: 'lib1', spineIndex: 2, wordIndex: 0, percent: 0.7, updatedAt: Date.now(),
});
await new Promise((r) => setTimeout(r, 5));
book = (await db.deviceBooks.get(id))!;
check('reading in the app carries the card along',
  Math.abs((book.locus?.percent ?? 0) - 0.7) < 1e-9, String(book.locus?.percent));

// and now a scan that goes *back* — re-reading a chapter
await new Promise((r) => setTimeout(r, 5));
await useDevice.getState().setPosition(id, at(0.55));
prog = await db.progress.get('lib1');
check('a scan may move the library backwards, because a scan is a statement',
  Math.abs(prog!.percent - 0.55) < 1e-9, String(prog!.percent));

// a session backfilled for last week must not disturb this morning's scan
await useDevice.getState().logManual({
  deviceBookId: id,
  start: Date.now() - 7 * 86_400_000,
  ms: 1_800_000,
  from: at(0.1),
  to: at(0.2),
});
book = (await db.deviceBooks.get(id))!;
check('a backfilled session does not rewind a newer scan',
  Math.abs((book.locus?.percent ?? 0) - 0.55) < 1e-9, String(book.locus?.percent));
check('but it still counts as reading',
  (await db.deviceSessions.where('deviceBookId').equals(id).toArray()).length === 3);
check('with its own words measured',
  (await db.sessions.toArray()).some((s: any) => s.words === 10_000));

/* ── 5 ─ an unlinked card keeps time and nothing else ─────────────── */

const orphan = await useDevice.getState().addBook({ title: 'Middlemarch', author: 'George Eliot' });
check('no library book, no link', (await db.deviceBooks.get(orphan))!.bookId === undefined);
await useDevice.getState().logManual({
  deviceBookId: orphan, start: Date.now(), ms: 1_800_000,
});
const orphanMirror = (await db.sessions.toArray()).find((s: any) => s.bookId === `device:${orphan}`);
check('its time still reaches the statistics', orphanMirror?.ms === 1_800_000);
check('but it claims no words', orphanMirror?.words === 0);
check('and the card still has no position', (await db.deviceBooks.get(orphan))!.locus === undefined);

/* ── 6 ─ the manual catch-up ──────────────────────────────────────── */

await db.books.put({
  id: 'lib3',
  meta: { title: 'Middlemarch', author: 'George Eliot', subjects: [] },
  spine, toc: [], totalWords: 100_000, addedAt: Date.now(), hue: 7, updatedAt: Date.now(),
});
await db.progress.put({ bookId: 'lib3', spineIndex: 0, wordIndex: 0, percent: 0.25, updatedAt: Date.now() });
await useLibrary.getState().load();

const result = await useDevice.getState().reconcile();
check('reconcile links what the matcher can now see', result.linked === 1, JSON.stringify(result));
book = (await db.deviceBooks.get(orphan))!;
check('and the card catches up with the library',
  book.bookId === 'lib3' && Math.abs((book.locus?.percent ?? 0) - 0.25) < 1e-9,
  `${book.bookId} ${book.locus?.percent}`);
check('running it again changes nothing',
  JSON.stringify(await useDevice.getState().reconcile()) === '{"linked":0,"moved":0}');

/* ── 7 ─ deleting takes the mirrors with it ───────────────────────── */

const before = (await db.sessions.toArray()).length;
await useDevice.getState().removeBook(id);
check('mirrors removed with the book',
  (await db.sessions.toArray()).length === before - 3,
  String((await db.sessions.toArray()).length));
check('tombstones written for sync',
  (await db.tombstones.toArray()).length === 4,
  JSON.stringify((await db.tombstones.toArray()).map((t: any) => t.key)));

/* ── 8 ─ paper, counted in its own pages, and kept to itself ──────── */

/* Same title and author as the library book: a page-counted card must
   still not link, because linking would swap the pages for a scan. */
const paperId = await useDevice.getState().addBook({
  title: 'The Dispossessed',
  author: 'Ursula K. Le Guin',
  paperPages: 320,
  paperPage: 40,
});
let paper = (await db.deviceBooks.get(paperId))!;
check('a page-counted card is not auto-linked', paper.bookId === undefined, String(paper.bookId));
check('and keeps its pages', paper.paperPages === 320 && paper.paperPage === 40);
check('autoLink leaves it alone too', (await useDevice.getState().autoLink()) === 0);

const libBefore = await db.progress.get('lib1');
await useDevice.getState().start(paperId);
await useDevice.getState().finish(undefined, '', 72);
paper = (await db.deviceBooks.get(paperId))!;
check('the page you stopped on becomes your place', paper.paperPage === 72, String(paper.paperPage));
const paperSessions = await db.deviceSessions.where('deviceBookId').equals(paperId).toArray();
check('the session carries both ends',
  paperSessions.length === 1 && paperSessions[0].paperFrom === 40 && paperSessions[0].paperTo === 72,
  JSON.stringify(paperSessions.map((s: any) => [s.paperFrom, s.paperTo])));
check('and has no locus — pages are not text positions', paper.locus === undefined);
const libAfter = await db.progress.get('lib1');
check('the library did not move', JSON.stringify(libBefore) === JSON.stringify(libAfter));

/* Backfilling an older session must not wind the page back. */
await useDevice.getState().logManual({
  deviceBookId: paperId, start: Date.now() - 5 * 86_400_000, ms: 1_800_000, paperFrom: 10, paperTo: 30,
});
paper = (await db.deviceBooks.get(paperId))!;
check('a backfilled session leaves the page where it is', paper.paperPage === 72, String(paper.paperPage));

await useDevice.getState().setPage(paperId, 999);
paper = (await db.deviceBooks.get(paperId))!;
check('a page past the end is clamped and finishes the book',
  paper.paperPage === 320 && paper.finishedAt != null, String(paper.paperPage));

/* ── the end of a session asks for a sync at once ─────────────────── */

const ended = () => events.filter((e) => e === 'soluna:session-ended').length;
const timedId = await useDevice.getState().addBook({ title: 'Announced', author: 'Nobody' });
events.length = 0;
await useDevice.getState().start(timedId);
check('starting a session does not announce its end', ended() === 0);
await useDevice.getState().finish();
check('finishing a reader session announces it, once', ended() === 1, String(ended()));

events.length = 0;
await useLibrary.getState().recordSession({
  bookId: 'lib1', start: Date.now() - 60_000, end: Date.now(), ms: 60_000, words: 200,
});
check('so does a session read in the app', ended() === 1, String(ended()));
await useLibrary.getState().recordSession({
  bookId: 'lib1', start: Date.now() - 1000, end: Date.now(), ms: 1000, words: 0,
});
check('an accidental open does not', ended() === 1, String(ended()));

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILURES`);
process.exit(fails ? 1 : 0);
