/* The Worker's push and pull, run against a real SQLite.

   `sync-merge.test.mts` covers the client half of the merge; this is the
   other half, which is SQL and so cannot be checked by anything that does
   not execute it. D1 is SQLite, and Node ships one, so `worker/schema.sql`
   is loaded as-is and `push`/`pull` from `worker/data.ts` run unmodified
   against a thin stand-in for the D1 binding.

   The scenario at the centre is the one that lost two reading positions on
   2026-12-21: a phone reads offline; an iPad that has not synced for weeks
   comes online first, holding a copy of the card pulled by a build too old
   to keep its page fields, and pushes that copy with a fresh `updated_at`;
   the phone's real reading arrives afterwards and is refused for being
   older. */

import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('..', import.meta.url).pathname;

let fails = 0;
const check = (name: string, cond: boolean, extra = '') => {
  if (cond) console.log(`ok   ${name}`);
  else {
    fails++;
    console.log(`FAIL ${name} ${extra}`);
  }
};

/* ── a D1 binding over node:sqlite ─────────────────────────────────── */

const sql = new DatabaseSync(':memory:');
sql.exec(readFileSync(fileURLToPath(new URL('../worker/schema.sql', import.meta.url)), 'utf8'));

class Stmt {
  args: unknown[] = [];
  text: string;
  constructor(text: string) {
    this.text = text;
  }
  bind(...args: unknown[]) {
    const s = new Stmt(this.text);
    s.args = args.map((a) => (typeof a === 'boolean' ? (a ? 1 : 0) : a));
    return s;
  }
  exec(): { results: Record<string, unknown>[] } {
    const st = sql.prepare(this.text);
    if (/^\s*(select|with)/i.test(this.text) || /\breturning\b/i.test(this.text)) {
      return { results: st.all(...(this.args as never[])) as Record<string, unknown>[] };
    }
    st.run(...(this.args as never[]));
    return { results: [] };
  }
  async first<T>() {
    return (this.exec().results[0] ?? null) as T | null;
  }
  async all() {
    return this.exec();
  }
  async run() {
    return this.exec();
  }
}

const DB = {
  prepare: (text: string) => new Stmt(text),
  async batch(stmts: Stmt[]) {
    sql.exec('begin');
    try {
      const out = stmts.map((s) => s.exec());
      sql.exec('commit');
      return out;
    } catch (e) {
      sql.exec('rollback');
      throw e;
    }
  },
};

const env = { DB } as never;
const user = { id: 'u1', email: 'r@example.com' } as never;
sql.prepare(
  `insert into users (id, email, email_key, created_at, verified_at, seq) values ('u1','r@example.com','r@example.com',0,0,0)`
).run();

const { push, pull } = await import(`${ROOT}worker/data.ts`);

/* ── fixtures ──────────────────────────────────────────────────────── */

const card = (over: Record<string, unknown> = {}) => ({
  user_id: 'u1',
  id: 'hp',
  title: "Harry Potter and the Philosopher's Stone",
  author: 'J. K. Rowling',
  book_id: null,
  link_pinned: false,
  device: null,
  added_at: 1,
  finished_at: null,
  hue: 0,
  locus_spine: null,
  locus_word: null,
  locus_percent: null,
  locus_at: null,
  paper_pages: 400,
  paper_page: 0,
  isbn: '9781408845646',
  updated_at: 1,
  deleted: false,
  ...over,
});

const serverCard = async (id = 'hp') =>
  ((await pull(env, user, 0)).deviceBooks as Record<string, unknown>[]).find((r) => r.id === id);

/* ── 1 ─ the incident ──────────────────────────────────────────────── */

// the card as it stood before the flight: page 328, placed at t=100
await push(env, user, { deviceBooks: [card({ paper_page: 328, locus_at: 100, updated_at: 100 })] });

// the iPad: a copy pulled by an old build — no pages, no ISBN, no stamp —
// touched automatically on boot, so its updated_at is the newest of all
await push(env, user, {
  deviceBooks: [card({ paper_pages: null, paper_page: null, isbn: null, locus_at: null, updated_at: 900 })],
});
{
  const row = await serverCard();
  check('a copy that never held the page count does not erase it',
    row?.paper_pages === 400 && row?.paper_page === 328, JSON.stringify(row));
  check('nor the ISBN', row?.isbn === '9781408845646');
}

// the phone lands: page 390, read at t=500, so its row is older than the iPad's
await push(env, user, { deviceBooks: [card({ paper_page: 390, locus_at: 500, updated_at: 500 })] });
{
  const row = await serverCard();
  check('reading done offline is not refused for arriving second',
    row?.paper_page === 390 && row?.locus_at === 500, JSON.stringify(row));
  check('while the labels still follow updated_at', row?.updated_at === 900);
}

// a stale copy with an older stamp cannot wind the page back
await push(env, user, { deviceBooks: [card({ paper_page: 328, locus_at: 100, updated_at: 950 })] });
check('an older page on a newer row does not wind the place back',
  (await serverCard())?.paper_page === 390);

/* ── 2 ─ a page count can still be removed, on purpose ──────────────── */

await push(env, user, { deviceBooks: [card({ id: 'p2', paper_pages: 200, paper_page: 20, locus_at: 10, updated_at: 10 })] });
await push(env, user, { deviceBooks: [card({ id: 'p2', paper_pages: 0, paper_page: 20, locus_at: 10, updated_at: 20 })] });
check('0 says "no page count", where null says "not known here"',
  (await serverCard('p2'))?.paper_pages === 0);

/* ── 3 ─ the same for a scanned locus ──────────────────────────────── */

const scanned = (over: Record<string, unknown>) =>
  card({ id: 'med', paper_pages: null, paper_page: null, isbn: null, book_id: 'lib-med', ...over });

await push(env, user, { deviceBooks: [scanned({ locus_spine: 6, locus_word: 13985, locus_percent: 0.25, locus_at: 300, updated_at: 300 })] });
await push(env, user, { deviceBooks: [scanned({ title: 'Meditations (renamed)', updated_at: 800 })] });
{
  const row = await serverCard('med');
  check('a newer row with no locus leaves the scanned one standing',
    row?.locus_percent === 0.25 && row?.locus_word === 13985 && row?.locus_at === 300, JSON.stringify(row));
  check('and still renames the card', row?.title === 'Meditations (renamed)');
}
await push(env, user, { deviceBooks: [scanned({ locus_spine: 7, locus_word: 100, locus_percent: 0.3, locus_at: 600, updated_at: 600 })] });
{
  const row = await serverCard('med');
  check('a later scan on an older row still lands',
    row?.locus_percent === 0.3 && row?.locus_at === 600 && row?.title === 'Meditations (renamed)',
    JSON.stringify(row));
}
await push(env, user, { deviceBooks: [scanned({ locus_spine: 1, locus_word: 1, locus_percent: 0.1, locus_at: 200, updated_at: 999 })] });
check('an earlier scan on a newer row does not',
  (await serverCard('med'))?.locus_percent === 0.3);

/* ── 4 ─ an old build, which sends pages but never a stamp ──────────── */

await push(env, user, { deviceBooks: [card({ id: 'old', paper_page: 10, updated_at: 10 })] });
await push(env, user, { deviceBooks: [card({ id: 'old', paper_page: 50, updated_at: 20 })] });
check('without stamps the row guard still moves the page', (await serverCard('old'))?.paper_page === 50);
await push(env, user, { deviceBooks: [card({ id: 'old', paper_page: 5, updated_at: 15 })] });
check('and still refuses a stale one', (await serverCard('old'))?.paper_page === 50);

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`);
process.exit(fails === 0 ? 0 : 1);
