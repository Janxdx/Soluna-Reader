/* The reading year: a books-per-year goal, how it is going, and what was
 * read from when to when.
 *
 * Everything here is derived — `engine/goals.ts` folds the library and the
 * reader shelf into one log — except the goal itself, which is a setting
 * (synced with the others) and the one thing on the page you can type.
 * "Mark finished" is here too, because a book you stopped at 96% or never
 * tracked to the last page would otherwise never count towards anything.
 */

import { useMemo, useState, type CSSProperties } from 'react';
import { useLibrary } from '../store/library';
import { useDevice } from '../store/device';
import { useSettings } from '../store/settings';
import { useEditionCovers, useEditions } from '../store/editions';
import { editionKey } from '../engine/edition';
import { countsPages, paperPercent } from '../engine/device';
import { formatDuration } from '../engine/stats';
import { readingLog, spanInYear, yearSummary, type ReadEntry } from '../engine/goals';
import { IconBack, IconCheck, IconMinus, IconPlus } from './Icons';

const MONTHS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
const DAY = 86_400_000;

const date = (t: number, withYear = false): string =>
  new Date(t).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(withYear ? { year: 'numeric' } : {}),
  });

const days = (a: number, b: number): number => Math.max(1, Math.round((b - a) / DAY));

export function Goals() {
  const books = useLibrary((s) => s.books);
  const progress = useLibrary((s) => s.progress);
  const sessions = useLibrary((s) => s.sessions);
  const covers = useLibrary((s) => s.covers);
  const setLibraryFinished = useLibrary((s) => s.setFinished);
  const cards = useDevice((s) => s.books);
  const updateCard = useDevice((s) => s.updateBook);
  const goals = useSettings((s) => s.readingGoals);
  const setSetting = useSettings((s) => s.set);
  const editionsByKey = useEditions((s) => s.byKey);
  const editionCovers = useEditionCovers(editionsByKey);

  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const goal = goals[String(year)] ?? 0;

  const log = useMemo(
    () =>
      readingLog(
        books.map((b) => ({
          id: b.id,
          title: b.meta.title ?? 'Untitled',
          author: b.meta.author ?? '',
          addedAt: b.addedAt,
          finishedAt: b.finishedAt,
          hue: b.hue,
          percent: progress[b.id]?.percent ?? 0,
        })),
        cards.map((c) => ({
          id: c.id,
          title: c.title,
          author: c.author,
          addedAt: c.addedAt,
          finishedAt: c.finishedAt,
          hue: c.hue,
          bookId: c.bookId,
          percent: countsPages(c) ? paperPercent(c) : (c.locus?.percent ?? 0),
        })),
        sessions
      ),
    [books, progress, cards, sessions]
  );

  const summary = useMemo(() => yearSummary(log, year, goal), [log, year, goal]);
  const firstYear = useMemo(
    () =>
      Math.min(
        thisYear,
        ...log.map((e) => new Date(e.startedAt ?? e.finishedAt ?? Date.now()).getFullYear())
      ),
    [log, thisYear]
  );

  const setGoal = (n: number) =>
    setSetting('readingGoals', { ...goals, [String(year)]: Math.max(0, Math.min(999, n)) });

  /* Finishing is a fact about the book, so it is written to whichever
     shelves hold it — both, for a linked card, or the log would still see
     the other one's date (or its absence). */
  const setFinished = async (e: ReadEntry, at: number | null) => {
    if (e.bookId) await setLibraryFinished(e.bookId, at);
    if (e.cardId) await updateCard(e.cardId, { finishedAt: at ?? undefined });
  };

  const coverOf = (e: ReadEntry): string | undefined =>
    (e.bookId && covers[e.bookId]) || editionCovers[editionKey(e.title, e.author)];

  const done = summary.finished.length;
  const timeline = [...summary.finished, ...summary.reading].sort(
    (a, b) => (a.startedAt ?? a.finishedAt ?? 0) - (b.startedAt ?? b.finishedAt ?? 0)
  );
  const isNow = year === thisYear;
  const todayAt = (Date.now() - new Date(year, 0, 1).getTime()) / (new Date(year + 1, 0, 1).getTime() - new Date(year, 0, 1).getTime());
  /* Headroom above the monthly pace, so one book in a month does not fill
     its column to the brim and a two-book month still has somewhere to go. */
  const peakMonth = Math.max(2, ...summary.byMonth, Math.ceil((goal / 12) * 2));

  return (
    <div className="scroller">
      <div className="wrap">
        <div className="lib-head">
          <div>
            <div className="goal-year">
              <button
                className="icon-btn"
                aria-label="Previous year"
                disabled={year <= firstYear}
                onClick={() => setYear((y) => y - 1)}
              >
                <IconBack size={16} />
              </button>
              <span className="eyebrow">Goal {year}</span>
              <button
                className="icon-btn flip"
                aria-label="Next year"
                disabled={year >= thisYear + 1}
                onClick={() => setYear((y) => y + 1)}
              >
                <IconBack size={16} />
              </button>
            </div>
            <h1 className="display" style={{ marginTop: 6 }}>
              {goal > 0
                ? `${done} of ${goal} ${goal === 1 ? 'book' : 'books'}`
                : `${done} ${done === 1 ? 'book' : 'books'} in ${year}`}
            </h1>
            <p className="muted" style={{ fontSize: 13, marginTop: 8 }}>
              {verdict(summary, isNow, year < thisYear)}
            </p>
          </div>

          <div className="goal-stepper" aria-label="Books per year">
            <button className="icon-btn" aria-label="Fewer" onClick={() => setGoal(goal - 1)} disabled={goal <= 0}>
              <IconMinus size={16} />
            </button>
            <label>
              <input
                inputMode="numeric"
                value={goal || ''}
                placeholder="—"
                onChange={(e) => setGoal(Number(e.currentTarget.value.replace(/\D/g, '') || 0))}
              />
              <span>books / year</span>
            </label>
            <button className="icon-btn" aria-label="More" onClick={() => setGoal(goal + 1)}>
              <IconPlus size={16} />
            </button>
          </div>
        </div>

        {goal > 0 && (
          <div className="goal-bar" aria-hidden>
            <i style={{ width: `${Math.min(1, done / goal) * 100}%` }} />
            {isNow && <b style={{ left: `${Math.min(1, summary.expected / goal) * 100}%` }} title="where an even pace would be today" />}
          </div>
        )}

        {/* ── month by month ─────────────────────────────────────── */}
        <div className="panel" style={{ marginTop: 'var(--s5)' }}>
          <h3>
            Finished by month <span>{goal > 0 ? `${(goal / 12).toFixed(1)} a month keeps pace` : ''}</span>
          </h3>
          <div className="goal-months">
            {summary.byMonth.map((n, i) => (
              <div key={i} className={isNow && i === new Date().getMonth() ? 'now' : ''}>
                <div className="col">
                  {goal > 0 && <b style={{ bottom: `${(goal / 12 / peakMonth) * 100}%` }} />}
                  <i style={{ height: `${(n / peakMonth) * 100}%` }} />
                </div>
                <span className="n">{n || ''}</span>
                <span className="m">{MONTHS[i]}</span>
              </div>
            ))}
          </div>
        </div>

        {/* ── from when to when ──────────────────────────────────── */}
        <div className="panel">
          <h3>
            From when to when <span>{timeline.length} {timeline.length === 1 ? 'book' : 'books'}</span>
          </h3>
          {timeline.length === 0 ? (
            <p className="muted" style={{ fontSize: 13 }}>
              Nothing read in {year} yet. Books appear here from their first session —
              in the app or on the E-Reader tab.
            </p>
          ) : (
            <div className="goal-timeline">
              <div className="axis">
                {MONTHS.map((m, i) => (
                  <span key={i}>{m}</span>
                ))}
              </div>
              {timeline.map((e) => {
                const span = spanInYear(e.startedAt ?? (e.finishedAt as number), e.finishedAt, year);
                if (!span) return null;
                return (
                  <div className="lane" key={e.key}>
                    <div className="t" title={`${e.title}${e.author ? ` — ${e.author}` : ''}`}>
                      {e.title}
                    </div>
                    <div className="track">
                      {isNow && <em style={{ left: `${todayAt * 100}%` }} />}
                      <i
                        className={`${e.finishedAt ? 'done' : 'open'}${span.openStart ? ' from-before' : ''}`}
                        style={{ left: `${span.left * 100}%`, width: `${span.width * 100}%` }}
                        title={spanText(e)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* ── the lists ──────────────────────────────────────────── */}
        {summary.reading.length > 0 && (
          <div className="panel">
            <h3>
              {year < thisYear ? 'Carried into the next year' : 'Reading now'}{' '}
              <span>{summary.reading.length}</span>
            </h3>
            {summary.reading.map((e) => (
              <div className="row goal-row" key={e.key}>
                <Thumb entry={e} url={coverOf(e)} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="label">{e.title}</div>
                  <div className="hint">
                    {e.startedAt ? `since ${date(e.startedAt, yearOfT(e.startedAt) !== year)}` : ''}
                    {` · ${Math.round(e.percent * 100)}%`}
                    {e.ms > 0 ? ` · ${formatDuration(e.ms)}` : ''}
                  </div>
                </div>
                {!e.finishedAt && year >= thisYear && (
                  <button className="btn ghost" onClick={() => void setFinished(e, Date.now())}>
                    <IconCheck size={14} /> Finished
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="panel">
          <h3>
            Finished in {year} <span>{done}</span>
          </h3>
          {done === 0 ? (
            <p className="muted" style={{ fontSize: 13 }}>
              A book counts the moment you reach its last pages — or when you mark it
              finished under “Reading now”.
            </p>
          ) : (
            [...summary.finished].reverse().map((e, i) => (
              <div className="row goal-row" key={e.key}>
                <span className="goal-rank num">{done - i}</span>
                <Thumb entry={e} url={coverOf(e)} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="label">{e.title}</div>
                  <div className="hint">
                    {e.author ? `${e.author} · ` : ''}
                    {spanText(e)}
                    {e.ms > 0 ? ` · ${formatDuration(e.ms)} reading` : ''}
                  </div>
                </div>
                <button
                  className="btn ghost"
                  style={{ height: 28, padding: '0 8px', fontSize: 12 }}
                  onClick={() => void setFinished(e, null)}
                  title="Count this book as still in progress"
                >
                  Undo
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

const yearOfT = (t: number) => new Date(t).getFullYear();

function spanText(e: ReadEntry): string {
  const start = e.startedAt ?? e.finishedAt;
  if (start == null) return '';
  if (!e.finishedAt) return `${date(start, true)} → now`;
  const sameDay = days(start, e.finishedAt) <= 1 && new Date(start).getDate() === new Date(e.finishedAt).getDate();
  if (sameDay) return date(e.finishedAt, true);
  const n = days(start, e.finishedAt);
  return `${date(start, yearOfT(start) !== yearOfT(e.finishedAt))} → ${date(e.finishedAt, true)} · ${n} ${n === 1 ? 'day' : 'days'}`;
}

/** One sentence on how the year is going — the thing you came to find out. */
function verdict(
  s: ReturnType<typeof yearSummary>,
  isNow: boolean,
  past: boolean
): string {
  const done = s.finished.length;
  if (!s.goal) return 'Set how many books you want to read this year →';
  if (done >= s.goal) return done > s.goal ? `Goal reached, and ${done - s.goal} beyond it.` : 'Goal reached.';
  if (past) return `${s.goal - done} short of the goal.`;
  if (!isNow) return `${s.goal} to go — the year hasn't started.`;
  const pace = s.daysPerBook ? ` One every ${Math.round(s.daysPerBook)} days gets you there.` : '';
  if (s.ahead > 0) return `${s.ahead} ahead of an even pace.${pace}`;
  if (s.ahead < 0) return `${-s.ahead} behind an even pace.${pace}`;
  return `Right on pace.${pace}`;
}

function Thumb({ entry, url }: { entry: ReadEntry; url?: string }) {
  return (
    <div
      className="goal-thumb"
      style={{ '--c1': `hsl(${entry.hue} 30% 40%)`, '--c2': `hsl(${(entry.hue + 40) % 360} 26% 22%)` } as CSSProperties}
    >
      {url && <img src={url} alt="" loading="lazy" />}
    </div>
  );
}
