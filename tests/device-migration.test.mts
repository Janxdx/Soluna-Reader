/* Dexie v7: taking the page numbers out of a shelf that already has data.

   This is the one piece of the rewrite that runs exactly once per device and
   cannot be re-run if it gets it wrong, so it is worth a test of its own. A
   v6 database is built by hand with the old shape, the app's own schema is
   then opened on top of it, and what comes out the far side is checked.

   What the conversion is for: a page count you entered was your best guess at
   the shape of the book, and the proportion it implies is a fair place to
   stand until the next scan replaces it with a real one. */

import 'fake-indexeddb/auto';
import Dexie from 'dexie';

let fails = 0;
const check = (name: string, cond: boolean, extra = '') => {
  if (cond) console.log(`ok   ${name}`);
  else { fails++; console.log(`FAIL ${name} ${extra}`); }
};

/* ── a database as v6 left it ──────────────────────────────────────── */

const old = new Dexie('soluna');
old.version(6).stores({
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
await old.open();

const card = (id: string, extra: Record<string, unknown>) => ({
  id, title: id, author: 'A', hue: 1, addedAt: 1000, updatedAt: 2000, ...extra,
});

await old.table('deviceBooks').bulkPut([
  // 300 pages, body from page 1, read to 150 — squarely half way
  card('plain', { pages: 300, startPage: 1, currentPage: 150 }),
  // front matter discounted: pages 17…400 is the body, and 117 is 101 in
  card('frontmatter', { pages: 400, startPage: 17, currentPage: 117 }),
  // never opened
  card('unread', { pages: 300, startPage: 1, currentPage: 0 }),
  // a card that had an exact position already — a scan, under the old shape
  card('scanned', {
    pages: 300, startPage: 1, currentPage: 150,
    currentLocus: { spineIndex: 2, wordIndex: 4242, percent: 0.63 },
  }),
]);

await old.table('deviceSessions').bulkPut([
  { uid: 's1', deviceBookId: 'plain', start: 10, end: 20, ms: 10, fromPage: 100, toPage: 150, pages: 50, words: 13_000, updatedAt: 20 },
  { uid: 's2', deviceBookId: 'scanned', start: 30, end: 40, ms: 10, fromPage: 0, toPage: 150, pages: 150, words: 39_000, updatedAt: 40,
    toSpineIndex: 2, toWordIndex: 4242, toPercent: 0.63 },
]);
old.close();

/* ── open it as v7 ─────────────────────────────────────────────────── */

const ROOT = new URL('../src', import.meta.url).pathname;
const { db } = await import(`${ROOT}/db/index.ts`);
await db.open();

const get = async (id: string) => (await db.deviceBooks.get(id)) as any;

{
  const b = await get('plain');
  check('a page position becomes a fraction', Math.abs(b.locus.percent - 0.5) < 1e-9, String(b.locus?.percent));
  check('backdated to when the card last changed', b.locusAt === 2000, String(b.locusAt));
  check('and the page numbers are gone',
    b.pages === undefined && b.startPage === undefined && b.currentPage === undefined,
    JSON.stringify(b));
}

{
  const b = await get('frontmatter');
  check('front matter is still discounted, once, on the way out',
    Math.abs(b.locus.percent - 101 / 384) < 1e-9, String(b.locus?.percent));
}

{
  const b = await get('unread');
  check('a card never opened gets no position rather than 0%',
    b.locus === undefined && b.locusAt === undefined, JSON.stringify(b));
}

{
  const b = await get('scanned');
  check('an exact position wins over the page arithmetic',
    b.locus.percent === 0.63 && b.locus.wordIndex === 4242, JSON.stringify(b.locus));
  check('and the old field is cleared', b.currentLocus === undefined);
}

{
  const rows = (await db.deviceSessions.toArray()) as any[];
  const s1 = rows.find((r) => r.uid === 's1');
  const s2 = rows.find((r) => r.uid === 's2');
  check('sessions keep their time and their words',
    s1.ms === 10 && s1.words === 13_000, JSON.stringify(s1));
  check('and lose their page span',
    s1.fromPage === undefined && s1.toPage === undefined && s1.pages === undefined,
    JSON.stringify(s1));
  check('a session that ended on a scan keeps where that was',
    s2.to.percent === 0.63 && s2.to.wordIndex === 4242, JSON.stringify(s2.to));
  check('a session without one simply has no end position', s1.to === undefined);
}

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILURES`);
process.exit(fails ? 1 : 0);
