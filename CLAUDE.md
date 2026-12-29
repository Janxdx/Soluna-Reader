# Branch workflow

- `main` — production. Only receives merges from `develop`, and only when Jan says everything is ok.
- `develop` — where the work happens. Commit directly here; do not create
  feature branches unless Jan asks for one by name.
- When Jan says everything is ok: merge `develop` into `main`.
- Never commit directly to `main`.

Before committing on `develop`, run `npm run typecheck`, `npm test` and
`npm run build`. All three pass today, so a failure is something you just
introduced.

# Current state (2026-08-04)

Everything listed below has since reached `origin/main` (`d2c2d34`) — the
sections are kept because they record *why*, not *what*. `develop` is ahead of
it by the reading-pace estimate (`5c95f9e`) and by **the PWA update path**
(below).

Sections that are now history rather than pending work:

- `82331f8` — the Worker names the one 500 that means "your D1 schema is out
  of date" instead of hiding it behind "Something went wrong."
- `6adad35` (merged as `286f00a`) — **find your place by scanning a page**.
- **rate limiting across the whole API** (below).
- **Supabase removed; D1 schema now deploys itself** (below).
- **renamed from Lumen to Soluna** (below).

## The 3D shelf: why it rendered as a heap, and the spine cut from the cover

Three separate bugs made the shelf a heap of overlapping cream slabs with
books hanging from the top rail, and none of them was in the 3D maths.
All three are the same class: **a grouping property anywhere between
`.shelf-row` and the faces forces that element's used `transform-style`
to flat**, and a flat book is depth-sorted against its neighbours by DOM
order instead of by distance. Found by rendering the real `global.css`
against synthetic covers in headless Chromium (`tests/` has nothing for
this — a stylesheet cannot be typechecked into being 3D).

- `.tome`'s entry animation used `animation-fill-mode: both`. The
  keyframes animate opacity, and a forward fill keeps an opacity
  animation *applied* forever — at opacity 1, which is why it looked
  harmless. An applied opacity animation is a grouping property. Now
  `backwards`.
- `.shelf-row` carried `contain: layout paint` and `content-visibility:
  auto` (which implies `contain: paint`), both grouping. They live on a
  wrapper `.shelf-band` now, padded 140px sideways and the padding taken
  back with a negative margin, because paint containment clips to the
  padding box and a cover turned out at ±30° is a hundred pixels wide.
- `.slot` never aligned its book to the foot, so every book hung from the
  top of the slot. `display: flex; align-items: flex-end`.

The `filter: drop-shadow` on `.tome` (2026-09-03) was the first instance
of the same rule. The rule, in one line: never put filter, opacity < 1,
overflow, mask, clip-path, isolation, mix-blend-mode, contain: paint or an
*applied* opacity animation on any element that is, or is an ancestor of,
one declaring `preserve-3d`. A leaf face (`.face.spine` has `overflow:
hidden` now) is fine — nothing 3D lives below it.

**The spine is cut from the cover** (`.spine.cut` in `SpineWall.tsx`):
the EPUB's own cover at the spine's full height and natural width,
anchored top-left so the face shows the cover's left edge, under a wash
of the ground colour at ~0.6 and a paper grain. This is exactly what the
reference (`carollia-library.lovable.app`) does, read out of its DOM.
The blurred `edgeTexture` strip stays as the fallback for a spine with a
palette but no cover URL yet. `Ratings.tsx` now merges the cover's
palette *under* a catalogue row's facts instead of choosing one or the
other, so a book the catalogue knows the page count of still gets its own
colour when no livery applies.

**Posture** — `stance()` in `engine/spine.ts`: a third of books lean up
to ±2.4° about their foot, all of them stand up to ±8px proud of or behind
the row, hashed from the title like the height jitter so the shelf keeps
its posture between launches. `SLOT_GAP` (2px) in `engine/shelf.ts` is
counted into the row width; `.shelf-row { gap: 2px }` must agree.

**One vanishing point for the wall, not one per row** (`engine/shelf.ts`):
a row is fanned by where its books sit across the *container*, with the
row centred (`.wall3d { align-items: center }`). Measured against the
row's own width, a three-book last row was splayed to the full ±30°, and
at 30° between neighbours the books' bodies — real slabs now — cut
straight through each other. `LEAN_MAX` is 1.3° for the same reason: the
reference leans 2.5°, but its books are flat layers that just paint over
one another.

**The cover beats the livery** (`engine/spine.ts`): with a palette from
the book's own cover, the livery keeps only its imprint and trim height.
`/penguin/` also matches a Little Black Classic, which the shelf was
drawing in orange with a white band.

No schema change, so `npm run db:local` is not needed.

## How much longer, and how much today

Two small additions, both to numbers that already existed somewhere and
could not be read where they were wanted.

**The chapter countdown is now on screen while you read it.** The bottom
chrome has carried "12m to next chapter" since the pace estimate landed,
and the chrome is hidden for the whole of the act it describes — you hide
it in order to read — so the number was only ever available to someone who
had stopped. `.chapter-left` in `Reader.tsx` is the same two values
(`chapterLeft`, `lastChapter`) drawn as a pill in the outer corner, where a
printed book keeps its folio. It stands down when the chrome comes up
rather than saying the same thing twice a few pixels apart, and it is
`pointer-events: none` because it overlaps the right tap zone — a countdown
that swallowed page turns would be a bad trade for a number.

**`dayTotal()` in `stats.ts`** is today's reading, and it is built on
`byDay` rather than filtering by timestamp so that a day means what it
means everywhere else in the app: local midnight to local midnight, the
session credited to the day it *started* on. That last part is the whole
reason it is worth a test — an evening that runs past midnight is one
evening, and splitting it would make the Today card disagree with both the
streak and the last bar of the chart.

**The daily bars answer for one day at a time.** Printing thirty numbers
under the chart would destroy the shape that is the point of drawing it,
so the number is on demand: hover with a pointer, hold with a finger.
Three things worth not re-deriving:

- **The hit target is one transparent strip over the SVG, not the `rect`s.**
  A day with no reading is a zero-height bar and a quiet day is barely
  more, so hit-testing the drawing makes exactly the days you most want to
  interrogate the ones you cannot hit.
- **The day is resolved from `clientX` against the strip's own rect**, not
  from a per-cell `onPointerEnter`. Touch takes implicit pointer capture on
  the element where the press began, so per-cell handlers fire once and a
  finger dragged along the month reads back the day it started on for the
  whole gesture.
- **`touch-action: pan-y` on the strip** is what keeps the page scrollable
  through the chart. A vertical drag scrolls, and the browser says so by
  cancelling the pointer, which is what clears the readout.

No schema change and nothing persisted, so `npm run db:local` is not needed.

## What a book looks like in the world (covers, spines, Wikipedia)

The shelf now draws two ways, and the toggle in the ratings tab is a real
choice rather than a display option. **Data** is what it always was —
colour is the mood, height is the score, thickness is the length.
**Shelf** gives height and colour back to the object: the cover's own
palette, the paper's own thickness, the series' own livery. Those cannot
both be true at once. A Reclam is short because it is a Reclam, not
because you disliked it, so in the realistic mode the score drops to the
number stamped at the foot, which you have to walk up and read. The
reasoning is at the top of `src/engine/spine.ts`; don't re-litigate it
without reading that.

**Real spine images do not exist as data.** No catalogue holds a
photograph of the side of a book — Open Library, Google Books and everyone
else hold the front cover and nothing else. What is available is the
publisher and the series, and a series exists precisely so that every book
in it looks the same. Hence `LIVERIES` in `src/engine/edition.ts`: twelve
hand-written liveries (Reclam yellow, the Penguin tri-band, edition
suhrkamp, rororo, dtv, Fischer, Hanser, Oxford, Vintage, Manesse) drawn in
CSS at any thickness. Anything without a livery falls back to the cover's
own colours.

Six things worth not re-deriving:

- **The lookup is on the server because it cannot be anywhere else.**
  Google Books sends no CORS headers; Open Library wants a descriptive
  `User-Agent`, which is a forbidden header name in `fetch`; a Google key
  must not ship to a client; and the answer is identical for every reader
  alive. `worker/editions.ts` does all four catalogue calls.
- **The cover is proxied through R2 for the canvas, not for the network.**
  `getImageData` on a canvas that has drawn a cross-origin image throws,
  and reading those pixels is where the palette comes from — so the cover
  has to arrive same-origin. Served from `/api/editions/cover/<slug>`.
- **`edition_cache` has no `user_id`,** the only table in the schema that
  doesn't. Sound because nothing in it came from a reader: it is a copy of
  a public catalogue record, and two readers of the same novel *should*
  share the row. What would be private is who looked up what, and there is
  no column for it. Covers likewise live under a shared `editions/` prefix
  in R2, away from the per-user objects.
- **Dexie v6 `editions` is outside sync and outside tombstones,** like
  `passages` — but for a different reason. A passage index is cheap to
  rebuild; an edition is cheap *to the user*, because the server already
  cached it, so a second iPad gets it from D1 without troubling any
  catalogue. Syncing rows would move the same bytes through more
  machinery for the same result.
- **The matcher lives in `src/engine/edition.ts` and the Worker imports
  it.** It was duplicated first and that was wrong: two copies typecheck
  independently, the tests only exercise one, and the symptom is a cover
  that is right on the shelf and wrong in the sheet. The file is pure
  TypeScript with no imports so that it can be shared across the two
  tsconfigs.
- **A lookup that finds nothing still writes a row,** so the app stops
  asking — and `knowsAnything()` in `spine.ts` is what stops the shelf
  drawing that row as a real book. Without it every book the catalogues
  missed comes out the same default height in the same colour.

`tests/edition.test.mts` is the layer no build can have an opinion about:
a matcher that confidently returns the wrong book typechecks perfectly.
It caught four real bugs on first run — `ß` deleted rather than folded to
`ss` (so "Der Prozeß" and "Der Prozess" were two books), a subtitle rule
that ran after normalisation had already eaten the colon, and a pure-recall
overlap score that rated *Lektürehilfen Franz Kafka Der Prozess* a perfect
match for the novel. The third is why `wordOverlap` mixes in a quarter of
the precision.

`RL_LOOKUP` (namespace 1008, 60/min) is the first ceiling here that
protects somebody else's service rather than ours. The client paces itself
at one lookup a second and stops on a 429, picking up where it left off.

**The Wikipedia lookup does not go through Wikidata**, though the first cut
did and the reasoning was good — being a book is a P31 statement, and
sitelinks name the same work's article in every language. It failed for a
dull reason: `wbsearchentities` is a *prefix* search over labels, and the
German article for Der Prozess is titled "Der Process", so the query
diverged at the eighth character and matched nothing. German orthography
reformed in 1996; half the canon has two spellings. It now searches the
language Wikipedia's full-text index and verifies the hit instead — the
author must be named in the opening, and the Wikidata one-line description
decides between the novel and the 1962 Orson Welles film, which also names
Kafka in its first sentence.

**`/api/lookup` is a POST although it reads.** It shipped as a GET and that
was wrong: GETs are exempt from `requireSameOrigin` because they are
assumed to change nothing, and the session cookie is `SameSite=Lax`, which
is withheld from a cross-site image or fetch but *sent* on a top-level
navigation. A link somebody clicked would therefore have spent their lookup
budget — and Open Library's — on a search of the attacker's choosing.
Nothing private was exposed either way, since the answer is a public
catalogue record, but a request with four outbound side effects is not a
GET. As a POST it is same-origin only and unreachable by link.

**Schema change:** `npm run db:local` is needed for local dev. Remote is
automatic via `predeploy` — **but only when you deploy with `npm run
deploy`.** `npx wrangler deploy` skips npm's pre-hook and ships the Worker
against a database that has never seen `edition_cache`. That is now the
second time a table has gone missing in prod this way (`ratings` was the
first), so the lookup no longer depends on the cache existing: `readCache`
and `writeCache` catch "no such table", warn with the command that fixes
it, and carry on uncached. `GOOGLE_BOOKS_KEY` is an optional secret —
unkeyed requests work; set it if lookups start coming back empty.

**The palette's white test is on the lowest channel, not the highest.**
White is every channel high; a saturated red is (250, 40, 40) and its
highest channel is as high as white's. Testing the maximum discarded
exactly the vivid covers the feature exists for — and silently, because an
empty palette is indistinguishable from a failed lookup, so the spine came
out mood-grey as though nothing had been found. `isPaperOrInk` is exported
purely so `tests/edition.test.mts` can pin it. There is a second pass that
takes every pixel when the first finds nothing, so an all-cream literary
paperback comes back cream rather than empty.

`EXTRACT_VERSION` in `src/meta/editions.ts` is how a fix like that reaches
rows already cached: bump it and older rows are treated as absent. Cheap
because the server's cache is untouched, so a re-fetch costs one call to
our own Worker and nothing to anybody else's service.

**No `langRestrict` on the Google query.** It is a hard filter and the
language it would be given is often a guess — a book logged by hand has no
EPUB to declare one, so the client falls back to `navigator.language`, and
an English novel on a German iPad was being searched for among German
editions only. The preference survives as the small bonus in `score`.

**The shelf tells you why it is empty.** Failing soft is right — a book
without a cover still draws — but the first cut failed soft *and* silently,
so signed out, no endpoint, offline, rate-limited and a 500 all looked
identical: press Shelf, nothing happens. `LookupTrouble` in
`src/meta/editions.ts` keeps the reason and the tab prints it, and a 5xx
passes the Worker's own sentence through rather than replacing it with
something vaguer. Two traps found doing this: `vite dev` answers `/api`
with the app's own `index.html` and a **200** (hence the content-type check
before the body is trusted, and the new dev proxy to wrangler's port), and
a run now stops after three consecutive failures instead of spending a
minute on requests that cannot work.

## The PWA update path

The offline shell used to call `skipWaiting()` in `install` and delete every
other cache in `activate`. That meant a new worker seized the page that was
already open — a page running the *previous* bundle, which still resolves its
lazy chunks by their old hashed names. `tesseract.js` on the first scan is the
one that bites. Those filenames were just dropped from the cache and are gone
from the server too, so the running session breaks and only a reload fixes it.
Meanwhile nothing ever called `registration.update()`, so an iPad PWA that
stays resident for days never checked for a new build in the first place: the
app could both break on update *and* fail to notice one.

Now the worker installs, precaches and waits. `src/pwa/update.ts` polls
(`updateViaCache: 'none'`, on `visibilitychange` and hourly), `UpdateBanner`
offers the waiting build as a pill, and only a tap posts `SKIP_WAITING`. The
reload is driven by `controllerchange` behind a one-shot guard — posting and
reloading together races the swap, and reloading a page the new worker has not
claimed yet just re-runs the old one. The banner is suppressed while a book is
open; the offer keeps.

Three points worth not re-deriving:

- **Navigations are cache-first now, not network-first.** A cache generation
  is self-consistent: the `index.html` in `soluna-<BUILD>` names exactly the
  hashed bundles precached beside it. The network's `index.html` belongs to a
  newer generation, so storing it here leaves a shell whose scripts only
  resolve while online. Freshness is the update check's job, not the fetch
  handler's.
- The precache uses `cache: 'reload'`. Without it `index.html` can be filled
  from the HTTP cache — the new worker installs the shell it is replacing and
  the update visibly does nothing. Hashed assets are immune; `index.html` is
  not.
- **The shell is only ever read from `/`, never from `/index.html`.** See
  below — this one shipped broken.
- `BUILD` is a sha256 of the asset list plus `index.html`, not `Date.now()`.
  Any byte-difference in `sw.js` is a new worker to the browser, so a
  timestamp asked the reader to update to a bit-identical app after every
  rebuild. `public/_headers` already sends `no-cache` for `/sw.js` and
  `/index.html`; the registration option is the belt to that suspenders.

No schema change, so `npm run db:local` is not needed.

### One pill, however many deploys (2026-12-29)

The pill came up twice in a row when two builds had been missed: it offered
the one already downloaded, and the check after the reload found the next.
`applyUpdate()` now asks for a newer build on the tap, waits for it to
install (10 s at most, and offline it takes what it has) and activates
`reg.waiting` rather than the worker that was announced, because a
superseded worker is redundant and ignores `SKIP_WAITING`.
`tests/pwa-update.test.mts` pins it.

### The redirect that took the app down

The first cut of the above was deployed and bricked every install that
accepted the update: `Safari kann die Seite nicht öffnen — Response served by
service worker has redirections`, in the home-screen app and on the web.

Cloudflare's asset router runs `html_handling: auto-trailing-slash`, so
`/index.html` answers **301 → `/`**. `cache.add('/index.html')` follows that
and stores the final response with its `redirected` flag set, and a response
carrying that flag may not be returned for a navigation — the browser rejects
the page outright. The entry had been in the precache all along; making
navigations cache-first is what promoted it from an unused offline fallback
to the only path, so the bug went from invisible to total in one deploy.

Three things came out of it:

- The shell is fetched from `SHELL_DOC = '/'` and nothing else, and every
  response leaving the navigation branch goes through `flatten()`, which
  rebuilds it from its body — `redirected` is a property of the Response
  object, so a copy does not have it.
- `strandedGeneration()`: on install the worker looks through the *other*
  cache generations for a shell carrying that flag, and if it finds one it
  calls `skipWaiting()` without being asked. A page that cannot load cannot
  tap a banner, so wait-for-consent would have stranded those installs
  permanently — the only other way out is clearing website data, which takes
  the reader's local library with it. Reading the flag rather than a list of
  bad build ids means it cannot misfire on a healthy install and needs no
  maintenance once the poisoned generations are gone.
- `BUILD` now hashes `sw.js` too. It did not, and a worker-only fix leaves the
  assets untouched — so the fixed worker named its cache after the generation
  it was replacing, and `strandedGeneration()` skipped it as its own. Caught
  by the build printing an unchanged id, not by anything cleverer.

`tests/sw.test.mts` evaluates `public/sw.js` against stand-in globals and a
fake Cloudflare that redirects `/index.html` the way the real one does. It
fails on the code as shipped. A worker cannot be typechecked into correctness
and a build will not exercise it, so this is the only layer that would have
caught it.

## Renamed from Lumen to Soluna

The app is Soluna, the project is Soluna Reader, the domain is
`readsoluna.com`. `RENAME.md` is the full record and should be deleted once
the migration is finished.

Two things not to re-derive. First, the persisted keys were renamed along
with everything else — the Dexie database, `localStorage`, the session
cookie, the SW cache, the `soluna:changed` event. That is normally data
loss, and it was free exactly once, because renaming the Worker changes the
origin and all four of those are scoped per origin. Second, `database_id`
in `wrangler.jsonc` is a **placeholder on purpose** and deploys fail until
`scripts/rename-to-soluna.sh` has run and its output is pasted in. A valid
old id there would ship the renamed Worker against the old database
silently, which is worse than a failed deploy.

The script copies R2 objects as well as D1 rows, and takes the object keys
from `books.file_path` / `books.cover_path` rather than listing the bucket.
Rows without objects would be a library where every download 404s —
`file_path` is what marks a book as uploaded.

## Rate limiting

`worker/limit.ts` gates every `/api` and `/auth` request ahead of the router,
so ahead of the session lookup — a rejected request costs no query. Counters
are Cloudflare rate limiting bindings in `wrangler.jsonc` (edge-local, free,
10s or 60s windows only, per-location), never D1: a limiter storing counters
in the database it protects adds queries to every request it inspects.

Seven bindings, namespaces 1001–1007; the table and the reasoning are in
`worker/README.md`. Three points worth not re-deriving:

- Signed-in traffic is keyed by a hash of the session cookie, **unverified**
  — verifying costs the query the gate exists to avoid. A forged cookie
  therefore buys a private budget, and `RL_ADDRESS` (keyed by IP, applied to
  everything) is what makes that worthless. Neither wall works alone.
- **File endpoints deliberately skip the burst wall.** `downloadAll()` and
  the two loops in `syncFiles()` walk whole libraries with nothing pacing
  them, so a legitimate burst is as long as somebody's shelf. Verified live:
  90 consecutive file GETs pass, while `/api/pull` cuts off at exactly 60.
- The magic-link limit **stays in D1** (`rate_limits` table, `auth.ts`). It
  needs a 15-minute window and one global count, because it rations mail
  into someone's inbox rather than load arriving here.

`gate()` fails open with a `console.warn` if a binding is missing, so an
older `wrangler.jsonc` degrades to today's behaviour instead of refusing
every request. No schema change, so `npm run db:local` is not needed.

Not covered, by decision: there is no client-side backoff — the ceilings are
sized so legitimate traffic never meets them, rather than relying on the
client to behave.

## Supabase removed; D1 schema now deploys itself

Jan works solo and only ever runs against Cloudflare, so the Supabase
adapter (`src/sync/adapters/supabase.ts`), the `supabase/` folder, and
`@supabase/supabase-js` are gone. `src/sync/backend.ts` stays as the seam —
a future adapter is a new file behind it, not a rewrite — but `Backend.kind`
is now just `'soluna'` and `src/sync/client.ts` only chooses between the
Worker and `VITE_BACKEND=none`.

The `ratings` table going missing in prod (2026-08-02) was the reminder that
`worker/schema.sql` was never applied automatically — `npm run db:remote`
had to be run by hand after every schema-adding release, and it wasn't.
Fixed by adding `predeploy: npm run db:remote` to `package.json`: npm runs
`pre<script>` hooks automatically ahead of the matching script, so
`npm run deploy` now applies the (idempotent, `create table if not exists`)
schema to remote D1 before `wrangler deploy` runs. A future table can't go
missing in prod the same way again.

## Find your place (the scan feature)

`src/engine/passage.ts` had been sitting unused since PR #3 — fold → shingle
vote → Smith–Waterman, with three gates (min words, min score, and a margin
over the runner-up, which is the gate that actually prevents landing in the
wrong one of two similar passages). What got added around it:

- `src/ocr/recognize.ts` — two ways in. On iPadOS the keyboard's own Scan
  Text writes into the field and no photo is ever taken; elsewhere
  tesseract.js is lazily loaded (own 17 kB chunk), fed a downscaled grey
  canvas, and the canvas is destroyed in a `finally`. **The photo path
  fetches its WASM core and `eng.traineddata` from jsdelivr on first use** —
  vendoring them into `public/` would make it offline at ~15 MB in the shell.
- `src/engine/passageStore.ts` — packs the index as CSR typed arrays
  (~2.5 MB/novel instead of >10 MB of Map overhead), plus `excerptAt` for
  showing the reader the sentence behind an uncertain match.
- `src/scan/session.ts` — build-on-demand, cache, locate, excerpt.
- `src/ui/ScanSheet.tsx` — `ScanPanel` (for callers already inside a Sheet)
  and `ScanSheet` (its own sheet). Entry points: device finish-session sheet,
  device book detail, and library book detail.

Dexie **v5** adds a `passages` table. It is the only table holding no user
data, so it is deliberately outside sync and outside tombstones — losing a
row costs a second of CPU. LRU-evicted against a 24 MB budget; dropped with
the file it describes. No D1/Worker schema change, so `npm run db:local` is
not needed for this feature.

Known rough edge: the first scan of a long novel blocks the main thread for
about a second while the index builds. Moving `buildPassageIndex` into a Web
Worker is the obvious follow-up.

### Why the photo path was reading garbage (2026-09-13)

Jan asked whether we could swap Tesseract for `baidu/Unlimited-OCR`, the
document-parsing VLM, "because it keeps the structure of the page". Two
answers, and the second is the one that mattered.

Structure is not what this feature needs. The recognised text goes to
`locatePassage` and nowhere else; it is folded, shingled and aligned as a
*sequence of words*, and headings, columns and reading-order markup are
thrown away in the first line. Nor could the model run here: it is PyTorch +
CUDA in bfloat16, so "use it" means a GPU endpoint, a Worker proxy, per-scan
cost, and retracting the promise in `ocr/recognize.ts`'s header that the page
never leaves the device. Worth doing only if the local path is actually out
of room, and it was not — it had three bugs.

- **The language was hardcoded `eng`.** Tesseract's LSTM is trained per
  language and decodes against that language's characters and word shapes;
  asked to read German it cannot emit ä, ö, ü or ß *at all* and bends every
  compound towards something English-shaped. Not "a bit worse" — the wrong
  model. The book has known the answer all along in `meta.language`
  (`dc:language`, parsed at import), so `ocr/language.ts` maps it to a
  traineddata name and `scanLanguage()` in `scan/session.ts` fetches it. The
  worker is now keyed by language and torn down when it changes: a Tesseract
  worker cannot be re-initialised with different data, and holding two WASM
  heaps to make the rare case fast would cost the common case its tab.
- **`PSM.SINGLE_BLOCK` shredded every photograph of a spread.** Told there is
  one block, Tesseract reads *across the gutter* — left line 1, right line 1,
  left line 2. Every word correct, the sequence destroyed, which is the one
  failure the matcher cannot absorb, because alignment is all it does. A
  perfect scan of a spread scored like noise. Now `PSM.AUTO` when the frame
  is landscape (a single page is portrait in every trade format), and no
  paper photographed straight-on is wider than tall.
- **The contrast stretch was a global threshold in disguise.**
  `(v - 128) * 1.35 + 128` assumes even lighting. Under a lamp, paper in the
  bright half is brighter than *ink* in the shadow, so no single number
  separates them and the stretch made it worse. `ocr/field.ts` divides the
  lighting out instead: a 90th-percentile background per 64px tile ("what is
  the paper doing here"), a 3×3 blur so a tile that fell inside a heading
  does not punch a hole, bilinear sampling so no tile seam becomes an edge
  for the layout analyser, then divide. Deliberately not binarised —
  Tesseract places character edges using the anti-aliasing. The guard against
  a paperless region (a plate, a woodcut) is a cap on *gain*, not a floor on
  the background: a floor can't tell real paper in deep shadow from ink, and
  clamping it was exactly what re-broke the shadowed half in testing.

Also `dehyphenate` in `engine/passage.ts` was `[A-Za-z]`-only, so German
words broken after ö or ß — "schlie-ßen" — stayed split into two tokens on
the OCR side and whole on the book's, misaligning everything downstream.
Unicode classes now; the continuation must still be lowercase, so a real
compound across a break is left as the author set it.

Untested against a real photograph — `tests/ocr-field.test.mts` proves the
arithmetic on a synthetic page lit 4:1 across the frame, which is the case
that used to be unsolvable, but nobody has yet pointed a camera at a German
paperback and watched the score.

## The reader card and the library book (2026-09-13)

Four bugs, one shape: the device shelf and the library are two halves of one
habit, and the rules that keep them in step were written for *reading* and
then applied to *corrections* as well.

**Forward-only is right for a session and wrong for a correction.**
`recomputeBook` moves the library position forward only, which is what stops
thirty pages on the Kindle rewinding where the app thinks you are. But the
page counts those pages are measured against are typed in by hand and get
fixed later, and under a forward-only rule a fix could only ever be applied
when it happened to make the number bigger. Tell the app a 300-page paperback
is really 400 and page 200 stops being two thirds and becomes a half — and the
library kept two thirds, permanently, because two thirds is further. Then
`pullFromLibrary` pushed *back* and dragged the card itself from page 200 to
267, to match a figure derived from the count you had just disowned. That is
the "komische Zustände" Jan reported.

`updateBook` now carries what the position looked like under the geometry it
is replacing (`Rebase` = the old percent, plus one old page of tolerance).
`recomputeBook` may write downward **only** when the library is still sitting
on that figure — proof the card's own arithmetic put it there. If the app has
read past it since, forward-only still holds. `tests/device-store.test.mts`
§6b/6c pins both directions.

**Impossible triples were accepted and wrecked everything downstream.** Three
separate boxes, no cross-checking: a start page past the end collapsed
`bodyPages` to 1, which makes one reader page worth the entire novel and every
session's word count absurd; a current page past the end pinned the book at
100%, and forward-only made that permanent. `clampGeometry` in
`engine/device.ts` is now the single door all three come through — clamping,
not rejecting, because the reader is mid-correction and an error that blocks
the save traps them in the state they are trying to leave. The edit sheet
re-seeds its boxes from the saved record so the clamp is visible.

**A new card started at page zero.** You do not add a reader card for a book
you have never opened — the usual reason is that you have been reading it in
the app and are carrying on with it on paper. `addBook`/`link`/`autoLink` now
`adoptPosition` first (forward-only, so a page typed on the way still wins),
then push back.

**`addBook` and `updateBook` never reloaded the library store**, unlike
`link`, `logManual` and `removeSession`. `recomputeBook` wrote `db.progress`
and the Library tab went on showing the old percentage until a reload. This
is the "wird nicht auf den anderen Tab übertragen" half.

Two smaller ones in the same pass: `logManual` left `fromPage` unclamped, so a
timer still running across a page-count correction produced sessions of minus
two hundred pages that travelled into the totals; and `start()` used `??` on
`currentPage`, so the first timed session on a book whose body begins at page
17 credited you with the sixteen pages of front matter (`||` — 0 means "not
started", which is how the UI has always read it).

**`currentLocus` has no column on the wire.** `DeviceBookRow` in
`sync/mapping.ts` carries no locus, and the merge writes device books with
`put`, so every sync silently wiped the exact position a scan had stamped and
dropped the card back to estimating from the page number. The merge now keeps
the local locus when it still agrees with the incoming page — the same trust
rule `recomputeBook` applies — which fixes it without a D1 migration. The
*proper* fix is a `current_locus` column, plus `to_spine_index`/
`to_word_index`/`to_percent` on `DeviceSessionRow`, which are missing for the
same reason: a device session arriving fresh on another device loses its scan
locus. Worth doing next time the schema moves.

Not done: `soluna:changed` is a `CustomEvent` on `window`, so two real browser
tabs of the app only learn about each other through a server round trip. A
`BroadcastChannel` relay would close that.

## Sub-sections in the contents (2026-09-13)

Jan: "ich kann im reader nicht in subsubsections springen". Three separate
things had to be true for that to work and none of them were — the chain was
broken end to end, which is why it failed silently rather than badly.

1. **`resolvePath` drops the fragment, and has to.** It answers "which file in
   the zip", and a zip has no entry called `ch3.xhtml#part-two`. But
   `readNav`/`readNcx` built the whole `TocEntry` out of its return value, so
   the anchor was thrown away at parse time and every sub-section of a chapter
   ended up as an identical entry. `fragmentOf` (in `epub/zip.ts`) takes it
   separately; `TocEntry.fragment` carries it. The comment on `TocEntry.href`
   claiming it "may include #fragment" had been untrue for as long as it had
   been there.
2. **The sanitiser stripped every `id`.** Even with a fragment in hand there
   was nothing in the document to find. Anchors now survive as `data-anchor`,
   not as `id`: a chapter's ids are the publisher's and the page's are ours,
   and an EPUB containing `id="app"` answering a query meant for the shell is
   a bug that surfaces somewhere else entirely. `data-anchor` is inert — no
   CSS, no fragment navigation, no `getElementById`. Two traps found while
   doing it: an anchor on a tag outside `ALLOWED` was lost with the wrapper
   (a marker span is left behind now), and the empty-element sweep at the end
   deleted `<a id="x"></a>` as empty, which is the *normal* shape of a
   sub-section marker.
3. **`goChapter` cannot re-enter the chapter you are in.** It works by setting
   `spineIndex`, and setting state to the value it already holds renders
   nothing — so every entry inside the current chapter did precisely nothing
   when tapped. That is the shape the bug actually took for Jan. `goToc`
   handles the same-chapter case directly: resolve the anchor against the
   live DOM, `relayout`, and bank the session the same way a chapter jump
   does so a leap to the end of a long chapter isn't credited as reading.

`wordAtAnchor` (`engine/tokenize.ts`) turns an anchor into a word index,
which is the only kind of position the reader can navigate to. It answers
with the first word *at or after* the anchor, because an anchor is as often
an empty `<a>` in front of a heading as a `<section>` around it —
`compareDocumentPosition` treats both as FOLLOWING, so one rule covers both.

The contents sheet also stopped lighting up every sub-section of the current
chapter at once (`activeToc` is the deepest entry you are past, using the
anchor word indices resolved when the chapter renders), the header now names
that entry rather than the chapter, and entries with no target render as
labels rather than as buttons that do nothing.

**Verification.** `tests/` has no DOM, so `tests/toc.test.mts` covers the pure
half (`fragmentOf` vs `resolvePath`). The sanitise → `data-anchor` →
`wordAtAnchor` chain was checked against real markup under jsdom in a
scratch harness, including the two traps above, an EPUB 2 `<a name>` anchor,
and an id on a disallowed wrapper. That harness is not in the repo — adding
jsdom as a devDependency is the obvious way to keep it, and would give
`sanitize.ts` and `tokenize.ts` their first coverage at all.

## Sync with library, by hand

`useDevice.reconcile()` plus a button in the E-Reader header. The two shelves
already reconcile at the moments someone thought of — a session logged, a
page corrected, a chapter read — and that misses a card added on one device
for a book imported on another, and everything else that gets two devices out
of step. The only repair available before this was to edit a page number to
no purpose just to make something recompute.

It matches every unlinked card, then pushes both directions for every linked
one, forward-only: this is a catch-up, not a correction, and it is never the
right moment to move anyone backwards (the downward path belongs to
`updateBook`'s rebase, above). Idempotent by construction — every step is one
the app would have taken itself — and it kicks `syncNow()` afterwards,
because "the shelf is behind the library" and "this device is behind the
account" look identical from where the reader is standing.

## No more page numbers (2026-09-13)

Jan: "baue es so um dass der sync nur auf textstellen die gescannt werden
basiert und keine seitenzahlen mehr auftauchen — das synchen klappt naemlich
zu schlecht." He is right about the cause. Every number on the reader shelf
was derived from three you typed by hand — total pages, the page the body
starts on, the page you are on — and none of them could be checked. A Kobo
counts pages by screenful, a paperback's count includes an index that is not
the book, and correcting any of the three changed what every past session had
meant. The sync was not failing at the merge; it was faithfully carrying a
position nobody had a reason to believe.

**The model.** A card holds a `locus` (spine index, word index, fraction) and
a `locusAt` stamp, and the only thing that sets it is a scan — `ScanPanel` →
`locatePassage` → a place in the text. A session holds the two loci it ran
between, and `wordsBetween` is the first exact measurement of reading this app
has ever had. `pages`, `startPage`, `currentPage`, `fromPage`, `toPage`,
`pagesToWords`, `wordsPerPage`, `pagesPerHour`, `clampGeometry` and
`ASSUMED_WORDS_PER_PAGE` are all gone.

**The merge rule changed with it, and this is the part worth remembering.**
Forward-only existed as a defence: a position that might be wrong should at
least not be able to lose reading you had done. A scan needs no such defence —
it is deliberate and it is exact — so both directions are now plain
last-write-wins on `locusAt` vs `progress.updatedAt`. Two consequences: the
`Rebase` machinery from `fac13f9` is gone, because there are no geometry
corrections left to make; and turning back to re-read a chapter finally does
what it says instead of being refused as a rewind. `logManual` stamps with
`min(session.end, now)`, not `now`, so a session backfilled tonight for last
Tuesday cannot displace this morning's scan.

**Unlinked cards are a real state now, not a degraded one.** Without a linked
library book there is no text to match a scan against, so such a card measures
time and says so — on the card, in the detail sheet, in the add sheet, and in
`remaining()`, which returns null rather than a projection off a guessed
length. `rateableBooks` stopped reporting a made-up `words` for them too; the
shelf already knows how to draw a book whose length it doesn't know.

**Migration.** Dexie v7 converts once: `currentLocus` if the card had one,
otherwise the fraction the old page numbers implied, with `locusAt` backdated
to the row's `updatedAt` so anything the app has done since correctly counts
as the later statement. A card never opened gets no position rather than 0%.
`pageFraction()` lives in `db/index.ts` on purpose — a migration is the one
place the old shape is still real, and keeping the arithmetic alive in
`engine/device.ts` for code that runs once per device would be a museum.
`tests/device-migration.test.mts` builds a v6 database by hand and opens the
real schema on top of it.

**D1: new tables, not new columns.** `worker/schema.sql` promises every
statement is idempotent, and SQLite has no `alter table ... add column if not
exists` — a table can be added safely for ever, a column cannot be added even
once without the next deploy failing on it. So the shape arrives as
`reader_books` / `reader_sessions`; `device_books` / `device_sessions` stay
defined but dead, so a client build from before the change doesn't 500 on a
missing table. **Each device migrates its own Dexie and re-pushes**, which
means a device that never comes back online keeps only what it has locally.
`reader_sessions.reader_book_id` is aliased to `device_book_id` on the way out
so the wire row keeps its name. Drop the two dead tables once every device has
been updated.

`Session.pages` went too. It meant screenfuls for app reading and paper pages
for reading elsewhere — two different things under one name, summed into the
statistics tab. "Pages turned" there is "Words a day" now. The D1 column stays
(`not null`, and dropping a column is the one change this schema file's
idempotence cannot express) and is written as 0 for ever.

**Deploy note:** `npm run deploy` runs `db:remote` first, so the new tables are
created as part of it. Until that has run, sync will fail on the reader shelf.

## A book from outside the app, by ISBN (2026-11-27)

The "Not in my library" half of the add sheet on the E-Reader tab takes an
optional ISBN. `POST /api/isbn` (`lookupIsbn` in `worker/editions.ts`) asks
Open Library's `api/books?jscmd=data` and Google's `q=isbn:` together and
returns title, author, publisher, year, page count, language and a cover.
`normalizeIsbn` in `engine/edition.ts` validates the check digit and folds
ISBN-10 into ISBN-13 on both ends; `tests/edition.test.mts` pins it.

Three things not to re-derive:

- **This is the one lookup that fetches a cover**, deliberately against the
  "the cover is always the EPUB's own" rule — that rule exists because the
  EPUB's cover is on the device, and a book read outside the app has no
  EPUB. Stored in R2 as `editions/isbn-<13>.cover`, served by the existing
  same-origin `editionCover` route so the canvas can read its palette.
  `recordFor` in `meta/editions.ts` downloads a `coverPath` **only when it
  starts with `isbn-`**: D1 rows from before EXTRACT_VERSION 4 still carry
  retired title-search covers, and those must stay retired.
- **Cached under `isbn:<13>` always, and under the title/author key only
  when that key has no real answer.** The cache is shared across readers,
  and one reader's ISBN is one edition among several — it may fill a gap,
  not overwrite what a title search settled for everyone.
- **The reader's typed title wins.** The lookup fills the boxes; if they are
  edited before adding, `useEditions.adopt` copies the row under the key
  the final strings spell, so the shelf and the card still find it.

**The cover reaches other devices through the card's ISBN, not the row.**
The edition row (cover bytes included) is Dexie-only and never syncs, so the
first cut showed the cover on the device that added the book and nowhere
else. `DeviceBookRecord.isbn` now syncs (side table `reader_book_isbn`, same
pattern as the paper tables), and the E-Reader tab asks `/api/isbn` for any
unlinked card with an ISBN but no cover locally — a server cache hit plus an
R2 read, no catalogue. Cards added before that get the ISBN copied over from
the local edition row on the device that added them.

Counted against `RL_LOOKUP` like `/api/lookup`. Language comes from Google;
when Google has nothing, one extra Open Library edition request supplies it.
Unkeyed Google requests share a global quota that is often exhausted — set
`GOOGLE_BOOKS_KEY` if German editions come back thin. No schema change, so
`npm run db:local` is not needed.

## Paper pages, for a book read outside the app (2026-11-27)

Jan wants a book added under "Not in my library" to be counted in its own
pages again — page count when it is added (pre-filled from the ISBN lookup),
the page you stopped on after each session. This does **not** reverse "No
more page numbers": that section abandoned pages as a *bridge* into the
app's text. These pages never cross. A card counts pages only while it has
no library book (`countsPages` in `engine/device.ts`); its pages set no
locus, move no library progress, count no words, and such a card is skipped
by `addBook`'s matcher and by `autoLink`. Linking it by hand puts it back on
the scan model and the page fields lie dormant. Connecting paper progress to
the app's text is an open problem Jan has no answer for yet — don't attempt
it unasked.

- `DeviceBookRecord.paperPages`/`paperPage`, `DeviceSessionRecord.paperFrom`
  /`paperTo`. Deliberately not `pages`/`fromPage`, the names the Dexie v7
  migration deletes.
- Pace and "left" come from this book's own sessions in pages/hour
  (`paperRemaining`), reusing `remaining()`'s recency weighting.
- A backfilled session only moves the card's page if no session that ended
  later has a page — the paper version of "a backfill can't displace this
  morning's scan".
- **D1: side tables `reader_book_paper` / `reader_session_paper`**, 1:1 with
  their parent rows, for the usual reason (a column can't be added
  idempotently). No `row_seq` of their own: written in the same push batch,
  guarded by `exists (... updated_at = ?)` so a stale push can't rewrite
  them, and left-joined back in `pull`, so on the wire they are just
  `paper_pages`/`paper_page`/`paper_from`/`paper_to`. The push only writes
  them when the client *sent* the fields — an older build's silence must not
  null out another device's page count.
- Statistics: paper sessions count time, not words. "Words a day" is
  unchanged.

**Schema change:** `npm run db:local` for local dev; `npm run deploy` applies
remote. Until it has, `/api/pull` fails on the missing join table.

## Goals (2026-11-27)

A sixth tab, **Goals**: a books-per-year target, how the year is going, a
month-by-month count, a "from when to when" timeline (one bar per book,
first session to finish; striped while still open) and the lists of what
is being read and what was finished. `src/engine/goals.ts` does all of it
and `tests/goals.test.mts` pins it.

- **One log from two shelves.** `readingLog` folds a reader card linked to a
  library book into that book (earlier finish date, further position wins),
  and keeps an unlinked card as `device:<id>` — the same id its mirrored
  sessions already carry in `db.sessions`, which is why one pass over the
  library's sessions gives every book its start date. A card with no
  session starts when it was added. An EPUB imported and never opened is
  not on the log.
- **The goal is a setting**, `readingGoals: { "2026": 24 }`, so it syncs with
  the settings blob. A map rather than a number so a past year keeps its own
  target.
- **"Finished" / "Undo" write to both shelves** for a linked book — the log
  takes the earlier finish date from either, so clearing one alone would
  change nothing. `useLibrary.setFinished` is new for this. It is the only
  way a time-only card (no scan, no pages) can ever count as read.
- For a past year, "Reading now" becomes "Carried into the next year":
  anything begun in it and not finished by 31 Dec.

No schema change, so `npm run db:local` is not needed.

## A stale iPad erased two reading positions (2026-12-21)

Jan read Harry Potter on the phone offline in a plane; an iPad that had been
off for weeks was signed in first. Afterwards Harry Potter (paper card) had
no page count and no page on any device, and Meditations no position, while
the flight's 1.5 h session survived in the statistics. Read out of D1: the
HP card was last written at 23:06 with `updated_at` newer than everything
and `reader_book_paper` set to **null/null**, while every session row still
carried its pages (last one: p. 328 → 390).

The mechanism, which is general and not specific to the iPad:

- **A copy pulled by an older build is lossy for ever.** The iPad's cached
  PWA ran the pre-paper bundle first (navigations are cache-first; the update
  waits for a tap), pulled the card without page fields, and the cursor moved
  past the row. The new build then touched the card on boot (the ISBN
  back-fill in `Device.tsx`) → fresh `updated_at` → pushed `paper_pages:
  null`, which the server wrote as a deliberate clear.
- **Whole-row LWW let a relabel beat a position.** The phone's real page
  then arrived "older" and was refused; the phone pulled the iPad's row and
  lost its own copy too.

The fix is three rules, server (`worker/data.ts`) and client (`mergeCard` in
`sync/sync.ts`) alike:

- **The position has its own clock.** Labels follow `updated_at`; the locus,
  and a paper card's page, follow `locus_at` (`setPage`/`logManual` now
  stamp it). `positionStmt` lets a later position in even when its row is
  refused.
- **Absent is "not known here", not "gone".** A null paper count, page or
  ISBN never overwrites a stored one; removing a page count is said with 0.
- **`WIRE_SHAPE`** in `sync.ts`: bump it whenever the wire rows gain a field.
  A device below it re-pulls the whole log once, which heals lossy copies.

`tests/sync-server.test.mts` runs the real `push`/`pull` SQL on
`node:sqlite` against `worker/schema.sql` and replays the incident; it fails
six ways on the old code. (`HttpError` lost its parameter property for this:
Node's type stripping cannot run one.)

Not covered: an automatic write on a stale copy can still change *labels*
(title, link, finished) until that device has synced. The migrated v7 locus
was also never pushed (the migration keeps `updatedAt`), so a device-local
position from that migration could be overwritten by an equal-stamped row —
probably what happened to Meditations. No schema change, so `npm run
db:local` is not needed.

## Ending a session syncs at once (2026-12-29)

Local writes wait out an 8 s debounce, because progress is saved on every
page turn. The end of a session does not: `recordSession` and `logManual`
fire `soluna:session-ended` (`sync/signal.ts`) and `initSync` syncs
immediately. If a run is already in flight it waits for it and runs again,
because `syncNow` coalesces and the run in flight may have collected its
rows before the session was written. This is the sending side only: another
device that is already open pulls when it comes to the foreground or on the
five-minute timer.

No schema change, so `npm run db:local` is not needed.

## Stale branches

`feat/page-scan`, `fix/missing-ratings-table`, `feat/device-sync`,
`feat/passage-match`, `feat/ratings`, `backup/scan-to-sync-tangled` are all
merged or superseded — safe to delete once Jan confirms, not deleted
automatically.

# Environment notes

Always run `git fetch origin` before assuming local state is current —
`main` can move if PRs get merged on GitHub directly. `origin/develop` now
exists — it was pushed on 2026-08-02 — so `develop` is no longer local only
and can also move underneath you.

The sandbox mount cannot unlink files by default, which leaves git unable to
clean up its own `.git/*.lock` files and wedges the repo mid-operation. If a
git command fails with "Operation not permitted" or "Another git process
seems to be running", the fix is to enable deletion for the folder and
`rm -f .git/HEAD.lock .git/index.lock`, then re-check `git status` before
carrying on.
