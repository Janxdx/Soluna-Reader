/* Looking a book up in the world.

   ─── why this is on the server ──────────────────────────────────────

   Four reasons, and each one on its own would be enough.

   Google Books does not send CORS headers, so a browser cannot call it at
   all. Open Library asks callers to identify themselves with a descriptive
   User-Agent and gives identified traffic a much higher ceiling — and
   User-Agent is a forbidden header name in `fetch`, so a browser physically
   cannot comply. A Google API key must not be shipped to a client. And the
   answer to "what does Der Prozess look like" is the same for every reader
   on earth, so caching it per user would be paying for the same lookup once
   per account.

   ─── the cache is not per user ──────────────────────────────────────

   `edition_cache` has no `user_id`, which makes it the only table in this
   schema that doesn't — worth stating plainly, because the discipline in
   worker/data.ts is that every statement carries its own `where user_id =
   ?` and this file deliberately does not. It is sound here precisely
   because nothing in the table came from a reader: it is a copy of a public
   catalogue record, keyed by a title and an author that any two people
   might both own. What *is* private is the fact that you looked — so the
   endpoint still requires a session, and nothing anywhere records who asked
   for which key.

   Covers live under a shared `editions/` prefix in R2 for the same reason,
   away from the per-user `${userId}/` objects that hold people's actual
   books.

   ─── what a lookup costs ────────────────────────────────────────────

   Up to two outbound requests on a miss — Open Library and Google, run
   together — to services that are free and would rather we didn't. No
   image is fetched here at all; a cover is always the EPUB's own, read
   straight off the device. So: a miss is cached forever when it found
   something, for a fortnight when it didn't (a book missing from a
   catalogue today may be in it next month, but retrying on every render
   would be rude), every outbound call has a hard timeout, and the endpoint
   sits behind its own rate limit binding — see RL_LOOKUP in limit.ts. */

import type { Env } from './env';
import { HttpError } from './http';

/* ── shapes and matching ───────────────────────────────────────────

   Imported from the front-end's engine rather than restated here, which is
   not the obvious choice for a Worker with its own tsconfig — but the
   alternative was tried and it is worse. A duplicated matcher drifts, and
   it drifts silently: the two copies typecheck independently, the tests
   only ever exercise one of them, and the symptom is a cover that is right
   on the shelf and wrong in the sheet. `src/engine/edition.ts` is pure
   TypeScript with no DOM and no imports, exactly so that it can be shared
   this way, and `tests/edition.test.mts` therefore covers both ends. */

import {
  MATCH_FLOOR,
  editionKey,
  normalizeIsbn,
  scoreCandidate,
  type EditionData,
} from '../src/engine/edition';

export type { EditionData };

/* Identifies us to the catalogues. Open Library asks for a name and a way
   to get in touch, and gives traffic that provides one a materially higher
   rate limit than traffic that doesn't. */
const UA = 'Soluna/1.0 (+https://readsoluna.com; reading app)';

/** No outbound call may hold a request open longer than this. */
const TIMEOUT_MS = 6000;

/** A found answer is kept for good; a miss is retried after a fortnight. */
const MISS_TTL = 14 * 24 * 60 * 60_000;

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': UA, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    /* Every caller treats a null as "this catalogue had nothing", which is
       also the right response to it being down: the lookup carries on to
       the next source and the reader gets a shelf rather than an error. */
    return null;
  }
}

interface Want {
  title: string;
  author: string;
  lang: string;
}

const score = (
  want: Want,
  got: { title: string; author: string; language?: string; hasCover?: boolean }
): number => scoreCandidate({ ...want, language: want.lang }, got);

/** Below this the app draws its own spine instead of showing a guess. */
const FLOOR = MATCH_FLOOR;

/* ── Open Library ──────────────────────────────────────────────────
   First because it is a non-profit with no key, no quota tier and a stable
   cover URL keyed by an id it returns inline. Weakest on recent German
   editions, which is what Google is for. */

interface OlDoc {
  title?: string;
  author_name?: string[];
  first_publish_year?: number;
  number_of_pages_median?: number;
  cover_i?: number;
  publisher?: string[];
  language?: string[];
  isbn?: string[];
  key?: string;
}

/* ISO 639-2/B, which is what Open Library indexes on, from the two-letter
   codes an EPUB declares. Only the languages this app is plausibly read in
   — an unknown code simply goes unrestricted rather than returning nothing. */
const OL_LANG: Record<string, string> = {
  de: 'ger',
  en: 'eng',
  fr: 'fre',
  es: 'spa',
  it: 'ita',
  nl: 'dut',
  pt: 'por',
  sv: 'swe',
  da: 'dan',
  no: 'nor',
  fi: 'fin',
  pl: 'pol',
  ru: 'rus',
  cs: 'cze',
  tr: 'tur',
};

async function fromOpenLibrary(want: Want): Promise<EditionData | null> {
  const q = new URLSearchParams({
    title: want.title,
    limit: '8',
    fields: 'title,author_name,first_publish_year,number_of_pages_median,cover_i,publisher,language,isbn,key',
  });
  if (want.author) q.set('author', want.author);

  const data = await getJson<{ docs?: OlDoc[] }>(`https://openlibrary.org/search.json?${q}`);
  const docs = data?.docs ?? [];
  if (!docs.length) return null;

  const olLang = OL_LANG[want.lang.slice(0, 2)];

  let best: { doc: OlDoc; s: number } | null = null;
  for (const doc of docs) {
    const s = score(want, {
      title: doc.title ?? '',
      author: doc.author_name?.[0] ?? '',
      /* Open Library lists every language the *work* exists in rather than
         the language of one edition, so this asks whether the edition we
         want is among them — which is the useful question anyway. */
      language: olLang && doc.language?.includes(olLang) ? want.lang : undefined,
      hasCover: Boolean(doc.cover_i),
    });
    if (!best || s > best.s) best = { doc, s };
  }
  if (!best || best.s < FLOOR) return null;

  const d = best.doc;
  return {
    key: '',
    title: d.title,
    author: d.author_name?.[0],
    publisher: d.publisher?.[0],
    language: want.lang,
    year: d.first_publish_year,
    pageCount: d.number_of_pages_median,
    isbn: d.isbn?.[0],
    source: 'openlibrary',
    sourceId: d.cover_i ? String(d.cover_i) : d.key,
    score: best.s,
  };
}

/* ── Google Books ──────────────────────────────────────────────────
   Second, and much the better of the two on German editions: it knows
   publishers, series and page counts for books Open Library has never heard
   of. The key is optional — unkeyed requests work and are rationed by
   address, which for one reader's shelf is enough. */

interface GVolume {
  id?: string;
  volumeInfo?: {
    title?: string;
    subtitle?: string;
    authors?: string[];
    publisher?: string;
    publishedDate?: string;
    pageCount?: number;
    language?: string;
    dimensions?: { height?: string };
    industryIdentifiers?: { type?: string; identifier?: string }[];
    imageLinks?: Record<string, string>;
  };
}

async function fromGoogle(env: Env, want: Want): Promise<EditionData | null> {
  /* Field-qualified rather than a bare string: `intitle:` and `inauthor:`
     turn a search that returns study guides and anthologies into one that
     returns the book. */
  const terms = [`intitle:${JSON.stringify(want.title)}`];
  if (want.author) terms.push(`inauthor:${JSON.stringify(want.author)}`);

  const q = new URLSearchParams({
    q: terms.join(' '),
    maxResults: '8',
    printType: 'books',
  });
  /* Deliberately no `langRestrict`. It is a hard filter, and the language
     it would be given is frequently a guess: a book logged by hand has no
     EPUB to declare one, so the client falls back to the browser's. An
     English novel on a German iPad would then be searched for among German
     editions only, and the right book is excluded outright. The language
     preference survives as the small bonus in `score`, which is the same
     idea applied softly — prefer the reader's edition, never require it. */
  if (env.GOOGLE_BOOKS_KEY) q.set('key', env.GOOGLE_BOOKS_KEY);

  const data = await getJson<{ items?: GVolume[] }>(
    `https://www.googleapis.com/books/v1/volumes?${q}`
  );
  const items = data?.items ?? [];
  if (!items.length) return null;

  let best: { v: GVolume; s: number } | null = null;
  for (const v of items) {
    const info = v.volumeInfo ?? {};
    const s = score(want, {
      title: info.title ?? '',
      author: info.authors?.[0] ?? '',
      language: info.language,
      hasCover: Boolean(info.imageLinks?.thumbnail),
    });
    if (!best || s > best.s) best = { v, s };
  }
  if (!best || best.s < FLOOR) return null;

  const info = best.v.volumeInfo ?? {};
  const isbn = info.industryIdentifiers?.find((i) => i.type === 'ISBN_13' || i.type === 'ISBN_10');

  return {
    key: '',
    title: info.title,
    author: info.authors?.[0],
    publisher: info.publisher,
    /* The subtitle is where a series usually hides on a German edition —
       "Roman" is not one, but "Fischer Klassik" is, and the livery matcher
       only needs the string to contain the publisher's series name. */
    series: info.subtitle,
    language: info.language,
    year: Number(info.publishedDate?.slice(0, 4)) || undefined,
    pageCount: info.pageCount,
    heightMm: parseHeightMm(info.dimensions?.height),
    isbn: isbn?.identifier,
    source: 'google',
    sourceId: best.v.id,
    score: best.s,
  };
}

/** Google states dimensions as strings like "19.00 cm". Anything else is
    ignored rather than guessed at — a wrong height is a wrong shelf. */
function parseHeightMm(raw?: string): number | undefined {
  if (!raw) return undefined;
  const m = /([\d.]+)\s*(cm|mm)/i.exec(raw);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return undefined;
  const mm = m[2].toLowerCase() === 'cm' ? n * 10 : n;
  // a book is not 4 mm tall and it is not a metre tall
  return mm >= 80 && mm <= 400 ? Math.round(mm) : undefined;
}

/* ── covers ────────────────────────────────────────────────────────
   No longer fetched here at all. An edition's cover is now always the
   EPUB's own — already on the device, already free — and the shelf draws
   that directly; see `meta/ownCover.ts` and `store/ownCovers.ts` on the
   client. What this file still asks the catalogues for is the printing
   itself: publisher, page count, year, ISBN. */

/* ── the cache ─────────────────────────────────────────────────────── */

interface CacheRow {
  payload: string;
  fetched_at: number;
}

/* The cache fails open, loudly, the way `gate()` in limit.ts does.

   A deployment whose database predates this feature should look up
   editions slowly rather than not at all: the cache is an optimisation for
   somebody else's rate limit, and losing it costs a round trip, while
   letting its absence throw costs the entire feature. This has now been
   the failure twice — `ratings` in 2026-08, and `edition_cache` right
   after — and both times the cause was a deploy that skipped the schema.
   `npm run deploy` applies it via `predeploy`; `npx wrangler deploy` does
   not, and there is no way to make it. So the code stops depending on it. */
function cacheUnavailable(e: unknown): boolean {
  const message = e instanceof Error ? e.message : String(e);
  if (/no such table/i.test(message)) {
    console.warn(
      'edition_cache is missing — lookups work but nothing is cached. ' +
        'Apply worker/schema.sql: `npm run db:remote` (or deploy with `npm run deploy`).'
    );
    return true;
  }
  return false;
}

async function readCache(env: Env, key: string): Promise<EditionData | null> {
  let row: CacheRow | null = null;
  try {
    row = await env.DB.prepare(
      'select payload, fetched_at from edition_cache where key = ?'
    )
      .bind(key)
      .first<CacheRow>();
  } catch (e) {
    if (!cacheUnavailable(e)) throw e;
    return null;
  }
  if (!row) return null;

  let data: EditionData;
  try {
    data = JSON.parse(row.payload) as EditionData;
  } catch {
    return null;
  }

  /* A hit stays a hit forever: a novel's publisher and page count do not
     change, and re-asking would spend somebody else's quota to learn the
     same thing twice. A miss is worth retrying eventually, because a book
     absent from a catalogue this month may be in it next month. */
  const empty = !data.source;
  if (empty && Date.now() - row.fetched_at > MISS_TTL) return null;

  return data;
}

async function writeCache(env: Env, key: string, data: EditionData): Promise<void> {
  try {
    await env.DB.prepare(
      `insert into edition_cache (key, payload, fetched_at) values (?, ?, ?)
         on conflict(key) do update set payload = excluded.payload, fetched_at = excluded.fetched_at`
    )
      .bind(key, JSON.stringify(data), Date.now())
      .run();
  } catch (e) {
    /* Same as the read: an answer we cannot store is still an answer, and
       the reader gets their cover. Only the next lookup is slower. */
    if (!cacheUnavailable(e)) throw e;
  }
}

/* ── the endpoint ──────────────────────────────────────────────────── */

/**
 * Everything known about a book, from cache when possible.
 *
 * `key` and `slug` are computed by the client (src/engine/edition.ts) and
 * passed in rather than derived here, so that the identity of a book is
 * defined in exactly one place. They are validated, not trusted: the slug
 * becomes an object name.
 */
export async function lookupEdition(
  env: Env,
  params: { key: string; slug: string; title: string; author: string; lang: string }
): Promise<EditionData> {
  const { key, slug } = params;
  if (!key || key.length > 200) throw new HttpError(400, 'Bad edition key.');
  if (!/^[a-z0-9-]{1,80}$/.test(slug)) throw new HttpError(400, 'Bad edition slug.');
  if (!params.title.trim()) throw new HttpError(400, 'A title is required.');

  const cached = await readCache(env, key);
  if (cached) return cached;

  const want: Want = {
    title: params.title.slice(0, 200),
    author: params.author.slice(0, 200),
    lang: (params.lang || 'en').slice(0, 5),
  };

  /* Both catalogues, then the better answer — rather than Open Library and
     Google only as a fallback. They disagree about which books they know
     well, and the score is the whole point of having one. Run together
     because they are independent and a lookup already costs a second. */
  const [ol, google] = await Promise.all([fromOpenLibrary(want), fromGoogle(env, want)]);

  const bestCatalogue =
    ol && google ? ((google.score ?? 0) >= (ol.score ?? 0) ? google : ol) : (google ?? ol);

  const data: EditionData = { ...(bestCatalogue ?? {}), key };

  /* Page count and height are facts about a printing, and Google carries
     them far more often than Open Library does. If the two agree on which
     book this is, take the physical details from whichever one has them —
     the shelf is drawn from these numbers. */
  if (bestCatalogue && ol && google) {
    data.pageCount ??= google.pageCount ?? ol.pageCount;
    data.heightMm ??= google.heightMm;
    data.publisher ??= google.publisher ?? ol.publisher;
    data.isbn ??= google.isbn ?? ol.isbn;
  }

  await writeCache(env, key, data);
  return data;
}

/** The stored cover for an edition, or 404. Same-origin, so the client can
    read its pixels; see the note on canvas tainting above. */
export async function editionCover(env: Env, slug: string): Promise<Response> {
  if (!/^[a-z0-9-]{1,80}$/.test(slug)) throw new HttpError(400, 'Bad edition slug.');

  const object = await env.BOOKS.get(`editions/${slug}.cover`);
  if (!object) throw new HttpError(404, 'No cover stored.');

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  /* Public, unlike the per-user file route: this is a catalogue image, it
     is identical for every reader, and it never changes for a given slug —
     the slug is a hash of the title and author it was fetched for. */
  headers.set('cache-control', 'public, max-age=31536000, immutable');
  return new Response(object.body, { headers });
}

/* ── by ISBN ───────────────────────────────────────────────────────
 *
 * For a book logged by hand — read on paper or on another device, with no
 * EPUB here to declare anything about itself. A title search makes the
 * catalogues guess between every edition ever printed; an ISBN names the
 * one on the table, so the answer is the publisher, page count, year and
 * language of *that* printing rather than the best match for its title.
 *
 * And, unlike every other lookup in this file, a cover. The rule above —
 * the cover is always the EPUB's own — exists because the EPUB's cover is
 * already on the device and is the right one by definition. A book read
 * outside the app has no EPUB, so without this it has no picture at all,
 * and an ISBN is the one query where a catalogue's cover is not a guess.
 * Stored in R2 under the shared `editions/` prefix and served same-origin
 * by `editionCover`, because the client reads its pixels for the spine's
 * colours and a cross-origin image would taint the canvas.
 *
 * Cached twice. Under `isbn:<13>`, always, so the same ISBN is never
 * looked up again by anyone. And under the title/author key the shelf
 * uses — but only when that key has no real answer yet. The cache is
 * shared, and one reader's ISBN is one edition among several; it may fill
 * a gap for everyone, it may not overwrite what a title search already
 * settled for everyone.
 */

/** A cover is a thumbnail-to-medium JPEG; anything past this is not one. */
const COVER_MAX_BYTES = 2_000_000;

interface OlIsbnRecord {
  title?: string;
  subtitle?: string;
  authors?: { name?: string }[];
  publishers?: { name?: string }[];
  publish_date?: string;
  number_of_pages?: number;
  cover?: { small?: string; medium?: string; large?: string };
}

interface IsbnFacts {
  data: EditionData;
  coverUrl?: string;
}

async function isbnFromOpenLibrary(isbn: string): Promise<IsbnFacts | null> {
  const q = new URLSearchParams({ bibkeys: `ISBN:${isbn}`, format: 'json', jscmd: 'data' });
  const res = await getJson<Record<string, OlIsbnRecord>>(`https://openlibrary.org/api/books?${q}`);
  const r = res?.[`ISBN:${isbn}`];
  if (!r?.title) return null;
  return {
    data: {
      key: '',
      title: r.title,
      author: r.authors?.[0]?.name,
      publisher: r.publishers?.[0]?.name,
      year: yearOf(r.publish_date),
      pageCount: r.number_of_pages,
      isbn,
      source: 'openlibrary',
      score: 1,
    },
    coverUrl: r.cover?.large ?? r.cover?.medium,
  };
}

async function isbnFromGoogle(env: Env, isbn: string): Promise<IsbnFacts | null> {
  const q = new URLSearchParams({ q: `isbn:${isbn}`, maxResults: '1' });
  if (env.GOOGLE_BOOKS_KEY) q.set('key', env.GOOGLE_BOOKS_KEY);
  const res = await getJson<{ items?: GVolume[] }>(`https://www.googleapis.com/books/v1/volumes?${q}`);
  const v = res?.items?.[0];
  const info = v?.volumeInfo;
  if (!info?.title) return null;

  /* Google hands out `http://` thumbnails with a page-curl effect drawn on
     them; both are switches in the URL. */
  const thumb = info.imageLinks?.thumbnail ?? info.imageLinks?.smallThumbnail;
  const coverUrl = thumb?.replace(/^http:/, 'https:').replace(/&edge=curl/, '');

  return {
    data: {
      key: '',
      title: info.title,
      author: info.authors?.[0],
      publisher: info.publisher,
      series: info.subtitle,
      language: info.language,
      year: yearOf(info.publishedDate),
      pageCount: info.pageCount || undefined,
      heightMm: parseHeightMm(info.dimensions?.height),
      isbn,
      source: 'google',
      sourceId: v?.id,
      score: 1,
    },
    coverUrl,
  };
}

const yearOf = (raw?: string): number | undefined => {
  const m = /\b(1[5-9]\d\d|20\d\d)\b/.exec(raw ?? '');
  return m ? Number(m[1]) : undefined;
};

/** Fetch a cover image into R2, or return false. Never throws. */
async function storeCover(env: Env, url: string, slug: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': UA },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'follow',
    });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !type.startsWith('image/')) return false;
    const bytes = await res.arrayBuffer();
    /* Open Library answers an ISBN it has no cover for with a 1×1 GIF
       rather than a 404 unless asked otherwise; anything that small is
       not a cover. */
    if (bytes.byteLength < 1000 || bytes.byteLength > COVER_MAX_BYTES) return false;
    await env.BOOKS.put(`editions/${slug}.cover`, bytes, { httpMetadata: { contentType: type } });
    return true;
  } catch {
    return false;
  }
}

/**
 * Everything known about one printing, by its ISBN. 404 when neither
 * catalogue has heard of it — unlike a title lookup, nothing is drawn from
 * this answer automatically, so "not found" is something the reader is
 * shown and can act on (check the digits, type the title instead).
 */
export async function lookupIsbn(env: Env, raw: string): Promise<EditionData> {
  const isbn = normalizeIsbn(raw);
  if (!isbn) throw new HttpError(400, 'That is not a valid ISBN — check the digits.');

  const isbnKey = `isbn:${isbn}`;
  const cached = await readCache(env, isbnKey);
  if (cached?.source) return cached;

  const [ol, google] = await Promise.all([isbnFromOpenLibrary(isbn), isbnFromGoogle(env, isbn)]);
  if (!ol && !google) throw new HttpError(404, 'Neither Open Library nor Google Books knows this ISBN.');

  /* Google first for the facts: it is far better on German editions and is
     the only one that states a language. Open Library fills the gaps, and
     its cover first — it is the larger image and carries no watermark. */
  const a = google?.data ?? ol!.data;
  const b = google && ol ? ol.data : undefined;
  const data: EditionData = {
    ...a,
    title: a.title ?? b?.title,
    author: a.author ?? b?.author,
    publisher: a.publisher ?? b?.publisher,
    year: a.year ?? b?.year,
    pageCount: a.pageCount ?? b?.pageCount,
    key: editionKey(a.title ?? '', a.author ?? b?.author ?? ''),
  };

  /* Only Google states a language, and the spine's reading direction and
     the scan's OCR model both depend on it. When Google had nothing, Open
     Library's edition record has it as a MARC code — one more request,
     made only in that case. */
  if (!data.language) {
    const ed = await getJson<{ languages?: { key?: string }[] }>(
      `https://openlibrary.org/isbn/${isbn}.json`
    );
    const marc = ed?.languages?.[0]?.key?.split('/').pop();
    const iso = Object.entries(OL_LANG).find(([, code]) => code === marc)?.[0];
    if (iso) data.language = iso;
  }

  const slug = `isbn-${isbn}`;
  for (const url of [ol?.coverUrl, google?.coverUrl]) {
    if (url && (await storeCover(env, url, slug))) {
      data.coverPath = slug;
      break;
    }
  }

  await writeCache(env, isbnKey, data);
  /* Fill the shelf's key only where it is empty or a miss — see above. */
  const existing = await readCache(env, data.key);
  if (!existing?.source) await writeCache(env, data.key, data);

  return data;
}
